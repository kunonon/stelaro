//! The single path for changing the cluster. It holds the destination, the classification of
//! rejections, the uid check, and the PATCH and DELETE commands. Create and replace
//! (cluster::apply), and later features that add dedicated commands, also send through send. Every
//! write is sent only once (see the retry module: kube's own retry is off and only reads are
//! retried).

use std::sync::atomic::{AtomicBool, Ordering};

use http::HeaderMap;
use http::header::{CONTENT_TYPE, WARNING};
use kube::Client;
use kube::api::{DeleteParams, Preconditions, PropagationPolicy};
use kube::client::Body;
use kube::core::{Request, Status};
use kube::discovery::Scope;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;

use crate::Connections;
use crate::cluster::{
    ResourceRef, WRITE_TIMEOUT_NOTE, collection_path, message_of, path_segment, strict, with_query,
    within, within_code, within_write,
};
use crate::operations::{Batch, Purpose, Recording, expecting};
use crate::sign_in::SignInRequired;

/// The name the API server keeps (in managedFields) for who changed a field.
pub(crate) const FIELD_MANAGER: &str = "stelaro";

/// Where a change is sent. When deciding whether to allow a write, pass the same value that is
/// actually used for the request URL.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Destination {
    Namespace(String),
    /// A kind that has no namespace.
    Cluster,
}

impl Destination {
    pub(crate) fn of(namespace: Option<&str>) -> Self {
        namespace.map_or(Self::Cluster, |name| Self::Namespace(name.to_owned()))
    }

    pub(crate) fn namespace(&self) -> Option<&str> {
        match self {
            Self::Namespace(name) => Some(name),
            Self::Cluster => None,
        }
    }
}

/// Where to send a manifest. Whether the kind has a namespace is decided by the API server's answer
/// (scope), and the namespace in the body is used only for kinds that have one (a namespace written
/// in a ClusterRole has no bearing on the destination). For a kind that has one, if it is not
/// written (including empty), it becomes the connection's default namespace.
pub(crate) fn destination(
    scope: &Scope,
    written: Option<&str>,
    default_namespace: &str,
) -> Destination {
    match scope {
        Scope::Cluster => Destination::Cluster,
        Scope::Namespaced => Destination::Namespace(
            written
                .filter(|name| !name.is_empty())
                .unwrap_or(default_namespace)
                .to_owned(),
        ),
    }
}

/// The object to change. uid is that of the object shown in the UI. It is always checked so that a
/// different object recreated under the same name is not changed. resource_version is passed only
/// when changes made after reading must not be overwritten, such as when replacing a whole list (it
/// is rejected even for a mere status update, so it is normally not passed).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeTarget {
    #[serde(flatten)]
    resource: ResourceRef,
    uid: String,
    resource_version: Option<String>,
}

impl ChangeTarget {
    pub(crate) fn new(resource: ResourceRef, uid: &str) -> Self {
        Self {
            resource,
            uid: uid.to_owned(),
            resource_version: None,
        }
    }

    pub(crate) fn pod(namespace: &str, name: &str, uid: &str) -> Self {
        let resource = ResourceRef {
            group: String::new(),
            version: "v1".to_owned(),
            plural: "pods".to_owned(),
            namespace: Some(namespace.to_owned()),
            name: name.to_owned(),
        };
        Self::new(resource, uid)
    }

    pub(crate) fn destination(&self) -> Destination {
        Destination::of(self.resource.namespace.as_deref())
    }

    pub(crate) fn resource(&self) -> &ResourceRef {
        &self.resource
    }

    pub(crate) fn uid(&self) -> &str {
        &self.uid
    }

    /// Path of the request URL. The values come from the UI, so no part may let separators or query
    /// symbols through.
    fn path(&self, subresource: Option<&str>) -> Result<String, String> {
        let resource = &self.resource;
        let collection = collection_path(
            &resource.group,
            &resource.version,
            &resource.plural,
            resource.namespace.as_deref(),
        )?;
        let object = format!("{collection}/{}", path_segment(&resource.name)?);
        Ok(match subresource {
            Some(name) => format!("{object}/{}", path_segment(name)?),
            None => object,
        })
    }

    /// Keep the message the same as UNKNOWN_UID in the UI's useChangeQueue.ts. Do not send while
    /// the uid is unknown. Changing by name alone could change a different, recreated object.
    pub(crate) fn check_uid(&self) -> Result<(), String> {
        if self.uid.trim().is_empty() {
            return Err(
                "the UID of this resource is not known, so nothing was sent; \
                 wait for it to load, or refresh, and try again"
                    .to_owned(),
            );
        }
        Ok(())
    }
}

/// A value the API server is made to check within the same request (such as the current replicas).
/// Can be used only with json.
#[derive(Deserialize)]
pub struct Expect {
    /// JSON Pointer (such as /spec/replicas).
    pointer: String,
    value: Value,
}

/// How to change. json for changes that check a value first, merge for fields whose parent may be
/// missing (annotations, labels), and strategic is used only for resize.
#[derive(Deserialize)]
#[serde(tag = "type", content = "body", rename_all = "camelCase")]
pub enum Patch {
    Json(Vec<Value>),
    Merge(Value),
    Strategic(Value),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// scale, resize and so on. If absent, the main resource is changed.
    subresource: Option<String>,
    patch: Patch,
    #[serde(default)]
    expect: Vec<Expect>,
    /// Only has the API server validate, and saves nothing.
    #[serde(default)]
    dry_run: bool,
    purpose: Purpose,
    /// Marker for submitting many changes together.
    batch: Option<Batch>,
}

impl Change {
    /// A JSON Patch on the main resource, built by a dedicated command. expect is the locations to
    /// check (JSON Pointer) and their values.
    pub(crate) fn json(operations: Vec<Value>, expect: Vec<(&str, Value)>) -> Self {
        Self {
            subresource: None,
            patch: Patch::Json(operations),
            expect: expect
                .into_iter()
                .map(|(pointer, value)| Expect {
                    pointer: pointer.to_owned(),
                    value,
                })
                .collect(),
            dry_run: false,
            purpose: Purpose::Patch,
            batch: None,
        }
    }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Propagation {
    Background,
    Foreground,
    Orphan,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    /// How dependents are deleted. If absent, it is left to the API server's default (per kind).
    propagation: Option<Propagation>,
    /// Seconds to wait for termination. 0 deletes without waiting (Kill). If absent, the API
    /// server's default.
    grace_period_seconds: Option<u32>,
    purpose: Purpose,
    /// Marker for submitting many deletes together.
    batch: Option<Batch>,
}

/// One reason for a rejection: a field rejected by validation, a PodDisruptionBudget that does not
/// allow eviction, and so on.
#[derive(Serialize, Debug, PartialEq)]
pub struct Cause {
    /// The reason name defined by the API (FieldValueInvalid, DisruptionBudget and so on).
    reason: String,
    field: String,
    message: String,
}

/// The result of a change. Err (command failure) is used only when it is known that nothing was
/// sent.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChangeOutcome {
    /// object is the object after the change. For a delete it is the value the API server returned,
    /// and null when it was already gone.
    Done {
        object: Value,
        warnings: Vec<String>,
    },
    /// The API server rejected it. Nothing changed.
    Rejected {
        code: u16,
        error: String,
        /// It was changed elsewhere after it was read.
        conflict: bool,
        /// It was recreated as a different object with the same name. Together with changed, set to
        /// true only when a read after the rejection confirmed the difference. false means not "no
        /// difference" but "a difference could not be confirmed".
        replaced: bool,
        /// The checked value (expect) had changed.
        changed: bool,
        causes: Vec<Cause>,
    },
    /// Could not confirm whether it was done (timeout, lost connection, proxy timeout, accepted but
    /// the result cannot be read).
    Unanswered { error: String },
}

/// Sends a change. Apart from Debug and Upload, which use kube's Api, this is the only place that
/// sends requests that change the cluster. The caller checks writable for the same destination and
/// then calls this without an await in between. If purpose is DryRun, the request changes nothing,
/// so it is not reported that the change may have been made. Remaining gap: if it becomes Read-only
/// or expires while the auth command is refreshing the token (the limit is AUTH_TIMEOUT), a write
/// that was waiting can still be sent.
pub(crate) async fn send(
    client: &Client,
    request: http::Request<Vec<u8>>,
    purpose: Purpose,
) -> Result<ChangeOutcome, String> {
    Ok(transmit(client, request, purpose).await?.0)
}

