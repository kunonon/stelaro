//! Collects how resources of the same kind write a given field. Both excluding values that could be
//! secrets and counting are done here, and only the values of the field and the names are passed to
//! the UI.

use std::collections::{BTreeMap, BTreeSet};

use kube::Client;
use kube::api::ListParams;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::Connections;
use crate::cluster::{self, Page, PageForm, PageMeta, PagesEnd};
use crate::read::ReadOutcome;

/// Number of distinct values passed to the UI. The most frequent are kept.
const MAX_VALUES: usize = 50;
/// Number of resources whose names are passed per value.
const MAX_NAMES: usize = 5;
/// Values longer than this, and multi-line values, are not listed (they are meant to be picked and
/// copied as one line).
const MAX_LENGTH: usize = 500;
/// The whole previously applied body that kubectl apply leaves.
const LAST_APPLIED: &str = "kubectl.kubernetes.io/last-applied-configuration";

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FieldExamples {
    /// Most frequent first.
    values: Vec<FieldExample>,
    /// Number of distinct values that did not fit in MAX_VALUES and were not passed.
    more: usize,
    /// Number of values not passed because their name or shape looks secret.
    withheld: usize,
    /// Number of values not passed because they are long or multi-line.
    long: usize,
    /// Number of resources read.
    read: usize,
    /// Whether it was cut off at the list limit.
    truncated: bool,
    /// Why the continuation could not be read. Only what was read is counted.
    incomplete: Option<String>,
    /// The range read. None means all namespaces.
    namespace: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FieldExample {
    /// The key, when a group of labels and annotations was read.
    key: Option<String>,
    value: Value,
    /// Number of resources using this value.
    count: usize,
    /// Up to MAX_NAMES of them.
    names: Vec<ExampleName>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ExampleName {
    namespace: Option<String>,
    name: String,
}

#[derive(Deserialize)]
struct ObjectPage {
    #[serde(default)]
    metadata: PageMeta,
    items: Option<Vec<Value>>,
}

impl Page for ObjectPage {
    fn meta(&self) -> &PageMeta {
        &self.metadata
    }

    fn len(&self) -> usize {
        self.items.as_ref().map_or(0, Vec::len)
    }
}

/// Collects the values of a field from resources of the same kind. path is the route to the field,
/// with `*` for positions in a list. If all namespaces cannot be read (403), reads only inside
/// namespace. It only reads, so it can be used while readonly. Fields that are not covered are
/// refused with a reason, without sending a request.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn field_examples(
    connections: State<'_, Connections>,
    connection_id: String,
    group: String,
    version: String,
    plural: String,
    namespace: Option<String>,
    path: Vec<String>,
) -> Result<ReadOutcome<FieldExamples>, String> {
    let client = connections.client(&connection_id)?;
    examples(
        &client,
        &group,
        &version,
        &plural,
        namespace.as_deref(),
        &path,
    )
    .await
}

async fn examples(
    client: &Client,
    group: &str,
    version: &str,
    plural: &str,
    namespace: Option<&str>,
    path: &[String],
) -> Result<ReadOutcome<FieldExamples>, String> {
    if let Some(reason) = refusal(group, plural, path) {
        return Err(reason.to_owned());
    }
    let everywhere = cluster::collection_path(group, version, plural, None)?;
    let within = namespace
        .map(|namespace| cluster::collection_path(group, version, plural, Some(namespace)))
        .transpose()?;
    let read = match (collect(client, &everywhere, path).await, within) {
        (Err((Some(403), _)), Some(within)) => {
            collect(client, &within, path)
                .await
                .map(|examples| FieldExamples {
                    namespace: namespace.map(str::to_owned),
                    ..examples
                })
        }
        (read, _) => read,
    };
    Ok(ReadOutcome::of(read, |examples| examples))
}

/// Why to refuse without reading values. Fields that would be secrets if read, and fields that are
/// not a single value.
fn refusal(group: &str, plural: &str, path: &[String]) -> Option<&'static str> {
    let last = path.last().map(String::as_str);
    if group.is_empty() && plural == "secrets" {
        return Some("Examples are not available for Secrets, because their values are secret");
    }
    if last == Some(LAST_APPLIED) {
        return Some(
            "Examples are not available for this annotation, because it is a copy of the whole manifest",
        );
    }
    if holds_environment(path) {
        return Some(
            "Examples are not available for the values of environment variables, because they can hold secrets",
        );
    }
    match last {
        None | Some("*") => Some(NOT_SINGLE),
        Some(_) => None,
    }
}

const NOT_SINGLE: &str = "Examples are available only for single values, labels and annotations";

