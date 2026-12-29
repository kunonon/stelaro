//! Relay to hosts reachable from the cluster. Creates a Job that creates a relay Pod, and the UI
//! starts a forward to that Pod.
//! The Job always has a deadline and a time after which it disappears once finished. On disconnect,
//! when the app exits and when switching to Read-only, the Job created by this connection is
//! verified by uid and deleted (same registration as temporary_pod.rs).

use serde_json::Value;
use tauri::State;

use crate::Connections;
use crate::change::ChangeTarget;
use crate::cluster::{ResourceRef, path_segment};
use crate::temporary_pod::{
    DEADLINE_LIMIT_SECONDS, Held, TEMPORARY_LABEL, TemporaryPodCreation, create_held,
};

/// The value of the mark. Same as domain/relay.ts in the UI.
const RELAY: &str = "relay";

/// The upper limit of ttlSecondsAfterFinished (1 hour).
const TTL_LIMIT_SECONDS: u64 = 60 * 60;

/// The namespace and name in the body. Rejected if the mark, the deadline or the disappearance time
/// after finishing is missing.
fn checked(manifest: &Value) -> Result<(&str, &str), String> {
    let text = |pointer: &str| {
        manifest
            .pointer(pointer)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
    };
    if (text("/apiVersion"), text("/kind")) != (Some("batch/v1"), Some("Job")) {
        return Err("a relay must be a batch/v1 Job".to_owned());
    }
    let label = manifest
        .pointer("/metadata/labels")
        .and_then(|labels| labels.get(TEMPORARY_LABEL));
    if label.and_then(Value::as_str) != Some(RELAY) {
        return Err(format!(
            "a relay must have the label {TEMPORARY_LABEL}={RELAY}"
        ));
    }
    for (field, limit) in [
        ("activeDeadlineSeconds", DEADLINE_LIMIT_SECONDS),
        ("ttlSecondsAfterFinished", TTL_LIMIT_SECONDS),
    ] {
        let seconds = manifest.pointer(&format!("/spec/{field}"));
        if seconds
            .and_then(Value::as_u64)
            .is_none_or(|seconds| !(1..=limit).contains(&seconds))
        {
            return Err(format!("a relay must have {field} between 1 and {limit}"));
        }
    }
    let namespace = text("/metadata/namespace").ok_or("a relay must have a namespace")?;
    let name = text("/metadata/name").ok_or("a relay must have a name")?;
    Ok((path_segment(namespace)?, path_segment(name)?))
}

/// Creates the relay Job and registers its cleanup. release_temporary_pod removes the registration.
#[tauri::command]
pub(crate) async fn create_relay(
    connections: State<'_, Connections>,
    connection_id: String,
    manifest: Value,
) -> Result<TemporaryPodCreation, String> {
    create_with(&connections, &connection_id, &manifest).await
}

async fn create_with(
    connections: &Connections,
    connection_id: &str,
    manifest: &Value,
) -> Result<TemporaryPodCreation, String> {
    let (namespace, name) = checked(manifest)?;
    let resource = ResourceRef {
        group: "batch".to_owned(),
        version: "v1".to_owned(),
        plural: "jobs".to_owned(),
        namespace: Some(namespace.to_owned()),
        name: name.to_owned(),
    };
    let held = Held {
        target: ChangeTarget::new(resource, ""),
        // It is an opening from outside the cluster to inside, so it is not left in a tab that
        // cannot write (same rule as node-shell in stopsOnReadOnly in the UI).
        deleted_on: |_| true,
    };
    create_held(connections, connection_id, held, manifest).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::disconnect;
    use crate::temporary_pod::tests::{Server, settle, writable};

    fn job() -> Value {
        json!({
            "apiVersion": "batch/v1", "kind": "Job",
            "metadata": {
                "name": "relay-db", "namespace": "shop", "uid": "uid-1",
                "labels": { TEMPORARY_LABEL: RELAY },
            },
            "spec": { "activeDeadlineSeconds": 3600, "ttlSecondsAfterFinished": 60 },
        })
    }

    fn server() -> Server {
        Server::new(|line| {
            let created = line.starts_with("POST");
            Box::pin(async move { (200, if created { job() } else { json!({}) }) })
        })
    }

    #[test]
    fn rejects_bodies_missing_the_mark_deadline_or_disappearance_time_and_non_job_bodies() {
        assert_eq!(checked(&job()), Ok(("shop", "relay-db")));
        for (pointer, value) in [
            ("/kind", json!("Pod")),
            ("/metadata/labels", json!({})),
            ("/metadata/name", json!("../x")),
            ("/metadata/namespace", json!("")),
            ("/spec/activeDeadlineSeconds", json!(0)),
            (
                "/spec/activeDeadlineSeconds",
                json!(DEADLINE_LIMIT_SECONDS + 1),
            ),
            ("/spec/ttlSecondsAfterFinished", Value::Null),
        ] {
            let mut other = job();
            *other.pointer_mut(pointer).unwrap() = value;
            assert!(checked(&other).is_err(), "{pointer}");
        }
    }

    #[test]
    fn does_not_create_on_read_only_and_deletes_once_with_its_pods_on_disconnect_and_read_only() {
        tauri::async_runtime::block_on(async {
            for read_only in [false, true] {
                let server = server();
                let connections = writable(&server);
                let made = create_with(&connections, "1", &job()).await.unwrap();
                assert!(serde_json::to_value(made).unwrap()["holdId"].is_u64());
                if read_only {
                    connections.set_read_only("1", true).unwrap();
                    assert!(create_with(&connections, "1", &job()).await.is_err());
                }
                disconnect(&connections, "1");
                settle().await;
                let line = "DELETE /apis/batch/v1/namespaces/shop/jobs/relay-db";
                let deleted = server.bodies(line);
                assert_eq!(deleted.len(), 1);
                assert_eq!(deleted[0]["preconditions"]["uid"], "uid-1");
                assert_eq!(deleted[0]["propagationPolicy"], "Background");
            }
        });
    }
}
