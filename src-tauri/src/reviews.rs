//! Queries about your identity and permissions (SelfSubjectReview, SelfSubjectRulesReview,
//! SelfSubjectAccessReview, SubjectAccessReview). All are POSTs, but they only return an answer and
//! leave nothing behind, so they can be used in read-only mode too.
//! Records get Purpose::Review and do not go into the change record bucket.

use std::collections::BTreeMap;

use http::header::CONTENT_TYPE;
use k8s_openapi::api::authentication::v1::SelfSubjectReview;
use k8s_openapi::api::authorization::v1::{
    ResourceAttributes, ResourceRule, SelfSubjectAccessReview, SelfSubjectAccessReviewSpec,
    SelfSubjectRulesReview, SelfSubjectRulesReviewSpec, SubjectAccessReview,
    SubjectAccessReviewSpec, SubjectAccessReviewStatus,
};
use kube::Client;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::Connections;
use crate::cluster::{offered_api_resources, within_code};
use crate::operations::Purpose;
use crate::read::ReadOutcome;

const AUTHENTICATION: &str = "authentication.k8s.io/v1";
const AUTHORIZATION: &str = "authorization.k8s.io/v1";

/// The name of a nonexistent namespace, used to read only the cluster-wide rules.
/// SelfSubjectRulesReview cannot omit the namespace, and with an existing namespace the rules of
/// its RoleBindings are mixed in
/// (allowing nodes with a RoleBinding has no effect, but it still appears in the answer).
const NO_NAMESPACE: &str = "stelaro-cluster-wide-rules";

type Failure = (Option<u16>, String);

/// The user of this connection as the API server recognizes them.
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    /// Whether there is an API for asking identity (since 1.28). If not, the other fields are
    /// empty.
    supported: bool,
    username: String,
    uid: String,
    groups: Vec<String>,
    /// Extra information that differs by authentication method.
    extra: BTreeMap<String, Vec<String>>,
}

/// The rules that apply to you. Same shape as RBAC rules.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OwnRules {
    rules: Vec<OwnRule>,
    /// There is an authorizer that cannot enumerate rules (webhook and so on), or evaluation failed
    /// midway. It may be possible even if not in the rules.
    incomplete: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct OwnRule {
    verbs: Vec<String>,
    api_groups: Vec<String>,
    resources: Vec<String>,
    resource_names: Vec<String>,
}

/// One operation. Same shape as the UI (AccessQuestion in src/domain/access.ts).
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct AccessQuestion {
    verb: String,
    group: String,
    resource: String,
    subresource: Option<String>,
    /// None for cluster-wide and all namespaces.
    namespace: Option<String>,
    name: Option<String>,
}

/// Someone other than yourself.
#[derive(Deserialize, Debug, Clone)]
pub struct ReviewSubject {
    user: String,
    groups: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    allowed: bool,
    /// The reason for allowing or denying. Empty if none.
    reason: String,
    /// A failure during evaluation. If present, a "not allowed" answer is not certain.
    evaluation_error: String,
}

#[tauri::command]
pub async fn who_am_i(
    connections: State<'_, Connections>,
    connection_id: String,
) -> Result<ReadOutcome<Identity>, String> {
    let client = connections.client(&connection_id)?;
    Ok(ReadOutcome::of(identity(&client).await, |identity| {
        identity
    }))
}

/// Omitting namespace reads only the rules that apply cluster-wide.
#[tauri::command]
pub async fn own_rules(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: Option<String>,
) -> Result<ReadOutcome<OwnRules>, String> {
    let client = connections.client(&connection_id)?;
    Ok(ReadOutcome::of(rules(&client, namespace).await, |rules| {
        rules
    }))
}

/// Whether one operation is currently allowed. Omitting subject asks about yourself.
#[tauri::command]
pub async fn review_access(
    connections: State<'_, Connections>,
    connection_id: String,
    question: AccessQuestion,
    subject: Option<ReviewSubject>,
) -> Result<ReadOutcome<Decision>, String> {
    let client = connections.client(&connection_id)?;
    Ok(ReadOutcome::of(
        decide(&client, question, subject).await,
        |decision| decision,
    ))
}

