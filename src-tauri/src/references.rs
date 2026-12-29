//! Reading to check referenced Secrets. Returns only existence, key names, write times and the
//! registry names for pulling.
//! Values and annotations do not appear in the UI, in records or in error messages.

use k8s_openapi::ByteString;
use kube::Client;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::Connections;
use crate::cluster::ResourceRef;
use crate::read::{ReadOutcome, fetch, shown};

/// The fields passed to the UI. shown sets the values to null. Annotations are not included.
const FIELDS: [&str; 5] = [
    "metadata/creationTimestamp",
    "metadata/managedFields",
    "type",
    "immutable",
    "data",
];

#[derive(Serialize, Debug, PartialEq)]
pub struct SecretParts {
    object: Value,
    /// The names of the registries with pull credentials. None if the Secret is not of that form or
    /// cannot be read.
    registries: Option<Vec<String>>,
}

/// Reads one referenced Secret. Called only when the user presses "Check Secrets".
/// It only reads, so it can be used in read-only mode too.
#[tauri::command]
pub async fn read_secret(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    name: String,
) -> Result<ReadOutcome<SecretParts>, String> {
    let client = connections.client(&connection_id)?;
    secret(&client, namespace, name).await
}

/// The part of a checked Secret that is passed to the UI. Only the requested keys that are missing.
#[derive(Serialize, Debug, PartialEq)]
pub struct SecretCheck {
    missing: Vec<String>,
}

/// Checks only whether referenced Secrets exist and whether the keys used are present (for the
/// rollback confirmation).
/// Other key names, type and managedFields are not returned.
#[tauri::command]
pub async fn check_secret(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    name: String,
    keys: Vec<String>,
) -> Result<ReadOutcome<SecretCheck>, String> {
    let client = connections.client(&connection_id)?;
    check(&client, namespace, name, keys).await
}

async fn check(
    client: &Client,
    namespace: String,
    name: String,
    keys: Vec<String>,
) -> Result<ReadOutcome<SecretCheck>, String> {
    let read = fetch(client, &secret_ref(namespace, name)).await?;
    Ok(ReadOutcome::of(read, |object| SecretCheck {
        missing: keys
            .into_iter()
            .filter(|key| object.get("data").and_then(|data| data.get(key)).is_none())
            .collect(),
    }))
}

fn secret_ref(namespace: String, name: String) -> ResourceRef {
    ResourceRef {
        group: String::new(),
        version: "v1".into(),
        plural: "secrets".into(),
        namespace: Some(namespace),
        name,
    }
}

async fn secret(
    client: &Client,
    namespace: String,
    name: String,
) -> Result<ReadOutcome<SecretParts>, String> {
    let target = secret_ref(namespace, name);
    let read = fetch(client, &target).await?;
    let fields = FIELDS.map(String::from);
    Ok(ReadOutcome::of(read, |object| SecretParts {
        registries: registries(&object),
        object: shown(&target.group, &target.plural, object, Some(&fields)),
    }))
}

