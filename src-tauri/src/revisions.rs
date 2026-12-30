//! Reverts a workload's Pod template to that of a previous version remaining in the cluster
//! (ReplicaSet or ControllerRevision).
//! The value sent is always read here from the original version. The value the UI holds is used
//! only for matching, so the body masked by the UI is never written.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tauri::State;

use crate::Connections;
use crate::change::{Change, ChangeOutcome, ChangeTarget, change_with};
use crate::cluster::ResourceRef;
use crate::read::fetch;

const CHANGE_CAUSE: &str = "kubernetes.io/change-cause";
const CHANGE_CAUSE_POINTER: &str = "/metadata/annotations/kubernetes.io~1change-cause";

/// The version to revert to. uid is that of the version shown in the UI.
#[derive(Deserialize)]
pub struct RevisionRef {
    name: String,
    uid: String,
}

/// The template as the UI showed it in the confirmation. Both values are unprocessed and used only
/// for matching.
#[derive(Deserialize)]
pub struct Seen {
    /// The current template of the workload.
    current: Value,
    /// The template of the version to revert to.
    revision: Value,
}

#[derive(Deserialize)]
pub struct Rollback {
    revision: RevisionRef,
    seen: Seen,
    /// Resumes a paused Deployment in the same request.
    /// Sending them separately could complete only the resume and roll out the broken version.
    #[serde(default)]
    resume: bool,
}

/// Reverts to the template of the selected version. If the connection cannot write to the
/// destination, neither reads nor sends.
#[tauri::command]
pub(crate) async fn roll_back(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ChangeTarget,
    rollback: Rollback,
) -> Result<ChangeOutcome, String> {
    roll_back_with(&connections, &connection_id, &target, &rollback).await
}

async fn roll_back_with(
    connections: &Connections,
    connection_id: &str,
    target: &ChangeTarget,
    rollback: &Rollback,
) -> Result<ChangeOutcome, String> {
    target.check_uid()?;
    let client = connections.writable_client(connection_id, &target.destination())?;
    let resource = target.resource();
    let deployment = resource.plural == "deployments";
    let (revisions, template_path) = match resource.plural.as_str() {
        _ if (resource.group.as_str(), resource.version.as_str()) != ("apps", "v1") => {
            return Err(NOT_SUPPORTED.to_owned());
        }
        "deployments" => ("replicasets", "/spec/template"),
        "statefulsets" | "daemonsets" => ("controllerrevisions", "/data/spec/template"),
        _ => return Err(NOT_SUPPORTED.to_owned()),
    };
    if rollback.resume && !deployment {
        return Err("only a Deployment can be resumed; nothing was sent".to_owned());
    }

    let workload = match fetch(&client, resource).await? {
        Ok(workload) => workload,
        Err((_, error)) => return Err(unread(&error)),
    };
    if text(&workload, "/metadata/uid") != Some(target.uid()) {
        let error = "the workload was deleted and created again".to_owned();
        return Ok(refused(409, error, true));
    }
    // The value "not paused" may also be an absent field and cannot be matched with a PATCH test,
    // so reject on the value read.
    // Reverting only the template while still paused is accepted but the Pods are not replaced
    // (kubectl refuses too).
    if deployment && !rollback.resume && workload.pointer("/spec/paused") == Some(&json!(true)) {
        let mut paused = refused(409, PAUSED.to_owned(), false);
        if let ChangeOutcome::Rejected { changed, .. } = &mut paused {
            *changed = true;
        }
        return Ok(paused);
    }

    let name = &rollback.revision.name;
    let source = ResourceRef {
        group: resource.group.clone(),
        version: resource.version.clone(),
        plural: revisions.to_owned(),
        namespace: resource.namespace.clone(),
        name: name.clone(),
    };
    let revision = match fetch(&client, &source).await? {
        Ok(revision) => revision,
        Err((Some(404), _)) => {
            return Err(format!(
                "the revision {name} no longer exists; nothing was sent"
            ));
        }
        Err((_, error)) => return Err(unread(&error)),
    };
    let owned = revision
        .pointer("/metadata/ownerReferences")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|owner| owner["controller"] == json!(true) && owner["uid"] == json!(target.uid()));
    let same = owned && text(&revision, "/metadata/uid") == Some(rollback.revision.uid.as_str());
    let Some(template) = revision
        .pointer(template_path)
        .filter(|template| same && **template == rollback.seen.revision)
    else {
        return Err(format!(
            "the revision {name} is not the one shown in this preview; nothing was sent"
        ));
    };

    let mut operations = vec![json!({
        "op": "replace", "path": "/spec/template",
        "value": restored(template.clone(), deployment)
    })];
    if deployment {
        operations.extend(change_cause(&workload, &revision));
    }
    let mut expect = vec![("/spec/template", rollback.seen.current.clone())];
    if rollback.resume {
        expect.push(("/spec/paused", json!(true)));
        operations.push(json!({ "op": "add", "path": "/spec/paused", "value": false }));
    }
    let change = Change::json(operations, expect);
    change_with(connections, connection_id, target, &change).await
}