async fn review<T: Serialize + DeserializeOwned>(
    client: &Client,
    group_version: &str,
    plural: &str,
    body: &T,
) -> Result<T, Failure> {
    let failed = |error: String| (None, error);
    let mut request = http::Request::post(format!("/apis/{group_version}/{plural}"))
        .header(CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(body).map_err(|error| failed(error.to_string()))?)
        .map_err(|error| failed(error.to_string()))?;
    request.extensions_mut().insert(Purpose::Review);
    within_code(client.request(request)).await
}

async fn identity(client: &Client) -> Result<Identity, Failure> {
    // Sending to a kind that does not exist would leave a 404 as a failure, so check the group's
    // kind list first.
    let offered = offered_api_resources(client, AUTHENTICATION)
        .await?
        .is_some_and(|kinds| kinds.iter().any(|kind| kind.name == "selfsubjectreviews"));
    if !offered {
        return Ok(Identity::default());
    }
    let answer: SelfSubjectReview = review(
        client,
        AUTHENTICATION,
        "selfsubjectreviews",
        &SelfSubjectReview::default(),
    )
    .await?;
    let user = answer
        .status
        .and_then(|status| status.user_info)
        .unwrap_or_default();
    Ok(Identity {
        supported: true,
        username: user.username.unwrap_or_default(),
        uid: user.uid.unwrap_or_default(),
        groups: user.groups.unwrap_or_default(),
        extra: user.extra.unwrap_or_default(),
    })
}

async fn rules(client: &Client, namespace: Option<String>) -> Result<OwnRules, Failure> {
    let answer = review(
        client,
        AUTHORIZATION,
        "selfsubjectrulesreviews",
        &SelfSubjectRulesReview {
            spec: SelfSubjectRulesReviewSpec {
                namespace: Some(namespace.unwrap_or_else(|| NO_NAMESPACE.to_owned())),
            },
            ..Default::default()
        },
    )
    .await?;
    let status = answer
        .status
        .ok_or((None, "the cluster returned no rules".to_owned()))?;
    Ok(OwnRules {
        incomplete: status.incomplete
            || status
                .evaluation_error
                .is_some_and(|error| !error.is_empty()),
        rules: status.resource_rules.into_iter().map(own_rule).collect(),
    })
}

fn own_rule(rule: ResourceRule) -> OwnRule {
    OwnRule {
        verbs: rule.verbs,
        api_groups: rule.api_groups.unwrap_or_default(),
        resources: rule.resources.unwrap_or_default(),
        resource_names: rule.resource_names.unwrap_or_default(),
    }
}

