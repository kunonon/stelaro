//! Reads the Secrets of Helm releases. The body is gzip-compressed JSON, and values and the
//! manifest contain secrets in plain text. Except when the user presses Reveal (reveal), they are
//! returned redacted. The reason for a decoding failure is a fixed message, because serde_json and
//! serde-saphyr error messages include excerpts of the body.

use std::collections::HashMap;
use std::io::Read;

use flate2::read::GzDecoder;
use k8s_openapi::ByteString;
use kube::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;

use crate::Connections;
use crate::cluster::ResourceRef;
use crate::examples::{is_pointer_name, is_secret_name, is_secret_text};
use crate::read::{ReadOutcome, fetch};

/// Upper limit on the size after decoding. A Secret is at most about 1 MB, so an ordinary release
/// fits in a few MB.
const MAX_BYTES: u64 = 32 * 1024 * 1024;

const NOT_A_RELEASE: &str = "the Secret is not a Helm release";
const NOT_BASE64: &str = "the release data is missing or is not valid base64";
const NOT_GZIP: &str = "the release data could not be decompressed";
const TOO_LARGE: &str = "the release is larger than 32 MiB when decompressed";
const NOT_EXPECTED: &str = "the release data is not in the expected format";

/// The same string as in the UI's domain/secret-values.ts.
pub(crate) const HIDDEN: &str = "<hidden>";
const HIDDEN_CHANGED: &str = "<hidden, changed>";

const LAST_APPLIED: &str = "kubectl.kubernetes.io/last-applied-configuration";

// Only the fields used from the release body. Templates and files are skipped.
#[derive(Deserialize)]
struct Release {
    #[serde(default)]
    namespace: String,
    info: Option<Info>,
    chart: Option<ChartFiles>,
    config: Option<Value>,
    manifest: Option<String>,
    hooks: Option<Vec<Hook>>,
}

#[derive(Deserialize)]
struct Info {
    description: Option<String>,
}

#[derive(Deserialize)]
struct ChartFiles {
    metadata: Option<Chart>,
}