/// Whether it is the name of a field that lists environment variables. Ignores case and the
/// difference between - and _.
pub(crate) fn is_environment_key(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().replace(['-', '_'], "").as_str(),
        "env"
            | "envs"
            | "envvars"
            | "envvariables"
            | "environment"
            | "environmentvariables"
            | "extraenv"
            | "extraenvs"
            | "extraenvvars"
    )
}

/// Whether it is an environment variable value. Under env, everything other than names and
/// references (valueFrom) is treated as values (in CRDs env can be a map).
fn holds_environment(path: &[String]) -> bool {
    let Some(at) = path.iter().position(|key| is_environment_key(key)) else {
        return false;
    };
    let below = &path[at + 1..];
    let last = below.last().map(String::as_str);
    !matches!(last, None | Some("*" | "name")) && !below.iter().any(|key| key == "valueFrom")
}

/// Whether it is the name of a field whose value should not be written in plain text. The same
/// rules as SECRET_NAME in the UI's secret-values.ts, plus HTTP authentication headers.
pub(crate) fn is_secret_name(name: &str) -> bool {
    // The shell's working directory.
    if matches!(name, "PWD" | "OLDPWD") {
        return false;
    }
    let name = name.to_ascii_lowercase();
    let joined: String = name
        .chars()
        .filter(|character| !matches!(character, '-' | '_'))
        .collect();
    let named = [
        "password",
        "passwd",
        "passphrase",
        "secret",
        "token",
        "credential",
        "apikey",
        "privatekey",
        "accesskey",
        "accountkey",
        "encryptionkey",
        "pwd",
        "authorization",
        "cookie",
    ]
    .iter()
    .any(|word| joined.contains(word))
        || name
            .strip_suffix("pass")
            .is_some_and(|rest| !rest.ends_with(|before: char| before.is_ascii_alphanumeric()));
    named && !is_pointer_name(&name)
}

/// Whether it is a name pointing to a location or reference rather than the secret itself.
pub(crate) fn is_pointer_name(name: &str) -> bool {
    let joined = name.to_ascii_lowercase().replace(['-', '_'], "");
    ["file", "path", "url", "uri", "ref", "name", "keyid"]
        .iter()
        .any(|word| joined.ends_with(word))
}

/// Whether the value's shape looks secret. A URL containing a username and password.
pub(crate) fn is_secret_text(text: &str) -> bool {
    text.split_once("://").is_some_and(|(_, rest)| {
        rest.split(['/', '?', '#', ' '])
            .next()
            .and_then(|authority| authority.rsplit_once('@'))
            .is_some_and(|(user, _)| user.contains(':'))
    })
}

/// Values found from one resource.
#[derive(Default)]
struct Found {
    /// The key (only when a group was read) and the value as a JSON string. Identical values are
    /// merged into one.
    values: BTreeSet<(Option<String>, String)>,
    withheld: usize,
    long: usize,
}

impl Found {
    fn add(&mut self, key: Option<&str>, name: &str, value: &Value) {
        match value {
            // Booleans and numbers are not secrets even if the name looks secret (such as
            // automountServiceAccountToken).
            Value::Bool(_) | Value::Number(_) => {}
            Value::String(text) if is_secret_name(name) || is_secret_text(text) => {
                self.withheld += 1;
                return;
            }
            Value::String(text) if text.len() > MAX_LENGTH || text.contains('\n') => {
                self.long += 1;
                return;
            }
            Value::String(_) => {}
            _ => return,
        }
        self.values
            .insert((key.map(str::to_owned), value.to_string()));
    }

    /// Follows the rest of the route. In a list, `*` matches every element.
    fn walk(&mut self, value: &Value, path: &[String], name: &str) {
        let Some((key, rest)) = path.split_first() else {
            return match value {
                Value::Object(pairs) if is_pairs(name) => pairs
                    .iter()
                    .filter(|(key, _)| *key != LAST_APPLIED)
                    .for_each(|(key, value)| self.add(Some(key), key, value)),
                value => self.add(None, name, value),
            };
        };
        match value {
            Value::Array(items) if key == "*" => {
                items.iter().for_each(|item| self.walk(item, rest, name));
            }
            Value::Object(fields) => {
                let Some(field) = fields.get(key) else {
                    return;
                };
                // The value of { name: Authorization, value: … } is judged by name.
                let named = fields.get("name").and_then(Value::as_str);
                self.walk(field, rest, named.filter(|_| key == "value").unwrap_or(key));
            }
            _ => {}
        }
    }
}

/// Name of a group that lists key and value pairs.
fn is_pairs(name: &str) -> bool {
    matches!(name, "labels" | "annotations" | "matchLabels")
}

