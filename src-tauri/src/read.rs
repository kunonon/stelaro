//! The path for reading selected fields. It returns only the fields the UI listed, so no types or
//! commands are added here when more fields are read.
//! Secret values are never returned, whatever is asked (only resource, used by the detail pane,
//! returns values).

use std::time::{SystemTime, UNIX_EPOCH};

use kube::Client;
use kube::api::GetParams;
use kube::core::Request;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::Connections;
use crate::cluster::{self, PageForm, ResourceRef, ResourceTable};
use crate::listing::ListRefusal;
use crate::map::pick;
use crate::operations::expecting;

/// Whether it was read or rejected. A rejection by the cluster, no response and a timeout are
/// returned as Refused, not as a rejection (Err), so that the UI can tell missing (404) from
/// unreadable, and whether it may be re-read (retryable).
#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ReadOutcome<T> {
    Read {
        /// The time the response was received (UNIX milliseconds).
        read_at: u64,
        #[serde(flatten)]
        value: T,
    },
    Refused {
        /// None when there was no response.
        code: Option<u16>,
        error: String,
        retryable: bool,
    },
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ReadTable {
    table: ResourceTable,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ReadOne {
    object: Value,
}

impl<T> ReadOutcome<T> {
    pub(crate) fn of<R>(
        result: Result<R, (Option<u16>, String)>,
        value: impl FnOnce(R) -> T,
    ) -> Self {
        match result {
            Ok(read) => Self::Read {
                read_at: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
                value: value(read),
            },
            Err((code, error)) => Self::Refused {
                // An expired continuation token (410) can be read from the beginning by re-reading.
                retryable: code == Some(410) || cluster::retryable(code),
                code,
                error,
            },
        }
    }
}

/// Reads the list of a kind, keeping only the fields in fields. It only reads, so it can be used in
/// read-only mode too.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn read_objects(
    connections: State<'_, Connections>,
    connection_id: String,
    group: String,
    version: String,
    plural: String,
    namespaced: bool,
    namespace: Option<String>,
    label_selector: Option<String>,
    field_selector: Option<String>,
    fields: Vec<String>,
) -> Result<ReadOutcome<ReadTable>, String> {
    let client = connections.client(&connection_id)?;
    // If the location values are invalid, retrying would not succeed, so reject without sending a
    // request.
    cluster::collection_path(&group, &version, &plural, namespace.as_deref())?;
    // Even for Pods, if only metadata is needed, do not ask for the whole resource on each row
    // (requests, limits and previous-run containers are not attached).
    let form = form_of(&fields);
    let read = cluster::list(
        &client,
        &group,
        &version,
        &plural,
        namespaced,
        field_selector.as_deref(),
        label_selector.as_deref(),
        namespace.as_deref(),
        form,
        &fields,
    )
    .await;
    Ok(ReadOutcome::of(read, |table| ReadTable { table }))
}

/// Reads one resource, keeping only the fields in fields. Omitting fields returns the whole
/// resource (Secret values are masked).
/// It only reads, so it can be used in read-only mode too.
#[tauri::command]
pub async fn read_object(
    connections: State<'_, Connections>,
    connection_id: String,
    target: ResourceRef,
    fields: Option<Vec<String>>,
) -> Result<ReadOutcome<ReadOne>, String> {
    let client = connections.client(&connection_id)?;
    object(&client, &target, fields.as_deref()).await
}

async fn object(
    client: &Client,
    target: &ResourceRef,
    fields: Option<&[String]>,
) -> Result<ReadOutcome<ReadOne>, String> {
    let read = fetch(client, target).await?;
    Ok(ReadOutcome::of(read, |object| ReadOne {
        object: shown(&target.group, &target.plural, object, fields),
    }))
}