#[derive(Deserialize)]
struct Hook {
    manifest: Option<String>,
    events: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Chart {
    #[serde(default)]
    name: String,
    #[serde(default)]
    version: String,
    app_version: Option<String>,
}

/// Either the content or the problem of a release that was read. problem is why the contents could
/// not be decoded although the release was read.
#[derive(Serialize)]
pub struct Decoded<T> {
    content: Option<T>,
    problem: Option<String>,
}

impl<T> From<Result<T, String>> for Decoded<T> {
    fn from(result: Result<T, String>) -> Self {
        match result {
            Ok(content) => Self {
                content: Some(content),
                problem: None,
            },
            Err(problem) => Self {
                content: None,
                problem: Some(problem),
            },
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Content {
    /// The namespace the release was installed into. It can differ from where the Secret is.
    namespace: String,
    chart: Option<Chart>,
    description: String,
    /// The values passed. None if none were passed.
    values: Option<Value>,
    resources: Vec<Resource>,
    /// Number of documents in the manifest that could not be decoded.
    unparsed: usize,
}

/// A resource the release created. namespace is None if not written in the manifest.
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Resource {
    api_version: String,
    kind: String,
    namespace: Option<String>,
    name: String,
    /// For a hook, when it runs.
    hook: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct Comparison {
    values: [Option<Value>; 2],
    changes: Vec<Change>,
    unchanged: usize,
    unparsed: [usize; 2],
}

/// If it exists on only one side, the other is None.
#[derive(Serialize)]
struct Change {
    resource: Resource,
    before: Option<Value>,
    after: Option<Value>,
}

/// Reads only the chart name and version of releases. The list calls this for each release, so the
/// manifest is not decoded.
#[tauri::command]
pub async fn helm_chart(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    secret: String,
) -> Result<ReadOutcome<Decoded<Chart>>, String> {
    let client = connections.client(&connection_id)?;
    chart(&client, namespace, secret).await
}

/// Contents of one revision of a release. Except with reveal, values and secrets are redacted.
#[tauri::command]
pub async fn helm_release(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    secret: String,
    reveal: bool,
) -> Result<ReadOutcome<Decoded<Content>>, String> {
    let client = connections.client(&connection_id)?;
    content(&client, namespace, secret, reveal).await
}

/// Differences between two revisions in values and created resources. Except with reveal, values
/// stay redacted and only the fact of a change is shown.
#[tauri::command]
pub async fn helm_compare(
    connections: State<'_, Connections>,
    connection_id: String,
    namespace: String,
    from: String,
    to: String,
    reveal: bool,
) -> Result<ReadOutcome<Decoded<Comparison>>, String> {
    let client = connections.client(&connection_id)?;
    compare(&client, namespace, from, to, reveal).await
}

async fn chart(
    client: &Client,
    namespace: String,
    secret: String,
) -> Result<ReadOutcome<Decoded<Chart>>, String> {
    let read = fetch(client, &secret_ref(namespace, secret)).await?;
    decoding(read, |object| {
        release_of(&object)?
            .chart
            .and_then(|chart| chart.metadata)
            .ok_or_else(|| NOT_EXPECTED.into())
    })
    .await
}

async fn content(
    client: &Client,
    namespace: String,
    secret: String,
    reveal: bool,
) -> Result<ReadOutcome<Decoded<Content>>, String> {
    let read = fetch(client, &secret_ref(namespace, secret)).await?;
    decoding(read, move |object| {
        Ok(content_of(release_of(&object)?, reveal))
    })
    .await
}

async fn compare(
    client: &Client,
    namespace: String,
    from: String,
    to: String,
    reveal: bool,
) -> Result<ReadOutcome<Decoded<Comparison>>, String> {
    let (before, after) = (
        secret_ref(namespace.clone(), from.clone()),
        secret_ref(namespace, to.clone()),
    );
    let (before, after) = futures::try_join!(fetch(client, &before), fetch(client, &after))?;
    let read = before.and_then(|before| Ok((before, after?)));
    decoding(read, move |(before, after)| {
        let side = |object: &Value, name: &str| {
            release_of(object).map_err(|problem| format!("{name}: {problem}"))
        };
        Ok(comparison_of(
            side(&before, &from)?,
            side(&after, &to)?,
            reveal,
        ))
    })
    .await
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

/// Decoding takes time, so do it where it does not block other work.
async fn decoding<R: Send + 'static, T: Send + 'static>(
    read: Result<R, (Option<u16>, String)>,
    decode: impl FnOnce(R) -> Result<T, String> + Send + 'static,
) -> Result<ReadOutcome<Decoded<T>>, String> {
    let read = match read {
        Ok(object) => Ok(
            tauri::async_runtime::spawn_blocking(move || decode(object).into())
                .await
                .map_err(|_| NOT_EXPECTED.to_owned())?,
        ),
        Err(refused) => Err(refused),
    };
    Ok(ReadOutcome::of(read, |decoded| decoded))
}

/// Extracts the release from the Secret body. A Secret of another type is refused so that its
/// values cannot be read through this path.
fn release_of(secret: &Value) -> Result<Release, String> {
    release_within(secret, MAX_BYTES)
}

fn release_within(secret: &Value, max: u64) -> Result<Release, String> {
    if secret.get("type").and_then(Value::as_str) != Some("helm.sh/release.v1") {
        return Err(NOT_A_RELEASE.into());
    }
    // Inside the base64 of the Secret data there is one more layer of base64 added by Helm.
    let bytes = secret
        .pointer("/data/release")
        .and_then(Value::as_str)
        .and_then(decoded)
        .and_then(|inner| decoded(std::str::from_utf8(&inner).ok()?.trim()))
        .ok_or(NOT_BASE64)?;
    let json = if bytes.starts_with(&[0x1f, 0x8b, 0x08]) {
        let mut json = Vec::new();
        GzDecoder::new(bytes.as_slice())
            .take(max + 1)
            .read_to_end(&mut json)
            .map_err(|_| NOT_GZIP)?;
        json
    } else {
        // Old Helm does not compress.
        bytes
    };
    if json.len() as u64 > max {
        return Err(TOO_LARGE.into());
    }
    serde_json::from_slice(&json).map_err(|_| NOT_EXPECTED.into())
}

pub(crate) fn decoded(text: &str) -> Option<Vec<u8>> {
    let ByteString(bytes) = serde_json::from_value(json!(text)).ok()?;
    Some(bytes)
}

fn encoded(text: &str) -> String {
    match json!(ByteString(text.as_bytes().to_vec())) {
        Value::String(encoded) => encoded,
        _ => String::new(),
    }
}

/// The decoded manifest. values is None if not passed or empty.
struct Parsed {
    namespace: String,
    chart: Option<Chart>,
    description: String,
    values: Option<Value>,
    objects: Vec<(Resource, Value)>,
    unparsed: usize,
}

impl From<Release> for Parsed {
    fn from(release: Release) -> Self {
        let mut objects = Vec::new();
        let mut unparsed = 0;
        let hooks = release.hooks.unwrap_or_default();
        let manifests = std::iter::once((release.manifest, None)).chain(
            hooks
                .into_iter()
                .map(|hook| (hook.manifest, Some(hook.events.unwrap_or_default()))),
        );
        for (manifest, hook) in manifests {
            let (found, failed) = objects_of(&manifest.unwrap_or_default());
            unparsed += failed;
            objects.extend(
                found
                    .into_iter()
                    .map(|object| (resource_of(&object, hook.clone()), object)),
            );
        }
        Self {
            namespace: release.namespace,
            chart: release.chart.and_then(|chart| chart.metadata),
            description: release
                .info
                .and_then(|info| info.description)
                .unwrap_or_default(),
            values: release
                .config
                .filter(|config| config.as_object().is_some_and(|values| !values.is_empty())),
            objects,
            unparsed,
        }
    }
}

/// Decodes the manifest document by document. Even if one is broken, the other documents are not
/// lost. The second value is the number of documents that could not be decoded.
fn objects_of(manifest: &str) -> (Vec<Value>, usize) {
    // An unindented `---` cannot be written inside a multi-line string, so it is always a document
    // separator.
    let mut documents = vec![String::new()];
    for line in manifest.split_inclusive('\n') {
        match line.strip_prefix("---") {
            Some(rest) if rest.is_empty() || rest.starts_with(char::is_whitespace) => {
                documents.push(rest.trim_start_matches([' ', '\t']).to_owned());
            }
            _ => documents
                .last_mut()
                .expect("starts with 1 element")
                .push_str(line),
        }
    }
    let mut objects = Vec::new();
    let mut unparsed = 0;
    for document in documents {
        // Duplicate keys and octal numbers follow how Helm reads them (the later value is used,
        // 0644 is octal).
        let options = serde_saphyr::options! {
            duplicate_keys: serde_saphyr::DuplicateKeyPolicy::LastWins,
            legacy_octal_numbers: true,
            with_snippet: false,
        };
        match serde_saphyr::from_multiple_with_options::<Value>(&document, options) {
            Ok(values) => {
                for value in values {
                    if value.is_object() {
                        flatten(value, &mut objects);
                    } else {
                        unparsed += 1;
                    }
                }
            }
            Err(_) => unparsed += 1,
        }
    }
    (objects, unparsed)
}

/// List is expanded into its contents, as Helm does. Redaction comes after expansion (so that a
/// Secret inside a List is not missed).
fn flatten(mut value: Value, objects: &mut Vec<Value>) {
    let list = text_at(&value, "/kind").ends_with("List");
    match value.get_mut("items").map(Value::take) {
        Some(Value::Array(items)) if list => {
            for item in items {
                flatten(item, objects);
            }
        }
        items => {
            if let Some(items) = items {
                value["items"] = items;
            }
            objects.push(value);
        }
    }
}

fn text_at<'a>(object: &'a Value, pointer: &str) -> &'a str {
    object
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn resource_of(object: &Value, hook: Option<Vec<String>>) -> Resource {
    let namespace = text_at(object, "/metadata/namespace");
    Resource {
        api_version: text_at(object, "/apiVersion").into(),
        kind: text_at(object, "/kind").into(),
        namespace: (!namespace.is_empty()).then(|| namespace.into()),
        name: text_at(object, "/metadata/name").into(),
        hook,
    }
}

/// With reveal, resources are not returned. They are the same as when read redacted, and decoding
/// the manifest takes the most time.
fn content_of(mut release: Release, reveal: bool) -> Content {
    if reveal {
        release.manifest = None;
        release.hooks = None;
    }
    let mut parsed = Parsed::from(release);
    if !reveal {
        parsed.description = Known::of(&parsed).description(&parsed);
        if let Some(values) = &mut parsed.values {
            hide_all(values);
        }
    }
    Content {
        namespace: parsed.namespace,
        chart: parsed.chart,
        description: parsed.description,
        values: parsed.values,
        resources: parsed
            .objects
            .into_iter()
            .map(|(resource, _)| resource)
            .collect(),
        unparsed: parsed.unparsed,
    }
}

fn comparison_of(before: Release, after: Release, reveal: bool) -> Comparison {
    let (before, after) = (Parsed::from(before), Parsed::from(after));
    // A secret of an earlier revision can also have been copied into a later revision.
    let known = Known::of(&before).and(Known::of(&after));
    let shown = |sides: [Option<Value>; 2], hide: &dyn Fn(&mut Value)| {
        if reveal {
            return sides;
        }
        let raw = sides.clone();
        let mut shown = sides;
        shown.iter_mut().flatten().for_each(hide);
        if let ([Some(before), Some(after)], [Some(shown_before), Some(shown_after)]) =
            (&raw, &mut shown)
        {
            mark_changes(before, after, shown_before, shown_after);
        }
        shown
    };
    let key = |resource: &Resource, namespace: &str| {
        let group = resource.api_version.rsplit_once('/');
        (
            group.map_or("", |(group, _)| group).to_owned(),
            resource.kind.clone(),
            // An omitted namespace goes into the release's namespace.
            resource
                .namespace
                .clone()
                .unwrap_or_else(|| namespace.into()),
            resource.name.clone(),
        )
    };
    // If the same object is written twice, match them in the order written.
    let mut olds: HashMap<_, std::collections::VecDeque<usize>> = HashMap::new();
    for (at, (resource, _)) in before.objects.iter().enumerate() {
        let key = key(resource, &before.namespace);
        olds.entry(key).or_default().push_back(at);
    }
    let mut left: Vec<Option<(Resource, Value)>> = before.objects.into_iter().map(Some).collect();
    let mut changes = Vec::new();
    let mut unchanged = 0;
    let hide = |object: &mut Value| known.hide_object(object);
    for (resource, object) in after.objects {
        let old = olds
            .get_mut(&key(&resource, &after.namespace))
            .and_then(|at| left[at.pop_front()?].take());
        if old.as_ref().is_some_and(|(_, old)| *old == object) {
            unchanged += 1;
            continue;
        }
        let [before, after] = shown([old.map(|(_, old)| old), Some(object)], &hide);
        changes.push(Change {
            resource,
            before,
            after,
        });
    }
    changes.extend(left.into_iter().flatten().map(|(resource, object)| {
        let [before, after] = shown([Some(object), None], &hide);
        Change {
            resource,
            before,
            after,
        }
    }));
    Comparison {
        values: shown([before.values, after.values], &hide_all),
        changes,
        unchanged,
        unparsed: [before.unparsed, after.unparsed],
    }
}

/// Redacts all values. Keys are kept, and those with no value (empty string and null) stay as they
/// are.
pub(crate) fn hide_all(value: &mut Value) {
    match value {
        Value::Object(fields) => fields.values_mut().for_each(hide_all),
        Value::Array(items) => items.iter_mut().for_each(hide_all),
        Value::Null => {}
        Value::String(text) if text.is_empty() => {}
        value => *value = HIDDEN.into(),
    }
}

/// Values known to be secret. Used to find copies written in places without a name.
#[derive(Default)]
struct Known {
    /// Values of 6 characters or more, and their base64. Longest first.
    long: Vec<String>,
    /// Short values. They also match parts of other words, so they are used only when deciding
    /// whether to redact a whole description.
    short: Vec<String>,
}

impl Known {
    fn of(parsed: &Parsed) -> Self {
        let mut known = Self::default();
        if let Some(values) = &parsed.values {
            known.gather(values, false);
        }
        for (_, object) in &parsed.objects {
            if !is_core_secret(object) {
                continue;
            }
            let fields = |key: &str| {
                let values = object.get(key).and_then(Value::as_object);
                values.into_iter().flatten().filter_map(|(key, value)| {
                    // Usernames and host names commonly appear in image names and the like.
                    (!is_plain_name(key)).then(|| value.as_str()).flatten()
                })
            };
            for text in fields("stringData") {
                known.add(text);
            }
            for text in fields("data") {
                if let Some(text) = decoded(text).and_then(|bytes| String::from_utf8(bytes).ok()) {
                    known.add(&text);
                }
            }
        }
        known.sorted()
    }

    fn and(mut self, other: Self) -> Self {
        self.long.extend(other.long);
        self.short.extend(other.short);
        self.sorted()
    }

    /// Replace long values first. If a short value matched first, the rest of a long value would be
    /// visible.
    fn sorted(mut self) -> Self {
        self.long
            .sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        self.long.dedup();
        self
    }

    /// Collects the values in values that are under secret-looking names.
    fn gather(&mut self, value: &Value, inside: bool) {
        match value {
            Value::Object(fields) => {
                let named = fields.get("name").and_then(Value::as_str);
                for (key, value) in fields {
                    let name = named.filter(|_| key == "value").unwrap_or(key);
                    let secret = is_secret_name(name) && !refers(name);
                    self.gather(value, secret || (inside && !is_plain_name(key)));
                }
            }
            Value::Array(items) => {
                for item in items {
                    self.gather(item, inside);
                }
            }
            Value::String(text) if inside => self.add(text),
            Value::Number(number) if inside => self.add(&number.to_string()),
            _ => {}
        }
    }

    fn add(&mut self, text: &str) {
        let text = text.trim();
        if text.chars().count() >= 6 {
            self.long.push(encoded(text));
            self.long.push(text.to_owned());
        } else if !text.is_empty() {
            self.short.push(text.to_owned());
        }
    }

    /// The string with the matching parts replaced, if it contains a known value.
    fn replaced(&self, text: &str) -> Option<String> {
        let mut shown: Option<String> = None;
        for secret in &self.long {
            let now = shown.as_deref().unwrap_or(text);
            if now.contains(secret.as_str()) {
                shown = Some(now.replace(secret.as_str(), HIDDEN));
            }
        }
        shown
    }

    /// Description text. The values passed can appear in a failure reason. If any part of the
    /// manifest cannot be decoded, not all secrets can be collected, so redact the whole text.
    fn description(&self, parsed: &Parsed) -> String {
        let text = &parsed.description;
        if text.is_empty() {
            return String::new();
        }
        if parsed.unparsed > 0
            || holds_secret(text)
            || self.short.iter().any(|secret| text.contains(secret))
        {
            return HIDDEN.into();
        }
        // values are redacted regardless of name, so also look for values with no secret-looking
        // name.
        let mut all = Self::default();
        if let Some(values) = &parsed.values {
            all.gather(values, true);
        }
        let text = self.replaced(text).unwrap_or_else(|| text.clone());
        all.sorted().replaced(&text).unwrap_or(text)
    }

    /// Redacts a resource's secrets. Fields that identify which resource it is are left unredacted.
    fn hide_object(&self, object: &mut Value) {
        let identity: Vec<(&str, Value)> = [
            "/apiVersion",
            "/kind",
            "/metadata/name",
            "/metadata/namespace",
        ]
        .into_iter()
        .filter_map(|at| Some((at, object.pointer(at)?.clone())))
        .collect();
        if is_core_secret(object) {
            for key in ["data", "stringData"] {
                if let Some(values) = object.get_mut(key) {
                    hide_all(values);
                }
            }
        }
        // Descriptions in a CustomResourceDefinition commonly contain writing such as "token: …".
        let prose = text_at(object, "/kind") == "CustomResourceDefinition";
        self.hide(object, "", "", prose);
        for (at, value) in identity {
            if let Some(field) = object.pointer_mut(at) {
                *field = value;
            }
        }
    }

    /// group is the secret-looking name enclosing the value (credentials in credentials: { stripe:
    /// … }). Empty if none.
    fn hide(&self, value: &mut Value, name: &str, group: &str, prose: bool) {
        match value {
            Value::Object(fields) => {
                let named = fields
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                // Says where each key of a Secret goes (items of volumes). key is not a value.
                let locates = fields.contains_key("path") || fields.contains_key("secretName");
                for (key, value) in fields.iter_mut() {
                    // { name: DB_PASSWORD, value: … } is decided by name, and clientSecret: {
                    // value: … } by the parent's name.
                    let name = if key == "value" {
                        named.as_deref().unwrap_or(name)
                    } else {
                        key
                    };
                    let reference = refers(name)
                        || is_pointer_name(name)
                        || name == "valueFrom"
                        || (name == "key" && locates)
                        || (name == "serviceAccountToken" && value.is_object());
                    // In a CustomResourceDefinition, what is under a field name is not a value but
                    // a type.
                    let group = if prose || reference {
                        ""
                    } else if is_secret_name(name) {
                        name
                    } else if is_plain_name(name) {
                        ""
                    } else {
                        group
                    };
                    self.hide(value, name, group, prose);
                }
            }
            Value::Array(items) => {
                // Arguments that split the flag and value into separate elements, like
                // ["--password", "…"].
                let mut flagged = false;
                for item in items {
                    let text = item.as_str().unwrap_or_default();
                    let is_flag = text.starts_with('-');
                    let next = is_secret_flag(text);
                    if flagged && !is_flag {
                        hide_all(item);
                    } else {
                        self.hide(item, name, group, prose);
                    }
                    flagged = next;
                }
            }
            Value::String(text) => {
                if text.is_empty() {
                    return;
                }
                if name == LAST_APPLIED
                    || is_secret_name(name)
                    || !group.is_empty()
                    || is_secret_url(text)
                    || (!prose && holds_secret(text))
                {
                    *text = HIDDEN.into();
                } else if let Some(shown) = self.replaced(text) {
                    *text = shown;
                }
            }
            // As numeric secrets, consider only PINs and passwords (tokenTTL and maxTokens are not
            // secrets).
            Value::Number(_)
                if is_password(group) || (is_secret_name(name) && is_password(name)) =>
            {
                *value = HIDDEN.into();
            }
            _ => {}
        }
    }
}

/// Redacts values in a resource that are identified as secret by name or shape. data and stringData
/// of a Secret are all redacted regardless of name.
pub(crate) fn hide_secrets(object: &mut Value) {
    Known::default().hide_object(object);
}

fn is_core_secret(object: &Value) -> bool {
    text_at(object, "/kind") == "Secret" && text_at(object, "/apiVersion") == "v1"
}

fn is_password(name: &str) -> bool {
    name.to_ascii_lowercase().contains("pass")
}

/// Fields that hold the name of a separately created Secret rather than the secret value (such as
/// existingSecret).
fn refers(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("existing") || name.contains("pullsecret")
}

/// Field names that are commonly not secret even inside a secret group.
fn is_plain_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    [
        "user",
        "username",
        "name",
        "namespace",
        "host",
        "hostname",
        "port",
        "database",
        "dbname",
    ]
    .iter()
    .any(|word| name.ends_with(word))
}

/// Whether it is a flag that writes its value in the next element (`--password`). Ones joined to
/// the value with `=` are handled by assigns_secret.
fn is_secret_flag(text: &str) -> bool {
    text.starts_with('-') && !text.contains(['=', ' ']) && is_secret_name(text)
}

/// Whether there is a URL containing a username and password anywhere.
fn is_secret_url(text: &str) -> bool {
    text.match_indices("://")
        .any(|(at, _)| is_secret_text(&text[at..]))
}

/// Whether a string without a name (an argument, a config file body, a description) is likely to
/// contain a secret.
fn holds_secret(text: &str) -> bool {
    is_secret_url(text)
        || text.contains("PRIVATE KEY-----")
        || assigns_secret(text)
        || text.lines().any(|line| {
            let mut words = line.split_whitespace().peekable();
            while let Some(word) = words.next() {
                if is_secret_flag(word) && words.peek().is_some() {
                    return true;
                }
            }
            false
        })
}

/// Whether it contains an assignment to a secret-looking name, such as `password=…` or `"token":
/// "…"`.
fn assigns_secret(text: &str) -> bool {
    text.match_indices(['=', ':']).any(|(at, _)| {
        let quotes = [' ', '\t', '"', '\'', '\\'];
        let before = text[..at].trim_end_matches(quotes);
        let start = before
            .rfind(|character: char| {
                !(character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '.'))
            })
            .map_or(0, |at| {
                at + before[at..].chars().next().map_or(1, char::len_utf8)
            });
        let value = text[at + 1..].trim_start_matches(quotes);
        !value.is_empty() && !value.starts_with(['\n', '\r']) && is_secret_name(&before[start..])
    })
}

/// Where values differ but the redacted results became the same, replaces only the later side with
/// "changed".
fn mark_changes(before: &Value, after: &Value, shown_before: &Value, shown_after: &mut Value) {
    match (before, after, shown_after) {
        (Value::Object(before), Value::Object(after), Value::Object(shown)) => {
            for (key, shown) in shown.iter_mut() {
                if let (Some(before), Some(after), Some(shown_before)) =
                    (before.get(key), after.get(key), shown_before.get(key))
                {
                    mark_changes(before, after, shown_before, shown);
                }
            }
        }
        (Value::Array(before), Value::Array(after), Value::Array(shown)) => {
            // As in the UI's domain/field-changes.ts, match by name, or by order if there is none.
            // The UI sees only the redacted name, so decide here after redaction too (when only the
            // name differs, do not show them as the same).
            let names = shown_before
                .as_array()
                .and_then(|before| names_of(before).zip(names_of(shown)));
            let olds: Vec<Option<usize>> = (0..shown.len())
                .map(|at| match &names {
                    Some((before, after)) => before.iter().position(|name| *name == after[at]),
                    None => Some(at),
                })
                .collect();
            for (at, (shown, old)) in shown.iter_mut().zip(olds).enumerate() {
                if let Some((old, before)) = old.and_then(|old| Some((old, before.get(old)?)))
                    && let Some(shown_before) = shown_before.get(old)
                {
                    mark_changes(before, &after[at], shown_before, shown);
                }
            }
        }
        (before, after, Value::String(shown))
            if before != after && shown_before.as_str() == Some(shown) =>
        {
            *shown = shown.replace(HIDDEN, HIDDEN_CHANGED);
        }
        _ => {}
    }
}

/// The list of names, only when every element has a name with no duplicates.
fn names_of(items: &[Value]) -> Option<Vec<&str>> {
    let names: Vec<&str> = items
        .iter()
        .map(|item| item.get("name").and_then(Value::as_str))
        .collect::<Option<_>>()?;
    let mut unique = names.clone();
    unique.sort_unstable();
    unique.dedup();
    (unique.len() == names.len()).then_some(names)
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::Arc;
    use std::task::{Context, Poll};

    use flate2::Compression;
    use flate2::write::GzEncoder;
    use tower_layer::Layer;
    use tower_service::Service;

    use super::*;
    use crate::cluster;
    use crate::operations::{BoxError, OperationLog, Recorder};

    /// An API server that returns a response per Secret name.
    #[derive(Clone)]
    struct Server(HashMap<String, (u16, Value)>);

    impl Service<http::Request<kube::client::Body>> for Server {
        type Response = http::Response<kube::client::Body>;
        type Error = BoxError;
        type Future = std::future::Ready<Result<Self::Response, BoxError>>;

        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
            Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let name = request.uri().path().rsplit('/').next().unwrap().to_owned();
            let (status, body) = &self.0[&name];
            std::future::ready(Ok(http::Response::builder()
                .status(*status)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(bytes).unwrap();
        encoder.finish().unwrap()
    }

    fn base64(bytes: &[u8]) -> String {
        json!(ByteString(bytes.to_vec()))
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// Turns the content bytes into the shape of a Helm Secret.
    fn stored(bytes: &[u8]) -> Value {
        json!({
            "apiVersion": "v1", "kind": "Secret", "type": "helm.sh/release.v1",
            "metadata": { "name": "sh.helm.release.v1.web.v1", "namespace": "shop" },
            "data": { "release": base64(base64(bytes).as_bytes()) }
        })
    }

    fn release(config: Value, manifest: &str, description: &str) -> Value {
        json!({
            "name": "web", "namespace": "shop", "version": 1,
            "info": { "status": "deployed", "description": description, "notes": "NOTES-MARK" },
            "chart": {
                "metadata": { "name": "web", "version": "1.2.3", "appVersion": "4.5" },
                "templates": [{ "name": "a", "data": "eA==" }],
                "values": { "adminPassword": "CHART-DEFAULT-MARK" }
            },
            "config": config,
            "manifest": manifest
        })
    }

    fn secret(release: &Value) -> Value {
        stored(&gzip(release.to_string().as_bytes()))
    }

    /// Serializes both the read result and the Operation Log to JSON.
    fn reading<T: Serialize>(
        secrets: &[(&str, u16, Value)],
        read: impl AsyncFnOnce(Client) -> Result<T, String>,
    ) -> (Value, String) {
        let secrets = secrets
            .iter()
            .map(|(name, status, body)| ((*name).to_owned(), (*status, body.clone())))
            .collect();
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let recorder = Recorder::new(
                log.clone(),
                "stelaro-dev",
                &"https://k3s:6443".parse().unwrap(),
            );
            let client = Client::new(recorder.layer(Server(secrets)), "default");
            (
                serde_json::to_value(read(client).await.unwrap()).unwrap(),
                serde_json::to_string(&log.entries()).unwrap(),
            )
        })
    }

    fn opened(body: Value, reveal: bool) -> (Value, String) {
        reading(&[("one", 200, body)], async |client| {
            content(&client, "shop".into(), "one".into(), reveal).await
        })
    }

    fn compared(before: Value, after: Value, reveal: bool) -> (Value, String) {
        reading(
            &[("one", 200, before), ("two", 200, after)],
            async |client| {
                compare(&client, "shop".into(), "one".into(), "two".into(), reveal).await
            },
        )
    }

    fn manifest(suffix: &str) -> String {
        let secret = encoded(&format!("mark-secret-data-{suffix}"));
        let copied = encoded(&format!("mark-values-password-{suffix}"));
        format!(
            r#"---
# Source: web/templates/secret.yaml
apiVersion: v1
kind: Secret
metadata:
  name: web
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: '{{"x":"mark-last-applied-{suffix}"}}'
data:
  plain: {secret}
stringData:
  other: mark-string-data-{suffix}
---
# Source: web/templates/list.yaml
apiVersion: v1
kind: List
items:
- apiVersion: v1
  kind: Secret
  metadata: {{ name: listed }}
  stringData: {{ other: mark-listed-secret-{suffix} }}
---
apiVersion: v1
kind: ConfigMap
metadata: {{ name: web }}
data:
  copied: mark-values-password-{suffix}
  copied64: {copied}
  greeting: "say mark-string-data-{suffix} twice"
  app.conf: |
    level = info
    db_password = mark-assigned-{suffix}
  app.json: '{{"token": "mark-json-token-{suffix}"}}'
  dsn: postgres://app:mark-url-password-{suffix}@db/app
  key: |
    -----BEGIN PRIVATE KEY-----
    mark-private-key-{suffix}
---
apiVersion: apps/v1
kind: Deployment
metadata: {{ name: web }}
spec:
  template:
    spec:
      containers:
      - name: app
        image: web:{suffix}
        env:
        - name: LEVEL
          value: info
        - name: DB_PASSWORD
          value: mark-env-{suffix}
        args: ["--token=mark-arg-joined-{suffix}", "--password", "mark-arg-split-{suffix}", "--verbose"]
        command: ["sh", "-c", "run --api-key mark-arg-shell-{suffix}"]
---
apiVersion: example.com/v1
kind: Thing
metadata: {{ name: web }}
spec:
  clientSecret: {{ value: mark-wrapped-{suffix} }}
  adminPassword: 90{suffix}77{suffix}55
"#
        )
    }

    fn config(suffix: &str) -> Value {
        json!({
            "image": { "tag": format!("mark-values-tag-{suffix}") },
            "auth": { "password": format!("mark-values-password-{suffix}") },
            "replicas": 2,
            "empty": {}, "unset": "", "none": null
        })
    }

    /// The sentinel must appear neither in plain text nor in base64.
    fn assert_hidden(text: &str) {
        assert!(!text.contains("mark-"), "{text}");
        assert!(!text.contains("NOTES-MARK") && !text.contains("CHART-DEFAULT-MARK"));
        for suffix in ["1", "2"] {
            for mark in [
                "mark-secret-data-",
                "mark-values-password-",
                "mark-string-data-",
            ] {
                assert!(!text.contains(&encoded(&format!("{mark}{suffix}"))));
            }
            assert!(!text.contains(&format!("90{suffix}77{suffix}55")));
        }
    }

    #[test]
    fn redacted_contents_keep_values_and_secrets_out_of_return_values_and_records() {
        let description = "Upgrade failed: mark-values-tag-1 and mark-values-password-1 and mark-string-data-1 rejected";
        let body = secret(&release(config("1"), &manifest("1"), description));
        let (read, log) = opened(body.clone(), false);
        assert_hidden(&read.to_string());
        assert_hidden(&log);
        let content = &read["content"];
        assert_eq!(
            content["values"],
            json!({
                "image": { "tag": HIDDEN }, "auth": { "password": HIDDEN }, "replicas": HIDDEN,
                "empty": {}, "unset": "", "none": null
            })
        );
        assert_eq!(
            content["description"],
            "Upgrade failed: <hidden> and <hidden> and <hidden> rejected"
        );
        assert_eq!(
            content["chart"],
            json!({ "name": "web", "version": "1.2.3", "appVersion": "4.5" })
        );
        let names: Vec<_> = content["resources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|resource| {
                format!(
                    "{} {}",
                    resource["kind"].as_str().unwrap(),
                    resource["name"].as_str().unwrap()
                )
            })
            .collect();
        assert_eq!(
            names,
            [
                "Secret web",
                "Secret listed",
                "ConfigMap web",
                "Deployment web",
                "Thing web"
            ]
        );

        // When asked to show, return it. It still does not appear in the record.
        let (read, log) = opened(body, true);
        assert_eq!(read["content"]["values"], config("1"));
        assert_eq!(read["content"]["description"], description);
        // So as not to keep the user waiting, the manifest is not decoded.
        assert_eq!(read["content"]["resources"], json!([]));
        assert_hidden(&log);
    }

    #[test]
    fn comparison_shows_what_changed_with_values_still_redacted() {
        let before = secret(&release(config("1"), &manifest("1"), ""));
        let after = secret(&release(config("2"), &manifest("2"), ""));
        let (read, log) = compared(before.clone(), after.clone(), false);
        assert_hidden(&read.to_string());
        assert_hidden(&log);
        let content = &read["content"];
        assert_eq!(content["values"][0]["auth"]["password"], HIDDEN);
        assert_eq!(content["values"][1]["auth"]["password"], HIDDEN_CHANGED);
        // An unchanged value is not marked "changed" even when redacted.
        assert_eq!(content["values"][1]["replicas"], HIDDEN);
        assert_eq!(content["unchanged"], 0);
        let change = |kind: &str, name: &str| {
            let changes = content["changes"].as_array().unwrap();
            changes
                .iter()
                .find(|change| {
                    change["resource"]["kind"] == kind && change["resource"]["name"] == name
                })
                .unwrap()
                .clone()
        };
        let secret = change("Secret", "web");
        assert_eq!(secret["before"]["data"]["plain"], HIDDEN);
        assert_eq!(secret["after"]["data"]["plain"], HIDDEN_CHANGED);
        let data = change("ConfigMap", "web")["after"]["data"].clone();
        for key in ["copied", "copied64", "app.conf", "app.json", "dsn", "key"] {
            assert_eq!(data[key], HIDDEN_CHANGED, "{key}");
        }
        assert_eq!(data["greeting"], "say <hidden, changed> twice");
        let container =
            change("Deployment", "web")["after"]["spec"]["template"]["spec"]["containers"][0]
                .clone();
        assert_eq!(container["image"], "web:2");
        assert_eq!(
            container["env"],
            json!([{ "name": "LEVEL", "value": "info" }, { "name": "DB_PASSWORD", "value": HIDDEN_CHANGED }])
        );
        assert_eq!(
            container["args"],
            json!([HIDDEN_CHANGED, "--password", HIDDEN_CHANGED, "--verbose"])
        );
        assert_eq!(container["command"], json!(["sh", "-c", HIDDEN_CHANGED]));

        let (read, log) = compared(before, after, true);
        assert_eq!(
            read["content"]["values"][1]["auth"]["password"],
            "mark-values-password-2"
        );
        assert!(read.to_string().contains("mark-arg-split-2"));
        assert_hidden(&log);
    }

    #[test]
    fn comparison_matches_the_same_resources_and_separates_those_on_only_one_side() {
        let item = |api: &str, name: &str, rest: &str| {
            format!("---\napiVersion: {api}\nkind: Ingress\nmetadata:\n  name: {name}\n{rest}")
        };
        let before = [
            item("v1", "gone", ""),
            item("v1", "same", ""),
            item("extensions/v1beta1", "moved", ""),
            item("x.io/v1beta1", "version", ""),
            // Only the later revision writes the release's namespace.
            item("v1", "explicit", ""),
        ];
        let after = [
            item("v1", "same", ""),
            item("networking.k8s.io/v1", "moved", ""),
            item("x.io/v1", "version", ""),
            item("v1", "explicit", "  namespace: shop\n"),
        ];
        let sides = [before.concat(), after.concat()]
            .map(|manifest| secret(&release(Value::Null, &manifest, "")));
        let [before, after] = sides;
        let (read, _) = compared(before, after, false);
        let content = &read["content"];
        assert_eq!(content["unchanged"], 1);
        assert_eq!(content["values"], json!([null, null]));
        let mut changes: Vec<_> = content["changes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|change| {
                (
                    change["resource"]["apiVersion"].as_str().unwrap(),
                    change["resource"]["name"].as_str().unwrap(),
                    !change["before"].is_null(),
                    !change["after"].is_null(),
                )
            })
            .collect();
        changes.sort_unstable();
        assert_eq!(
            changes,
            [
                ("extensions/v1beta1", "moved", true, false),
                ("networking.k8s.io/v1", "moved", false, true),
                ("v1", "explicit", true, true),
                ("v1", "gone", true, false),
                ("x.io/v1", "version", true, true),
            ]
        );
    }

    #[test]
    fn list_elements_compare_by_name_when_all_have_names_and_by_order_otherwise() {
        let mark = |before: Value, after: Value| {
            let (mut shown_before, mut shown) = (before.clone(), after.clone());
            hide_all(&mut shown_before);
            hide_all(&mut shown);
            mark_changes(&before, &after, &shown_before, &mut shown);
            shown
        };
        assert_eq!(
            mark(json!(["a", "b"]), json!(["a", "c", "d"])),
            json!([HIDDEN, HIDDEN_CHANGED, HIDDEN])
        );
        let named = |name: &str, value: &str| json!({ "name": name, "v": value });
        // When names are not redacted, values that only changed order are not changes.
        let (before, after) = (
            json!([named("a", "1"), named("b", "2")]),
            json!([named("b", "2"), named("a", "3")]),
        );
        let hidden = |name: &str| named(name, HIDDEN);
        let mut shown = json!([hidden("b"), hidden("a")]);
        mark_changes(
            &before,
            &after,
            &json!([hidden("a"), hidden("b")]),
            &mut shown,
        );
        assert_eq!(shown, json!([hidden("b"), named("a", HIDDEN_CHANGED)]));
        // When names are redacted too, the UI compares by order. Neither a swap nor a name-only
        // difference is shown as the same.
        let shown = mark(before, json!([named("b", "2"), named("a", "1")]));
        assert_eq!(shown[0]["v"], HIDDEN_CHANGED);
        let shown = mark(json!([named("a", "1")]), json!([named("b", "1")]));
        assert_eq!(shown, json!([{ "name": HIDDEN_CHANGED, "v": HIDDEN }]));
    }

    #[test]
    fn undecodable_contents_give_a_fixed_reason_without_copying_the_body() {
        let mark = "mark-broken";
        let cut = gzip(release(json!({ "a": mark }), "", "").to_string().as_bytes());
        for (body, problem) in [
            (
                json!({ "kind": "Secret", "type": "Opaque", "data": { "release": base64(mark.as_bytes()) } }),
                NOT_A_RELEASE,
            ),
            (
                json!({ "type": "helm.sh/release.v1", "data": { "other": mark } }),
                NOT_BASE64,
            ),
            (
                json!({ "type": "helm.sh/release.v1", "data": { "release": format!("!{mark}") } }),
                NOT_BASE64,
            ),
            (stored(&cut[..cut.len() / 2]), NOT_GZIP),
            (
                stored(&gzip(format!("{{\"manifest\": {mark}").as_bytes())),
                NOT_EXPECTED,
            ),
            (
                stored(format!("{{\"namespace\": [\"{mark}\"]}}").as_bytes()),
                NOT_EXPECTED,
            ),
        ] {
            for reveal in [false, true] {
                let (read, log) = opened(body.clone(), reveal);
                assert_eq!(read["problem"], problem);
                assert_eq!(read["content"], Value::Null);
                assert_hidden(&read.to_string());
                assert_hidden(&log);
            }
            let (read, _) = compared(secret(&release(Value::Null, "", "")), body, false);
            assert_eq!(read["problem"], format!("two: {problem}"));
        }
    }

    #[test]
    fn the_size_after_decoding_has_a_limit() {
        let body = secret(&release(json!({ "a": "x".repeat(2000) }), "", ""));
        assert_eq!(release_within(&body, 1000).err().unwrap(), TOO_LARGE);
        assert!(release_within(&body, 4000).is_ok());
        // An uncompressed body is subject to the same limit.
        let plain = stored(
            release(json!({ "a": "x".repeat(2000) }), "", "")
                .to_string()
                .as_bytes(),
        );
        assert_eq!(release_within(&plain, 1000).err().unwrap(), TOO_LARGE);
        assert!(release_within(&plain, 4000).is_ok());
    }

    #[test]
    fn with_a_broken_document_returns_the_others_and_values_and_redacts_the_description() {
        let manifest = "---\nkind: Secret\nstringData: {{{ a: mark-broken-yaml\n---\n# Source: only a comment\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: { name: kept }\ndata:\n  1: one\n  mode: !custom x\n---\njust text mark-text\n";
        let body = secret(&release(config("1"), manifest, "failed: mark-broken-yaml"));
        let (read, log) = opened(body, false);
        assert_hidden(&read.to_string());
        assert_hidden(&log);
        let content = &read["content"];
        assert_eq!(content["unparsed"], 2);
        assert_eq!(content["resources"][0]["name"], "kept");
        assert_eq!(content["resources"].as_array().unwrap().len(), 1);
        assert_eq!(content["description"], HIDDEN);
        assert_eq!(content["chart"]["version"], "1.2.3");
    }

    #[test]
    fn a_description_containing_a_short_secret_is_redacted_entirely() {
        let told = |config: Value, description: &str| {
            let (read, _) = opened(secret(&release(config, "", description)), false);
            read["content"]["description"].clone()
        };
        assert_eq!(told(json!({ "password": "abc" }), "bad abc"), HIDDEN);
        assert_eq!(
            told(json!({ "password": "abc" }), "Install complete"),
            "Install complete"
        );
        assert_eq!(told(Value::Null, "login with token=xyz failed"), HIDDEN);
        assert_eq!(told(Value::Null, "Install complete"), "Install complete");
    }

    #[test]
    fn non_secret_values_are_not_redacted() {
        let config = json!({
            "auth": { "existingSecret": "web-credentials", "username": "postgres", "password": "hunter-22" },
            "imagePullSecrets": [{ "name": "regcred-shared" }]
        });
        let manifest = r#"apiVersion: v1
kind: Pod
metadata: { name: hunter-22, namespace: shop }
spec:
  automountServiceAccountToken: true
  imagePullSecrets: [{ name: regcred-shared }]
  containers:
  - name: app
    image: postgres:16
    env:
    - name: PGPASSWORD
      valueFrom: { secretKeyRef: { name: web-credentials, key: password } }
    args: ["--token-file=/run/token", "--password-file", "/run/password"]
    mode: 0644
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: { name: things.example.com }
spec:
  description: "The token: used to sign in"
"#;
        let parsed =
            Parsed::from(serde_json::from_value::<Release>(release(config, manifest, "")).unwrap());
        let known = Known::of(&parsed);
        let shown: Vec<Value> = parsed
            .objects
            .iter()
            .map(|(_, object)| {
                let mut shown = object.clone();
                known.hide_object(&mut shown);
                shown
            })
            .collect();
        assert_eq!(shown[0], parsed.objects[0].1);
        assert_eq!(shown[1], parsed.objects[1].1);
        assert_eq!(shown[0]["spec"]["containers"][0]["mode"], 0o644);
    }

    #[test]
    fn values_in_secret_looking_groups_are_redacted_and_references_are_not() {
        let mut thing = json!({
            "apiVersion": "example.com/v1", "kind": "Thing", "metadata": { "name": "web" },
            "spec": {
                "credentials": {
                    "stripe": "mark-nested",
                    "username": "app",
                    "deep": [{ "key": "mark-key", "more": { "x": "mark-deep" } }]
                },
                "passwords": { "pin": 123_456 },
                "clientSecret": { "valueFrom": { "secretKeyRef": { "name": "web", "key": "id" } } },
                "volumes": [
                    { "secret": { "secretName": "tls", "defaultMode": 420, "items": [{ "key": "tls.crt", "path": "crt" }] } },
                    { "projected": { "sources": [
                        { "secret": { "name": "tls", "items": [{ "key": "tls.key", "path": "key" }] } },
                        { "serviceAccountToken": { "audience": "vault", "path": "token" } }
                    ] } }
                ]
            }
        });
        let mut expected = thing.clone();
        let spec = &mut expected["spec"];
        spec["credentials"]["stripe"] = HIDDEN.into();
        spec["credentials"]["deep"] = json!([{ "key": HIDDEN, "more": { "x": HIDDEN } }]);
        spec["passwords"]["pin"] = HIDDEN.into();
        Known::default().hide_object(&mut thing);
        assert_eq!(thing, expected);
        // In a definition that writes types, what is under a field name is not a value.
        let mut definition = json!({
            "kind": "CustomResourceDefinition",
            "properties": { "token": { "type": "string" } }
        });
        let same = definition.clone();
        Known::default().hide_object(&mut definition);
        assert_eq!(definition, same);
    }

    #[test]
    fn hooks_are_returned_with_when_they_run() {
        let mut release = release(Value::Null, "", "");
        release["hooks"] = json!([{
            "name": "migrate", "events": ["pre-upgrade"],
            "manifest": "apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: migrate\n"
        }]);
        let (read, _) = opened(secret(&release), false);
        assert_eq!(
            read["content"]["resources"],
            json!([{ "apiVersion": "batch/v1", "kind": "Job", "namespace": null, "name": "migrate", "hook": ["pre-upgrade"] }])
        );
        assert_eq!(read["content"]["values"], Value::Null);
    }

    #[test]
    fn chart_version_can_be_read_even_if_the_manifest_is_broken() {
        let body = secret(&release(Value::Null, "{{{", ""));
        let (read, _) = reading(&[("one", 200, body)], async |client| {
            chart(&client, "shop".into(), "one".into()).await
        });
        assert_eq!(read["content"]["version"], "1.2.3");
        let bare = stored(br#"{"namespace":"shop"}"#);
        let (read, _) = reading(&[("one", 200, bare)], async |client| {
            chart(&client, "shop".into(), "one".into()).await
        });
        assert_eq!(read["problem"], NOT_EXPECTED);
    }

    #[test]
    fn when_one_side_of_a_comparison_is_rejected_returns_the_reason() {
        let status = json!({ "kind": "Status", "status": "Failure", "message": "no", "code": 403 });
        let one = secret(&release(Value::Null, "", ""));
        let (read, _) = reading(&[("one", 200, one), ("two", 403, status)], async |client| {
            compare(&client, "shop".into(), "one".into(), "two".into(), false).await
        });
        assert_eq!(
            (&read["kind"], &read["code"], &read["error"]),
            (&json!("refused"), &json!(403), &json!("no"))
        );
    }

    #[test]
    fn recognizes_assignments_to_secret_values() {
        for text in [
            "password=x",
            "PGPASSWORD = x",
            "\"token\": \"x\"",
            "Authorization: Bearer x",
            "{\\\"apiKey\\\":\\\"x\\\"}",
            "日本語password: x",
        ] {
            assert!(assigns_secret(text), "{text}");
        }
        for text in [
            "level=info",
            "password:\n  valueFrom: x",
            "secretName: x",
            "token_url=https://x",
            "password",
            "a: 日本語: b",
            "=",
        ] {
            assert!(!assigns_secret(text), "{text}");
        }
    }

    // Run with cargo test -- --ignored. It only reads and changes nothing.
    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_a_release_installed_in_the_development_cluster() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let (client, _) =
                cluster::connect(&cluster::KubeconfigSource::Default, "stelaro-dev", &log)
                    .await
                    .unwrap();
            for name in ["traefik", "traefik-crd"] {
                let secret = format!("sh.helm.release.v1.{name}.v1");
                let read = content(&client, "kube-system".into(), secret, false)
                    .await
                    .unwrap();
                let read = serde_json::to_value(read).unwrap();
                assert_eq!(read["problem"], Value::Null, "{name}");
                assert_eq!(read["content"]["chart"]["name"], name);
                assert_eq!(read["content"]["unparsed"], 0);
                assert!(
                    read["content"]["resources"].as_array().unwrap().len() > 1,
                    "{name}"
                );
            }
        });
    }
}