/// When the rejection reason is that no object of that name exists (404). A 404 for a missing kind
/// or URL carries no name.
struct Missing {
    name: String,
    /// The Operation Log entry. It is marked once the outcome is determined to be as expected.
    recording: Option<Recording>,
}

async fn transmit(
    client: &Client,
    mut request: http::Request<Vec<u8>>,
    purpose: Purpose,
) -> Result<(ChangeOutcome, Option<Missing>), String> {
    let unanswered = |error: String| Ok((ChangeOutcome::Unanswered { error }, None));
    let dry_run = purpose == Purpose::DryRun;
    let checked = if dry_run { "dry run" } else { "change" };
    let unread = |reason: &str| {
        unanswered(format!(
            "the cluster accepted the {checked}, but its response could not be read: {reason}"
        ))
    };
    request.extensions_mut().insert(purpose);
    // To tell apart a timeout that happened while reading the body after the response head showed
    // it was accepted.
    let accepted = AtomicBool::new(false);
    let exchange = async {
        let response = match client.send(request.map(Body::from)).await {
            Ok(response) => response,
            Err(error) => return Ok(Err(error)),
        };
        accepted.store(response.status().is_success(), Ordering::SeqCst);
        let (parts, body) = response.into_parts();
        Ok(Ok((parts, body.collect_bytes().await)))
    };
    let answered = if dry_run {
        within_code(exchange).await
    } else {
        within_write(exchange).await
    };
    let (parts, body) = match answered {
        Err(_) if accepted.load(Ordering::SeqCst) => {
            return unread("it did not arrive in time");
        }
        Err((_, error)) => return unanswered(error),
        // The auth command failed, so nothing was sent.
        Ok(Err(kube::Error::Service(error))) if error.is::<SignInRequired>() => {
            return Err(error.to_string());
        }
        Ok(Err(error)) => return unanswered(message_of(error)),
        Ok(Ok(answer)) => answer,
    };
    if parts.status.is_success() {
        let object = match body {
            Ok(body) => serde_json::from_slice(&body).map_err(|error| error.to_string()),
            Err(error) => Err(message_of(error)),
        };
        return match object {
            Ok(object) => {
                let warnings = warnings(&parts.headers);
                Ok((ChangeOutcome::Done { object, warnings }, None))
            }
            Err(reason) => unread(&reason),
        };
    }
    let code = parts.status.as_u16();
    let body = body.unwrap_or_default();
    // HTML and the like returned by a proxy cannot be read as a Status, so it is output as text as
    // is.
    let status = serde_json::from_slice::<Status>(&body)
        .unwrap_or_else(|_| Status::failure(String::from_utf8_lossy(&body).trim(), ""));
    let mut error = status.message;
    if error.is_empty() {
        error = format!("the API server answered {}", parts.status);
    }
    // The request arrived, but the proxy or the API server could not wait for the result. The
    // change may have been made.
    if matches!(code, 502 | 504) {
        let note = if dry_run { "" } else { WRITE_TIMEOUT_NOTE };
        return unanswered(format!("{error}{note}"));
    }
    let (name, causes) = status
        .details
        .map_or_else(Default::default, |details| (details.name, details.causes));
    let missing = (code == 404 && !name.is_empty()).then(|| Missing {
        name,
        recording: parts.extensions.get().cloned(),
    });
    let outcome = ChangeOutcome::Rejected {
        code,
        error,
        conflict: code == 409,
        replaced: false,
        changed: false,
        causes: causes
            .into_iter()
            .map(|cause| Cause {
                reason: cause.reason,
                field: cause.field,
                message: cause.message,
            })
            .collect(),
    };
    Ok((outcome, missing))
}

/// Text of the Warning header (`299 - "text"`, sometimes followed by a date). The header can be
/// split across several lines, and one line can carry several warnings.
pub(crate) fn warnings(headers: &HeaderMap) -> Vec<String> {
    let mut texts = Vec::new();
    for value in headers.get_all(WARNING) {
        let text = String::from_utf8_lossy(value.as_bytes());
        let mut rest = text.as_ref();
        while let Some((warning, after)) = quoted(rest) {
            texts.push(warning);
            // If there is a quote before the separator to the next warning, it is the date, so skip
            // it.
            rest = match after.trim_start().starts_with('"') {
                true => quoted(after).map_or("", |(_, after)| after),
                false => after,
            };
        }
    }
    texts
}

/// The contents of the next quoted string (with `\"` and `\\` unescaped), and what follows it. None
/// if there is no quote or it is not closed.
fn quoted(text: &str) -> Option<(String, &str)> {
    let (_, inner) = text.split_once('"')?;
    let mut content = String::new();
    let mut characters = inner.char_indices();
    while let Some((at, character)) = characters.next() {
        match character {
            '"' => return Some((content, &inner[at + 1..])),
            '\\' => content.extend(characters.next().map(|(_, escaped)| escaped)),
            _ => content.push(character),
        }
    }
    None
}

/// Decides the kind to record. Kinds that change nothing do not fit in the change record, so they
/// must not be attached to a request that actually changes something. Kinds that run a command
/// inside a container (such as Shell) are also refused, because they are not PATCH or DELETE kinds.
fn checked_purpose(purpose: Purpose, dry_run: bool) -> Result<Purpose, String> {
    match purpose {
        _ if dry_run => Ok(Purpose::DryRun),
        Purpose::DryRun | Purpose::Review => {
            Err("a change cannot be sent as a dry run or a review".to_owned())
        }
        Purpose::Exec
        | Purpose::Run
        | Purpose::Shell
        | Purpose::Attach
        | Purpose::Debug
        | Purpose::Upload
        | Purpose::Download
        | Purpose::Browse => Err("a change cannot be sent as a command in a container".to_owned()),
        Purpose::Mcp => Err("a change cannot be sent as an MCP read".to_owned()),
        purpose => Ok(purpose),
    }
}

/// A PATCH request. The checks of uid, resourceVersion (if any) and expect go into the same
/// request.
fn patch_request(target: &ChangeTarget, change: &Change) -> Result<http::Request<Vec<u8>>, String> {
    target.check_uid()?;
    let version = target.resource_version.as_deref();
    let merged = |body: &Value| {
        if !change.expect.is_empty() {
            return Err("expected values can only be checked with a JSON patch".to_owned());
        }
        let mut body = body.clone();
        let metadata = body
            .as_object_mut()
            .map(|body| body.entry("metadata").or_insert_with(|| json!({})))
            .and_then(Value::as_object_mut)
            .ok_or("the patch and its metadata must be objects")?;
        metadata.insert("uid".to_owned(), json!(target.uid));
        if let Some(version) = version {
            metadata.insert("resourceVersion".to_owned(), json!(version));
        }
        Ok(body)
    };
    let (content_type, body) = match &change.patch {
        Patch::Json(operations) => {
            let test =
                |path: &str, value: &Value| json!({ "op": "test", "path": path, "value": value });
            let mut body = vec![test("/metadata/uid", &json!(target.uid))];
            body.extend(version.map(|version| test("/metadata/resourceVersion", &json!(version))));
            body.extend(
                change
                    .expect
                    .iter()
                    .map(|expect| test(&expect.pointer, &expect.value)),
            );
            body.extend(operations.iter().cloned());
            ("application/json-patch+json", Value::Array(body))
        }
        Patch::Merge(body) => ("application/merge-patch+json", merged(body)?),
        Patch::Strategic(body) => ("application/strategic-merge-patch+json", merged(body)?),
    };
    let request = http::Request::patch(target.path(change.subresource.as_deref())?)
        .header(CONTENT_TYPE, content_type)
        .body(body.to_string().into_bytes())
        .map_err(|error| error.to_string())?;
    let request = strict(with_query(
        request,
        &format!("fieldManager={FIELD_MANAGER}"),
    )?)?;
    if change.dry_run {
        with_query(request, "dryRun=All")
    } else {
        Ok(request)
    }
}