/// The auths of `.dockerconfigjson`, or the keys of `.dockercfg`. A key may contain
/// "user:password@", so everything before the last `@` is discarded. The reason decoding fails can
/// contain part of the contents, so it is not returned.
fn registries(secret: &Value) -> Option<Vec<String>> {
    let decode = |key: &str| -> Option<Value> {
        let value = secret.get("data")?.get(key)?;
        let ByteString(bytes) = serde_json::from_value(value.clone()).ok()?;
        serde_json::from_slice(&bytes).ok()
    };
    let config = decode(".dockerconfigjson");
    let auths = match &config {
        Some(config) => config.get("auths")?.clone(),
        None => decode(".dockercfg")?,
    };
    let mut names: Vec<String> = auths
        .as_object()?
        .keys()
        .map(|key| {
            let name = key.rsplit('@').next().unwrap_or_default();
            name.split_once("://").map_or(name, |(_, rest)| rest).into()
        })
        .collect();
    names.sort();
    names.dedup();
    Some(names)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::operations::{BoxError, OperationLog, Recorder};

    const MARK: &str = "s3cr3t-mark";

    #[derive(Clone)]
    struct Server(u16, Value);

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, _: http::Request<kube::client::Body>) -> Self::Future {
            std::future::ready(Ok(http::Response::builder()
                .status(self.0)
                .body(kube::client::Body::from(self.1.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn encoded(text: &str) -> Value {
        json!(ByteString(text.as_bytes().to_vec()))
    }

    /// A Secret holding values in three places: data, annotations and stringData.
    fn secret_with(data: Value) -> Value {
        json!({
            "apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": true,
            "metadata": {
                "name": "db", "namespace": "shop",
                "creationTimestamp": "2026-12-01T00:00:00Z",
                "annotations": {
                    "kubectl.kubernetes.io/last-applied-configuration": format!("{{\"stringData\":\"{MARK}\"}}"),
                    "note": MARK
                },
                "managedFields": [{ "manager": "kubectl", "fieldsV1": { "f:data": { "f:password": {} } } }]
            },
            "data": data,
            "stringData": { "token": MARK }
        })
    }

    /// Turns both the read result and the operation record into JSON strings.
    fn reading(status: u16, body: Value) -> (Value, String) {
        recorded(status, body, async |client| {
            serde_json::to_value(secret(&client, "shop".into(), "db".into()).await.unwrap())
        })
    }

    fn checking(status: u16, body: Value, keys: &[&str]) -> (Value, String) {
        let keys = keys.iter().map(|key| key.to_string()).collect();
        recorded(status, body, async |client| {
            serde_json::to_value(
                check(&client, "shop".into(), "db".into(), keys)
                    .await
                    .unwrap(),
            )
        })
    }

    fn recorded(
        status: u16,
        body: Value,
        read: impl AsyncFnOnce(Client) -> serde_json::Result<Value>,
    ) -> (Value, String) {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let recorder = Recorder::new(
                log.clone(),
                "stelaro-dev",
                &"https://k3s:6443".parse().unwrap(),
            );
            let client = Client::new(recorder.layer(Server(status, body)), "default");
            (
                read(client).await.unwrap(),
                serde_json::to_string(&log.entries()).unwrap(),
            )
        })
    }

    #[test]
    fn secret_values_and_annotations_appear_in_neither_the_return_value_nor_the_record() {
        let config = format!(r#"{{"auths":{{"robot:{MARK}@ghcr.io":{{"auth":"{MARK}"}}}}}}"#);
        // Each differs in where the value is placed or how it is broken.
        for data in [
            json!({ "password": encoded(MARK) }),
            json!({ ".dockerconfigjson": encoded(&config) }),
            json!({ ".dockerconfigjson": encoded(&format!("{{\"auths\": {MARK}")) }),
            json!({ ".dockerconfigjson": format!("!{MARK}") }),
            json!(MARK),
        ] {
            let (read, log) = reading(200, secret_with(data.clone()));
            assert_eq!(read["kind"], "read");
            for text in [read.to_string(), log] {
                assert!(!text.contains(MARK), "{text}");
                assert!(
                    !text.contains(encoded(MARK).as_str().unwrap()),
                    "{data}: {text}"
                );
                assert!(!text.contains("annotations"), "{text}");
            }
        }
        let (read, _) = reading(
            200,
            secret_with(json!({ "password": encoded(MARK), "user": encoded("app") })),
        );
        assert_eq!(
            (&read["object"], &read["registries"]),
            (
                &json!({
                    "type": "Opaque",
                    "immutable": true,
                    "metadata": {
                        "creationTimestamp": "2026-12-01T00:00:00Z",
                        "managedFields": [{ "manager": "kubectl", "fieldsV1": { "f:data": { "f:password": {} } } }]
                    },
                    "data": { "password": null, "user": null }
                }),
                &Value::Null
            )
        );
    }

    #[test]
    fn existence_check_returns_only_the_requested_keys_that_are_missing() {
        let body = secret_with(json!({ "password": encoded(MARK), "unasked": encoded("app") }));
        let (read, log) = checking(200, body, &["password", "gone"]);
        assert_eq!(
            (&read["kind"], &read["missing"]),
            (&json!("read"), &json!(["gone"]))
        );
        for text in [read.to_string(), log] {
            for hidden in [MARK, "unasked", "Opaque", "managedFields", "2026-12-01"] {
                assert!(!text.contains(hidden), "{hidden}: {text}");
            }
        }
        let (read, _) = checking(200, secret_with(Value::Null), &["password"]);
        assert_eq!(read["missing"], json!(["password"]));
        let status = json!({ "kind": "Status", "status": "Failure", "message": "no", "code": 404 });
        assert_eq!(checking(404, status, &[]).0["code"], 404);
    }

    #[test]
    fn extracts_only_the_registry_names() {
        let names = |data: Value| registries(&json!({ "data": data }));
        assert_eq!(
            names(json!({ ".dockerconfigjson": encoded(
                r#"{"auths":{"https://index.docker.io/v1/":{},"ghcr.io":{},"https://robot:p/w@reg.example.com:5000/team":{}}}"#
            ) })),
            Some(vec![
                "ghcr.io".into(),
                "index.docker.io/v1/".into(),
                "reg.example.com:5000/team".into()
            ])
        );
        assert_eq!(
            names(json!({ ".dockercfg": encoded(r#"{"quay.io":{"auth":"x"}}"#) })),
            Some(vec!["quay.io".into()])
        );
        assert_eq!(names(json!({ "password": encoded("x") })), None);
        assert_eq!(names(json!({ ".dockerconfigjson": encoded("{}") })), None);
    }

    #[test]
    fn missing_is_not_recorded_as_a_failure_and_lack_of_permission_returns_a_reason() {
        let status = |code: u16| json!({ "kind": "Status", "status": "Failure", "message": "no", "code": code });
        let (missing, log) = reading(404, status(404));
        assert_eq!(
            (&missing["kind"], &missing["code"]),
            (&json!("refused"), &json!(404))
        );
        assert!(log.contains("\"expected\":\"not found\""), "{log}");
        let (denied, log) = reading(403, status(403));
        assert_eq!(
            (&denied["code"], &denied["error"]),
            (&json!(403), &json!("no"))
        );
        assert!(log.contains("\"expected\":null"), "{log}");
    }
}