/// Reads the whole body of one resource without masking (Secret values included). If the location
/// values are invalid, it rejects without sending a request.
/// Except where values may be returned to the UI (the body in the detail pane), always pass it
/// through shown before returning.
/// A missing reference target is normal, so a 404 is not a failure in the Operation Log.
pub(crate) async fn fetch(
    client: &Client,
    target: &ResourceRef,
) -> Result<Result<Value, (Option<u16>, String)>, String> {
    let path = cluster::collection_path(
        &target.group,
        &target.version,
        &target.plural,
        target.namespace.as_deref(),
    )?;
    let request = Request::new(path)
        .get(cluster::path_segment(&target.name)?, &GetParams::default())
        .map_err(|error| error.to_string())?;
    Ok(cluster::within_code(expecting(
        404,
        "not found",
        client.request::<Value>(request),
    ))
    .await)
}

/// Reads the one resource shown in the detail pane in the form the API server returns (Secret
/// values are returned too).
/// The failure code is 404 only when there is no object with that name. The API server also returns
/// 404 when the kind or API version is gone, and leaving it as is would make the UI declare that
/// "this resource no longer exists".
pub(crate) async fn resource(client: &Client, target: &ResourceRef) -> Result<Value, ListRefusal> {
    fetch(client, target).await?.map_err(|(code, error)| {
        // For any kind, the message for a missing object is "<kind> "<name>" not found".
        let missing = error.contains(&format!("\"{}\" not found", target.name));
        ListRefusal {
            code: code.filter(|code| *code != 404 || missing),
            error,
        }
    })
}

/// How much to have on each row in order to read fields. Anything within metadata is in the default
/// Table row.
/// kind and apiVersion in the default row are those of PartialObjectMetadata, so ask for the whole
/// object.
pub(crate) fn form_of(fields: &[String]) -> PageForm {
    let metadata_only = fields
        .iter()
        .all(|field| field.split('/').next() == Some("metadata"));
    if metadata_only {
        PageForm::Table
    } else {
        PageForm::TableWithObjects
    }
}

/// Turns it into a form that may be passed to the UI. Masks Secret values first, then keeps only
/// the fields in fields (the whole object if None).
/// Fields are joined with `/` (`status/containerStatuses`). If something along the way is an array,
/// the rest is applied to each element (`spec/containers/resources`).
/// A field whose key contains `/` is written with `~1`, as in JSON Pointer (`~` is `~0`). Missing
/// fields are omitted.
pub(crate) fn shown(
    group: &str,
    plural: &str,
    mut object: Value,
    fields: Option<&[String]>,
) -> Value {
    if group.is_empty() && plural == "secrets" {
        mask_secret(&mut object);
    }
    let Some(fields) = fields else {
        return object;
    };
    let paths: Vec<Vec<String>> = fields
        .iter()
        .map(|field| {
            field
                .split('/')
                .map(|key| key.replace("~1", "/").replace("~0", "~"))
                .collect()
        })
        .collect();
    let paths: Vec<Vec<&str>> = paths
        .iter()
        .map(|path| path.iter().map(String::as_str).collect())
        .collect();
    let paths: Vec<&[&str]> = paths.iter().map(Vec::as_slice).collect();
    pick(object, &paths).unwrap_or(Value::Null)
}