const NOT_SUPPORTED: &str =
    "only a Deployment, StatefulSet or DaemonSet can be rolled back; nothing was sent";

const PAUSED: &str = "this deployment was paused after this preview; nothing was rolled back";

fn unread(error: &str) -> String {
    format!("nothing was sent, because the current state could not be read: {error}")
}

fn refused(code: u16, error: String, replaced: bool) -> ChangeOutcome {
    ChangeOutcome::Rejected {
        code,
        error,
        conflict: false,
        replaced,
        changed: false,
        causes: Vec::new(),
    }
}

fn text<'a>(object: &'a Value, pointer: &str) -> Option<&'a str> {
    object.pointer(pointer).and_then(Value::as_str)
}

/// Removes from the version's template only the fields the controller added for the version.
/// Nothing else is changed.
fn restored(mut template: Value, deployment: bool) -> Value {
    if deployment {
        if let Some(labels) = template
            .pointer_mut("/metadata/labels")
            .and_then(Value::as_object_mut)
        {
            labels.remove("pod-template-hash");
        }
    } else if let Some(template) = template.as_object_mut() {
        template.remove("$patch");
    }
    template
}

/// The operation that makes the change cause match that of the version being reverted to. Without
/// it, the controller copies the current cause to the old ReplicaSet and the history descriptions
/// disagree. A remove of a missing key and an add to an object without annotations make the whole
/// PATCH be rejected, so choose based on what exists now.
fn change_cause(workload: &Value, revision: &Value) -> Option<Value> {
    let annotations = |object: &Value| -> Option<Map<String, Value>> {
        object
            .pointer("/metadata/annotations")
            .and_then(Value::as_object)
            .cloned()
    };
    let current = annotations(workload);
    let before = annotations(revision).and_then(|mut all| all.remove(CHANGE_CAUSE));
    match (current, before) {
        (None, Some(cause)) => Some(json!({
            "op": "add", "path": "/metadata/annotations", "value": { CHANGE_CAUSE: cause }
        })),
        (Some(_), Some(cause)) => Some(json!({
            "op": "add", "path": CHANGE_CAUSE_POINTER, "value": cause
        })),
        (Some(current), None) if current.contains_key(CHANGE_CAUSE) => Some(json!({
            "op": "remove", "path": CHANGE_CAUSE_POINTER
        })),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use kube::Client;
    use kube::client::Body;
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::operations::{BoxError, OperationLog, Recorder};

    const SECRET: &str = "c2VjcmV0LW1hcmsK";

    /// Returns the held objects for GET (a held Status with its own code), and keeps the received
    /// body of a PATCH and returns the refusal answer.
    #[derive(Clone)]
    struct Server {
        objects: Arc<Vec<(String, Value)>>,
        patched: u16,
        received: Arc<Mutex<Vec<(String, Value)>>>,
    }

    impl Service<http::Request<Body>> for Server {
        type Response = http::Response<Body>;
        type Error = BoxError;
        type Future = futures::future::BoxFuture<'static, Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<Body>) -> Self::Future {
            let server = self.clone();
            Box::pin(async move {
                let path = request.uri().path().to_owned();
                let get = request.method() == http::Method::GET;
                let line = format!("{} {path}", request.method());
                let body = request.into_body().collect_bytes().await?;
                let body = serde_json::from_slice(&body).unwrap_or_default();
                server.received.lock().unwrap().push((line, body));
                let failure =
                    |code: u16| json!({ "kind": "Status", "code": code, "message": "no" });
                let found = server.objects.iter().find(|(at, _)| *at == path);
                let (code, answer) = match found {
                    None => (404, failure(404)),
                    Some((_, object)) if get => (
                        object["code"].as_u64().map_or(200, |code| code as u16),
                        object.clone(),
                    ),
                    Some(_) if server.patched == 200 => (200, json!({ "kind": "Done" })),
                    Some(_) => (server.patched, failure(server.patched)),
                };
                Ok(http::Response::builder()
                    .status(code)
                    .body(Body::from(answer.to_string().into_bytes()))
                    .unwrap())
            })
        }
    }

    fn template(image: &str, extra: Value) -> Value {
        let mut template = json!({
            "metadata": { "creationTimestamp": null, "labels": { "app": "web" } },
            "spec": { "containers": [{
                "name": "app", "image": image,
                "env": [{ "name": "DB_PASSWORD", "value": SECRET }]
            }] }
        });
        let (Some(template_fields), Some(extra)) = (template.as_object_mut(), extra.as_object())
        else {
            unreachable!()
        };
        template_fields.extend(extra.clone());
        template
    }

    /// The template of a ReplicaSet. Besides the labels the controller adds, it has user labels.
    fn hashed(image: &str) -> Value {
        let labels = json!({ "app": "web", "tier": "front", "pod-template-hash": "abc" });
        template(image, json!({ "metadata": { "labels": labels } }))
    }

    /// The kind (plural) that holds versions, and its body.
    fn revision(plural: &str, name: &str, template: &Value, cause: Option<&str>) -> Value {
        let mut revision = json!({ "metadata": {
            "name": name, "uid": "rev-1",
            "ownerReferences": [{ "uid": "uid-1", "controller": true }]
        } });
        if let Some(cause) = cause {
            revision["metadata"]["annotations"] = json!({ CHANGE_CAUSE: cause });
        }
        match plural {
            "deployments" => revision["spec"]["template"] = template.clone(),
            _ => revision["data"]["spec"]["template"] = template.clone(),
        }
        revision
    }

    fn target(plural: &str) -> ChangeTarget {
        serde_json::from_value(json!({
            "group": "apps", "version": "v1", "plural": plural,
            "namespace": "shop", "name": "web", "uid": "uid-1"
        }))
        .unwrap()
    }

    fn rollback(current: &Value, revision: &Value, resume: bool) -> Rollback {
        serde_json::from_value(json!({
            "revision": { "name": "web-1", "uid": "rev-1" },
            "seen": { "current": current, "revision": revision },
            "resume": resume
        }))
        .unwrap()
    }

    fn server(plural: &str, workload: Value, revision: Value, patched: u16) -> Server {
        let base = "/apis/apps/v1/namespaces/shop";
        let kept = match plural {
            "deployments" => "replicasets",
            _ => "controllerrevisions",
        };
        Server {
            objects: Arc::new(vec![
                (format!("{base}/{plural}/web"), workload),
                (format!("{base}/{kept}/web-1"), revision),
            ]),
            patched,
            received: Arc::default(),
        }
    }

    impl Server {
        fn connections(&self, read_only: bool) -> Connections {
            let connections = Connections::default();
            connections.insert("1", Client::new(self.clone(), "default"), read_only);
            connections
        }

        /// The body of the sent PATCH.
        fn patches(&self) -> Vec<Value> {
            let received = self.received.lock().unwrap();
            let patches = received
                .iter()
                .filter(|(line, _)| line.starts_with("PATCH"));
            patches.map(|(_, body)| body.clone()).collect()
        }
    }

    fn workload(template: &Value, annotations: Option<Value>) -> Value {
        let mut workload = json!({
            "metadata": { "name": "web", "uid": "uid-1" }, "spec": { "template": template }
        });
        if let Some(annotations) = annotations {
            workload["metadata"]["annotations"] = annotations;
        }
        workload
    }

    #[tokio::test]
    async fn sends_secret_looking_values_from_the_original_version_and_removes_only_controller_fields()
     {
        let now = template("web:2", json!({}));
        for (plural, before, expected) in [
            (
                "deployments",
                hashed("web:1"),
                template(
                    "web:1",
                    json!({ "metadata": { "labels": { "app": "web", "tier": "front" } } }),
                ),
            ),
            (
                "statefulsets",
                template("web:1", json!({ "$patch": "replace" })),
                template("web:1", json!({})),
            ),
            (
                "daemonsets",
                template("web:1", json!({ "$patch": "replace" })),
                template("web:1", json!({})),
            ),
        ] {
            // For StatefulSet and DaemonSet, the change cause is not touched.
            let server = server(
                plural,
                workload(&now, Some(json!({ "note": "a" }))),
                revision(plural, "web-1", &before, None),
                200,
            );
            let outcome = roll_back_with(
                &server.connections(false),
                "1",
                &target(plural),
                &rollback(&now, &before, false),
            )
            .await;
            assert!(
                matches!(outcome, Ok(ChangeOutcome::Done { .. })),
                "{outcome:?}"
            );
            let [body] = server.patches().try_into().unwrap();
            assert_eq!(
                body,
                json!([
                    { "op": "test", "path": "/metadata/uid", "value": "uid-1" },
                    { "op": "test", "path": "/spec/template", "value": now },
                    { "op": "replace", "path": "/spec/template", "value": expected }
                ])
            );
            assert!(body.to_string().contains(SECRET));
            assert!(!body.to_string().contains("<hidden>"));
        }
    }

    #[tokio::test]
    async fn a_failed_read_of_the_workload_is_reported_as_not_sent() {
        let (now, before) = (template("web:2", json!({})), hashed("web:1"));
        for code in [404, 408, 503] {
            let server = server(
                "deployments",
                json!({ "kind": "Status", "code": code, "message": "no" }),
                revision("deployments", "web-1", &before, None),
                200,
            );
            let outcome = roll_back_with(
                &server.connections(false),
                "1",
                &target("deployments"),
                &rollback(&now, &before, false),
            )
            .await;
            assert_eq!(
                outcome.unwrap_err(),
                "nothing was sent, because the current state could not be read: no"
            );
            assert_eq!(server.patches(), Vec::<Value>::new());
        }
    }

    #[tokio::test]
    async fn bodies_masked_by_the_ui_are_not_written_even_when_passed() {
        let hide = |template: &Value| -> Value {
            serde_json::from_str(&template.to_string().replace(SECRET, "<hidden>")).unwrap()
        };
        let (now, before) = (template("web:2", json!({})), hashed("web:1"));
        let kept = revision("deployments", "web-1", &before, None);

        // If the body being reverted to is masked, it is not sent.
        let refusing = server("deployments", workload(&now, None), kept.clone(), 200);
        let outcome = roll_back_with(
            &refusing.connections(false),
            "1",
            &target("deployments"),
            &rollback(&now, &hide(&before), false),
        )
        .await;
        assert!(outcome.unwrap_err().ends_with("nothing was sent"));
        assert_eq!(refusing.patches(), Vec::<Value>::new());

        // If the current body is masked, the matching value does not agree and the API server
        // rejects it. The value sent stays the original.
        let checking = server("deployments", workload(&now, None), kept, 422);
        let outcome = roll_back_with(
            &checking.connections(false),
            "1",
            &target("deployments"),
            &rollback(&hide(&now), &before, false),
        )
        .await
        .unwrap();
        assert!(
            matches!(
                outcome,
                ChangeOutcome::Rejected {
                    changed: true,
                    replaced: false,
                    ..
                }
            ),
            "{outcome:?}"
        );
        assert!(!checking.patches()[0][2].to_string().contains("<hidden>"));
    }

    #[test]
    fn change_cause_operation_is_chosen_from_the_current_annotations_and_the_target_value() {
        let with = |annotations: Option<Value>| {
            let mut object = json!({ "metadata": { "name": "web" } });
            if let Some(annotations) = annotations {
                object["metadata"]["annotations"] = annotations;
            }
            object
        };
        let cause = |text: &str| Some(json!({ CHANGE_CAUSE: text, "other": "b" }));
        let other = || Some(json!({ "other": "a" }));
        for (current, before, expected) in [
            (
                None,
                cause("first"),
                Some(json!({
                    "op": "add", "path": "/metadata/annotations", "value": { CHANGE_CAUSE: "first" }
                })),
            ),
            (
                other(),
                cause("first"),
                Some(json!({ "op": "add", "path": CHANGE_CAUSE_POINTER, "value": "first" })),
            ),
            (
                cause("second"),
                cause("first"),
                Some(json!({ "op": "add", "path": CHANGE_CAUSE_POINTER, "value": "first" })),
            ),
            (
                cause("second"),
                other(),
                Some(json!({ "op": "remove", "path": CHANGE_CAUSE_POINTER })),
            ),
            (other(), other(), None),
            (None, None, None),
        ] {
            assert_eq!(change_cause(&with(current), &with(before)), expected);
        }
    }

    #[tokio::test]
    async fn while_paused_verifies_the_paused_state_and_resumes_in_the_same_request() {
        let (now, before) = (template("web:2", json!({})), hashed("web:1"));
        let server = server(
            "deployments",
            workload(&now, None),
            revision("deployments", "web-1", &before, None),
            200,
        );
        let connections = server.connections(false);
        let resume = rollback(&now, &before, true);
        roll_back_with(&connections, "1", &target("deployments"), &resume)
            .await
            .unwrap();
        let [body] = server.patches().try_into().unwrap();
        assert_eq!(
            body[2],
            json!({ "op": "test", "path": "/spec/paused", "value": true })
        );
        assert_eq!(
            body[4],
            json!({ "op": "add", "path": "/spec/paused", "value": false })
        );
        // Only Deployments can be resumed.
        let refused = roll_back_with(&connections, "1", &target("daemonsets"), &resume).await;
        assert!(refused.is_err());
        assert_eq!(server.patches().len(), 1);
    }

    #[tokio::test]
    async fn does_not_send_if_paused_after_it_was_shown() {
        let (now, before) = (template("web:2", json!({})), hashed("web:1"));
        let mut paused = workload(&now, None);
        paused["spec"]["paused"] = json!(true);
        let kept = revision("deployments", "web-1", &before, None);
        let server = server("deployments", paused, kept, 200);
        let outcome = roll_back_with(
            &server.connections(false),
            "1",
            &target("deployments"),
            &rollback(&now, &before, false),
        )
        .await;
        assert!(
            matches!(
                &outcome,
                Ok(ChangeOutcome::Rejected { changed: true, replaced: false, error, .. })
                    if error.contains("was paused after this preview")
            ),
            "{outcome:?}"
        );
        assert_eq!(server.patches(), Vec::<Value>::new());
    }

    #[tokio::test]
    async fn neither_reads_nor_sends_for_an_unwritable_connection_or_an_unsupported_kind() {
        let now = template("web:2", json!({}));
        let server = server("deployments", workload(&now, None), json!({}), 200);
        let same = rollback(&now, &now, false);
        for (read_only, plural) in [(true, "deployments"), (false, "replicasets")] {
            let connections = server.connections(read_only);
            let outcome = roll_back_with(&connections, "1", &target(plural), &same).await;
            assert!(outcome.is_err(), "{outcome:?}");
        }
        assert!(server.received.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn does_not_send_when_replaced_by_another_object() {
        let (now, before) = (template("web:2", json!({})), hashed("web:1"));
        let kept = revision("deployments", "web-1", &before, None);
        let attempt = async |workload: Value, kept: Value| {
            let server = server("deployments", workload, kept, 200);
            let outcome = roll_back_with(
                &server.connections(false),
                "1",
                &target("deployments"),
                &rollback(&now, &before, false),
            )
            .await;
            assert_eq!(server.patches(), Vec::<Value>::new());
            outcome
        };
        // The workload had been recreated.
        let mut recreated = workload(&now, None);
        recreated["metadata"]["uid"] = json!("uid-2");
        assert!(matches!(
            attempt(recreated, kept.clone()).await,
            Ok(ChangeOutcome::Rejected { replaced: true, .. })
        ));
        // The version was a different object, belonged to another workload, or to an owner that is
        // not the controller.
        for (pointer, value) in [
            ("/metadata/uid", json!("rev-2")),
            ("/metadata/ownerReferences/0/uid", json!("uid-2")),
            ("/metadata/ownerReferences/0/controller", json!(false)),
        ] {
            let mut other = kept.clone();
            *other.pointer_mut(pointer).unwrap() = value;
            let error = attempt(workload(&now, None), other).await.unwrap_err();
            assert!(error.contains("not the one shown"), "{error}");
        }
    }

    #[tokio::test]
    async fn template_values_do_not_remain_in_the_operation_record() {
        let (now, before) = (template("web:2", json!({})), hashed("web:1"));
        let server = server(
            "deployments",
            workload(&now, None),
            revision("deployments", "web-1", &before, None),
            200,
        );
        let log = Arc::new(OperationLog::default());
        let cluster = "https://k3s:6443".parse().unwrap();
        let recorder = Recorder::new(log.clone(), "stelaro-dev", &cluster);
        let connections = Connections::default();
        let client = Client::new(recorder.layer(server.clone()), "default");
        connections.insert("1", client, false);
        let sent = rollback(&now, &before, false);
        roll_back_with(&connections, "1", &target("deployments"), &sent)
            .await
            .unwrap();
        assert_eq!(server.patches().len(), 1);
        let entries = serde_json::to_string(&log.entries()).unwrap();
        assert!(entries.contains("PATCH"), "{entries}");
        assert!(!entries.contains(SECRET), "{entries}");
    }

    // Actually connects to the development cluster (the compose k3s). Changes only within its own
    // namespace, and deletes it at the end.
    #[tokio::test]
    #[ignore = "requires the development cluster"]
    async fn on_the_dev_cluster_reverts_all_three_kinds_and_is_rejected_on_concurrent_change_or_recreate()
     {
        use crate::cluster::{ApplyMode, DEV_CONTEXT, KubeconfigSource, apply, connect};
        use futures::FutureExt;

        let (client, _) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &Arc::default())
            .await
            .unwrap();
        let connections = Connections::default();
        connections.insert("1", client.clone(), false);
        let namespace = format!("idea-b-revisions-{}", std::process::id());
        let create = async |manifest: Value| match apply(
            &client,
            &manifest,
            ApplyMode::Create,
            false,
            None,
            |_| Ok(()),
        )
        .await
        {
            Ok(ChangeOutcome::Done { object, .. }) => object,
            other => panic!("{other:?}"),
        };
        create(json!({
            "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace }
        }))
        .await;

        let checked = std::panic::AssertUnwindSafe(async {
            for (kind, plural, kept, path) in [
                ("Deployment", "deployments", "replicasets", "/spec/template"),
                (
                    "StatefulSet",
                    "statefulsets",
                    "controllerrevisions",
                    "/data/spec/template",
                ),
                (
                    "DaemonSet",
                    "daemonsets",
                    "controllerrevisions",
                    "/data/spec/template",
                ),
            ] {
                let name = format!("web-{}", kind.to_lowercase());
                // So that no Pod runs, create with a spec that cannot be scheduled on any Node.
                let mut manifest = json!({
                    "apiVersion": "apps/v1", "kind": kind,
                    "metadata": { "name": name, "namespace": namespace },
                    "spec": {
                        "selector": { "matchLabels": { "app": name } },
                        "template": {
                            "metadata": { "labels": { "app": name } },
                            "spec": {
                                "nodeSelector": { "idea-b": "nowhere" },
                                "containers": [{
                                    "name": "app", "image": "busybox:1",
                                    "env": [{ "name": "DB_PASSWORD", "value": SECRET }]
                                }]
                            }
                        }
                    }
                });
                if kind == "StatefulSet" {
                    manifest["spec"]["serviceName"] = json!("web");
                }
                let uid = create(manifest).await["metadata"]["uid"].clone();
                let of = |uid: &Value| -> ChangeTarget {
                    serde_json::from_value(json!({
                        "group": "apps", "version": "v1", "plural": plural,
                        "namespace": namespace, "name": name, "uid": uid
                    }))
                    .unwrap()
                };
                let web = of(&uid);
                let set = async |pointer: &str, value: Value| {
                    let operation = json!({ "op": "add", "path": pointer, "value": value });
                    let change = Change::json(vec![operation], Vec::new());
                    match change_with(&connections, "1", &web, &change).await {
                        Ok(ChangeOutcome::Done { object, .. }) => object,
                        other => panic!("{other:?}"),
                    }
                };
                let image = "/spec/template/spec/containers/0/image";
                let list = async || {
                    let path = format!("/apis/apps/v1/namespaces/{namespace}/{kept}");
                    let request = http::Request::get(path).body(Vec::new()).unwrap();
                    let listed: Value = client.request(request).await.unwrap();
                    let items = listed["items"].as_array().unwrap().clone();
                    let mine = |item: &Value| item["metadata"]["ownerReferences"][0]["uid"] == uid;
                    items.into_iter().filter(mine).collect::<Vec<_>>()
                };
                let revision_of = async |wanted: &str| {
                    let at = format!("{path}/spec/containers/0/image");
                    for _ in 0..100 {
                        let found = list()
                            .await
                            .into_iter()
                            .find(|item| item.pointer(&at).and_then(Value::as_str) == Some(wanted));
                        if let Some(found) = found {
                            return found;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                    panic!("no {wanted} versions of {kind} are created");
                };
                // Create three versions.
                let first = revision_of("busybox:1").await;
                set(image, json!("busybox:2")).await;
                revision_of("busybox:2").await;
                let third = set(image, json!("busybox:3")).await;
                revision_of("busybox:3").await;

                let sent = |current: &Value| Rollback {
                    revision: RevisionRef {
                        name: first["metadata"]["name"].as_str().unwrap().to_owned(),
                        uid: first["metadata"]["uid"].as_str().unwrap().to_owned(),
                    },
                    seen: Seen {
                        current: current.clone(),
                        revision: first.pointer(path).unwrap().clone(),
                    },
                    resume: false,
                };
                let shown = third["spec"]["template"].clone();
                // If the template was changed elsewhere after it was shown, the API server rejects.
                let changed = set(image, json!("busybox:4")).await;
                let stale = roll_back_with(&connections, "1", &web, &sent(&shown)).await;
                assert!(
                    matches!(
                        stale,
                        Ok(ChangeOutcome::Rejected {
                            code: 422,
                            changed: true,
                            replaced: false,
                            ..
                        })
                    ),
                    "{kind}: {stale:?}"
                );
                let shown = changed["spec"]["template"].clone();
                let other = of(&json!("00000000-0000-0000-0000-000000000000"));
                let replaced = roll_back_with(&connections, "1", &other, &sent(&shown)).await;
                assert!(
                    matches!(replaced, Ok(ChangeOutcome::Rejected { replaced: true, .. })),
                    "{kind}: {replaced:?}"
                );
                let now = fetch(&client, web.resource()).await.unwrap().unwrap();
                assert_eq!(now.pointer(image), Some(&json!("busybox:4")), "{kind}");

                let back = roll_back_with(&connections, "1", &web, &sent(&shown)).await;
                let Ok(ChangeOutcome::Done { object, .. }) = back else {
                    panic!("{kind}: {back:?}");
                };
                // It becomes identical to the first version, values included. Controller fields do
                // not get in.
                let mut expected = first.pointer(path).unwrap().clone();
                expected = restored(expected, kind == "Deployment");
                assert_eq!(object["spec"]["template"], expected, "{kind}");
                assert_eq!(
                    object["spec"]["template"]["spec"]["containers"][0]["env"][0]["value"],
                    SECRET
                );
                assert_eq!(
                    object["spec"]["template"]["metadata"]["labels"],
                    json!({ "app": name })
                );

                if kind == "Deployment" {
                    // "Resume and roll back" is rejected for a Deployment that is not paused; when
                    // paused, both are done in one go.
                    let shown = object["spec"]["template"].clone();
                    let mut resume = sent(&shown);
                    resume.resume = true;
                    let running = roll_back_with(&connections, "1", &web, &resume).await;
                    assert!(
                        matches!(running, Ok(ChangeOutcome::Rejected { changed: true, .. })),
                        "{running:?}"
                    );
                    set("/spec/paused", json!(true)).await;
                    let broken = set(image, json!("busybox:5")).await;
                    resume.seen.current = broken["spec"]["template"].clone();
                    let back = roll_back_with(&connections, "1", &web, &resume).await;
                    let Ok(ChangeOutcome::Done { object, .. }) = back else {
                        panic!("{back:?}");
                    };
                    assert_eq!(object["spec"].get("paused"), None);
                    assert_eq!(object.pointer(image), Some(&json!("busybox:1")));
                }
            }
        })
        .catch_unwind()
        .await;

        let request = http::Request::delete(format!("/api/v1/namespaces/{namespace}"))
            .body(Vec::new())
            .unwrap();
        let removed = client.request::<Value>(request).await;
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
        assert!(removed.is_ok(), "{removed:?}");
    }
}