/// Marks a request submitted as part of a batch.
pub(crate) fn mark_batch(request: &mut http::Request<Vec<u8>>, batch: Option<&Batch>) {
    if let Some(batch) = batch {
        request.extensions_mut().insert(batch.clone());
    }
}

fn delete_request(
    target: &ChangeTarget,
    deletion: &Deletion,
) -> Result<http::Request<Vec<u8>>, String> {
    target.check_uid()?;
    let params = DeleteParams {
        grace_period_seconds: deletion.grace_period_seconds,
        propagation_policy: deletion.propagation.map(|propagation| match propagation {
            Propagation::Background => PropagationPolicy::Background,
            Propagation::Foreground => PropagationPolicy::Foreground,
            Propagation::Orphan => PropagationPolicy::Orphan,
        }),
        preconditions: Some(Preconditions {
            uid: Some(target.uid.clone()),
            resource_version: target.resource_version.clone(),
        }),
        ..DeleteParams::default()
    };
    let resource = &target.resource;
    let collection = collection_path(
        &resource.group,
        &resource.version,
        &resource.plural,
        resource.namespace.as_deref(),
    )?;
    Request::new(collection)
        .delete(path_segment(&resource.name)?, &params)
        .map_err(|error| error.to_string())
}

/// A failed check and a failed validation both just come back as "rejected", so read once after the
/// rejection to decide what was different. If it cannot be read, do not say that anything differs.
async fn explain(
    client: &Client,
    outcome: ChangeOutcome,
    target: &ChangeTarget,
    subresource: Option<&str>,
    expect: &[Expect],
) -> ChangeOutcome {
    let ChangeOutcome::Rejected {
        code: code @ (409 | 422),
        error,
        causes,
        ..
    } = outcome
    else {
        return outcome;
    };
    let (mut conflict, mut replaced, mut changed) = (false, false, false);
    if let Some(now) = read_again(client, target, subresource).await {
        let text = |pointer: &str| now.pointer(pointer).and_then(Value::as_str);
        if let Some(uid) = text("/metadata/uid") {
            replaced = uid != target.uid;
        }
        if !replaced {
            changed = expect
                .iter()
                .any(|expect| now.pointer(&expect.pointer) != Some(&expect.value));
            conflict = target.resource_version.is_some()
                && text("/metadata/resourceVersion") != target.resource_version.as_deref();
        }
    }
    ChangeOutcome::Rejected {
        code,
        error,
        conflict,
        replaced,
        changed,
        causes,
    }
}

async fn read_again(
    client: &Client,
    target: &ChangeTarget,
    subresource: Option<&str>,
) -> Option<Value> {
    let request = http::Request::get(target.path(subresource).ok()?)
        .body(Vec::new())
        .ok()?;
    let read = expecting(404, "already gone", client.request(request));
    within(read).await.ok()
}

/// Changes one object with PATCH. Does not send if the connection cannot write to the destination.
#[tauri::command]
pub(crate) async fn change_object(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ChangeTarget,
    change: Change,
) -> Result<ChangeOutcome, String> {
    change_with(&connections, &connection_id, &target, &change).await
}

pub(crate) async fn change_with(
    connections: &Connections,
    connection_id: &str,
    target: &ChangeTarget,
    change: &Change,
) -> Result<ChangeOutcome, String> {
    let purpose = checked_purpose(change.purpose, change.dry_run)?;
    let mut request = patch_request(target, change)?;
    mark_batch(&mut request, change.batch.as_ref());
    let client = connections.writable_client(connection_id, &target.destination())?;
    let outcome = send(&client, request, purpose).await?;
    let subresource = change.subresource.as_deref();
    Ok(explain(&client, outcome, target, subresource, &change.expect).await)
}

/// Deletes one object. Does not send if the connection cannot write to the destination. If it is
/// already gone (a 404 saying no object of that name exists), treat it as deleted (same as kubectl
/// delete --ignore-not-found). This keeps the UI from being stuck open on an error for a vanished
/// object when retrying after a timeout. A 404 for a missing kind or URL is not treated as deleted.
#[tauri::command]
pub(crate) async fn delete_object(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ChangeTarget,
    deletion: Deletion,
) -> Result<ChangeOutcome, String> {
    delete_with(&connections, &connection_id, &target, &deletion).await
}

pub(crate) async fn delete_with(
    connections: &Connections,
    connection_id: &str,
    target: &ChangeTarget,
    deletion: &Deletion,
) -> Result<ChangeOutcome, String> {
    let purpose = checked_purpose(deletion.purpose, false)?;
    let mut request = delete_request(target, deletion)?;
    mark_batch(&mut request, deletion.batch.as_ref());
    let client = connections.writable_client(connection_id, &target.destination())?;
    delete_through(&client, target, request, purpose).await
}

/// Cleanup of objects the app created. It is also called after the connection is removed, so
/// whether writing is allowed is decided by the registering side (temporary_pod.rs).
pub(crate) async fn clean_up(
    client: &Client,
    target: &ChangeTarget,
) -> Result<ChangeOutcome, String> {
    let deletion = Deletion {
        // The Job default leaves running Pods behind.
        propagation: Some(Propagation::Background),
        grace_period_seconds: None,
        purpose: Purpose::Delete,
        batch: None,
    };
    let request = delete_request(target, &deletion)?;
    delete_through(client, target, request, deletion.purpose).await
}

/// Sends a request that removes an object (DELETE and Pod eviction). Tells apart one that is
/// already gone from one that was recreated.
pub(crate) async fn delete_through(
    client: &Client,
    target: &ChangeTarget,
    request: http::Request<Vec<u8>>,
    purpose: Purpose,
) -> Result<ChangeOutcome, String> {
    let (outcome, missing) = transmit(client, request, purpose).await?;
    if let Some(missing) = missing.filter(|missing| missing.name == target.resource.name) {
        if let Some(recording) = missing.recording {
            recording.expected("already gone");
        }
        return Ok(ChangeOutcome::Done {
            object: Value::Null,
            warnings: Vec::new(),
        });
    }
    Ok(explain(client, outcome, target, None, &[]).await)
}

#[cfg(test)]
mod tests {
    use std::future::poll_fn;
    use std::pin::Pin;
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use bytes::Bytes;
    use futures::future::BoxFuture;
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::operations::{BoxError, OperationLog, Recorder};

    /// Response body of the fake API server. None returns only the head and sends no body.
    struct Reply(Option<Bytes>);

    impl http_body::Body for Reply {
        type Data = Bytes;
        type Error = BoxError;

        fn poll_frame(
            mut self: Pin<&mut Self>,
            _: &mut Context<'_>,
        ) -> Poll<Option<Result<http_body::Frame<Bytes>, BoxError>>> {
            match self.0.take() {
                None => Poll::Pending,
                Some(rest) if rest.is_empty() => Poll::Ready(None),
                Some(rest) => {
                    self.0 = Some(Bytes::new());
                    Poll::Ready(Some(Ok(http_body::Frame::data(rest))))
                }
            }
        }
    }

    type Answer = Option<Result<http::Response<Reply>, BoxError>>;

    fn answer(code: u16, body: impl ToString) -> http::Response<Reply> {
        http::Response::builder()
            .status(code)
            .body(Reply(Some(body.to_string().into())))
            .unwrap()
    }

    fn refusal(code: u16, message: &str, details: Value) -> http::Response<Reply> {
        let status = json!({
            "kind": "Status", "apiVersion": "v1", "status": "Failure",
            "message": message, "code": code, "details": details
        });
        answer(code, status)
    }

    /// A request the fake API server received. The first is the method and URL, the second the
    /// Content-Type, the third the body.
    type Received = (String, String, Value);

    /// A fake API server that decides the response from the method and URL. It does not respond if
    /// None.
    #[derive(Clone)]
    struct Server {
        answer: Arc<dyn Fn(&str) -> Answer + Send + Sync>,
        received: Arc<Mutex<Vec<Received>>>,
    }