/// Sets Secret values to null and keeps only the key names. The body that kubectl apply copies into
/// an annotation is removed, key included.
/// (maskSecretValues in the UI keeps the annotation key because it is used as the basis for
/// editing).
fn mask_secret(secret: &mut Value) {
    for key in ["data", "stringData"] {
        match secret.get_mut(key) {
            Some(Value::Object(values)) => {
                values.values_mut().for_each(|value| *value = Value::Null)
            }
            Some(other) => *other = Value::Null,
            None => {}
        }
    }
    if let Some(annotations) = secret
        .pointer_mut("/metadata/annotations")
        .and_then(Value::as_object_mut)
    {
        annotations.remove("kubectl.kubernetes.io/last-applied-configuration");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::operations::{BoxError, OperationLog, Recorder};

    type Answer = fn(&str) -> Result<Value, u16>;

    /// An API server that decides the answer from the URL (including the query) and keeps the
    /// received URL.
    #[derive(Clone)]
    struct Server(Answer, Arc<Mutex<Vec<String>>>);

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let uri = request.uri().to_string();
            self.1.lock().unwrap().push(uri.clone());
            let (code, body) = match (self.0)(&uri) {
                Ok(body) => (200, body),
                // 0 means no response.
                Err(0) => return std::future::ready(Err("connection refused".into())),
                Err(code) => (
                    code,
                    json!({
                        "kind": "Status", "status": "Failure", "code": code,
                        // Only when the object does not exist does the API server write the name in
                        // quotes.
                        "message": match uri.ends_with("/missing") {
                            true => "configmaps \"missing\" not found",
                            false => "no",
                        }
                    }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn strings(fields: &[&str]) -> Vec<String> {
        fields.iter().map(|&field| field.to_owned()).collect()
    }

    /// Reads a list and returns the result and the received URL. If listed is true, reads the way
    /// the UI list (list_resources) does; if false, the way read_objects does.
    fn listing(
        answer: Answer,
        plural: &str,
        fields: &[&str],
        listed: bool,
    ) -> (ReadOutcome<ReadTable>, Vec<String>) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let fields = strings(fields);
        let form = if listed {
            cluster::listed_form("", plural, &fields)
        } else {
            form_of(&fields)
        };
        let read = tauri::async_runtime::block_on(async {
            let client = Client::new(Server(answer, requests.clone()), "default");
            cluster::list(
                &client, "", "v1", plural, true, None, None, None, form, &fields,
            )
            .await
        });
        let requests = requests.lock().unwrap().clone();
        (ReadOutcome::of(read, |table| ReadTable { table }), requests)
    }

    fn reading(
        answer: Answer,
        plural: &str,
        fields: Option<&[&str]>,
    ) -> (Result<ReadOutcome<ReadOne>, String>, Vec<String>) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let fields = fields.map(strings);
        let read = tauri::async_runtime::block_on(async {
            let client = Client::new(Server(answer, requests.clone()), "default");
            object(&client, &target(plural, "web"), fields.as_deref()).await
        });
        let requests = requests.lock().unwrap().clone();
        (read, requests)
    }

    fn target(plural: &str, name: &str) -> ResourceRef {
        ResourceRef {
            group: String::new(),
            version: "v1".into(),
            plural: plural.into(),
            namespace: Some("shop".into()),
            name: name.into(),
        }
    }

    fn pod(name: &str) -> Value {
        json!({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": {
                "name": name, "namespace": "shop", "uid": format!("uid-{name}"),
                "labels": { "app": "web" },
                "annotations": { "example.com/a": "1", "example.com/b": "2" }
            },
            "spec": {
                "nodeName": "n1",
                "containers": [
                    { "name": "app", "image": "nginx", "resources": { "requests": { "cpu": "100m" } } },
                    { "name": "log", "image": "busybox" }
                ]
            },
            "status": { "phase": "Running", "podIP": "10.0.0.1" }
        })
    }

    fn page(objects: Vec<Value>, next: &str) -> Value {
        json!({
            "kind": "Table",
            "metadata": { "continue": next },
            "columnDefinitions": [{ "name": "Name", "type": "string", "priority": 0 }],
            "rows": objects.into_iter()
                .map(|object| json!({ "cells": [object["metadata"]["name"]], "object": object }))
                .collect::<Vec<_>>()
        })
    }

    fn two_pages(uri: &str) -> Result<Value, u16> {
        Ok(if uri.contains("continue=next") {
            page(vec![pod("b")], "")
        } else {
            page(vec![pod("a")], "next")
        })
    }

    fn rows(read: ReadOutcome<ReadTable>) -> Vec<cluster::ResourceRow> {
        match read {
            ReadOutcome::Read { value, .. } => value.table.rows,
            refused => panic!("should be readable: {refused:?}"),
        }
    }

    #[test]
    fn keeps_only_the_selected_fields_on_rows_of_every_page() {
        let fields = [
            "metadata/annotations/example.com~1a",
            "spec/containers/resources",
            "status/phase",
            "status/reason",
        ];
        let (read, requests) = listing(two_pages, "pods", &fields, false);
        assert_eq!(requests.len(), 2);
        let rows = rows(read);
        assert_eq!(rows.len(), 2);
        for row in rows {
            assert_eq!(
                row.object.unwrap(),
                json!({
                    "metadata": { "annotations": { "example.com/a": "1" } },
                    // Arrays are applied per element, and elements without the field do not change
                    // position. Missing fields (status.reason) are omitted.
                    "spec": { "containers": [{ "resources": { "requests": { "cpu": "100m" } } }, {}] },
                    "status": { "phase": "Running" }
                })
            );
            // The other row values are the same as in a list with no fields selected.
            assert_eq!(row.key, format!("uid-{}", row.name));
            assert_eq!(row.cells, ["shop", &row.name]);
            assert_eq!(row.resources.unwrap().cpu_request, Some(100.0));
        }
    }

    #[test]
    fn metadata_only_does_not_ask_for_whole_objects_on_rows_and_the_ui_pod_list_always_does() {
        let with_objects = |fields: &[&str], plural, listed| {
            let (_, requests) = listing(two_pages, plural, fields, listed);
            assert_eq!(requests.len(), 2);
            let count = requests
                .iter()
                .filter(|uri| uri.contains("includeObject=Object"))
                .count();
            assert!(count == 0 || count == 2, "{requests:?}");
            count == 2
        };
        assert!(!with_objects(&["metadata/labels"], "pods", false));
        assert!(!with_objects(&["metadata"], "services", true));
        assert!(!with_objects(&[], "pods", false));
        assert!(with_objects(
            &["metadata/labels", "status/phase"],
            "pods",
            false
        ));
        assert!(with_objects(&["spec/type"], "services", true));
        // The kind of a default row is PartialObjectMetadata.
        assert!(with_objects(&["kind"], "services", false));
        assert!(with_objects(&[], "pods", true));
        assert!(with_objects(&["metadata/labels"], "pods", true));
    }

    #[test]
    fn rows_of_a_list_without_fields_have_no_object_and_other_values_match_the_selected_list() {
        let json = |fields: &[&str]| {
            let (read, _) = listing(two_pages, "pods", fields, true);
            serde_json::to_value(rows(read)).unwrap()
        };
        let plain = json(&[]);
        assert_eq!(plain[0].get("object"), None);
        let mut selected = json(&["status/podIP"]);
        for row in selected.as_array_mut().unwrap() {
            let object = row.as_object_mut().unwrap().remove("object");
            assert_eq!(object, Some(json!({ "status": { "podIP": "10.0.0.1" } })));
        }
        assert_eq!(plain, selected);
    }

    const MARK: &str = "c2VjcmV0LW1hcms=";

    fn secret() -> Value {
        json!({
            "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
            "metadata": {
                "name": "web", "namespace": "shop",
                "annotations": {
                    "kubectl.kubernetes.io/last-applied-configuration": format!("{{\"data\":\"{MARK}\"}}"),
                    "team": "shop"
                }
            },
            "data": { "password": MARK },
            "stringData": { "token": MARK }
        })
    }

    #[test]
    fn secret_values_are_never_returned_by_any_path_or_field_request() {
        let requests: [&[&str]; 10] = [
            &[],
            &["data"],
            &["kind", "data"],
            &["data/password"],
            &["stringData"],
            &["stringData/token"],
            &["metadata"],
            &["metadata/annotations"],
            &["metadata/annotations/kubectl.kubernetes.io~1last-applied-configuration"],
            &["metadata", "data", "stringData", "type"],
        ];
        let table: Answer = |_| Ok(page(vec![secret()], ""));
        for fields in requests {
            for listed in [true, false] {
                let read = listing(table, "secrets", fields, listed).0;
                let text = serde_json::to_string(&read).unwrap();
                assert!(text.contains("\"kind\":\"read\""), "{text}");
                assert!(!text.contains(MARK), "{fields:?}: {text}");
                assert!(!text.contains("last-applied"), "{fields:?}: {text}");
                assert_eq!(rows(read)[0].object.is_none(), fields.is_empty());
            }
            let read = reading(|_| Ok(secret()), "secrets", Some(fields))
                .0
                .unwrap();
            let text = serde_json::to_string(&read).unwrap();
            assert!(!text.contains(MARK), "{fields:?}: {text}");
            assert!(!text.contains("last-applied"), "{fields:?}: {text}");
        }

        // Even when the whole object is read there are no values, and the key names and other
        // fields remain.
        let Ok(ReadOutcome::Read { value, .. }) = reading(|_| Ok(secret()), "secrets", None).0
        else {
            panic!("should be readable");
        };
        assert_eq!(
            value.object,
            json!({
                "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
                "metadata": {
                    "name": "web", "namespace": "shop", "annotations": { "team": "shop" }
                },
                "data": { "password": null },
                "stringData": { "token": null }
            })
        );
        // If the shape is unexpected, mask the whole thing.
        assert_eq!(
            shown(
                "",
                "secrets",
                json!({ "data": MARK, "stringData": [MARK] }),
                None
            ),
            json!({ "data": null, "stringData": null })
        );
        // data of other kinds is not masked.
        let map = json!({ "data": { "color": "red" } });
        assert_eq!(shown("", "configmaps", map.clone(), None), map);
    }

    #[test]
    fn returns_the_rejection_reason_and_code_and_decides_whether_to_retry() {
        let refused = |read: Value| {
            assert_eq!(read["kind"], "refused", "{read}");
            (read["code"].clone(), read["retryable"].clone())
        };
        let answers: [(Answer, Value, bool); 7] = [
            (|_| Err(403), json!(403), false),
            (|_| Err(404), json!(404), false),
            (|_| Err(408), json!(408), true),
            (|_| Err(410), json!(410), true),
            (|_| Err(429), json!(429), true),
            (|_| Err(500), json!(500), true),
            // No response.
            (|_| Err(0), Value::Null, true),
        ];
        for (answer, code, retryable) in answers {
            let expected = (code, json!(retryable));
            let one = reading(answer, "pods", None).0.unwrap();
            assert_eq!(refused(serde_json::to_value(one).unwrap()), expected);
            let list = listing(answer, "pods", &["spec"], false).0;
            assert_eq!(refused(serde_json::to_value(list).unwrap()), expected);
        }

        // A failure while reading the continuation does not return a partial result as the whole,
        // and is decided by the code of the continuation request.
        let broken: Answer = |uri| match uri.contains("continue=") {
            false => Ok(page(vec![pod("a")], "next")),
            true => Err(403),
        };
        for fields in [&["spec"][..], &[]] {
            assert_eq!(
                listing(broken, "pods", fields, false).0,
                ReadOutcome::Refused {
                    code: Some(403),
                    error: "failed to read the rest of the list after 1 items: no".into(),
                    retryable: false
                }
            );
        }
    }

    #[test]
    fn shape_of_a_successful_read_result_sent_to_the_ui() {
        let read = ReadOutcome::Read {
            read_at: 1_700_000_000_000,
            value: ReadOne {
                object: json!({ "kind": "Pod" }),
            },
        };
        assert_eq!(
            serde_json::to_value(read).unwrap(),
            json!({ "kind": "read", "readAt": 1_700_000_000_000_u64, "object": { "kind": "Pod" } })
        );
    }

    #[test]
    fn invalid_names_are_rejected_without_sending_a_request() {
        for (plural, name) in [("pods/web", "web"), ("pods", "../nodes")] {
            let requests = Arc::new(Mutex::new(Vec::new()));
            let read = tauri::async_runtime::block_on(async {
                let client = Client::new(Server(|_| Ok(json!({})), requests.clone()), "default");
                object(&client, &target(plural, name), None).await
            });
            assert!(read.is_err(), "{read:?}");
            assert!(requests.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn single_404_is_recorded_as_expected_and_403_as_a_failure() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let recorder = Recorder::new(
                log.clone(),
                "stelaro-dev",
                &"https://k3s:6443".parse().unwrap(),
            );
            let server = Server(
                |uri| Err(if uri.contains("gone") { 404 } else { 403 }),
                Arc::default(),
            );
            let client = Client::new(recorder.layer(server), "default");
            for name in ["gone", "denied"] {
                let read = object(&client, &target("configmaps", name), None).await;
                assert!(matches!(read, Ok(ReadOutcome::Refused { .. })), "{read:?}");
            }
            let [gone, denied] = log.entries().try_into().unwrap();
            assert_eq!(
                (gone.status, gone.expected.as_deref(), gone.error),
                (Some(404), Some("not found"), None)
            );
            assert_eq!((denied.status, denied.expected), (Some(403), None));
        });
    }

    #[test]
    fn detail_body_returns_secret_values_and_sets_code_404_only_when_the_object_is_missing() {
        let read = |answer: Answer, plural: &str, name: &str| {
            tauri::async_runtime::block_on(async {
                let client = Client::new(Server(answer, Arc::default()), "default");
                resource(&client, &target(plural, name)).await
            })
        };
        assert_eq!(read(|_| Ok(secret()), "secrets", "web"), Ok(secret()));
        let code = |answer: Answer, name: &str| read(answer, "configmaps", name).unwrap_err().code;
        assert_eq!(code(|_| Err(404), "missing"), Some(404));
        // The kind or API version is missing.
        assert_eq!(code(|_| Err(404), "web"), None);
        assert_eq!(code(|_| Err(403), "web"), Some(403));
        assert_eq!(code(|_| Err(0), "web"), None);
        assert_eq!(code(|_| Ok(json!({})), "../nodes"), None);
    }

    #[test]
    #[ignore = "requires the development cluster"]
    fn on_the_dev_cluster_tells_404_of_a_missing_object_from_a_missing_kind() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let (client, _) =
                cluster::connect(&cluster::KubeconfigSource::Default, "stelaro-dev", &log)
                    .await
                    .unwrap();
            let code = async |plural: &str| {
                resource(&client, &target(plural, "idea-b-missing"))
                    .await
                    .unwrap_err()
                    .code
            };
            assert_eq!(code("configmaps").await, Some(404));
            assert_eq!(code("nosuchkinds").await, None);
        });
    }

    // Run with cargo test -- --ignored. It only reads and changes nothing.
    #[test]
    #[ignore = "requires the development cluster"]
    fn on_the_dev_cluster_reads_selected_fields_and_never_returns_secret_values() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let (client, _) =
                cluster::connect(&cluster::KubeconfigSource::Default, "stelaro-dev", &log)
                    .await
                    .unwrap();
            let list = async |plural: &str, fields: &[&str]| {
                let fields = strings(fields);
                let form = form_of(&fields);
                cluster::list(
                    &client,
                    "",
                    "v1",
                    plural,
                    true,
                    None,
                    None,
                    Some("kube-system"),
                    form,
                    &fields,
                )
                .await
                .unwrap()
            };

            // With metadata only, labels can be read even without the whole resource on the row.
            let labels = list("pods", &["metadata/labels"]).await;
            let coredns = labels
                .rows
                .iter()
                .find(|row| row.name.starts_with("coredns-"))
                .expect("a coredns Pod");
            assert_eq!(
                coredns.object,
                Some(
                    json!({ "metadata": { "labels": coredns.object.as_ref().unwrap()["metadata"]["labels"] } })
                )
            );
            assert_eq!(
                coredns.object.as_ref().unwrap()["metadata"]["labels"]["k8s-app"],
                "kube-dns"
            );
            assert_eq!(coredns.resources, None);

            let status = list("pods", &["status/phase"]).await;
            let coredns = status
                .rows
                .iter()
                .find(|row| row.name.starts_with("coredns-"))
                .unwrap();
            assert_eq!(
                coredns.object,
                Some(json!({ "status": { "phase": "Running" } }))
            );
            assert!(coredns.resources.is_some());

            // k3s puts Secrets such as its own certificates in kube-system.
            let secrets = list("secrets", &["data", "metadata/annotations"]).await;
            let mut keys = 0;
            for row in &secrets.rows {
                let object = row.object.as_ref().unwrap();
                for value in object["data"].as_object().into_iter().flatten() {
                    assert_eq!(value.1, &Value::Null);
                    keys += 1;
                }
            }
            assert!(keys > 0, "there should be at least one Secret with values");

            let missing = object(&client, &target("configmaps", "no-such-map"), None).await;
            assert!(
                matches!(
                    missing,
                    Ok(ReadOutcome::Refused {
                        code: Some(404),
                        retryable: false,
                        ..
                    })
                ),
                "{missing:?}"
            );
            assert_eq!(
                log.entries().last().unwrap().expected.as_deref(),
                Some("not found")
            );
        });
    }
}