async fn collect(
    client: &Client,
    path: &str,
    field: &[String],
) -> Result<FieldExamples, (Option<u16>, String)> {
    let mut examples: BTreeMap<(Option<String>, String), (usize, Vec<ExampleName>)> =
        BTreeMap::new();
    let (mut withheld, mut long) = (0, 0);
    // Extract only the values page by page, without holding the resource bodies.
    let (pages, end, _) = cluster::read_pages_code(
        client,
        path,
        &ListParams::default(),
        PageForm::Objects,
        &|_| {},
        |page: ObjectPage| {
            let items = page.items.unwrap_or_default();
            for item in &items {
                let mut found = Found::default();
                found.walk(item, field, "");
                withheld += found.withheld;
                long += found.long;
                for value in found.values {
                    let (count, names) = examples.entry(value).or_default();
                    *count += 1;
                    if names.len() < MAX_NAMES {
                        let text = |key: &str| item["metadata"][key].as_str().map(str::to_owned);
                        names.push(ExampleName {
                            namespace: text("namespace"),
                            name: text("name").unwrap_or_default(),
                        });
                    }
                }
            }
            Ok(items.len())
        },
    )
    .await?;
    let mut values: Vec<FieldExample> = examples
        .into_iter()
        .map(|((key, value), (count, names))| FieldExample {
            key,
            value: serde_json::from_str(&value).unwrap_or_default(),
            count,
            names,
        })
        .collect();
    // While counts are equal, keep the BTreeMap order (by key and value).
    values.sort_by_key(|example| std::cmp::Reverse(example.count));
    let more = values.len().saturating_sub(MAX_VALUES);
    values.truncate(MAX_VALUES);
    Ok(FieldExamples {
        values,
        more,
        withheld,
        long,
        read: pages.into_iter().sum(),
        truncated: end == PagesEnd::Capped,
        incomplete: match end {
            PagesEnd::Broken(reason) => Some(reason),
            _ => None,
        },
        namespace: None,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::task::{Context, Poll};

    use serde_json::json;
    use tower_service::Service;

    use super::*;
    use crate::operations::BoxError;

    type Answer = fn(&str) -> Result<Value, u16>;

    /// An API server that decides the answer from the URL and records the URLs received.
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
                Err(code) => (
                    code,
                    json!({ "kind": "Status", "status": "Failure", "code": code, "message": "no" }),
                ),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(code)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn read(
        answer: Answer,
        plural: &str,
        namespace: Option<&str>,
        path: &str,
    ) -> (Result<ReadOutcome<FieldExamples>, String>, Vec<String>) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let path: Vec<String> = path.split('/').map(str::to_owned).collect();
        let read = tauri::async_runtime::block_on(async {
            let client = Client::new(Server(answer, requests.clone()), "default");
            examples(&client, "", "v1", plural, namespace, &path).await
        });
        let requests = requests.lock().unwrap().clone();
        (read, requests)
    }

    fn found(read: Result<ReadOutcome<FieldExamples>, String>) -> FieldExamples {
        match read {
            Ok(ReadOutcome::Read { value, .. }) => value,
            refused => panic!("should be readable: {refused:?}"),
        }
    }

    fn pod(name: &str, images: &[&str]) -> Value {
        json!({
            "metadata": {
                "name": name, "namespace": "shop",
                "labels": { "app": "web", "name": name },
                "annotations": {
                    "example.com/team": "web",
                    "example.com/api-token": "s3cr3t-annotation",
                    "kubectl.kubernetes.io/last-applied-configuration": "{\"s3cr3t\":1}"
                }
            },
            "spec": {
                "automountServiceAccountToken": false,
                "password": "s3cr3t-field",
                "source": if name == "a" { "https://user:s3cr3t@example.com/x" } else { "https://example.com/@x" },
                "script": "one\ntwo",
                "containers": images.iter().map(|image| json!({
                    "image": image,
                    "args": ["--password=s3cr3t"],
                    "env": [{ "name": "A", "value": "s3cr3t-env" }],
                    "headers": [
                        { "name": "Authorization", "value": "s3cr3t-header" },
                        { "name": "X-Kind", "value": "plain" }
                    ]
                })).collect::<Vec<_>>()
            }
        })
    }

    fn pods(uri: &str) -> Result<Value, u16> {
        Ok(if uri.contains("continue=next") {
            json!({ "metadata": {}, "items": [pod("c", &["nginx"])] })
        } else {
            json!({ "metadata": { "continue": "next" }, "items": [
                pod("a", &["busybox", "nginx", "nginx"]),
                pod("b", &["redis"])
            ] })
        })
    }

    fn shown(examples: &FieldExamples) -> Vec<(Option<&str>, String, usize)> {
        examples
            .values
            .iter()
            .map(|example| {
                (
                    example.key.as_deref(),
                    example.value.to_string(),
                    example.count,
                )
            })
            .collect()
    }

    #[test]
    fn orders_values_by_the_number_of_resources_using_them() {
        let (result, requests) = read(pods, "pods", None, "spec/containers/*/image");
        let examples = found(result);
        assert_eq!(requests.len(), 2);
        // Even if one Pod has the same value twice, it counts once.
        assert_eq!(
            shown(&examples),
            [
                (None, "\"nginx\"".to_owned(), 2),
                (None, "\"busybox\"".to_owned(), 1),
                (None, "\"redis\"".to_owned(), 1),
            ]
        );
        assert_eq!(
            examples.values[0].names,
            ["a", "c"].map(|name| ExampleName {
                namespace: Some("shop".into()),
                name: name.into()
            })
        );
        assert_eq!((examples.read, examples.truncated), (3, false));
        assert_eq!(examples.namespace, None);
    }

    #[test]
    fn label_and_annotation_groups_are_returned_as_key_and_value_pairs() {
        let examples = found(read(pods, "pods", None, "metadata/labels").0);
        assert_eq!(shown(&examples)[0], (Some("app"), "\"web\"".to_owned(), 3));
        let examples = found(read(pods, "pods", None, "metadata/annotations").0);
        assert_eq!(
            shown(&examples),
            [(Some("example.com/team"), "\"web\"".to_owned(), 3)]
        );
        assert_eq!(examples.withheld, 3);
        // Other groups are not a single value, so they are not returned.
        assert!(found(read(pods, "pods", None, "spec").0).values.is_empty());
    }

    #[test]
    fn values_that_could_be_secrets_are_excluded_before_sending_requests_or_while_counting() {
        for (plural, path) in [
            ("secrets", "data/password"),
            ("secrets", "metadata/labels"),
            ("pods", "spec/containers/*/env/*/value"),
            ("pods", "spec/env/PLAIN"),
            (
                "pods",
                "metadata/annotations/kubectl.kubernetes.io~last-applied",
            ),
            ("pods", "spec/containers/*/args/*"),
        ] {
            // An annotation whose key contains / cannot be passed split, so fix it here.
            let path: Vec<String> = path
                .split('/')
                .map(|key| match key.contains("~last") {
                    true => LAST_APPLIED.to_owned(),
                    false => key.to_owned(),
                })
                .collect();
            assert!(refusal("", plural, &path).is_some(), "{plural} {path:?}");
        }
        for path in [
            "spec/password",
            "spec/source",
            "spec/containers/*/headers/*/value",
        ] {
            let examples = found(read(pods, "pods", None, path).0);
            assert!(examples.withheld > 0, "{path}");
            assert!(
                !format!("{examples:?}").contains("s3cr3t"),
                "{path}: {examples:?}"
            );
        }
        // Non-secrets remain.
        assert_eq!(
            shown(&found(
                read(pods, "pods", None, "spec/containers/*/headers/*/value").0
            )),
            [(None, "\"plain\"".to_owned(), 3)]
        );
        assert_eq!(
            shown(&found(
                read(pods, "pods", None, "spec/automountServiceAccountToken").0
            )),
            [(None, "false".to_owned(), 3)]
        );
        let env = |path: &str| {
            let path: Vec<String> = path.split('/').map(str::to_owned).collect();
            refusal("", "pods", &path)
        };
        assert_eq!(env("spec/containers/*/env/*/name"), None);
        assert_eq!(
            env("spec/containers/*/env/*/valueFrom/secretKeyRef/key"),
            None
        );
    }

    #[test]
    fn multi_line_values_are_counted_but_not_listed() {
        let examples = found(read(pods, "pods", None, "spec/script").0);
        assert_eq!((examples.values.len(), examples.long), (0, 3));
    }

    #[test]
    fn when_all_namespaces_is_refused_reads_only_that_namespace() {
        let answer: Answer = |uri| match uri.contains("/namespaces/shop/") {
            true => Ok(json!({ "metadata": {}, "items": [pod("a", &["nginx"])] })),
            false => Err(403),
        };
        let (result, requests) = read(answer, "pods", Some("shop"), "spec/containers/*/image");
        let examples = found(result);
        assert_eq!(requests.len(), 2);
        assert_eq!(examples.namespace.as_deref(), Some("shop"));
        assert_eq!(examples.values.len(), 1);
        // If there is no namespace to read, return the API server's reason.
        assert!(matches!(
            read(answer, "pods", None, "spec/containers/*/image").0,
            Ok(ReadOutcome::Refused {
                code: Some(403),
                ..
            })
        ));
    }

    #[test]
    fn when_reading_fails_partway_returns_what_was_read_and_the_reason() {
        let answer: Answer = |uri| match uri.contains("continue=next") {
            true => Err(500),
            false => pods(uri),
        };
        let examples = found(read(answer, "pods", None, "spec/containers/*/image").0);
        assert_eq!((examples.read, examples.incomplete.is_some()), (2, true));
    }
}