    impl Service<http::Request<Body>> for Server {
        type Response = http::Response<Reply>;
        type Error = BoxError;
        type Future = BoxFuture<'static, Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<Body>) -> Self::Future {
            let server = self.clone();
            Box::pin(async move {
                let line = format!("{} {}", request.method(), request.uri());
                let kind = request.headers().get(CONTENT_TYPE);
                let kind = kind.map_or("", |kind| kind.to_str().unwrap()).to_owned();
                let body = request.into_body().collect_bytes().await?;
                let body = serde_json::from_slice(&body).unwrap_or_default();
                server
                    .received
                    .lock()
                    .unwrap()
                    .push((line.clone(), kind, body));
                match (server.answer)(&line) {
                    Some(answer) => answer,
                    None => poll_fn(|_| Poll::Pending).await,
                }
            })
        }
    }

    impl Server {
        fn new(answer: impl Fn(&str) -> Answer + Send + Sync + 'static) -> Self {
            Self {
                answer: Arc::new(answer),
                received: Arc::default(),
            }
        }

        fn lines(&self) -> Vec<String> {
            let received = self.received.lock().unwrap();
            received.iter().map(|(line, _, _)| line.clone()).collect()
        }

        fn last(&self) -> Received {
            self.received.lock().unwrap().last().unwrap().clone()
        }

        fn client(&self) -> Client {
            Client::new(self.clone(), "default")
        }

        /// Writable connection "1".
        fn connections(&self) -> Connections {
            let connections = Connections::default();
            connections.insert("1", self.client(), false);
            connections
        }
    }

    fn target(extra: Value) -> ChangeTarget {
        let mut target = json!({
            "group": "apps", "version": "v1", "plural": "deployments",
            "namespace": "shop", "name": "web", "uid": "uid-1"
        });
        let extra = extra.as_object().unwrap().clone();
        target.as_object_mut().unwrap().extend(extra);
        serde_json::from_value(target).unwrap()
    }

    fn change(value: Value) -> Change {
        serde_json::from_value(value).unwrap()
    }

    fn scale() -> Change {
        change(json!({
            "subresource": "scale",
            "patch": { "type": "json", "body": [
                { "op": "replace", "path": "/spec/replicas", "value": 3 }
            ] },
            "expect": [{ "pointer": "/spec/replicas", "value": 2 }],
            "purpose": "patch"
        }))
    }

    const WEB: &str = "/apis/apps/v1/namespaces/shop/deployments/web";

    #[test]
    fn destination_follows_whether_the_kind_is_namespaced_and_the_body_and_the_default_namespace() {
        // Even if a ClusterRole has a namespace written in it, the destination is the whole
        // cluster.
        assert_eq!(
            destination(&Scope::Cluster, Some("shop"), "team-a"),
            Destination::Cluster
        );
        for (written, expected) in [
            (None, "team-a"),
            (Some(""), "team-a"),
            (Some("shop"), "shop"),
        ] {
            assert_eq!(
                destination(&Scope::Namespaced, written, "team-a"),
                Destination::Namespace(expected.into())
            );
        }
    }

    #[tokio::test]
    async fn json_patch_puts_uid_version_and_expected_value_checks_first_in_the_same_request() {
        let server = Server::new(|_| Some(Ok(answer(200, json!({ "kind": "Scale" })))));
        let connections = server.connections();
        let versioned = target(json!({ "resourceVersion": "7" }));
        let outcome = change_with(&connections, "1", &versioned, &scale()).await;
        assert_eq!(
            outcome,
            Ok(ChangeOutcome::Done {
                object: json!({ "kind": "Scale" }),
                warnings: Vec::new()
            })
        );
        assert_eq!(
            server.last(),
            (
                format!("PATCH {WEB}/scale?fieldManager=stelaro&fieldValidation=Strict"),
                "application/json-patch+json".to_owned(),
                json!([
                    { "op": "test", "path": "/metadata/uid", "value": "uid-1" },
                    { "op": "test", "path": "/metadata/resourceVersion", "value": "7" },
                    { "op": "test", "path": "/spec/replicas", "value": 2 },
                    { "op": "replace", "path": "/spec/replicas", "value": 3 }
                ])
            )
        );
        assert_eq!(server.lines().len(), 1);
    }

    #[tokio::test]
    async fn merge_and_strategic_put_the_uid_in_the_body_and_ignore_a_passed_uid() {
        let server = Server::new(|_| Some(Ok(answer(200, json!({})))));
        let connections = server.connections();
        for (kind, content_type) in [
            ("merge", "application/merge-patch+json"),
            ("strategic", "application/strategic-merge-patch+json"),
        ] {
            let labels = change(json!({
                "patch": { "type": kind, "body": {
                    "metadata": { "labels": { "a": "b" }, "uid": "someone-else" }
                } },
                "dryRun": true,
                "purpose": "patch"
            }));
            change_with(&connections, "1", &target(json!({})), &labels)
                .await
                .unwrap();
            assert_eq!(
                server.last(),
                (
                    format!("PATCH {WEB}?fieldManager=stelaro&fieldValidation=Strict&dryRun=All"),
                    content_type.to_owned(),
                    json!({ "metadata": { "labels": { "a": "b" }, "uid": "uid-1" } })
                )
            );
        }
        // Also put it into a body that has no metadata.
        let paused = change(json!({
            "patch": { "type": "merge", "body": { "spec": { "paused": true } } },
            "purpose": "patch"
        }));
        change_with(&connections, "1", &target(json!({})), &paused)
            .await
            .unwrap();
        assert_eq!(
            server.last().2,
            json!({ "metadata": { "uid": "uid-1" }, "spec": { "paused": true } })
        );
    }

    #[tokio::test]
    async fn a_change_that_must_not_be_sent_returns_a_reason_without_sending_anything() {
        let server = Server::new(|_| Some(Ok(answer(200, json!({})))));
        let connections = server.connections();
        let merge = |extra: Value| {
            let mut value = json!({ "patch": { "type": "merge", "body": {} }, "purpose": "patch" });
            let extra = extra.as_object().unwrap().clone();
            value.as_object_mut().unwrap().extend(extra);
            change(value)
        };
        for (target, change, reason) in [
            (target(json!({ "uid": "" })), scale(), "UID"),
            (
                target(json!({ "name": "web?dryRun=All" })),
                scale(),
                "invalid name",
            ),
            (
                target(json!({ "namespace": "a/b" })),
                scale(),
                "invalid name",
            ),
            (
                target(json!({})),
                merge(json!({ "subresource": "scale?dryRun=All" })),
                "invalid name",
            ),
            (
                target(json!({})),
                merge(json!({ "subresource": "../other" })),
                "invalid name",
            ),
            (
                target(json!({})),
                merge(json!({ "expect": [{ "pointer": "/spec", "value": {} }] })),
                "JSON patch",
            ),
            (
                target(json!({})),
                merge(json!({ "patch": { "type": "merge", "body": [] } })),
                "must be objects",
            ),
            // Do not let a request that actually changes something be sent with a kind that does
            // not fit in the change record.
            (
                target(json!({})),
                merge(json!({ "purpose": "dryRun" })),
                "dry run",
            ),
            (
                target(json!({})),
                merge(json!({ "purpose": "review" })),
                "dry run",
            ),
            (
                target(json!({})),
                merge(json!({ "purpose": "exec" })),
                "command in a container",
            ),
            (
                target(json!({})),
                merge(json!({ "purpose": "upload" })),
                "command in a container",
            ),
        ] {
            let refused = change_with(&connections, "1", &target, &change)
                .await
                .unwrap_err();
            assert!(refused.contains(reason), "{reason}: {refused}");
        }
        let deletion = deletion(json!({ "purpose": "delete" }));
        let refused = delete_with(&connections, "1", &target(json!({ "uid": " " })), &deletion)
            .await
            .unwrap_err();
        assert!(
            refused.contains("the UID of this resource is not known"),
            "{refused}"
        );

        // While readonly, not even a validation-only request is sent.
        connections.set_read_only("1", true).unwrap();
        for result in [
            change_with(&connections, "1", &target(json!({})), &scale()).await,
            change_with(
                &connections,
                "1",
                &target(json!({})),
                &merge(json!({ "dryRun": true })),
            )
            .await,
            delete_with(&connections, "1", &target(json!({})), &deletion).await,
        ] {
            let refused = result.unwrap_err();
            assert!(refused.contains("read-only"), "{refused}");
        }
        assert!(server.lines().is_empty(), "{:?}", server.lines());
    }

    async fn sent(answer: impl Fn() -> Answer + Send + Sync + 'static) -> ChangeOutcome {
        sent_as(Purpose::Patch, answer).await
    }

    async fn sent_as(
        purpose: Purpose,
        answer: impl Fn() -> Answer + Send + Sync + 'static,
    ) -> ChangeOutcome {
        let server = Server::new(move |_| answer());
        let request = http::Request::patch(WEB).body(Vec::new()).unwrap();
        send(&server.client(), request, purpose).await.unwrap()
    }

    fn unanswered(error: &str) -> ChangeOutcome {
        ChangeOutcome::Unanswered {
            error: error.to_owned(),
        }
    }

    #[tokio::test]
    async fn returns_the_api_server_rejection_with_its_code_and_per_field_reasons() {
        let rejected = |code: u16, error: &str, causes: Vec<Cause>| ChangeOutcome::Rejected {
            code,
            error: error.to_owned(),
            conflict: code == 409,
            replaced: false,
            changed: false,
            causes,
        };
        assert_eq!(
            sent(|| Some(Ok(refusal(403, "deployments is forbidden", json!({}))))).await,
            rejected(403, "deployments is forbidden", Vec::new())
        );
        assert_eq!(
            sent(|| Some(Ok(refusal(409, "modified", json!({}))))).await,
            rejected(409, "modified", Vec::new())
        );
        assert_eq!(
            sent(|| Some(Ok(refusal(
                422,
                "Deployment is invalid",
                json!({ "name": "web", "causes": [
                    { "reason": "FieldValueInvalid", "field": "spec.replicas", "message": "must be >= 0" }
                ] })
            ))))
            .await,
            rejected(
                422,
                "Deployment is invalid",
                vec![Cause {
                    reason: "FieldValueInvalid".into(),
                    field: "spec.replicas".into(),
                    message: "must be >= 0".into()
                }]
            )
        );
        // A non-Status body and an empty body returned by a proxy.
        assert_eq!(
            sent(|| Some(Ok(answer(503, "upstream is down\n")))).await,
            rejected(503, "upstream is down", Vec::new())
        );
        assert_eq!(
            sent(|| Some(Ok(answer(413, "")))).await,
            rejected(
                413,
                "the API server answered 413 Payload Too Large",
                Vec::new()
            )
        );
    }

    #[tokio::test]
    async fn an_ending_where_completion_is_unknown_is_separate_from_a_rejection() {
        for code in [502, 504] {
            assert_eq!(
                sent(move || Some(Ok(answer(code, "timed out")))).await,
                unanswered(
                    "timed out; the change may have been applied anyway, so check the resource before trying again"
                )
            );
            // A validation-only request changes nothing, so do not say the change may have been
            // made.
            assert_eq!(
                sent_as(Purpose::DryRun, move || Some(Ok(answer(code, "timed out")))).await,
                unanswered("timed out")
            );
        }
        assert_eq!(
            sent(|| Some(Err("connection reset".into()))).await,
            unanswered("connection reset")
        );
        // It was accepted, but only the result could not be read.
        let outcome = sent(|| Some(Ok(answer(200, "{\"kind\"")))).await;
        let ChangeOutcome::Unanswered { error } = outcome else {
            panic!("{outcome:?}");
        };
        assert!(
            error.starts_with(
                "the cluster accepted the change, but its response could not be read: "
            ),
            "{error}"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn timeout_message_depends_on_whether_it_was_accepted_and_whether_it_was_validation_only()
    {
        let note =
            "; the change may have been applied anyway, so check the resource before trying again";
        let waited = "no response from the cluster within 30 seconds";
        assert_eq!(sent(|| None).await, unanswered(&format!("{waited}{note}")));
        assert_eq!(sent_as(Purpose::DryRun, || None).await, unanswered(waited));
        let head = |code: u16| {
            move || {
                Some(Ok(http::Response::builder()
                    .status(code)
                    .body(Reply(None))
                    .unwrap()))
            }
        };
        assert_eq!(
            sent(head(201)).await,
            unanswered(
                "the cluster accepted the change, but its response could not be read: it did not arrive in time"
            )
        );
        assert_eq!(
            sent_as(Purpose::DryRun, head(201)).await,
            unanswered(
                "the cluster accepted the dry run, but its response could not be read: it did not arrive in time"
            )
        );
    }

    #[tokio::test]
    async fn while_blocked_by_the_auth_command_the_failure_shows_nothing_was_sent() {
        let sign_in = crate::sign_in::SignIn::new(|| {});
        sign_in.set(Some("session expired".to_owned().into()));
        let server = Server::new(|_| Some(Ok(answer(200, json!({})))));
        let client = Client::new(
            crate::sign_in::Refuse(sign_in).layer(server.clone()),
            "default",
        );
        let request = http::Request::patch(WEB).body(Vec::new()).unwrap();
        assert_eq!(
            send(&client, request, Purpose::Patch).await,
            Err("session expired".to_owned())
        );
        assert!(server.lines().is_empty());
    }

    /// Sends a scale to a server that rejects the change with code and returns now on the re-read.
    /// Returns the 3 flags of the result and the requests received.
    async fn explained(
        code: u16,
        now: Option<Value>,
        version: Option<&str>,
    ) -> ((bool, bool, bool), Vec<String>) {
        let server = Server::new(move |line| {
            Some(Ok(match (line.starts_with("GET "), &now) {
                (false, _) => refusal(code, "refused", json!({})),
                (true, Some(now)) => answer(200, now),
                (true, None) => refusal(403, "cannot get", json!({})),
            }))
        });
        let target = target(json!({ "resourceVersion": version }));
        let outcome = change_with(&server.connections(), "1", &target, &scale()).await;
        let Ok(ChangeOutcome::Rejected {
            code: answered,
            error,
            conflict,
            replaced,
            changed,
            ..
        }) = outcome
        else {
            panic!("{outcome:?}");
        };
        assert_eq!((answered, error.as_str()), (code, "refused"));
        ((conflict, replaced, changed), server.lines())
    }

    #[tokio::test]
    async fn reads_once_after_a_rejection_to_decide_whether_uid_expected_value_or_version_differs()
    {
        let now = |uid: &str, spec: Value| {
            Some(json!({ "metadata": { "uid": uid, "resourceVersion": "8" }, "spec": spec }))
        };
        for code in [409, 422] {
            let (flags, lines) =
                explained(code, now("uid-1", json!({ "replicas": 2 })), None).await;
            assert_eq!(flags, (false, false, false));
            // It is compared with the subresource value, so read the same URL.
            assert_eq!(lines[1..], [format!("GET {WEB}/scale")]);

            // If it was recreated, do not mention the value difference.
            let (flags, _) = explained(code, now("uid-2", json!({ "replicas": 9 })), None).await;
            assert_eq!(flags, (false, true, false));
            // At 0 replicas the whole field disappears.
            let (flags, _) = explained(code, now("uid-1", json!({})), None).await;
            assert_eq!(flags, (false, false, true));
            let unchanged = now("uid-1", json!({ "replicas": 2 }));
            let (flags, _) = explained(code, unchanged.clone(), Some("7")).await;
            assert_eq!(flags, (true, false, false));
            let (flags, _) = explained(code, unchanged, Some("8")).await;
            assert_eq!(flags, (false, false, false));
            // If it cannot be read, do not say that anything differs.
            let (flags, _) = explained(code, None, Some("7")).await;
            assert_eq!(flags, (false, false, false));
        }
        // Do not read for a rejection unrelated to the checks.
        let (_, lines) = explained(403, None, None).await;
        assert_eq!(lines.len(), 1);
    }

    fn deletion(value: Value) -> Deletion {
        serde_json::from_value(value).unwrap()
    }

    #[tokio::test]
    async fn delete_always_checks_the_uid_and_adds_propagation_and_grace_only_when_passed() {
        let server = Server::new(|_| Some(Ok(answer(200, json!({ "kind": "Status" })))));
        let connections = server.connections();
        let kill = deletion(json!({
            "propagation": "foreground", "gracePeriodSeconds": 0, "purpose": "kill"
        }));
        let versioned = target(json!({ "resourceVersion": "7" }));
        delete_with(&connections, "1", &versioned, &kill)
            .await
            .unwrap();
        let (line, _, body) = server.last();
        assert_eq!(line.trim_end_matches('?'), format!("DELETE {WEB}"));
        assert_eq!(
            body,
            json!({
                "propagationPolicy": "Foreground", "gracePeriodSeconds": 0,
                "preconditions": { "uid": "uid-1", "resourceVersion": "7" }
            })
        );
        let plain = deletion(json!({ "purpose": "delete" }));
        // A kind that has no namespace.
        let role = target(json!({
            "group": "rbac.authorization.k8s.io", "plural": "clusterroles", "namespace": null
        }));
        delete_with(&connections, "1", &role, &plain).await.unwrap();
        let (line, _, body) = server.last();
        assert_eq!(
            line.trim_end_matches('?'),
            "DELETE /apis/rbac.authorization.k8s.io/v1/clusterroles/web"
        );
        assert_eq!(body, json!({ "preconditions": { "uid": "uid-1" } }));
    }

    /// Sends to a server that answers a delete with code and details, and returns the result and
    /// the Operation Log.
    async fn deleted(
        code: u16,
        details: Value,
    ) -> (ChangeOutcome, Vec<crate::operations::Operation>) {
        let server = Server::new(move |line| {
            Some(Ok(match line.starts_with("GET ") {
                false => refusal(code, "not found", details.clone()),
                true => answer(200, json!({ "metadata": { "uid": "uid-2" } })),
            }))
        });
        let log = Arc::new(OperationLog::default());
        let recorder = Recorder::new(
            log.clone(),
            "stelaro-dev",
            &"https://k3s:6443".parse().unwrap(),
        );
        let connections = Connections::default();
        // As in production, put the Recorder on kube's Client (the form that goes through a
        // Buffer).
        let client = Client::new(recorder.layer(server), "default");
        connections.insert("1", client, false);
        let deletion = deletion(json!({
            "purpose": "delete", "batch": { "id": "b1", "label": "Delete 2 pods" }
        }));
        let outcome = delete_with(&connections, "1", &target(json!({})), &deletion).await;
        (outcome.unwrap(), log.entries())
    }

    #[tokio::test]
    async fn only_a_404_for_a_missing_object_of_that_name_counts_as_deleted_and_is_not_a_failure() {
        let (outcome, log) = deleted(404, json!({ "name": "web", "kind": "deployments" })).await;
        assert_eq!(
            outcome,
            ChangeOutcome::Done {
                object: Value::Null,
                warnings: Vec::new()
            }
        );
        let [entry] = log.try_into().unwrap();
        assert_eq!(entry.expected.as_deref(), Some("already gone"));
        assert_eq!(entry.purpose, Some(Purpose::Delete));
        // The marker for batch submission reaches the record.
        assert_eq!(entry.batch.unwrap().label, "Delete 2 pods");

        // A 404 for a missing kind or URL (details is empty) and a 404 for a different object (such
        // as the namespace) mean that nothing was deleted.
        for details in [json!({}), json!({ "name": "shop", "kind": "namespaces" })] {
            let (outcome, log) = deleted(404, details).await;
            assert!(
                matches!(outcome, ChangeOutcome::Rejected { code: 404, .. }),
                "{outcome:?}"
            );
            let [entry] = log.try_into().unwrap();
            assert_eq!((entry.status, entry.expected), (Some(404), None));
        }
    }

    #[tokio::test]
    async fn does_not_delete_a_recreated_object_and_reports_that_it_was_recreated() {
        let (outcome, log) = deleted(409, json!({ "name": "web" })).await;
        assert!(
            matches!(
                outcome,
                ChangeOutcome::Rejected {
                    code: 409,
                    replaced: true,
                    conflict: false,
                    ..
                }
            ),
            "{outcome:?}"
        );
        assert_eq!(log.len(), 2);
    }

    #[test]
    fn reads_warning_headers_across_lines_and_on_one_line_with_dates_and_escapes() {
        let mut headers = HeaderMap::new();
        assert!(warnings(&headers).is_empty());
        for value in [
            r#"299 - "spec.a is deprecated""#,
            r#"299 - "say \"hi\", \\ then go" "Wed, 21 Oct 2026 07:28:00 GMT", 299 - "second""#,
            "299 - unquoted",
            r#"299 - "not closed"#,
        ] {
            headers.append(WARNING, value.parse().unwrap());
        }
        assert_eq!(
            warnings(&headers),
            ["spec.a is deprecated", r#"say "hi", \ then go"#, "second"]
        );
    }

    #[test]
    fn shape_of_the_result_sent_to_the_ui() {
        let shape = |outcome: ChangeOutcome| serde_json::to_value(outcome).unwrap();
        assert_eq!(
            shape(ChangeOutcome::Done {
                object: json!({ "kind": "Pod" }),
                warnings: vec!["old".into()]
            }),
            json!({ "kind": "done", "object": { "kind": "Pod" }, "warnings": ["old"] })
        );
        assert_eq!(
            shape(ChangeOutcome::Rejected {
                code: 422,
                error: "invalid".into(),
                conflict: false,
                replaced: false,
                changed: true,
                causes: vec![Cause {
                    reason: "FieldValueRequired".into(),
                    field: "spec".into(),
                    message: "required".into()
                }],
            }),
            json!({
                "kind": "rejected", "code": 422, "error": "invalid", "conflict": false,
                "replaced": false, "changed": true,
                "causes": [{
                    "reason": "FieldValueRequired", "field": "spec", "message": "required"
                }]
            })
        );
        assert_eq!(
            shape(unanswered("timed out")),
            json!({ "kind": "unanswered", "error": "timed out" })
        );
    }

    // Actually connects to the development cluster (the k3s of compose). Changes only inside its
    // own namespace and deletes it at the end.
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn development_cluster_tells_uid_and_checked_value_differences_apart_and_scales_to_and_from_0()
     {
        use futures::FutureExt;

        let (client, _) = crate::cluster::connect(
            &crate::cluster::KubeconfigSource::Default,
            crate::cluster::DEV_CONTEXT,
            &Arc::default(),
        )
        .await
        .unwrap();
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        let namespace = format!("idea-a-change-{}", std::process::id());
        let create = async |manifest: Value| {
            let created = crate::cluster::apply(
                &client,
                &manifest,
                crate::cluster::ApplyMode::Create,
                false,
                None,
                |_| Ok(()),
            )
            .await;
            match created {
                Ok(ChangeOutcome::Done { object, .. }) => object,
                other => panic!("{other:?}"),
            }
        };
        let space = create(json!({
            "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace }
        }))
        .await;

        let checked = std::panic::AssertUnwindSafe(async {
            // Create it with 0 replicas so that no Pod is created.
            let created = create(json!({
                "apiVersion": "apps/v1", "kind": "Deployment",
                "metadata": { "name": "web", "namespace": namespace },
                "spec": {
                    "replicas": 0, "paused": true,
                    "selector": { "matchLabels": { "app": "web" } },
                    "template": {
                        "metadata": { "labels": { "app": "web" } },
                        "spec": { "containers": [{ "name": "app", "image": "busybox" }] }
                    }
                }
            }))
            .await;
            let uid = created["metadata"]["uid"].as_str().unwrap();
            let web = |uid: &str| target(json!({ "namespace": namespace, "uid": uid }));
            // The form the UI sends (scaleChange in src/domain/change.ts).
            let scale = |from: u32, to: u32, dry_run: bool| {
                let expect = match from {
                    0 => json!({ "pointer": "/spec", "value": {} }),
                    from => json!({ "pointer": "/spec/replicas", "value": from }),
                };
                change(json!({
                    "subresource": "scale",
                    "patch": { "type": "json", "body": [
                        { "op": "add", "path": "/spec/replicas", "value": to }
                    ] },
                    "expect": [expect], "dryRun": dry_run, "purpose": "patch"
                }))
            };
            let send = async |uid: &str, change: Change| {
                change_with(&connections, "1", &web(uid), &change)
                    .await
                    .unwrap()
            };
            let replicas = async || {
                let path = web(uid).path(None).unwrap();
                let request = http::Request::get(path).body(Vec::new()).unwrap();
                let now: Value = client.request(request).await.unwrap();
                now["spec"]["replicas"].as_u64().unwrap()
            };
            let rejection = |outcome: ChangeOutcome| match outcome {
                ChangeOutcome::Rejected {
                    code,
                    replaced,
                    changed,
                    ..
                } => (code, replaced, changed),
                other => panic!("should have been rejected: {other:?}"),
            };
            let other = "00000000-0000-0000-0000-000000000000";

            // Validation alone changes nothing.
            let dry = send(uid, scale(0, 1, true)).await;
            assert!(matches!(dry, ChangeOutcome::Done { .. }), "{dry:?}");
            assert_eq!(replicas().await, 0);

            // From 0 to 1 replica, and from 1 to 0.
            let up = send(uid, scale(0, 1, false)).await;
            assert!(matches!(up, ChangeOutcome::Done { .. }), "{up:?}");
            assert_eq!(replicas().await, 1);
            // At 1 replica, a change that assumes 0 and a change that assumes 2 are rejected.
            for from in [0, 2] {
                let stale = send(uid, scale(from, 5, false)).await;
                assert_eq!(rejection(stale), (422, false, true));
            }
            let replaced = send(other, scale(1, 5, false)).await;
            assert_eq!(rejection(replaced), (422, true, false));
            assert_eq!(replicas().await, 1);
            let down = send(uid, scale(1, 0, false)).await;
            assert!(matches!(down, ChangeOutcome::Done { .. }), "{down:?}");
            assert_eq!(replicas().await, 0);
            let stale = send(uid, scale(1, 5, false)).await;
            assert_eq!(rejection(stale), (422, false, true));

            // A validation failure is separate from a check failure and carries a reason per field.
            let invalid = change(json!({
                "patch": { "type": "json", "body": [
                    { "op": "replace", "path": "/spec/replicas", "value": -1 }
                ] },
                "purpose": "patch"
            }));
            match send(uid, invalid).await {
                ChangeOutcome::Rejected {
                    code: 422,
                    replaced: false,
                    changed: false,
                    causes,
                    ..
                } => assert_eq!(causes[0].field, "spec.replicas"),
                other => panic!("{other:?}"),
            }

            // A uid mismatch with merge. It passes if it matches, and a warning about a deprecated
            // field arrives.
            let merge = || {
                change(json!({
                    "patch": { "type": "merge", "body": { "spec": { "template": {
                        "metadata": { "annotations": {
                            "container.apparmor.security.beta.kubernetes.io/app": "runtime/default"
                        } }
                    } } } },
                    "purpose": "patch"
                }))
            };
            assert_eq!(rejection(send(other, merge()).await), (422, true, false));
            match send(uid, merge()).await {
                ChangeOutcome::Done { warnings, .. } => {
                    assert!(
                        warnings
                            .iter()
                            .any(|warning| warning.contains("deprecated")),
                        "{warnings:?}"
                    );
                }
                other => panic!("{other:?}"),
            }

            // Delete. A uid mismatch does not delete, a 404 for a missing kind is not treated as
            // deleted, and the second time is treated as deleted.
            let plain = deletion(json!({ "propagation": "background", "purpose": "delete" }));
            let delete = async |target: &ChangeTarget| {
                delete_with(&connections, "1", target, &plain)
                    .await
                    .unwrap()
            };
            assert_eq!(rejection(delete(&web(other)).await), (409, true, false));
            for wrong in [
                json!({ "version": "v9" }),
                json!({ "plural": "deploymentz" }),
                json!({ "namespace": null }),
            ] {
                let mut extra = json!({ "namespace": namespace, "uid": uid });
                let wrong = wrong.as_object().unwrap().clone();
                extra.as_object_mut().unwrap().extend(wrong);
                let code = match delete(&target(extra)).await {
                    ChangeOutcome::Rejected { code, .. } => code,
                    other => panic!("must not be treated as deleted: {other:?}"),
                };
                assert!([404, 405].contains(&code), "{code}");
            }
            assert_eq!(replicas().await, 0);
            for _ in 0..2 {
                let gone = delete(&web(uid)).await;
                assert!(matches!(gone, ChangeOutcome::Done { .. }), "{gone:?}");
            }
        })
        .catch_unwind()
        .await;

        let space = target(json!({
            "group": "", "plural": "namespaces", "namespace": null, "name": namespace,
            "uid": space["metadata"]["uid"]
        }));
        let removed = delete_with(
            &connections,
            "1",
            &space,
            &deletion(json!({ "purpose": "delete" })),
        )
        .await;
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
        assert!(
            matches!(removed, Ok(ChangeOutcome::Done { .. })),
            "{removed:?}"
        );
    }

    // Actually connects to the development cluster (the k3s of compose). Changes only inside its
    // own namespace and deletes it at the end.
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn development_cluster_statefulset_replicas_restart_annotation_pause_and_resume_can_change()
     {
        use futures::FutureExt;

        let (client, _) = crate::cluster::connect(
            &crate::cluster::KubeconfigSource::Default,
            crate::cluster::DEV_CONTEXT,
            &Arc::default(),
        )
        .await
        .unwrap();
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        let namespace = format!("idea-a-workload-{}", std::process::id());
        let create = async |manifest: Value| {
            let mode = crate::cluster::ApplyMode::Create;
            match crate::cluster::apply(&client, &manifest, mode, false, None, |_| Ok(())).await {
                Ok(ChangeOutcome::Done { object, .. }) => object,
                other => panic!("{other:?}"),
            }
        };
        let space = create(json!({
            "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace }
        }))
        .await;

        let checked = std::panic::AssertUnwindSafe(async {
            let within = &namespace;
            let workload = async |kind: &str, plural: &'static str| {
                // Create it with a spec that fits on no Node, so that no Pod is created.
                let mut manifest = json!({
                    "apiVersion": "apps/v1", "kind": kind,
                    "metadata": { "name": "web", "namespace": within },
                    "spec": {
                        "selector": { "matchLabels": { "app": "web" } },
                        "template": {
                            "metadata": { "labels": { "app": "web" } },
                            "spec": {
                                "nodeSelector": { "idea-a": "nowhere" },
                                "containers": [{ "name": "app", "image": "busybox" }]
                            }
                        }
                    }
                });
                if kind == "StatefulSet" {
                    manifest["spec"]["serviceName"] = json!("web");
                }
                if kind != "DaemonSet" {
                    manifest["spec"]["replicas"] = json!(1);
                }
                let uid = create(manifest).await["metadata"]["uid"]
                    .as_str()
                    .unwrap()
                    .to_owned();
                move |other: Option<&str>| {
                    target(json!({
                        "namespace": within, "plural": plural,
                        "uid": other.unwrap_or(&uid)
                    }))
                }
            };
            let send = async |target: &ChangeTarget, change: Change| {
                change_with(&connections, "1", target, &change)
                    .await
                    .unwrap()
            };
            let done = |outcome: ChangeOutcome| match outcome {
                ChangeOutcome::Done { object, .. } => object,
                other => panic!("{other:?}"),
            };
            let rejection = |outcome: ChangeOutcome| match outcome {
                ChangeOutcome::Rejected {
                    replaced, changed, ..
                } => (replaced, changed),
                other => panic!("should have been rejected: {other:?}"),
            };
            let other = Some("00000000-0000-0000-0000-000000000000");
            // The form the UI sends (scaleChange in src/domain/change.ts).
            let scale = |from: u32, to: u32| {
                let expect = match from {
                    0 => json!({ "pointer": "/spec", "value": {} }),
                    from => json!({ "pointer": "/spec/replicas", "value": from }),
                };
                change(json!({
                    "subresource": "scale",
                    "patch": { "type": "json", "body": [
                        { "op": "add", "path": "/spec/replicas", "value": to }
                    ] },
                    "expect": [expect], "purpose": "patch"
                }))
            };
            // The form the UI sends (restartChange and pauseChange in
            // src/domain/workload-change.ts).
            let restart = || {
                change(json!({
                    "patch": { "type": "merge", "body": { "spec": { "template": { "metadata": {
                        "annotations": {
                            "kubectl.kubernetes.io/restartedAt": "2026-12-23T00:00:00.000Z"
                        }
                    } } } } },
                    "purpose": "patch"
                }))
            };
            let pause = |paused: bool| {
                let expect = match paused {
                    true => json!([]),
                    false => json!([{ "pointer": "/spec/paused", "value": true }]),
                };
                change(json!({
                    "patch": { "type": "json", "body": [
                        { "op": "add", "path": "/spec/paused", "value": paused }
                    ] },
                    "expect": expect, "purpose": "patch"
                }))
            };

            let stateful = workload("StatefulSet", "statefulsets").await;
            let web = stateful(None);
            // At 0 replicas, spec.replicas is omitted from the response.
            let down = done(send(&web, scale(1, 0)).await);
            assert_eq!(down["spec"], json!({}));
            assert_eq!(rejection(send(&web, scale(1, 3)).await), (false, true));
            let up = done(send(&web, scale(0, 1)).await);
            assert_eq!(up["spec"]["replicas"], 1);
            assert_eq!(rejection(send(&web, scale(0, 3)).await), (false, true));
            assert_eq!(
                rejection(send(&stateful(other), scale(1, 3)).await),
                (true, false)
            );

            let deployment = workload("Deployment", "deployments").await;
            let daemon = workload("DaemonSet", "daemonsets").await;
            for of in [&stateful, &deployment, &daemon] {
                assert_eq!(
                    rejection(send(&of(other), restart()).await),
                    (true, false)
                );
                let object = done(send(&of(None), restart()).await);
                assert_eq!(
                    object["spec"]["template"]["metadata"]["annotations"]["kubectl.kubernetes.io/restartedAt"],
                    "2026-12-23T00:00:00.000Z"
                );
                // Other fields are not touched.
                assert_eq!(
                    object["spec"]["template"]["metadata"]["labels"],
                    json!({ "app": "web" })
                );
            }

            // Pausing succeeds even if the field is absent or it is already paused. Resuming is
            // rejected if it is not paused.
            let web = deployment(None);
            assert_eq!(rejection(send(&web, pause(false)).await), (false, true));
            for _ in 0..2 {
                assert_eq!(done(send(&web, pause(true)).await)["spec"]["paused"], true);
            }
            assert_eq!(
                rejection(send(&deployment(other), pause(false)).await),
                (true, false)
            );
            let resumed = done(send(&web, pause(false)).await);
            assert_eq!(resumed["spec"].get("paused"), None);
        })
        .catch_unwind()
        .await;

        let space = target(json!({
            "group": "", "plural": "namespaces", "namespace": null, "name": namespace,
            "uid": space["metadata"]["uid"]
        }));
        let removed = delete_with(
            &connections,
            "1",
            &space,
            &deletion(json!({ "purpose": "delete" })),
        )
        .await;
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
        assert!(
            matches!(removed, Ok(ChangeOutcome::Done { .. })),
            "{removed:?}"
        );
    }

    // Actually connects to the development cluster (the k3s of compose). Changes only inside its
    // own namespace and deletes it at the end.
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn development_cluster_dry_run_replace_saves_nothing_and_returns_conflict_warning_and_reasons()
     {
        use futures::FutureExt;

        let (client, _) = crate::cluster::connect(
            &crate::cluster::KubeconfigSource::Default,
            crate::cluster::DEV_CONTEXT,
            &Arc::default(),
        )
        .await
        .unwrap();
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        let namespace = format!("idea-a-dry-{}", std::process::id());
        let apply = async |manifest: &Value, mode, dry_run| {
            crate::cluster::apply(&client, manifest, mode, dry_run, None, |_| Ok(()))
                .await
                .unwrap()
        };
        let done = |outcome| match outcome {
            ChangeOutcome::Done { object, warnings } => (object, warnings),
            other => panic!("{other:?}"),
        };
        let update = crate::cluster::ApplyMode::Update;
        let create = crate::cluster::ApplyMode::Create;
        let (space, _) = done(
            apply(
                &json!({
                    "apiVersion": "v1", "kind": "Namespace",
                    "metadata": { "name": namespace, "labels": {
                        "pod-security.kubernetes.io/warn": "restricted"
                    } }
                }),
                create,
                false,
            )
            .await,
        );

        let checked = std::panic::AssertUnwindSafe(async {
            // Create it with 0 replicas so that no Pod is created.
            let (web, _) = done(
                apply(
                    &json!({
                        "apiVersion": "apps/v1", "kind": "Deployment",
                        "metadata": { "name": "web", "namespace": namespace },
                        "spec": {
                            "replicas": 0,
                            "selector": { "matchLabels": { "app": "web" } },
                            "template": {
                                "metadata": { "labels": { "app": "web" } },
                                "spec": { "containers": [{ "name": "app", "image": "busybox" }] }
                            }
                        }
                    }),
                    create,
                    false,
                )
                .await,
            );
            // The controller may write status and advance the version, so re-read and send until
            // the version matches.
            let latest = async || {
                let uid = web["metadata"]["uid"].as_str().unwrap();
                let path = target(json!({ "namespace": namespace, "uid": uid }))
                    .path(None)
                    .unwrap();
                let request = http::Request::get(path).body(Vec::new()).unwrap();
                client.request::<Value>(request).await.unwrap()
            };
            let mut edited = latest().await;
            let (returned, warnings) = loop {
                edited["spec"]["template"]["spec"]["containers"][0]["image"] = json!("busybox:1");
                match apply(&edited, update, true).await {
                    ChangeOutcome::Rejected { conflict: true, .. } => edited = latest().await,
                    outcome => break done(outcome),
                }
            };
            // It is accepted but not saved, and the returned version is still the one sent. A Pod
            // Security warning is attached.
            assert_eq!(
                returned["metadata"]["resourceVersion"],
                edited["metadata"]["resourceVersion"]
            );
            let image = &latest().await["spec"]["template"]["spec"]["containers"][0]["image"];
            assert_eq!(image, "busybox");
            assert!(
                warnings.iter().any(|text| text.contains("PodSecurity")),
                "{warnings:?}"
            );

            // An old version causes a conflict even for validation only.
            let mut stale = edited.clone();
            stale["metadata"]["resourceVersion"] = json!("1");
            match apply(&stale, update, true).await {
                ChangeOutcome::Rejected {
                    code: 409,
                    conflict: true,
                    ..
                } => {}
                other => panic!("{other:?}"),
            }

            // An invalid field value is a 422 with a location. An unknown field is a 400 with no
            // location.
            for (pointer, value, expected, field) in [
                (
                    "/spec/template/spec/containers/0/image",
                    json!(""),
                    422,
                    Some("spec.template.spec.containers[0].image"),
                ),
                ("/spec/replicass", json!(1), 400, None),
            ] {
                // If the version check acts first the result is 409, so here too re-read and send
                // until the version matches.
                loop {
                    let mut wrong = latest().await;
                    match pointer {
                        "/spec/replicass" => wrong["spec"]["replicass"] = value.clone(),
                        _ => *wrong.pointer_mut(pointer).unwrap() = value.clone(),
                    }
                    match apply(&wrong, update, true).await {
                        ChangeOutcome::Rejected { conflict: true, .. } => {}
                        ChangeOutcome::Rejected { code, causes, .. } => {
                            assert_eq!(code, expected);
                            assert_eq!(causes.first().map(|cause| cause.field.as_str()), field);
                            break;
                        }
                        other => panic!("{other:?}"),
                    }
                }
            }
        })
        .catch_unwind()
        .await;

        let space = target(json!({
            "group": "", "plural": "namespaces", "namespace": null, "name": namespace,
            "uid": space["metadata"]["uid"]
        }));
        let removed = delete_with(
            &connections,
            "1",
            &space,
            &deletion(json!({ "purpose": "delete" })),
        )
        .await;
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
        assert!(
            matches!(removed, Ok(ChangeOutcome::Done { .. })),
            "{removed:?}"
        );
    }
}