async fn decide(
    client: &Client,
    question: AccessQuestion,
    subject: Option<ReviewSubject>,
) -> Result<Decision, Failure> {
    let resource_attributes = Some(ResourceAttributes {
        verb: Some(question.verb),
        group: Some(question.group),
        resource: Some(question.resource),
        subresource: question.subresource,
        namespace: question.namespace,
        name: question.name,
        ..Default::default()
    });
    let status = match subject {
        None => {
            review(
                client,
                AUTHORIZATION,
                "selfsubjectaccessreviews",
                &SelfSubjectAccessReview {
                    spec: SelfSubjectAccessReviewSpec {
                        resource_attributes,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            )
            .await?
            .status
        }
        Some(subject) => {
            review(
                client,
                AUTHORIZATION,
                "subjectaccessreviews",
                &SubjectAccessReview {
                    spec: SubjectAccessReviewSpec {
                        resource_attributes,
                        user: Some(subject.user),
                        groups: Some(subject.groups),
                        ..Default::default()
                    },
                    ..Default::default()
                },
            )
            .await?
            .status
        }
    };
    let SubjectAccessReviewStatus {
        allowed,
        reason,
        evaluation_error,
        ..
    } = status.ok_or((None, "the cluster returned no decision".to_owned()))?;
    Ok(Decision {
        allowed,
        reason: reason.unwrap_or_default(),
        evaluation_error: evaluation_error.unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::convert::Infallible;
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use serde_json::{Value, json};
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::cluster::{DEV_CONTEXT, KubeconfigSource, connect};
    use crate::operations::{OperationLog, Recorder};

    type Answers = HashMap<&'static str, (u16, Value)>;
    type Requests = Arc<Mutex<Vec<(String, Value)>>>;

    /// Returns the answer decided per "method and end of path" and keeps the received requests.
    #[derive(Clone)]
    struct Server {
        answers: Arc<Answers>,
        requests: Requests,
    }

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = Infallible;
        type Future =
            std::pin::Pin<Box<dyn Future<Output = Result<Self::Response, Infallible>> + Send>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let server = self.clone();
            Box::pin(async move {
                let last = request.uri().path().rsplit('/').next().unwrap_or_default();
                let line = format!("{} {last}", request.method());
                let (status, answer) = server.answers[line.as_str()].clone();
                let sent = request.into_body().collect_bytes().await.unwrap();
                let sent = serde_json::from_slice(&sent).unwrap_or(Value::Null);
                server.requests.lock().unwrap().push((line, sent));
                Ok(http::Response::builder()
                    .status(status)
                    .body(kube::client::Body::from(answer.to_string().into_bytes()))
                    .unwrap())
            })
        }
    }

    /// A Client with decided answers, the received requests and the operation record.
    fn cluster(answers: Answers) -> (Client, Requests, Arc<OperationLog>) {
        let requests = Arc::default();
        let log = Arc::new(OperationLog::default());
        let recorder = Recorder::new(log.clone(), "dev", &"https://k3s:6443".parse().unwrap());
        let server = Server {
            answers: Arc::new(answers),
            requests: Arc::clone(&requests),
        };
        (
            Client::new(recorder.layer(server), "default"),
            requests,
            log,
        )
    }

    fn kinds(names: &[&str]) -> (u16, Value) {
        let resources: Vec<Value> = names
            .iter()
            .map(|name| {
                json!({ "name": name, "singularName": "", "namespaced": false, "kind": "K", "verbs": ["create"] })
            })
            .collect();
        (
            200,
            json!({ "kind": "APIResourceList", "groupVersion": AUTHENTICATION, "resources": resources }),
        )
    }

    fn question(verb: &str, resource: &str, namespace: Option<&str>) -> AccessQuestion {
        AccessQuestion {
            verb: verb.into(),
            resource: resource.into(),
            namespace: namespace.map(str::to_owned),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn returns_the_identity_as_received_and_records_it_as_a_non_change_request() {
        let user = json!({
            "username": "alice@example.com", "uid": "42", "groups": ["dev", "system:authenticated"],
            "extra": { "authentication.kubernetes.io/credential-id": ["JTI=1"] },
        });
        let (client, _, log) = cluster(HashMap::from([
            ("GET v1", kinds(&["tokenreviews", "selfsubjectreviews"])),
            (
                "POST selfsubjectreviews",
                (201, json!({ "status": { "userInfo": user } })),
            ),
        ]));
        let mut expected = user.clone();
        expected["supported"] = json!(true);
        assert_eq!(
            serde_json::to_value(identity(&client).await.unwrap()).unwrap(),
            expected
        );
        let entries = log.entries();
        assert_eq!(entries[1].action, "POST");
        assert_eq!(entries[1].purpose, Some(Purpose::Review));
        // The body and the answer are not recorded.
        assert!(!serde_json::to_string(&entries).unwrap().contains("alice"));
    }

    #[tokio::test]
    async fn does_not_query_a_server_without_the_identity_api() {
        let (client, requests, _) = cluster(HashMap::from([("GET v1", kinds(&["tokenreviews"]))]));
        assert_eq!(identity(&client).await.unwrap(), Identity::default());
        assert_eq!(requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn answers_that_cannot_list_all_rules_or_failed_to_evaluate_are_incomplete() {
        for (extra, incomplete) in [
            (json!({}), false),
            (json!({ "incomplete": true }), true),
            (
                json!({ "evaluationError": "webhook authorizer does not support user rule resolution" }),
                true,
            ),
        ] {
            let mut status = json!({
                "incomplete": false, "nonResourceRules": [],
                "resourceRules": [{ "verbs": ["get"], "apiGroups": [""], "resources": ["pods"] }],
            });
            for (key, value) in extra.as_object().unwrap() {
                status[key] = value.clone();
            }
            let (client, requests, _) = cluster(HashMap::from([(
                "POST selfsubjectrulesreviews",
                (201, json!({ "spec": {}, "status": status })),
            )]));
            assert_eq!(
                serde_json::to_value(rules(&client, Some("shop".into())).await.unwrap()).unwrap(),
                json!({
                    "incomplete": incomplete,
                    "rules": [{ "verbs": ["get"], "apiGroups": [""], "resources": ["pods"], "resourceNames": [] }],
                })
            );
            // Cluster-wide rules are asked in a nonexistent namespace.
            rules(&client, None).await.unwrap();
            let requests = requests.lock().unwrap();
            assert_eq!(requests[0].1["spec"]["namespace"], "shop");
            assert_eq!(requests[1].1["spec"]["namespace"], NO_NAMESPACE);
        }
    }

    #[tokio::test]
    async fn asks_in_different_places_for_yourself_and_for_others() {
        let status = |status: Value| (201, json!({ "spec": {}, "status": status }));
        let (client, requests, _) = cluster(HashMap::from([
            (
                "POST selfsubjectaccessreviews",
                status(json!({ "allowed": true, "reason": "RBAC: allowed" })),
            ),
            (
                "POST subjectaccessreviews",
                status(json!({ "allowed": false, "evaluationError": "webhook timed out" })),
            ),
        ]));
        let own = decide(&client, question("list", "pods", Some("shop")), None).await;
        assert_eq!(
            own.unwrap(),
            Decision {
                allowed: true,
                reason: "RBAC: allowed".into(),
                evaluation_error: String::new(),
            }
        );
        let subject = ReviewSubject {
            user: "system:serviceaccount:shop:web".into(),
            groups: vec!["system:serviceaccounts".into()],
        };
        let other = decide(&client, question("list", "nodes", None), Some(subject)).await;
        assert_eq!(other.unwrap().evaluation_error, "webhook timed out");
        let requests = requests.lock().unwrap();
        assert_eq!(
            requests[0].1["spec"],
            json!({ "resourceAttributes": { "verb": "list", "group": "", "resource": "pods", "namespace": "shop" } })
        );
        assert_eq!(
            requests[1].1["spec"],
            json!({
                "resourceAttributes": { "verb": "list", "group": "", "resource": "nodes" },
                "user": "system:serviceaccount:shop:web", "groups": ["system:serviceaccounts"],
            })
        );
    }

    #[tokio::test]
    async fn returns_the_code_and_reason_when_rejected() {
        let (client, _, _) = cluster(HashMap::from([(
            "POST selfsubjectrulesreviews",
            (
                403,
                json!({ "kind": "Status", "status": "Failure", "message": "no", "code": 403 }),
            ),
        )]));
        assert_eq!(
            rules(&client, None).await.unwrap_err(),
            (Some(403), "no".into())
        );
    }

    #[test]
    #[ignore = "requires the development cluster started with make up"]
    fn on_the_dev_cluster_reads_identity_rules_and_permissions() {
        tauri::async_runtime::block_on(async {
            let (client, _) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &Arc::default())
                .await
                .unwrap();
            let me = identity(&client).await.unwrap();
            assert!(me.supported);
            assert_eq!(me.username, "system:admin");
            assert!(me.groups.contains(&"system:masters".to_owned()));
            let own = rules(&client, None).await.unwrap();
            assert!(!own.incomplete);
            assert!(
                own.rules
                    .iter()
                    .any(|rule| rule.verbs == ["*"] && rule.resources == ["*"])
            );
            let mine = decide(&client, question("delete", "nodes", None), None).await;
            assert!(mine.unwrap().allowed);
            let nobody = ReviewSubject {
                user: "stelaro-nobody".into(),
                groups: vec!["system:authenticated".into()],
            };
            let theirs = decide(&client, question("delete", "nodes", None), Some(nobody)).await;
            assert!(!theirs.unwrap().allowed);
        });
    }
}
