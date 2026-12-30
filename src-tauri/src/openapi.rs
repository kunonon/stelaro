//! Extracts from the OpenAPI v3 definitions the cluster publishes only what one kind needs. A whole
//! group/version is about 1.6 MB, so it is not passed to the UI; only what is reached by following
//! references from the kind is returned.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use kube::Client;
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tokio::sync::OnceCell;

use crate::Connections;
use crate::cluster;
use crate::operations::expecting;
use crate::read::ReadOutcome;

/// The definitions of a group/version that were read. If absent (404), the API server's reason.
type Document = Result<Arc<str>, String>;

/// Definitions per group/version remembered by the connection. Read only once; even if asked
/// concurrently, there is one request. Absence (404) is remembered, a read failure is not.
/// Discarded with the connection, and emptied when the connection is reconnected.
#[derive(Default)]
pub(crate) struct Cache(Mutex<HashMap<String, Arc<OnceCell<Document>>>>);

impl Cache {
    async fn document(
        &self,
        client: &Client,
        path: String,
    ) -> Result<Document, (Option<u16>, String)> {
        let cell = self
            .0
            .lock()
            .unwrap()
            .entry(path.clone())
            .or_default()
            .clone();
        cell.get_or_try_init(|| async {
            let request = http::Request::get(path)
                .body(Vec::new())
                .map_err(|error| (None, error.to_string()))?;
            // 404 on versions that do not publish OpenAPI v3 (before 1.27) and for unpublished
            // group/versions.
            let read = expecting(404, "not published", client.request_text(request));
            match cluster::within_code(read).await {
                Ok(text) => Ok(Ok(text.into())),
                Err((Some(404), reason)) => Ok(Err(reason)),
                Err(failure) => Err(failure),
            }
        })
        .await
        .cloned()
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct KindSchema {
    /// Name of this kind's definition within definitions. None if not in the definitions.
    root: Option<String>,
    /// Definitions reachable from root via $ref.
    definitions: BTreeMap<String, Value>,
}

/// Reads the definition of a kind. It only reads, so it can be used while readonly. An unpublished
/// group/version returns refused with code 404.
#[tauri::command]
pub async fn read_schema(
    connections: State<'_, Connections>,
    connection_id: String,
    group: String,
    version: String,
    kind: String,
) -> Result<ReadOutcome<KindSchema>, String> {
    let (client, cache) = connections.schemas(&connection_id)?;
    schema(&client, &cache, &group, &version, &kind).await
}

async fn schema(
    client: &Client,
    cache: &Cache,
    group: &str,
    version: &str,
    kind: &str,
) -> Result<ReadOutcome<KindSchema>, String> {
    let group_version = match group {
        "" => version.to_owned(),
        group => format!("{group}/{version}"),
    };
    // The index (/openapi/v3) is not read. One request is enough, and there is no need to follow
    // URLs the server returned.
    let path = format!(
        "/openapi/v3{}",
        cluster::group_version_path(&group_version)?
    );
    let read = match cache.document(client, path).await {
        Ok(Ok(text)) => {
            pick(&text, group, version, kind).map_err(|error| (None, error.to_string()))
        }
        Ok(Err(reason)) => Err((Some(404), reason)),
        Err(failure) => Err(failure),
    };
    Ok(ReadOutcome::of(read, |schema| schema))
}

const REFERENCE: &str = "#/components/schemas/";

/// From the whole definitions, keeps only the kind's definition and those reachable from it.
fn pick(text: &str, group: &str, version: &str, kind: &str) -> serde_json::Result<KindSchema> {
    let mut document: Value = serde_json::from_str(text)?;
    let mut schemas = match document.pointer_mut("/components/schemas") {
        Some(Value::Object(schemas)) => std::mem::take(schemas),
        _ => Default::default(),
    };
    let is_kind = |schema: &Value| {
        schema["x-kubernetes-group-version-kind"]
            .as_array()
            .is_some_and(|kinds| {
                kinds.iter().any(|known| {
                    known["group"] == group && known["version"] == version && known["kind"] == kind
                })
            })
    };
    let root = schemas
        .iter()
        .find(|(_, schema)| is_kind(schema))
        .map(|(name, _)| name.clone());
    let mut definitions = BTreeMap::new();
    let mut waiting: Vec<String> = root.iter().cloned().collect();
    while let Some(name) = waiting.pop() {
        // An extracted definition does not remain, so it ends even with cycles.
        if let Some(schema) = schemas.remove(&name) {
            references(&schema, &mut waiting);
            definitions.insert(name, schema);
        }
    }
    Ok(KindSchema { root, definitions })
}

fn references(value: &Value, found: &mut Vec<String>) {
    match value {
        Value::Object(fields) => {
            for (key, field) in fields {
                match field {
                    Value::String(target) if key == "$ref" => {
                        found.extend(target.strip_prefix(REFERENCE).map(str::to_owned));
                    }
                    field => references(field, found),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|item| references(item, found)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_service::Service;

    use super::*;
    use crate::operations::BoxError;

    fn document() -> Value {
        let gvk = |kind: &str| json!([{ "group": "example.com", "version": "v1", "kind": kind }]);
        json!({ "components": { "schemas": {
            "Widget": {
                "properties": {
                    "spec": { "allOf": [{ "$ref": "#/components/schemas/Spec" }] },
                    // A field named $ref is not a reference.
                    "$ref": { "type": "string" }
                },
                "x-kubernetes-group-version-kind": gvk("Widget")
            },
            "Spec": { "properties": { "parts": { "items": { "$ref": "#/components/schemas/Part" } } } },
            // Cycle.
            "Part": { "properties": {
                "children": { "items": { "$ref": "#/components/schemas/Part" } },
                "spec": { "$ref": "#/components/schemas/Spec" }
            } },
            "Other": { "x-kubernetes-group-version-kind": gvk("Other") }
        } } })
    }

    /// An API server that answers with codes in a fixed order and counts requests. 200 gives the
    /// definitions, 0 means no response.
    #[derive(Clone)]
    struct Server(&'static [u16], Arc<AtomicUsize>, Arc<Mutex<Vec<String>>>);

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future =
            std::pin::Pin<Box<dyn Future<Output = Result<Self::Response, BoxError>> + Send>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.2.lock().unwrap().push(request.uri().to_string());
            let at = self.1.fetch_add(1, Ordering::SeqCst);
            let code = *self.0.get(at).unwrap_or(&200);
            Box::pin(async move {
                // Lets the 2nd concurrent request come in while waiting for the response.
                tokio::task::yield_now().await;
                if code == 0 {
                    return Err("connection refused".into());
                }
                let body = match code {
                    200 => document(),
                    code => {
                        json!({ "kind": "Status", "status": "Failure", "code": code, "message": "no" })
                    }
                };
                Ok(http::Response::builder()
                    .status(code)
                    .body(kube::client::Body::from(body.to_string().into_bytes()))
                    .unwrap())
            })
        }
    }

    struct Fixture {
        client: Client,
        cache: Cache,
        requests: Arc<Mutex<Vec<String>>>,
    }

    fn fixture(codes: &'static [u16]) -> Fixture {
        let requests = Arc::new(Mutex::new(Vec::new()));
        Fixture {
            client: Client::new(Server(codes, Arc::default(), requests.clone()), "default"),
            cache: Cache::default(),
            requests,
        }
    }

    impl Fixture {
        async fn read(&self, kind: &str) -> ReadOutcome<KindSchema> {
            schema(&self.client, &self.cache, "example.com", "v1", kind)
                .await
                .unwrap()
        }

        fn count(&self) -> usize {
            self.requests.lock().unwrap().len()
        }
    }

    fn names(outcome: ReadOutcome<KindSchema>) -> Vec<String> {
        match outcome {
            ReadOutcome::Read { value, .. } => value.definitions.into_keys().collect(),
            refused => panic!("should be readable: {refused:?}"),
        }
    }

    #[test]
    fn returns_only_definitions_reachable_from_the_kind_and_ends_even_with_cycles() {
        let picked = pick(&document().to_string(), "example.com", "v1", "Widget").unwrap();
        assert_eq!(picked.root.as_deref(), Some("Widget"));
        assert_eq!(
            picked.definitions.keys().collect::<Vec<_>>(),
            ["Part", "Spec", "Widget"]
        );
        // A kind not in the definitions.
        let none = pick(&document().to_string(), "example.com", "v1", "Missing").unwrap();
        assert_eq!(none.root, None);
        assert!(none.definitions.is_empty());
    }

    #[test]
    fn the_same_version_is_read_only_once_whether_asked_concurrently_or_in_succession() {
        tauri::async_runtime::block_on(async {
            let fixture = fixture(&[]);
            let (one, two) = tokio::join!(fixture.read("Widget"), fixture.read("Other"));
            assert_eq!(names(one).len(), 3);
            assert_eq!(names(two), ["Other"]);
            fixture.read("Widget").await;
            assert_eq!(
                *fixture.requests.lock().unwrap(),
                ["/openapi/v3/apis/example.com/v1"]
            );
        });
    }

    #[test]
    fn remembers_absence_and_does_not_remember_read_failures() {
        tauri::async_runtime::block_on(async {
            let missing = fixture(&[404]);
            for _ in 0..2 {
                assert!(matches!(
                    missing.read("Widget").await,
                    ReadOutcome::Refused {
                        code: Some(404),
                        ..
                    }
                ));
            }
            assert_eq!(missing.count(), 1);

            let failing = fixture(&[403, 0]);
            assert!(matches!(
                failing.read("Widget").await,
                ReadOutcome::Refused {
                    code: Some(403),
                    ..
                }
            ));
            assert!(matches!(
                failing.read("Widget").await,
                ReadOutcome::Refused { code: None, .. }
            ));
            assert_eq!(names(failing.read("Widget").await).len(), 3);
        });
    }

    #[test]
    fn sends_no_request_if_the_name_is_malformed() {
        tauri::async_runtime::block_on(async {
            let fixture = fixture(&[]);
            for (group, version) in [("../x", "v1"), ("", "v2"), ("a", "v1?x")] {
                let read = schema(&fixture.client, &fixture.cache, group, version, "Widget").await;
                assert!(read.is_err());
            }
            assert_eq!(fixture.count(), 0);
        });
    }
}
