//! Reads from the cluster the resources the map (Cluster Map) is built from. Interpreting what was
//! read (state, ownership, reachability) is done on the UI side (src/domain); here only the needed
//! fields are kept.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, PoisonError};

use futures::future::join_all;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::APIGroupList;
use kube::Client;
use kube::api::ListParams;
use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::cluster::{
    Page, PageForm, PageMeta, PagesEnd, cell_text, collection_path, offered_api_resources, offers,
    path_segment, read_pages_code, within_code,
};
use crate::operations::expecting;

/// API groups other than NetworkPolicy that can restrict traffic. The map does not evaluate them,
/// so the UI reports them if present.
// ponytail: only checks whether the group exists. Reported even if there is not a single policy.
const OTHER_POLICY_GROUPS: &[&str] = &[
    "cilium.io",
    "crd.projectcalico.org",
    "projectcalico.org",
    "policy.networking.k8s.io",
    "security.istio.io",
    "policy.linkerd.io",
    "crd.antrea.io",
];

/// Where in the return value to put a list that was read.
#[derive(Clone, Copy)]
enum Slot {
    Namespaces,
    Workloads,
    Services,
    Ingresses,
    NetworkPolicies,
    Applications,
    ApplicationSets,
    AppProjects,
    Routes,
    Gateways,
    ListenerSets,
    Autoscalers,
}

struct MapKind {
    slot: Slot,
    kind: &'static str,
    group: &'static str,
    plural: &'static str,
    /// Fields to keep from spec. None keeps all. So that Pod templates (including environment
    /// variables and the like) are not passed to the UI, list only the fields used. From templates
    /// only the labels are kept, to check which NetworkPolicy selects them even when there are no
    /// Pods. Fields can point deep with `.`, as in `source.repoURL` (see prune for the syntax).
    spec: Option<&'static [&'static str]>,
    /// Fields to keep from status. None keeps all, empty discards all.
    status: Option<&'static [&'static str]>,
}

const KINDS: &[MapKind] = &[
    MapKind {
        slot: Slot::Namespaces,
        kind: "Namespace",
        group: "",
        plural: "namespaces",
        spec: Some(&[]),
        status: None,
    },
    MapKind {
        slot: Slot::Workloads,
        kind: "Deployment",
        group: "apps",
        plural: "deployments",
        spec: Some(&["replicas", "paused", "selector", "template.metadata.labels"]),
        status: None,
    },
    MapKind {
        slot: Slot::Workloads,
        kind: "StatefulSet",
        group: "apps",
        plural: "statefulsets",
        spec: Some(&[
            "replicas",
            "ordinals.start",
            "updateStrategy.type",
            "updateStrategy.rollingUpdate.partition",
            "selector",
            "template.metadata.labels",
        ]),
        status: None,
    },
    MapKind {
        slot: Slot::Workloads,
        kind: "DaemonSet",
        group: "apps",
        plural: "daemonsets",
        spec: Some(&[
            "updateStrategy.type",
            "selector",
            "template.metadata.labels",
        ]),
        status: None,
    },
    MapKind {
        slot: Slot::Workloads,
        kind: "ReplicaSet",
        group: "apps",
        plural: "replicasets",
        spec: Some(&["replicas", "selector", "template.metadata.labels"]),
        status: None,
    },
    MapKind {
        slot: Slot::Workloads,
        kind: "Job",
        group: "batch",
        plural: "jobs",
        spec: Some(&[
            "completions",
            "suspend",
            "selector",
            "template.metadata.labels",
        ]),
        status: None,
    },
    MapKind {
        slot: Slot::Workloads,
        kind: "CronJob",
        group: "batch",
        plural: "cronjobs",
        spec: Some(&[
            "schedule",
            "suspend",
            "jobTemplate.spec.template.metadata.labels",
        ]),
        status: None,
    },
    MapKind {
        slot: Slot::Services,
        kind: "Service",
        group: "",
        plural: "services",
        spec: Some(&[
            "selector",
            "type",
            "ports",
            "externalName",
            "clusterIP",
            "clusterIPs",
        ]),
        status: None,
    },
    MapKind {
        slot: Slot::Ingresses,
        kind: "Ingress",
        group: "networking.k8s.io",
        plural: "ingresses",
        spec: None,
        status: None,
    },
    // For NetworkPolicy the meaning differs between a field being "absent" and "empty" (no ingress
    // means deny all, no from means allow all, and so on). Pass the spec the API server returned as
    // is, without rebuilding it.
    MapKind {
        slot: Slot::NetworkPolicies,
        kind: "NetworkPolicy",
        group: "networking.k8s.io",
        plural: "networkpolicies",
        spec: None,
        status: None,
    },
];

/// Group and version of the Argo CD kinds. The group name is the same as that of Argo Rollouts and
/// Argo Workflows, so whether it is installed is decided by the kind list this version provides.
const ARGO_CD_GROUP_VERSION: &str = "argoproj.io/v1alpha1";
const ARGO_CD_VERSION: &str = "v1alpha1";

/// A set of kinds read only on clusters where they are installed. If the group list has
/// group_version, read, narrowed to the kinds that exist in its kind list. built_in APIs have all
/// their kinds whenever the version exists, so they are read without asking for the kind list (so
/// as not to add requests every 15 seconds).
struct OptionalApi {
    /// Name to put into failed when the existence of the kinds could not be checked.
    name: &'static str,
    group_version: &'static str,
    version: &'static str,
    kinds: &'static [MapKind],
    built_in: bool,
}

/// Reading order (the order in which they appear in progress).
const OPTIONAL_APIS: [OptionalApi; 3] = [
    OptionalApi {
        name: "Argo CD",
        group_version: ARGO_CD_GROUP_VERSION,
        version: ARGO_CD_VERSION,
        kinds: ARGO_CD_KINDS,
        built_in: false,
    },
    OptionalApi {
        name: "Gateway API",
        group_version: "gateway.networking.k8s.io/v1",
        version: "v1",
        kinds: GATEWAY_KINDS,
        built_in: false,
    },
    OptionalApi {
        name: "HorizontalPodAutoscaler",
        group_version: "autoscaling/v2",
        version: "v2",
        kinds: AUTOSCALING_KINDS,
        built_in: true,
    },
];

const AUTOSCALING_GROUP: &str = "autoscaling";

/// Keep only the fields that decide the range, the current count, whether it is capped by the upper
/// limit, and whether metrics cannot be read. The current count changes only when the target's
/// replicas change. Metric values and times change on every read and would trigger rebuilding the
/// map, so they are not passed.
const AUTOSCALING_KINDS: &[MapKind] = &[MapKind {
    slot: Slot::Autoscalers,
    kind: "HorizontalPodAutoscaler",
    group: AUTOSCALING_GROUP,
    plural: "horizontalpodautoscalers",
    spec: Some(&["scaleTargetRef", "minReplicas", "maxReplicas"]),
    status: Some(&[
        "currentReplicas",
        "conditions.type",
        "conditions.status",
        "conditions.reason",
    ]),
}];

const GATEWAY_GROUP: &str = "gateway.networking.k8s.io";

/// Fields to keep from a Route. To tell apart redirect-only Routes, filters keeps only the type
/// names. Status times and messages are not used by the map, so they are not passed (reason
/// messages are read in the detail pane).
const ROUTE_SPEC: Option<&[&str]> = Some(&[
    "parentRefs",
    "hostnames",
    "rules.backendRefs.group",
    "rules.backendRefs.kind",
    "rules.backendRefs.namespace",
    "rules.backendRefs.name",
    "rules.filters.type",
]);
const ROUTE_STATUS: Option<&[&str]> = Some(&[
    "parents.parentRef",
    "parents.conditions.type",
    "parents.conditions.status",
    "parents.conditions.reason",
    "parents.conditions.observedGeneration",
]);

/// Gateway API kinds. GRPCRoute and ListenerSet are absent from old CRD versions. From Gateway and
/// ListenerSet, read only the listeners, which decide the Route's host. allowedRoutes decides which
/// Routes are accepted.
const GATEWAY_KINDS: &[MapKind] = &[
    MapKind {
        slot: Slot::Routes,
        kind: "HTTPRoute",
        group: GATEWAY_GROUP,
        plural: "httproutes",
        spec: ROUTE_SPEC,
        status: ROUTE_STATUS,
    },
    MapKind {
        slot: Slot::Routes,
        kind: "GRPCRoute",
        group: GATEWAY_GROUP,
        plural: "grpcroutes",
        spec: ROUTE_SPEC,
        status: ROUTE_STATUS,
    },
    MapKind {
        slot: Slot::Gateways,
        kind: "Gateway",
        group: GATEWAY_GROUP,
        plural: "gateways",
        spec: Some(&[
            "listeners.name",
            "listeners.hostname",
            "listeners.port",
            "listeners.protocol",
            "listeners.allowedRoutes.namespaces.from",
            "listeners.allowedRoutes.kinds",
        ]),
        status: Some(&[]),
    },
    MapKind {
        slot: Slot::ListenerSets,
        kind: "ListenerSet",
        group: GATEWAY_GROUP,
        plural: "listenersets",
        spec: Some(&[
            "listeners.name",
            "listeners.hostname",
            "listeners.port",
            "listeners.protocol",
            "listeners.allowedRoutes.namespaces.from",
            "listeners.allowedRoutes.kinds",
        ]),
        status: Some(&[]),
    },
];

/// Argo CD kinds. Read only on clusters where it is installed. History (status.history) and the
/// resources of the sync result (operationState.syncResult.resources) are large, so list only the
/// fields used.
const ARGO_CD_KINDS: &[MapKind] = &[
    MapKind {
        slot: Slot::Applications,
        kind: "Application",
        group: "argoproj.io",
        plural: "applications",
        spec: Some(&[
            "project",
            "destination.server",
            "destination.name",
            "destination.namespace",
            "source.repoURL",
            "source.path",
            "source.targetRevision",
            "source.chart",
            "sources.repoURL",
            "sources.path",
            "sources.targetRevision",
            "sources.chart",
            "sources.ref",
            // An Application that syncs written-out (hydrated) results. Keep only the sync
            // destination and the original repository.
            "sourceHydrator.drySource.repoURL",
            "sourceHydrator.syncSource.repoURL",
            "sourceHydrator.syncSource.path",
            "sourceHydrator.syncSource.targetBranch",
            // Whether automated sync is enabled. Even if automated is an empty object ({}), it
            // remains empty (see prune).
            "syncPolicy.automated.enabled",
            "syncPolicy.automated.prune",
            "syncPolicy.automated.selfHeal",
        ]),
        // Times that change every time Argo CD re-evaluates (such as reconciledAt) would trigger
        // rebuilding the map, so they are not listed.
        status: Some(&[
            "sync.status",
            "sync.revision",
            "sync.revisions",
            // The URL of the commit page is built from the source as of the comparison (helm values
            // and the like are not passed).
            "sync.comparedTo.source.repoURL",
            "sync.comparedTo.source.path",
            "sync.comparedTo.source.chart",
            "sync.comparedTo.sources.repoURL",
            "sync.comparedTo.sources.path",
            "sync.comparedTo.sources.chart",
            // The namespace used to find the URL of the Argo CD UI.
            "controllerNamespace",
            "health.status",
            "health.message",
            "resources.group",
            "resources.kind",
            "resources.namespace",
            "resources.name",
            "resources.status",
            "resources.health.status",
            "resources.requiresPruning",
            "operationState.phase",
            "operationState.message",
            "operationState.finishedAt",
            // A dry run applies nothing, so it is not shown as the synced revision.
            "operationState.operation.sync.dryRun",
            // The revision the latest sync applied. Per-resource results are large, so they are not
            // listed.
            "operationState.syncResult.revision",
            "operationState.syncResult.revisions",
            "operationState.syncResult.source.repoURL",
            "operationState.syncResult.source.path",
            "operationState.syncResult.source.chart",
            "operationState.syncResult.sources.repoURL",
            "operationState.syncResult.sources.path",
            "operationState.syncResult.sources.chart",
            "conditions.type",
            "conditions.message",
            "summary.externalURLs",
        ]),
    },
    // From generators, keep only the type names (see generator_types).
    MapKind {
        slot: Slot::ApplicationSets,
        kind: "ApplicationSet",
        group: "argoproj.io",
        plural: "applicationsets",
        spec: Some(&["generators"]),
        status: Some(&["conditions.type", "conditions.status", "conditions.message"]),
    },
    MapKind {
        slot: Slot::AppProjects,
        kind: "AppProject",
        group: "argoproj.io",
        plural: "appprojects",
        spec: Some(&[
            "description",
            "destinations.server",
            "destinations.name",
            "destinations.namespace",
            "syncWindows.kind",
            "syncWindows.schedule",
            "syncWindows.duration",
            "syncWindows.applications",
            "syncWindows.namespaces",
            "syncWindows.clusters",
            "syncWindows.manualSync",
            "syncWindows.timeZone",
        ]),
        status: Some(&[]),
    },
];

/// Cluster-wide resources the map is built from.
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClusterMap {
    /// Range read. When only one namespace was read, its name. None when everything was read.
    pub scope: Option<String>,
    /// The scope namespace did not exist (404). The remaining kinds were not read.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub missing: bool,
    /// Not one of the built-in kinds and Pods could be read. The reasons go into failed.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unreadable: bool,
    pub namespaces: Vec<MapObject>,
    pub pods: Vec<MapPod>,
    /// Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob.
    pub workloads: Vec<MapObject>,
    pub services: Vec<MapObject>,
    pub ingresses: Vec<MapObject>,
    pub network_policies: Vec<MapObject>,
    /// Kinds that could not be read completely, and why. If partial is false, not a single item
    /// could be read (no permission and so on) and the kind is returned empty. If true, it is a
    /// kind that failed partway through continuations, and what was read is returned (it is also in
    /// truncated).
    pub failed: Vec<MapFailure>,
    /// Kinds for which only the beginning was returned, because the count exceeded the limit or
    /// reading continuations failed.
    pub truncated: Vec<String>,
    /// API groups of policies in the cluster that the map does not evaluate.
    pub other_policy_apis: Vec<String>,
    /// Services with one or more endpoints (`namespace/name`, in name order), read only when Pods
    /// could not be read completely. None when not read or unreadable. If it could be read only
    /// partway, truncated contains EndpointSlice.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub served_services: Option<Vec<String>>,
    /// Argo CD resources. None when Argo CD is not installed or its presence could not be checked.
    pub argo_cd: Option<ArgoCd>,
    /// Gateway API resources. None when not installed or its presence could not be checked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gateway_api: Option<GatewayApi>,
    /// HorizontalPodAutoscaler. None when there is no autoscaling/v2 or it could not be checked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub autoscalers: Option<Vec<MapObject>>,
    /// The Gateway API group exists, but not the version the map reads (v1) (only old CRDs are
    /// installed).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub gateway_api_outdated: bool,
    /// Kinds not yet read. Present only in partial maps when reading in stages.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pending: Vec<String>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ArgoCd {
    pub applications: Vec<MapObject>,
    pub application_sets: Vec<MapObject>,
    pub app_projects: Vec<MapObject>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GatewayApi {
    /// HTTPRoute and GRPCRoute.
    pub routes: Vec<MapObject>,
    pub gateways: Vec<MapObject>,
    pub listener_sets: Vec<MapObject>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapFailure {
    pub kind: String,
    pub reason: String,
    /// Failed partway through the continuations, and the beginning could be read.
    pub partial: bool,
    /// Refused for lack of permission (403). The UI does not re-read this kind until asked.
    pub refused: bool,
}

/// Kinds refused with 403 before, and why. Kinds passed are not requested, and are returned with
/// the same reason in failed.
#[derive(Deserialize, Debug, Clone)]
pub struct KindRefusal {
    pub kind: String,
    pub reason: String,
}

/// Why it could not be read, and the HTTP code the API server returned (None when there was no
/// response).
type ReadFailure = (Option<u16>, String);

const FORBIDDEN: u16 = 403;

const ENDPOINT_SLICE: &str = "EndpointSlice";
const ENDPOINT_SLICE_GROUP_VERSION: &str = "discovery.k8s.io/v1";
/// The label showing which Service an EndpointSlice belongs to.
const SERVICE_NAME_LABEL: &str = "kubernetes.io/service-name";

/// One resource. Holds only the fields used.
#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapObject {
    /// The manifest's kind. Items in list responses do not carry it, so it is filled in after
    /// reading.
    #[serde(default)]
    pub kind: String,
    pub metadata: MapMeta,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub spec: Value,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub status: Value,
}

#[derive(Deserialize, Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct MapMeta {
    #[serde(default)]
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub namespace: Option<String>,
    #[serde(default)]
    pub uid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_references: Option<Vec<MapOwner>>,
    /// Read to tell apart Pods being deleted. Not passed to the UI.
    #[serde(skip_serializing)]
    pub deletion_timestamp: Option<String>,
    /// Generation of spec. The UI compares it with status.observedGeneration to decide whether an
    /// update is in progress.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation: Option<i64>,
    /// Used to order a Job that has no startTime yet as the CronJob's latest Job.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creation_timestamp: Option<String>,
}

#[derive(Deserialize, Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MapOwner {
    /// Used to tell apart CRDs with the same kind name as a built-in kind (such as Volcano's Job).
    #[serde(default)]
    pub api_version: String,
    pub kind: String,
    pub name: String,
    pub uid: String,
    /// Marker of the managing owner. The UI also uses it to choose the managing one when there are
    /// several owners.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    controller: Option<bool>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapPod {
    pub namespace: String,
    pub name: String,
    pub uid: String,
    pub labels: BTreeMap<String, String>,
    /// What manages this Pod (a ReplicaSet and so on). If none, a standalone Pod.
    pub owner: Option<MapOwner>,
    /// The same string as Status and Ready of kubectl get pods. Have the API server create it so
    /// that the values match the list.
    pub status: String,
    pub ready: String,
    /// Only the count of Restarts. The elapsed time (inside the parentheses of `3 (10s ago)`)
    /// changes on every re-read and would cause the map to be rebuilt, so it is dropped.
    pub restarts: String,
    /// Pending, Running, Succeeded, Failed, Unknown.
    pub phase: String,
    pub node: Option<String>,
    /// Assigned IPs (IPv4 and IPv6 with dual stack). Empty if none yet.
    pub ips: Vec<String>,
    /// A Pod that uses the Node's network. How NetworkPolicy works on it differs by CNI.
    pub host_network: bool,
    /// How names are resolved. Omitted for the default ClusterFirst. The UI uses it to decide
    /// whether the Pod queries the cluster DNS.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dns_policy: Option<String>,
    /// Container ports. An empty string if unnamed. Used when a Service or NetworkPolicy points to
    /// a port by name, and to see whether a numeric targetPort of a Service is declared.
    pub ports: Vec<MapPort>,
    /// Fields needed to decide why a Pod is not ready (read by the UI's pod-cause.ts). Values that
    /// change on every read, such as times, are not included (they would cause the map to be
    /// rebuilt).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unready: Option<Value>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapPort {
    pub name: String,
    pub port: i64,
    pub protocol: String,
}

#[derive(Deserialize)]
struct ObjectPage {
    #[serde(default)]
    metadata: PageMeta,
    items: Option<Vec<MapObject>>,
}

impl Page for ObjectPage {
    fn meta(&self) -> &PageMeta {
        &self.metadata
    }

    fn len(&self) -> usize {
        self.items.as_ref().map_or(0, Vec::len)
    }
}

// EndpointSlice list. Reads only which Services have endpoints, and holds none of the endpoint
// contents.
#[derive(Deserialize)]
struct SlicePage {
    #[serde(default)]
    metadata: PageMeta,
    items: Option<Vec<Slice>>,
}

impl Page for SlicePage {
    fn meta(&self) -> &PageMeta {
        &self.metadata
    }

    fn len(&self) -> usize {
        self.items.as_ref().map_or(0, Vec::len)
    }
}

#[derive(Deserialize)]
struct Slice {
    metadata: SliceMeta,
    endpoints: Option<Vec<IgnoredAny>>,
}

#[derive(Deserialize)]
struct SliceMeta {
    #[serde(default)]
    namespace: String,
    #[serde(default)]
    labels: BTreeMap<String, String>,
}

/// If there is at least one endpoint, the Service's `namespace/name`.
fn served_service(slice: Slice) -> Option<String> {
    if slice.endpoints.is_none_or(|endpoints| endpoints.is_empty()) {
        return None;
    }
    let service = slice.metadata.labels.get(SERVICE_NAME_LABEL)?;
    Some(format!("{}/{service}", slice.metadata.namespace))
}

// The Pod Table (includeObject=Object) the API server returns. Only the fields used are read.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PodTable {
    #[serde(default)]
    metadata: PageMeta,
    column_definitions: Option<Vec<PodColumn>>,
    rows: Option<Vec<PodRow>>,
}

impl Page for PodTable {
    fn meta(&self) -> &PageMeta {
        &self.metadata
    }

    fn len(&self) -> usize {
        self.rows.as_ref().map_or(0, Vec::len)
    }
}

#[derive(Deserialize)]
struct PodColumn {
    name: String,
}

#[derive(Deserialize)]
struct PodRow {
    cells: Vec<Value>,
    object: PodObject,
}

#[derive(Deserialize)]
struct PodObject {
    metadata: MapMeta,
    #[serde(default)]
    spec: PodSpec,
    #[serde(default)]
    status: PodStatus,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PodSpec {
    node_name: Option<String>,
    host_network: Option<bool>,
    dns_policy: Option<String>,
    containers: Option<Vec<PodContainer>>,
    init_containers: Option<Vec<PodContainer>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PodContainer {
    ports: Option<Vec<PodPort>>,
    restart_policy: Option<String>,
    name: Option<String>,
    image: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PodPort {
    name: Option<String>,
    container_port: i64,
    protocol: Option<String>,
}

#[derive(Deserialize, Default)]
struct PodStatus {
    phase: Option<String>,
    #[serde(rename = "podIP")]
    pod_ip: Option<String>,
    #[serde(rename = "podIPs")]
    pod_ips: Option<Vec<PodIp>>,
    /// The remainder, for extracting the fields that decide why it is not ready (unready).
    #[serde(flatten)]
    rest: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
struct PodIp {
    ip: String,
}

/// One item of loading progress. One per kind.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapStep {
    pub name: String,
    /// Number of items read.
    pub items: usize,
    pub state: StepState,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    Reading,
    Done,
    Failed,
}

/// What is streamed to the UI during loading.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MapEvent {
    /// Loading progress. All items are sent every time it changes.
    Steps { steps: Vec<MapStep> },
    /// The map so far when a stage has been read (kinds not yet read are in pending).
    Part { map: Value },
}

/// Loading progress. Every time it changes, all items are passed to report.
struct Progress<'a> {
    steps: Mutex<Vec<MapStep>>,
    report: &'a (dyn Fn(&[MapStep]) + Sync),
}

impl<'a> Progress<'a> {
    fn new(names: &[&str], report: &'a (dyn Fn(&[MapStep]) + Sync)) -> Self {
        let steps: Vec<MapStep> = names
            .iter()
            .map(|name| MapStep {
                name: (*name).to_owned(),
                items: 0,
                state: StepState::Reading,
            })
            .collect();
        report(&steps);
        Self {
            steps: Mutex::new(steps),
            report,
        }
    }

    fn change(&self, at: usize, change: impl FnOnce(&mut MapStep)) {
        let mut steps = self.steps.lock().unwrap_or_else(PoisonError::into_inner);
        change(&mut steps[at]);
        (self.report)(&steps);
    }

    /// Appends items in the reading state and returns the position of the first one added. If there
    /// are no items to add, nothing is passed to report.
    fn add<'n>(&self, names: impl ExactSizeIterator<Item = &'n str>) -> usize {
        let mut steps = self.steps.lock().unwrap_or_else(PoisonError::into_inner);
        let at = steps.len();
        if names.len() == 0 {
            return at;
        }
        steps.extend(names.map(|name| MapStep {
            name: name.to_owned(),
            items: 0,
            state: StepState::Reading,
        }));
        (self.report)(&steps);
        at
    }

    fn page(&self, at: usize, items: usize) {
        self.change(at, |step| step.items += items);
    }

    fn finish<T, E>(&self, at: usize, result: &Result<T, E>) {
        let state = if result.is_ok() {
            StepState::Done
        } else {
            StepState::Failed
        };
        self.change(at, |step| step.state = state);
    }
}

/// Reads the resources the map is built from, from all namespaces. If a namespace is passed, reads
/// only with that namespace's URL (users with permissions only inside a namespace can read it too,
/// and the item limit applies only within it). In that case, instead of the Namespace list, read
/// that one item first. If it does not exist (404), return with missing without reading the rest
/// (the list of a nonexistent namespace returns an empty 200, so it cannot be told apart from
/// having no contents). Even if some kinds cannot be read, return what was read and put the
/// unreadable kinds and reasons into failed (so that on clusters where permissions differ by kind,
/// a map of what is visible is still shown). If not one can be read, return with unreadable set.
/// Kinds in refused are not requested, and the same reasons go into failed. Err is returned only
/// when the namespace name cannot be used in a URL. Loading progress is passed to report every time
/// it changes. When on_part is passed, read in stages, in the order Namespace, workloads, Pods,
/// rest (Service, Ingress, NetworkPolicy, API groups, Argo CD, Gateway API), and pass the map so
/// far each time a stage has been read (so that the UI can draw from the outline in order). Nothing
/// is passed at a stage where nothing has been read yet. When not passed, read all stages in
/// parallel (it takes less time to finish). Either way, the order of insertion into the map is the
/// stage order, so the returned map is the same. Argo CD, Gateway API and autoscaling/v2 are read
/// only on clusters where they are installed. Whether they are installed is checked in parallel
/// with Service and the others, and the items are added to progress once known. Even if unreadable,
/// they are not counted in deciding whether nothing could be read. Only when Pods could not be read
/// completely, read EndpointSlice at the end too (so as not to say a Service has no endpoints
/// merely because its Pods are not on the map).
pub async fn cluster_map(
    client: &Client,
    namespace: Option<&str>,
    refused: &[KindRefusal],
    report: &(dyn Fn(&[MapStep]) + Sync),
    on_part: Option<&(dyn Fn(&ClusterMap) + Sync)>,
) -> Result<ClusterMap, String> {
    let namespace = namespace.map(path_segment).transpose()?;
    let known_refusal = |name: &str| -> Result<(), ReadFailure> {
        match refused.iter().find(|refusal| refusal.kind == name) {
            Some(refusal) => Err((Some(FORBIDDEN), refusal.reason.clone())),
            None => Ok(()),
        }
    };
    // Progress starts out with only the fixed kinds. Kinds read only on clusters where they are
    // installed are added after Pods and API groups once known to be installed.
    let names: Vec<&str> = KINDS
        .iter()
        .map(|kind| kind.kind)
        .chain(["Pod", API_GROUPS])
        .collect();
    let progress = Progress::new(&names, report);
    let progress = &progress;
    // Trim each page as it is read. Holding all pages before trimming would bloat memory for kinds
    // with a large status, such as Application. Even if building the path fails, treat the item as
    // finished reading.
    let read = |at: usize, kind: &'static MapKind, version: &'static str| async move {
        let result = async {
            known_refusal(kind.kind)?;
            let path = collection_path(kind.group, version, kind.plural, namespace)
                .map_err(|reason| (None, reason))?;
            read_pages_code(
                client,
                &path,
                &ListParams::default(),
                PageForm::Objects,
                &|items| progress.page(at, items),
                |page: ObjectPage| {
                    Ok(page
                        .items
                        .unwrap_or_default()
                        .into_iter()
                        .map(|object| trim(kind, object))
                        .collect::<Vec<_>>())
                },
            )
            .await
            .map(|(pages, end, _)| (pages, end))
        }
        .await;
        progress.finish(at, &result);
        result
    };
    // Kinds read in stages. Returns which index in KINDS it is, and the read result.
    let objects = |wanted: fn(Slot) -> bool| {
        join_all(
            KINDS
                .iter()
                .enumerate()
                .filter(move |(_, kind)| wanted(kind.slot))
                .map(move |(at, kind)| async move { (at, read(at, kind, "v1").await) }),
        )
    };
    let mut assembly = Assembly::default();
    assembly.map.scope = namespace.map(str::to_owned);
    // Whether the namespace exists is checked before the other kinds, even in the reading that does
    // not split into stages.
    let checked = match namespace {
        None => None,
        Some(name) => {
            let result = match known_refusal(KINDS[NAMESPACE_AT].kind) {
                Ok(()) => read_namespace(client, name).await,
                Err(refusal) => Err(refusal),
            };
            if let Ok((pages, _)) = &result {
                if pages[0].is_empty() {
                    assembly.map.missing = true;
                    return Ok(assembly.map);
                }
                progress.page(NAMESPACE_AT, 1);
            }
            progress.finish(NAMESPACE_AT, &result);
            Some(vec![(NAMESPACE_AT, result)])
        }
    };
    let namespaces = async {
        match checked {
            Some(checked) => checked,
            None => objects(|slot| matches!(slot, Slot::Namespaces)).await,
        }
    };
    let workloads = objects(|slot| matches!(slot, Slot::Workloads));
    let rest = objects(|slot| {
        matches!(
            slot,
            Slot::Services | Slot::Ingresses | Slot::NetworkPolicies
        )
    });
    let pods = async {
        let at = KINDS.len();
        let result = async {
            known_refusal("Pod")?;
            let path =
                collection_path("", "v1", "pods", namespace).map_err(|reason| (None, reason))?;
            read_pages_code(
                client,
                &path,
                &ListParams::default(),
                PageForm::TableWithObjects,
                &|items| progress.page(at, items),
                |page| Ok(to_map_pods(page)),
            )
            .await
            .map(|(pages, end, _)| (pages, end))
        }
        .await;
        progress.finish(at, &result);
        result
    };
    // Ask for the group list only once, and use it to check whether OPTIONAL_APIS are installed
    // too. When absent (not in the group list, or the kind list is 404), report it neither as a
    // failure nor in progress.
    let groups_and_optional = async {
        let groups = match known_refusal(API_GROUPS) {
            Ok(()) => within_code(client.list_api_groups()).await,
            Err(refusal) => Err(refusal),
        };
        let known_refusal = &known_refusal;
        let offered = join_all(OPTIONAL_APIS.iter().map(|api| {
            let groups = &groups;
            async move {
                match groups {
                    Ok(list) if offers(list, api.group_version) => {}
                    Ok(_) => return Ok(Vec::new()),
                    Err(failure) => return Err(failure.clone()),
                }
                known_refusal(api.name)?;
                if api.built_in {
                    return Ok(api.kinds.iter().collect());
                }
                let resources = offered_api_resources(client, api.group_version)
                    .await?
                    .unwrap_or_default();
                Ok(api
                    .kinds
                    .iter()
                    .filter(|kind| {
                        resources
                            .iter()
                            .any(|resource| resource.name == kind.plural)
                    })
                    .collect::<Vec<_>>())
            }
        }))
        .await;
        let kinds: Vec<(&'static MapKind, &'static str)> = OPTIONAL_APIS
            .iter()
            .zip(&offered)
            .flat_map(|(api, kinds)| {
                kinds
                    .iter()
                    .flatten()
                    .map(|kind: &&'static MapKind| (*kind, api.version))
            })
            .collect();
        // Add the items before treating API groups as finished, so that the total does not grow
        // after the finished count.
        let first = progress.add(kinds.iter().map(|(kind, _)| kind.kind));
        progress.finish(KINDS.len() + 1, &groups);
        let read = join_all(
            kinds
                .iter()
                .enumerate()
                .map(|(at, (kind, version))| read(first + at, kind, version)),
        )
        .await;
        (groups, offered, read)
    };
    // ponytail: stages are read in order, so it takes longer to finish than reading in parallel.
    // The partial map sends everything so far every time, so Pods are sent twice, in a partial map
    // and in the return value. Used only for the first load. If it gets slow, send only what each
    // stage added.
    if let Some(on_part) = on_part {
        assembly.objects(namespaces.await);
        assembly.send(on_part);
        assembly.objects(workloads.await);
        assembly.send(on_part);
        assembly.pods(pods.await);
        assembly.send(on_part);
        let (rest, groups_and_optional) = futures::join!(rest, groups_and_optional);
        assembly.objects(rest);
        assembly.groups_and_optional(groups_and_optional);
    } else {
        let (namespaces, workloads, pods, rest, groups_and_optional) =
            futures::join!(namespaces, workloads, pods, rest, groups_and_optional);
        assembly.objects(namespaces);
        assembly.objects(workloads);
        assembly.pods(pods);
        assembly.objects(rest);
        assembly.groups_and_optional(groups_and_optional);
    }
    if assembly.wants_served() {
        let at = progress.add([ENDPOINT_SLICE].into_iter());
        let result = async {
            known_refusal(ENDPOINT_SLICE)?;
            let path = collection_path("discovery.k8s.io", "v1", "endpointslices", namespace)
                .map_err(|reason| (None, reason))?;
            read_pages_code(
                client,
                &path,
                &ListParams::default(),
                PageForm::Objects,
                &|items| progress.page(at, items),
                |page: SlicePage| {
                    Ok(page
                        .items
                        .unwrap_or_default()
                        .into_iter()
                        .filter_map(served_service)
                        .collect::<Vec<_>>())
                },
            )
            .await
            .map(|(pages, end, _)| (pages, end))
        }
        .await;
        progress.finish(at, &result);
        assembly.served(result);
    }
    Ok(assembly.finish())
}

/// The one item read instead of the Namespace list for a map that reads only one namespace. If
/// absent (404), make it an empty page. Not a failure in the Operation Log.
async fn read_namespace(client: &Client, name: &str) -> ObjectsRead {
    let request = collection_path("", "v1", "namespaces", None)
        .and_then(|path| {
            http::Request::get(format!("{path}/{name}"))
                .body(Vec::new())
                .map_err(|error| error.to_string())
        })
        .map_err(|reason| (None, reason))?;
    match expecting(
        404,
        "not found",
        within_code(client.request::<MapObject>(request)),
    )
    .await
    {
        Ok(object) => Ok((
            vec![vec![trim(&KINDS[NAMESPACE_AT], object)]],
            PagesEnd::Done,
        )),
        Err((Some(404), _)) => Ok((vec![Vec::new()], PagesEnd::Done)),
        Err(failure) => Err(failure),
    }
}

/// Position of Namespace in KINDS.
const NAMESPACE_AT: usize = 0;
/// Not a kind, but the name put into failed when it could not be read.
pub(crate) const API_GROUPS: &str = "API groups";

/// Result of reading the list of one kind. The items trimmed page by page, and why reading ended.
type ObjectsRead = Result<(Vec<Vec<MapObject>>, PagesEnd), ReadFailure>;

/// Result of reading API groups and the kinds read only on clusters where they are installed: the
/// group list, the installed kinds per OPTIONAL_APIS, and the lists of those kinds in order.
type GroupsRead = (
    Result<APIGroupList, ReadFailure>,
    Vec<Result<Vec<&'static MapKind>, ReadFailure>>,
    Vec<ObjectsRead>,
);

/// The map into which kinds that have been read are placed in stage order.
#[derive(Default)]
struct Assembly {
    map: ClusterMap,
    /// Whether even one of the KINDS kinds or Pods was read.
    read_any: bool,
    /// Kinds already placed (KINDS kinds, Pod, API groups).
    done: Vec<&'static str>,
    /// Whether the Pod list was read to the end.
    all_pods: bool,
    /// Whether the cluster has EndpointSlice. false if the group list cannot be read.
    has_slices: bool,
}

impl Assembly {
    fn objects(&mut self, results: Vec<(usize, ObjectsRead)>) {
        for (at, result) in results {
            self.done.push(KINDS[at].kind);
            let read = put(&mut self.map, &KINDS[at], result);
            // On a map that reads only one namespace, reading only the single Namespace item tells
            // nothing about its contents.
            self.read_any |= read && (at != NAMESPACE_AT || self.map.scope.is_none());
        }
    }

    fn pods(&mut self, result: Result<(Vec<Vec<MapPod>>, PagesEnd), ReadFailure>) {
        self.done.push("Pod");
        match result {
            Ok((pages, end)) => {
                self.all_pods = end == PagesEnd::Done;
                record_end(&mut self.map, "Pod", end);
                self.map.pods = pages.into_iter().flatten().collect();
                self.read_any = true;
            }
            Err(reason) => fail(&mut self.map, "Pod", reason),
        }
    }

    fn groups_and_optional(&mut self, (groups, offered, read): GroupsRead) {
        self.done.push(API_GROUPS);
        match groups {
            Ok(groups) => {
                self.has_slices = offers(&groups, ENDPOINT_SLICE_GROUP_VERSION);
                self.map.gateway_api_outdated = groups.groups.iter().any(|group| {
                    group.name == GATEWAY_GROUP
                        && !group.versions.iter().any(|version| version.version == "v1")
                });
                self.map.other_policy_apis = groups
                    .groups
                    .into_iter()
                    .map(|group| group.name)
                    .filter(|name| OTHER_POLICY_GROUPS.contains(&name.as_str()))
                    .collect();
            }
            Err(reason) => fail(&mut self.map, API_GROUPS, reason),
        }
        // Kinds read only on clusters where they are installed are not counted in deciding whether
        // nothing could be read, whether or not they were read.
        let mut read = read.into_iter();
        for (api, kinds) in OPTIONAL_APIS.iter().zip(offered) {
            let kinds = kinds.unwrap_or_else(|reason| {
                fail(&mut self.map, api.name, reason);
                Vec::new()
            });
            // Even with no items, convey that the kinds exist.
            match kinds.first().map(|kind| kind.group) {
                Some(GATEWAY_GROUP) => self.map.gateway_api = Some(GatewayApi::default()),
                Some(AUTOSCALING_GROUP) => self.map.autoscalers = Some(Vec::new()),
                Some(_) => self.map.argo_cd = Some(ArgoCd::default()),
                None => {}
            }
            for (kind, result) in kinds.into_iter().zip(read.by_ref()) {
                put(&mut self.map, kind, result);
            }
        }
    }

    /// Whether to check for endpoints with EndpointSlice.
    fn wants_served(&self) -> bool {
        !self.all_pods && self.has_slices && !self.map.services.is_empty()
    }

    fn served(&mut self, result: Result<(Vec<Vec<String>>, PagesEnd), ReadFailure>) {
        match result {
            Ok((pages, end)) => {
                record_end(&mut self.map, ENDPOINT_SLICE, end);
                // If the order wavered, the map would be rebuilt even with the same contents. Sort
                // and remove duplicates.
                let services: BTreeSet<String> = pages.into_iter().flatten().collect();
                self.map.served_services = Some(services.into_iter().collect());
            }
            Err(reason) => fail(&mut self.map, ENDPOINT_SLICE, reason),
        }
    }

    /// Puts the kinds not yet read into pending and passes the map so far. Nothing is passed if
    /// nothing has been read yet.
    fn send(&mut self, on_part: &(dyn Fn(&ClusterMap) + Sync)) {
        if !self.read_any && self.map.namespaces.is_empty() {
            return;
        }
        self.map.pending = KINDS
            .iter()
            .map(|kind| kind.kind)
            .chain(["Pod", API_GROUPS])
            .filter(|name| !self.done.contains(name))
            .map(str::to_owned)
            .collect();
        on_part(&self.map);
    }

    /// If not one could be read, set unreadable. The UI decides which reason to show. Kinds read
    /// partway are included in read_any, so they are not counted as failures here.
    fn finish(mut self) -> ClusterMap {
        self.map.unreadable = !self.read_any;
        self.map.pending.clear();
        self.map
    }
}

/// Puts a kind that has been read into the map. A kind that could not be read goes into failed.
/// Returns true if it was read.
fn put(map: &mut ClusterMap, kind: &MapKind, result: ObjectsRead) -> bool {
    let (pages, end) = match result {
        Ok(read) => read,
        Err(reason) => {
            fail(map, kind.kind, reason);
            return false;
        }
    };
    record_end(map, kind.kind, end);
    let slot = match kind.slot {
        Slot::Namespaces => &mut map.namespaces,
        Slot::Workloads => &mut map.workloads,
        Slot::Services => &mut map.services,
        Slot::Ingresses => &mut map.ingresses,
        Slot::NetworkPolicies => &mut map.network_policies,
        // For kinds read only on clusters where they are installed, argo_cd, gateway_api and
        // autoscalers have been made Some beforehand.
        Slot::Applications => &mut map.argo_cd.get_or_insert_default().applications,
        Slot::ApplicationSets => &mut map.argo_cd.get_or_insert_default().application_sets,
        Slot::AppProjects => &mut map.argo_cd.get_or_insert_default().app_projects,
        Slot::Routes => &mut map.gateway_api.get_or_insert_default().routes,
        Slot::Gateways => &mut map.gateway_api.get_or_insert_default().gateways,
        Slot::ListenerSets => &mut map.gateway_api.get_or_insert_default().listener_sets,
        Slot::Autoscalers => map.autoscalers.get_or_insert_default(),
    };
    slot.extend(pages.into_iter().flatten());
    true
}

/// Puts a kind of which not a single item could be read, with the reason, into the map's failed.
fn fail(map: &mut ClusterMap, kind: &str, (code, reason): ReadFailure) {
    map.failed.push(MapFailure {
        kind: kind.to_owned(),
        reason,
        partial: false,
        refused: code == Some(FORBIDDEN),
    });
}

/// Records why reading ended on the map. A kind cut off by the limit or by a continuation failure
/// goes into truncated, and the map is shown with what was read. A continuation failure also goes
/// into failed, with the reason and partial: true, so that it is not mistaken for a large number of
/// items.
fn record_end(map: &mut ClusterMap, kind: &str, end: PagesEnd) {
    if end == PagesEnd::Done {
        return;
    }
    map.truncated.push(kind.to_owned());
    if let PagesEnd::Broken(reason) = end {
        map.failed.push(MapFailure {
            kind: kind.to_owned(),
            reason,
            partial: true,
            refused: false,
        });
    }
}

/// Fills in kind on one item read and keeps from spec and status only the fields passed to the UI.
fn trim(kind: &MapKind, object: MapObject) -> MapObject {
    let mut spec = prune(object.spec, kind.spec);
    if matches!(kind.slot, Slot::ApplicationSets) {
        generator_types(&mut spec);
    }
    MapObject {
        kind: kind.kind.to_owned(),
        spec,
        status: match kind.status {
            Some([]) => Value::Null,
            paths => prune(object.status, paths),
        },
        ..object
    }
}

/// Keeps only the listed fields from spec or status. None keeps all. Fields can point deep, joined
/// with `.`. `source.repoURL` keeps only that value, and a field ending in an object, like
/// `syncPolicy.automated`, keeps everything under it. If there is an array partway, the rest is
/// applied per element (`resources.kind` keeps kind of each element of resources). Absent fields
/// are omitted rather than filled with null. If an intermediate object has none of the listed
/// fields, it becomes an empty object. A value that is not an object (such as null when there is no
/// spec) is returned as is.
fn prune(value: Value, paths: Option<&[&str]>) -> Value {
    let Some(paths) = paths else {
        return value;
    };
    if !value.is_object() {
        return value;
    }
    let paths: Vec<Vec<&str>> = paths.iter().map(|path| path.split('.').collect()).collect();
    let paths: Vec<&[&str]> = paths.iter().map(Vec::as_slice).collect();
    pick(value, &paths).unwrap_or(Value::Null)
}

/// Keeps values along the remaining route. Where the route has been fully traversed, everything
/// under it is kept. A value that is neither an object nor an array while route remains is omitted
/// (returns None).
pub(crate) fn pick(value: Value, paths: &[&[&str]]) -> Option<Value> {
    if paths.iter().any(|path| path.is_empty()) {
        return Some(value);
    }
    match value {
        Value::Array(items) => Some(Value::Array(
            items
                .into_iter()
                .filter_map(|item| pick(item, paths))
                .collect(),
        )),
        Value::Object(fields) => Some(Value::Object(
            fields
                .into_iter()
                .filter_map(|(key, field)| {
                    let rest: Vec<&[&str]> = paths
                        .iter()
                        .filter(|path| path[0] == key)
                        .map(|path| &path[1..])
                        .collect();
                    if rest.is_empty() {
                        return None;
                    }
                    pick(field, &rest).map(|field| (key, field))
                })
                .collect(),
        )),
        _ => None,
    }
}

/// Reduces ApplicationSet generators to their type names only (`[{"list": {...}}]` becomes
/// `[{"list": {}}]`). Values (such as list elements) can be written directly in a generator, so the
/// contents are not passed to the UI. The selector placed beside it narrows the candidates produced
/// and is not a type, so not even its name is passed. Anything of a different shape errs on the
/// side of not passing its contents.
fn generator_types(spec: &mut Value) {
    let Some(fields) = spec.as_object_mut() else {
        return;
    };
    let Some(generators) = fields.remove("generators") else {
        return;
    };
    let types = generators
        .as_array()
        .into_iter()
        .flatten()
        .map(|generator| {
            Value::Object(
                generator
                    .as_object()
                    .into_iter()
                    .flat_map(|generator| generator.keys())
                    .filter(|name| name.as_str() != "selector")
                    .map(|name| (name.clone(), Value::Object(Map::new())))
                    .collect(),
            )
        })
        .collect();
    fields.insert("generators".to_owned(), Value::Array(types));
}

/// Keeps only those of keys that have a value.
fn keep(value: &Value, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|&key| Some((key.to_owned(), value.get(key)?.clone())))
            .collect(),
    )
}

/// Fields needed to decide why a Pod that is not ready (not Ready, and neither finished
/// successfully nor being deleted) is so.
fn unready(phase: &str, status: &PodStatus, spec: &PodSpec) -> Option<Value> {
    let each = |value: Option<&Value>, pick: &dyn Fn(&Value) -> Value| -> Vec<Value> {
        value
            .and_then(Value::as_array)
            .map(|entries| entries.iter().map(pick).collect())
            .unwrap_or_default()
    };

    let conditions = status.rest.get("conditions");
    let ready = conditions
        .and_then(Value::as_array)
        .is_some_and(|conditions| {
            conditions
                .iter()
                .any(|condition| condition["type"] == "Ready" && condition["status"] == "True")
        });
    if ready || phase == "Succeeded" {
        return None;
    }
    let ended = |state: &Value| {
        state
            .get("terminated")
            .map(|terminated| keep(terminated, &["exitCode", "reason", "signal"]))
    };
    let container = |entry: &Value| {
        let mut picked = keep(entry, &["name", "ready"]);
        if let Some(state) = entry.get("state") {
            let mut now = serde_json::Map::new();
            if let Some(waiting) = state.get("waiting") {
                now.insert("waiting".into(), keep(waiting, &["reason", "message"]));
            }
            // It is enough to know that it is running, so the start time is not included.
            if state.get("running").is_some() {
                now.insert("running".into(), serde_json::json!({}));
            }
            if let Some(terminated) = ended(state) {
                now.insert("terminated".into(), terminated);
            }
            picked["state"] = Value::Object(now);
        }
        if let Some(terminated) = entry.get("lastState").and_then(&ended) {
            picked["lastState"] = serde_json::json!({ "terminated": terminated });
        }
        picked
    };
    let images = |containers: &Option<Vec<PodContainer>>| -> Value {
        containers
            .iter()
            .flatten()
            .map(|container| {
                serde_json::json!({
                    "name": container.name,
                    "image": container.image,
                    "restartPolicy": container.restart_policy,
                })
            })
            .collect()
    };
    Some(serde_json::json!({
        "status": {
            "phase": phase,
            "reason": status.rest.get("reason"),
            "message": status.rest.get("message"),
            "conditions": each(conditions, &|condition| {
                keep(condition, &["type", "status", "reason", "message"])
            }),
            "containerStatuses": each(status.rest.get("containerStatuses"), &container),
            "initContainerStatuses": each(status.rest.get("initContainerStatuses"), &container),
        },
        "spec": {
            "containers": images(&spec.containers),
            "initContainers": images(&spec.init_containers),
        },
    }))
}

fn to_map_pods(table: PodTable) -> Vec<MapPod> {
    let columns = table.column_definitions.unwrap_or_default();
    let index = |name: &str| columns.iter().position(|column| column.name == name);
    let (status, ready, restarts) = (index("Status"), index("Ready"), index("Restarts"));
    let cell = |row: &PodRow, at: Option<usize>| {
        at.and_then(|at| row.cells.get(at))
            .map(cell_text)
            .unwrap_or_default()
    };
    table
        .rows
        .unwrap_or_default()
        .into_iter()
        .map(|row| {
            let (status, ready, restarts) =
                (cell(&row, status), cell(&row, ready), cell(&row, restarts));
            let PodObject {
                metadata,
                spec,
                status: pod_status,
            } = row.object;
            let owners = metadata.owner_references.unwrap_or_default();
            // Old API servers return only the number, so if there are no parentheses, use it as is.
            let restarts = match restarts.split_once(" (") {
                Some((count, _)) => count.to_owned(),
                None => restarts,
            };
            let phase = pod_status.phase.clone().unwrap_or_default();
            // For a Pod being deleted, no reason is counted.
            let unready = match metadata.deletion_timestamp {
                Some(_) => None,
                None => unready(&phase, &pod_status, &spec),
            };
            // If there is podIPs, use only that (do not assume the first is the same as podIP). If
            // absent or empty, use podIP.
            let ips = match pod_status.pod_ips {
                Some(ips) if !ips.is_empty() => ips.into_iter().map(|ip| ip.ip).collect(),
                _ => pod_status.pod_ip.into_iter().collect(),
            };
            MapPod {
                namespace: metadata.namespace.unwrap_or_default(),
                name: metadata.name,
                uid: metadata.uid,
                labels: metadata.labels.unwrap_or_default(),
                // Choose the one that manages it (controller: true). If there is no mark, the first
                // one.
                owner: owners
                    .iter()
                    .find(|owner| owner.controller == Some(true))
                    .or(owners.first())
                    .cloned(),
                status,
                ready,
                restarts,
                phase,
                unready,
                node: spec.node_name,
                ips,
                host_network: spec.host_network.unwrap_or(false),
                dns_policy: spec.dns_policy.filter(|policy| policy != "ClusterFirst"),
                // An init container with restartPolicy: Always (native sidecar) runs for as long as
                // the Pod runs and also exposes ports. Ordinary init containers finish beforehand,
                // so they are not included.
                ports: spec
                    .containers
                    .unwrap_or_default()
                    .into_iter()
                    .chain(
                        spec.init_containers
                            .unwrap_or_default()
                            .into_iter()
                            .filter(|container| {
                                container.restart_policy.as_deref() == Some("Always")
                            }),
                    )
                    .flat_map(|container| container.ports.unwrap_or_default())
                    .map(|port| MapPort {
                        name: port.name.unwrap_or_default(),
                        port: port.container_port,
                        protocol: port.protocol.unwrap_or_else(|| "TCP".to_owned()),
                    })
                    .collect(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use std::sync::Arc;

    use super::*;
    use crate::cluster::{DEV_CONTEXT, KubeconfigSource, MAX_PAGES, api_resources, connect};
    use crate::operations::OperationLog;

    #[test]
    fn argo_cd_group_and_version_constants_agree_with_the_kind_definitions() {
        // ARGO_CD_GROUP_VERSION used for detection, ARGO_CD_VERSION used for loading, and each
        // kind's group are separate constants.
        for kind in ARGO_CD_KINDS {
            assert_eq!(
                format!("{}/{ARGO_CD_VERSION}", kind.group),
                ARGO_CD_GROUP_VERSION
            );
        }
    }

    #[test]
    fn pods_have_the_same_status_strings_as_the_list_plus_owner_and_named_ports() {
        let table: PodTable = serde_json::from_value(json!({
            "columnDefinitions": [
                { "name": "Name" }, { "name": "Ready" }, { "name": "Status" },
                { "name": "Restarts" }, { "name": "Age" }
            ],
            "rows": [{
                "cells": ["web-1", "1/2", "CrashLoopBackOff", "3 (10s ago)", "5m"],
                "object": {
                    "metadata": {
                        "name": "web-1", "namespace": "shop", "uid": "p1",
                        "labels": { "app": "web" },
                        "ownerReferences": [
                            { "kind": "Other", "name": "x", "uid": "o0" },
                            { "apiVersion": "apps/v1", "kind": "ReplicaSet", "name": "web-5d", "uid": "o1", "controller": true }
                        ]
                    },
                    "spec": {
                        "nodeName": "node-1",
                        "hostNetwork": true,
                        "dnsPolicy": "ClusterFirstWithHostNet",
                        "containers": [
                            { "ports": [
                                { "name": "http", "containerPort": 8080 },
                                { "containerPort": 9090 },
                                { "name": "dns", "containerPort": 53, "protocol": "UDP" }
                            ] },
                            {}
                        ],
                        "initContainers": [
                            { "restartPolicy": "Always", "ports": [{ "name": "metrics", "containerPort": 15020 }] },
                            { "ports": [{ "name": "setup", "containerPort": 7000 }] }
                        ]
                    },
                    "status": { "phase": "Running", "podIP": "10.42.0.7" }
                }
            }, {
                "cells": ["bare", "1/1", "Running", "0", "1m"],
                "object": {
                    "metadata": { "name": "bare", "namespace": "shop", "uid": "p2" },
                    "spec": { "dnsPolicy": "ClusterFirst" }
                }
            }]
        }))
        .unwrap();

        let pods = to_map_pods(table);

        assert_eq!(pods[0].status, "CrashLoopBackOff");
        assert_eq!(pods[0].ready, "1/2");
        // Restarts is the count only. The elapsed time changes on every re-read.
        assert_eq!(pods[0].restarts, "3");
        assert_eq!(pods[0].phase, "Running");
        assert_eq!(pods[0].owner.as_ref().unwrap().name, "web-5d");
        // apiVersion is passed too, so that the UI can tell it apart from CRDs with the same kind
        // name.
        assert_eq!(pods[0].owner.as_ref().unwrap().api_version, "apps/v1");
        assert_eq!(pods[0].node.as_deref(), Some("node-1"));
        assert_eq!(pods[0].ips, ["10.42.0.7"]);
        assert!(pods[0].host_network);
        assert_eq!(
            pods[0].dns_policy.as_deref(),
            Some("ClusterFirstWithHostNet")
        );
        // The default ClusterFirst is not sent.
        assert_eq!(pods[1].dns_policy, None);
        assert_eq!(
            pods[0].ports,
            [
                MapPort {
                    name: "http".to_owned(),
                    port: 8080,
                    protocol: "TCP".to_owned()
                },
                // Declarations with only a number are passed too (to see whether a Service's
                // numeric targetPort is declared).
                MapPort {
                    name: String::new(),
                    port: 9090,
                    protocol: "TCP".to_owned()
                },
                MapPort {
                    name: "dns".to_owned(),
                    port: 53,
                    protocol: "UDP".to_owned()
                },
                // Include the ports of native sidecars, not the ports of init containers that
                // finish.
                MapPort {
                    name: "metrics".to_owned(),
                    port: 15020,
                    protocol: "TCP".to_owned()
                },
            ]
        );
        // A Pod with no owner, labels or containers can be read.
        assert_eq!(pods[1].owner, None);
        assert!(pods[1].labels.is_empty());
        assert!(!pods[1].host_network);
        assert_eq!(pods[1].restarts, "0");
        assert!(pods[1].ips.is_empty());
    }

    #[test]
    fn only_pods_that_are_not_ready_get_the_reason_fields_without_times() {
        let not_ready = json!({ "type": "Ready", "status": "False", "lastTransitionTime": "2026-01-01T00:00:00Z" });
        let table: PodTable = serde_json::from_value(json!({
            "rows": [
                { "cells": [], "object": {
                    "metadata": { "name": "stuck" },
                    "spec": { "containers": [{ "name": "app", "image": "nginx:nope" }] },
                    "status": {
                        "phase": "Pending",
                        "conditions": [not_ready],
                        "containerStatuses": [{
                            "name": "app", "ready": false, "image": "nginx:nope",
                            "state": { "waiting": { "reason": "ErrImagePull", "message": "not found" } },
                            "lastState": { "terminated": { "exitCode": 1, "reason": "Error", "finishedAt": "2026-01-01T00:00:00Z" } }
                        }]
                    }
                } },
                { "cells": [], "object": { "metadata": { "name": "ready" }, "status": {
                    "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }]
                } } },
                { "cells": [], "object": { "metadata": { "name": "done" }, "status": { "phase": "Succeeded" } } },
                { "cells": [], "object": {
                    "metadata": { "name": "going", "deletionTimestamp": "2026-01-01T00:00:00Z" },
                    "status": { "phase": "Running", "conditions": [not_ready] }
                } }
            ]
        }))
        .unwrap();

        let pods = to_map_pods(table);

        assert_eq!(
            pods[0].unready,
            Some(json!({
                "status": {
                    "phase": "Pending",
                    "reason": null,
                    "message": null,
                    "conditions": [{ "type": "Ready", "status": "False" }],
                    "containerStatuses": [{
                        "name": "app", "ready": false,
                        "state": { "waiting": { "reason": "ErrImagePull", "message": "not found" } },
                        "lastState": { "terminated": { "exitCode": 1, "reason": "Error" } }
                    }],
                    "initContainerStatuses": []
                },
                "spec": {
                    "containers": [{ "name": "app", "image": "nginx:nope", "restartPolicy": null }],
                    "initContainers": []
                }
            }))
        );
        assert!(pods[1..].iter().all(|pod| pod.unready.is_none()));
    }

    #[test]
    fn pod_ips_include_all_of_pod_ips_in_order_or_pod_ip_if_there_are_none() {
        let table: PodTable = serde_json::from_value(json!({
            "rows": [
                { "cells": [], "object": { "metadata": { "name": "dual" }, "status": {
                    "podIP": "10.42.0.7",
                    "podIPs": [{ "ip": "10.42.0.7" }, { "ip": "fd00:10:42::7" }]
                } } },
                { "cells": [], "object": { "metadata": { "name": "single" }, "status": { "podIP": "10.42.0.8" } } },
                // If podIPs is an empty array, use podIP.
                { "cells": [], "object": { "metadata": { "name": "empty" }, "status": { "podIP": "10.42.0.9", "podIPs": [] } } },
                { "cells": [], "object": { "metadata": { "name": "pending" }, "status": { "phase": "Pending" } } }
            ]
        }))
        .unwrap();

        let ips: Vec<Vec<String>> = to_map_pods(table).into_iter().map(|pod| pod.ips).collect();

        assert_eq!(
            ips,
            [
                vec!["10.42.0.7".to_owned(), "fd00:10:42::7".to_owned()],
                vec!["10.42.0.8".to_owned()],
                vec!["10.42.0.9".to_owned()],
                vec![],
            ]
        );
    }

    #[test]
    fn networkpolicy_spec_is_passed_without_changing_empty_or_omitted() {
        // Empty ingress (deny all), no from (allow all) and empty namespaceSelector (all
        // namespaces) are passed as is.
        let page: ObjectPage = serde_json::from_value(json!({
            "metadata": { "continue": "" },
            "items": [{
                "metadata": { "name": "deny", "namespace": "shop", "uid": "n1" },
                "spec": {
                    "podSelector": {},
                    "policyTypes": ["Ingress", "Egress"],
                    "ingress": [],
                    "egress": [{ "to": [{ "namespaceSelector": {} }] }, {}]
                }
            }]
        }))
        .unwrap();
        let policy = page.items.unwrap().remove(0);
        let sent = serde_json::to_value(MapObject {
            spec: prune(policy.spec, None),
            ..policy
        })
        .unwrap();

        assert_eq!(
            sent["spec"],
            json!({
                "podSelector": {},
                "policyTypes": ["Ingress", "Egress"],
                "ingress": [],
                "egress": [{ "to": [{ "namespaceSelector": {} }] }, {}]
            })
        );
        // Absent fields are omitted rather than replaced with empty values.
        assert!(sent.get("status").is_none());
        assert!(sent["metadata"].get("labels").is_none());
    }

    #[test]
    fn ownerreferences_pass_the_controller_mark_and_apiversion_as_is() {
        // The controller mark is passed so that the UI can choose the managing one when there are
        // several owners. apiVersion is also passed as is.
        let meta: MapMeta = serde_json::from_value(json!({
            "name": "web-5d", "uid": "r1",
            "ownerReferences": [
                { "apiVersion": "example.com/v1", "kind": "Other", "name": "x", "uid": "o1" },
                { "apiVersion": "apps/v1", "kind": "Deployment", "name": "web", "uid": "o2", "controller": true }
            ]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(meta).unwrap()["ownerReferences"],
            json!([
                { "apiVersion": "example.com/v1", "kind": "Other", "name": "x", "uid": "o1" },
                { "apiVersion": "apps/v1", "kind": "Deployment", "name": "web", "uid": "o2", "controller": true }
            ])
        );
    }

    #[test]
    fn fields_that_decide_update_progress_are_passed_to_the_ui() {
        // generation and creationTimestamp remain in metadata, observedGeneration and
        // updatedReplicas in status.
        let meta: MapMeta = serde_json::from_value(json!({
            "name": "web", "uid": "d1", "generation": 3,
            "creationTimestamp": "2026-12-05T00:00:00Z"
        }))
        .unwrap();
        let sent = serde_json::to_value(meta).unwrap();
        assert_eq!(sent["generation"], json!(3));
        assert_eq!(sent["creationTimestamp"], json!("2026-12-05T00:00:00Z"));
        // Omitted when absent.
        let bare = serde_json::to_value(MapMeta::default()).unwrap();
        assert!(bare.get("generation").is_none());
        assert!(bare.get("creationTimestamp").is_none());

        let kind = |name: &str| KINDS.iter().find(|kind| kind.kind == name).unwrap();
        let sent = trim(
            kind("Deployment"),
            MapObject {
                kind: String::new(),
                metadata: MapMeta::default(),
                spec: json!({ "replicas": 3, "paused": true, "strategy": {} }),
                status: json!({ "observedGeneration": 2, "updatedReplicas": 1 }),
            },
        );
        assert_eq!(sent.spec, json!({ "replicas": 3, "paused": true }));
        assert_eq!(
            sent.status,
            json!({ "observedGeneration": 2, "updatedReplicas": 1 })
        );
        // For a DaemonSet, keep updateStrategy.type to tell whether it is set to manual updates
        // (OnDelete).
        let sent = trim(
            kind("DaemonSet"),
            MapObject {
                kind: String::new(),
                metadata: MapMeta::default(),
                spec: json!({ "updateStrategy": { "type": "OnDelete", "rollingUpdate": {} } }),
                status: Value::Null,
            },
        );
        assert_eq!(
            sent.spec,
            json!({ "updateStrategy": { "type": "OnDelete" } })
        );
        // For a StatefulSet, also keep the fields that tell whether it is keeping old Pods as
        // configured.
        let sent = trim(
            kind("StatefulSet"),
            MapObject {
                kind: String::new(),
                metadata: MapMeta::default(),
                spec: json!({
                    "replicas": 3,
                    "ordinals": { "start": 1 },
                    "updateStrategy": { "type": "RollingUpdate", "rollingUpdate": { "partition": 2, "maxUnavailable": 1 } }
                }),
                status: Value::Null,
            },
        );
        assert_eq!(
            sent.spec,
            json!({
                "replicas": 3,
                "ordinals": { "start": 1 },
                "updateStrategy": { "type": "RollingUpdate", "rollingUpdate": { "partition": 2 } }
            })
        );
    }

    #[test]
    fn prune_keeps_deep_fields_whole_subtrees_and_per_array_element_and_omits_missing_fields() {
        let value = json!({
            "source": { "repoURL": "https://example.com/repo.git", "helm": { "values": "x" } },
            "syncPolicy": { "automated": { "prune": true, "selfHeal": false }, "retry": {} },
            "resources": [
                { "kind": "Deployment", "name": "web", "syncWave": 1 },
                { "name": "no-kind" },
                {}
            ],
            "other": 1
        });

        assert_eq!(
            prune(
                value,
                Some(&[
                    "source.repoURL",
                    "source.path",
                    "syncPolicy.automated",
                    "resources.kind",
                    "resources.name",
                    "missing.deep",
                ])
            ),
            json!({
                // Keep only the leaves, and do not fill absent paths with null.
                "source": { "repoURL": "https://example.com/repo.git" },
                // A field ending in an object keeps everything under it.
                "syncPolicy": { "automated": { "prune": true, "selfHeal": false } },
                // Applied to each array element, without changing the number or order of elements.
                "resources": [
                    { "kind": "Deployment", "name": "web" },
                    { "name": "no-kind" },
                    {}
                ]
            })
        );

        // If something partway is a string or the like, omit that field.
        assert_eq!(
            prune(json!({ "source": "text" }), Some(&["source.repoURL"])),
            json!({})
        );
        // If an intermediate object does not have the listed fields, make it an empty object.
        assert_eq!(
            prune(
                json!({ "source": { "chart": "x" } }),
                Some(&["source.repoURL"])
            ),
            json!({ "source": {} })
        );
    }

    #[test]
    fn prune_does_not_change_handling_of_single_level_fields_none_and_non_objects() {
        let deployment = json!({ "replicas": 3, "template": { "spec": { "containers": [] } } });
        assert_eq!(
            prune(deployment.clone(), Some(&["replicas"])),
            json!({ "replicas": 3 })
        );
        // If there are no listed fields, make it an empty object (same as Namespace and DaemonSet).
        assert_eq!(prune(deployment.clone(), Some(&[])), json!({}));
        // None keeps all (Ingress, NetworkPolicy, status of existing kinds).
        assert_eq!(prune(deployment.clone(), None), deployment);
        // When there is no spec (null), it stays null.
        assert_eq!(prune(Value::Null, Some(&["replicas"])), Value::Null);

        // The status of existing kinds is passed as is.
        let status = json!({ "readyReplicas": 1, "conditions": [{ "type": "Available" }] });
        let object = MapObject {
            kind: String::new(),
            metadata: MapMeta::default(),
            spec: deployment,
            status: status.clone(),
        };
        let deployment_kind = KINDS.iter().find(|kind| kind.kind == "Deployment").unwrap();
        let sent = trim(deployment_kind, object);
        assert_eq!(sent.kind, "Deployment");
        assert_eq!(sent.spec, json!({ "replicas": 3, "template": {} }));
        assert_eq!(sent.status, status);
    }

    #[test]
    fn workloads_pass_only_selector_and_template_labels_not_environment_variables() {
        let template = json!({
            "metadata": { "labels": { "app.kubernetes.io/name": "web" }, "annotations": { "note": "x" } },
            "spec": { "containers": [{ "name": "app", "env": [{ "name": "TOKEN", "value": "secret-value" }] }] }
        });
        let kept = json!({ "metadata": { "labels": { "app.kubernetes.io/name": "web" } } });
        let kinds = KINDS
            .iter()
            .filter(|kind| matches!(kind.slot, Slot::Workloads));
        for kind in kinds {
            let (spec, expected) = if kind.kind == "CronJob" {
                (
                    json!({ "jobTemplate": { "metadata": { "name": "x" }, "spec": { "template": template } } }),
                    json!({ "jobTemplate": { "spec": { "template": kept } } }),
                )
            } else {
                let selector = json!({ "matchLabels": { "app.kubernetes.io/name": "web" } });
                (
                    json!({ "selector": selector, "template": template }),
                    json!({ "selector": selector, "template": kept }),
                )
            };
            let sent = trim(
                kind,
                MapObject {
                    kind: String::new(),
                    metadata: MapMeta::default(),
                    spec,
                    status: Value::Null,
                },
            );
            assert_eq!(sent.spec, expected, "{}", kind.kind);
            assert!(
                !serde_json::to_string(&sent)
                    .unwrap()
                    .contains("secret-value")
            );
        }
    }

    /// Number of progress items for the fixed kinds. KINDS is followed by Pod and API groups, and
    /// the Argo CD kinds are added after those.
    const BASE: usize = KINDS.len() + 2;

    fn argo_cd_kind(name: &str) -> &'static MapKind {
        ARGO_CD_KINDS.iter().find(|kind| kind.kind == name).unwrap()
    }

    #[test]
    fn application_keeps_only_used_fields_without_history_per_resource_results_or_values() {
        let object: MapObject = serde_json::from_value(json!({
            "metadata": { "name": "guestbook", "namespace": "argocd", "uid": "a1" },
            "spec": {
                "project": "default",
                "destination": { "server": "https://kubernetes.default.svc", "namespace": "guestbook" },
                "source": {
                    "repoURL": "https://github.com/argoproj/argocd-example-apps.git",
                    "path": "guestbook",
                    "targetRevision": "HEAD",
                    "helm": { "values": "password: secret" }
                },
                "sources": [{
                    "repoURL": "https://github.com/example/chart.git",
                    "path": "charts/web",
                    "targetRevision": "v1",
                    "chart": "web",
                    "helm": { "values": "password: secret" }
                }, {
                    "repoURL": "https://github.com/example/values.git",
                    "ref": "values",
                    "plugin": { "env": [{ "name": "TOKEN", "value": "secret" }] }
                }],
                "syncPolicy": {
                    "automated": { "prune": true, "selfHeal": true, "allowEmpty": true },
                    "syncOptions": ["CreateNamespace=true"]
                },
                "sourceHydrator": {
                    "drySource": {
                        "repoURL": "https://github.com/example/dry.git",
                        "targetRevision": "HEAD",
                        "helm": { "values": "token: secret" }
                    },
                    "syncSource": { "targetBranch": "env/prod", "path": "guestbook" }
                },
                "info": [{ "name": "owner", "value": "team" }]
            },
            "status": {
                "sync": {
                    "status": "Synced",
                    "revision": "abc123",
                    "revisions": ["abc123", "def456"],
                    "comparedTo": {
                        "source": {
                            "repoURL": "https://github.com/argoproj/argocd-example-apps.git",
                            "path": "guestbook",
                            "helm": { "values": "password: secret" }
                        },
                        "destination": { "server": "https://kubernetes.default.svc" }
                    }
                },
                "controllerNamespace": "argocd",
                "health": { "status": "Healthy" },
                "resources": [{
                    "group": "apps", "version": "v1", "kind": "Deployment",
                    "namespace": "guestbook", "name": "guestbook-ui",
                    "status": "Synced", "health": { "status": "Healthy", "message": "ready" }, "syncWave": 0,
                    "requiresPruning": true, "hook": true
                }],
                "history": [{ "id": 1, "revision": "abc123", "deployedAt": "2026-12-01T00:00:00Z" }],
                "operationState": {
                    "phase": "Succeeded",
                    "message": "successfully synced (all tasks run)",
                    "startedAt": "2026-12-01T00:00:00Z",
                    "finishedAt": "2026-12-01T00:00:05Z",
                    "operation": { "sync": { "revision": "abc123", "dryRun": true } },
                    "syncResult": {
                        "revision": "abc123",
                        "sources": [{ "repoURL": "https://github.com/example/chart.git", "helm": { "values": "password: secret" } }],
                        "resources": [{ "kind": "Deployment", "message": "created" }]
                    }
                },
                "conditions": [{
                    "type": "SyncError", "message": "failed", "lastTransitionTime": "2026-12-01T00:00:00Z"
                }],
                "summary": { "images": ["nginx:1.27"], "externalURLs": ["https://guestbook.example.com"] },
                "reconciledAt": "2026-12-01T00:01:00Z",
                "sourceType": "Directory"
            }
        }))
        .unwrap();

        let sent = serde_json::to_value(trim(argo_cd_kind("Application"), object)).unwrap();

        assert_eq!(sent["kind"], "Application");
        assert_eq!(
            sent["spec"],
            json!({
                "project": "default",
                "destination": { "server": "https://kubernetes.default.svc", "namespace": "guestbook" },
                "source": {
                    "repoURL": "https://github.com/argoproj/argocd-example-apps.git",
                    "path": "guestbook",
                    "targetRevision": "HEAD"
                },
                // For multiple sources, keep only the listed fields per element. helm values and
                // plugin env are not passed.
                "sources": [{
                    "repoURL": "https://github.com/example/chart.git",
                    "path": "charts/web",
                    "targetRevision": "v1",
                    "chart": "web"
                }, {
                    "repoURL": "https://github.com/example/values.git",
                    "ref": "values"
                }],
                "sourceHydrator": {
                    "drySource": { "repoURL": "https://github.com/example/dry.git" },
                    "syncSource": { "targetBranch": "env/prod", "path": "guestbook" }
                },
                "syncPolicy": { "automated": { "prune": true, "selfHeal": true } }
            })
        );
        assert_eq!(
            sent["status"],
            json!({
                "sync": {
                    "status": "Synced", "revision": "abc123", "revisions": ["abc123", "def456"],
                    "comparedTo": { "source": {
                        "repoURL": "https://github.com/argoproj/argocd-example-apps.git",
                        "path": "guestbook"
                    } }
                },
                "controllerNamespace": "argocd",
                "health": { "status": "Healthy" },
                // Fields the map does not use (version, hook, health message, sync start time,
                // Conditions times, images, reconciledAt) are not passed.
                "resources": [{
                    "group": "apps", "kind": "Deployment",
                    "namespace": "guestbook", "name": "guestbook-ui",
                    "status": "Synced", "health": { "status": "Healthy" },
                    "requiresPruning": true
                }],
                "operationState": {
                    "phase": "Succeeded",
                    "message": "successfully synced (all tasks run)",
                    "finishedAt": "2026-12-01T00:00:05Z",
                    "operation": { "sync": { "dryRun": true } },
                    "syncResult": {
                        "revision": "abc123",
                        "sources": [{ "repoURL": "https://github.com/example/chart.git" }]
                    }
                },
                "conditions": [{ "type": "SyncError", "message": "failed" }],
                "summary": { "externalURLs": ["https://guestbook.example.com"] }
            })
        );
    }

    #[test]
    fn application_auto_sync_keeps_only_enabled_prune_and_selfheal_and_keeps_empty_automated() {
        let automated = |sync_policy: Value| {
            let object: MapObject = serde_json::from_value(json!({
                "metadata": { "name": "guestbook", "namespace": "argocd", "uid": "a1" },
                "spec": { "syncPolicy": sync_policy }
            }))
            .unwrap();
            serde_json::to_value(trim(argo_cd_kind("Application"), object)).unwrap()["spec"].clone()
        };
        // An empty automated means enabled (the notation before Argo CD 3). Passed as empty.
        assert_eq!(
            automated(json!({ "automated": {} })),
            json!({ "syncPolicy": { "automated": {} } })
        );
        assert_eq!(
            automated(json!({ "automated": { "enabled": false, "allowEmpty": true } })),
            json!({ "syncPolicy": { "automated": { "enabled": false } } })
        );
        // If there is no automated, syncPolicy is empty (the UI reads it as automated sync
        // disabled).
        assert_eq!(
            automated(json!({ "syncOptions": ["CreateNamespace=true"] })),
            json!({ "syncPolicy": {} })
        );
        assert_eq!(
            automated(json!({ "automated": null })),
            json!({ "syncPolicy": {} })
        );
    }

    #[test]
    fn applicationset_generators_keep_only_the_type_names() {
        let object: MapObject = serde_json::from_value(json!({
            "metadata": { "name": "clusters", "namespace": "argocd", "uid": "s1" },
            "spec": {
                "generators": [
                    { "list": { "elements": [{ "cluster": "prod", "token": "secret" }] } },
                    { "matrix": { "generators": [
                        { "git": { "repoURL": "https://example.com/repo.git" } },
                        { "list": { "elements": [{ "password": "secret" }] } }
                    ] } },
                    { "git": { "repoURL": "https://example.com/repo.git" }, "selector": { "matchLabels": { "env": "prod" } } },
                    "not-an-object"
                ],
                "template": {
                    "metadata": { "name": "{{cluster}}" },
                    "spec": {
                        "project": "default",
                        "source": { "repoURL": "https://example.com/repo.git", "helm": { "values": "secret" } },
                        "destination": { "server": "{{url}}", "namespace": "guestbook" }
                    }
                },
                "goTemplate": true
            },
            "status": {
                "conditions": [{
                    "type": "ResourcesUpToDate", "status": "True", "message": "All applications have been generated successfully",
                    "reason": "ApplicationSetUpToDate", "lastTransitionTime": "2026-12-01T00:00:00Z"
                }],
                "resources": [{
                    "name": "prod-guestbook", "namespace": "argocd", "status": "Synced",
                    "health": { "status": "Healthy" }, "group": "argoproj.io", "kind": "Application"
                }]
            }
        }))
        .unwrap();

        let sent = serde_json::to_value(trim(argo_cd_kind("ApplicationSet"), object)).unwrap();

        assert_eq!(
            sent["spec"],
            json!({
                // Contents that can hold values are not passed. An element of a different shape
                // becomes an empty object. template is not used by the map, so it is not passed.
                "generators": [{ "list": {} }, { "matrix": {} }, { "git": {} }, {}]
            })
        );
        // The Applications it created (resources) and the Conditions reason are not used by the
        // map, so they are not passed.
        assert_eq!(
            sent["status"],
            json!({
                "conditions": [{
                    "type": "ResourcesUpToDate", "status": "True", "message": "All applications have been generated successfully"
                }]
            })
        );
    }

    #[test]
    fn appproject_keeps_only_used_fields_and_does_not_pass_status() {
        let object: MapObject = serde_json::from_value(json!({
            "metadata": { "name": "default", "namespace": "argocd", "uid": "p1" },
            "spec": {
                "description": "Default project",
                "sourceRepos": ["*"],
                "sourceNamespaces": ["team-a"],
                "destinations": [{ "server": "https://kubernetes.default.svc", "namespace": "*", "name": "in-cluster" }],
                "clusterResourceWhitelist": [{ "group": "*", "kind": "*" }],
                "roles": [{ "name": "ci", "jwtTokens": [{ "iat": 1 }] }],
                "syncWindows": [{
                    "kind": "deny", "schedule": "0 22 * * *", "duration": "1h",
                    "applications": ["*"], "manualSync": true, "timeZone": "Asia/Tokyo"
                }]
            },
            "status": { "jwtTokensByRole": { "ci": { "items": [{ "iat": 1 }] } } }
        }))
        .unwrap();

        let sent = serde_json::to_value(trim(argo_cd_kind("AppProject"), object)).unwrap();

        assert_eq!(
            sent["spec"],
            // Allowed repositories (sourceRepos) and namespaces (sourceNamespaces) are not used by
            // the map, so they are not passed.
            json!({
                "description": "Default project",
                "destinations": [{ "server": "https://kubernetes.default.svc", "namespace": "*", "name": "in-cluster" }],
                "syncWindows": [{
                    "kind": "deny", "schedule": "0 22 * * *", "duration": "1h",
                    "applications": ["*"], "manualSync": true, "timeZone": "Asia/Tokyo"
                }]
            })
        );
        assert!(sent.get("status").is_none(), "{sent}");
    }

    #[test]
    fn without_argo_cd_argocd_is_sent_as_null() {
        let map = serde_json::to_value(ClusterMap::default()).unwrap();
        assert_eq!(map["argoCd"], Value::Null);
        assert!(map.as_object().unwrap().contains_key("argoCd"));

        let map = serde_json::to_value(ClusterMap {
            argo_cd: Some(ArgoCd::default()),
            ..ClusterMap::default()
        })
        .unwrap();
        assert_eq!(
            map["argoCd"],
            json!({ "applications": [], "applicationSets": [], "appProjects": [] })
        );
    }

    /// A fake API server that returns fixed responses. `argo_cd` is the response when asked for the
    /// kind list of argoproj.io/v1alpha1. If Ok, it returns those kinds (name and kind); if Err, it
    /// fails with that status. Err(404) represents a cluster without Argo CD, and
    /// argoproj.io/v1alpha1 is not listed in the group list either.
    struct FakeServer {
        argo_cd: Result<&'static [(&'static str, &'static str)], u16>,
        // Status of the response to the group list (/apis). If not 200, fails with that status.
        apis_status: u16,
        // Number of pages of the Namespace list. 0 returns an empty list. Returns 1 item per page,
        // and attaches a continuation token except on the last page.
        namespace_pages: usize,
        // The page of the Namespace list that fails with 410 (continuation token expired). None
        // means no failure.
        namespace_failure: Option<usize>,
        // Paths of received requests.
        paths: Arc<Mutex<Vec<String>>>,
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for FakeServer {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.paths
                .lock()
                .unwrap()
                .push(request.uri().path().to_owned());
            let (status, body) = match (request.uri().path(), self.argo_cd) {
                ("/apis/argoproj.io/v1alpha1", Ok(resources)) => (
                    200,
                    json!({
                        "kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "argoproj.io/v1alpha1",
                        "resources": resources.iter().map(|(name, kind)| json!({
                            "name": name, "kind": kind, "namespaced": true, "singularName": "", "verbs": ["list"]
                        })).collect::<Vec<_>>()
                    })
                    .to_string(),
                ),
                ("/apis/argoproj.io/v1alpha1", Err(status)) => (status, "plain error".to_owned()),
                ("/apis/argoproj.io/v1alpha1/applications", _) => (
                    200,
                    json!({ "metadata": {}, "items": [{
                        "metadata": { "name": "guestbook", "namespace": "argocd", "uid": "a1" },
                        "spec": { "project": "default", "source": { "helm": { "values": "secret" } } },
                        "status": { "sync": { "status": "Synced" }, "history": [{ "id": 1 }] }
                    }] })
                    .to_string(),
                ),
                ("/apis/argoproj.io/v1alpha1/appprojects", _) => (
                    403,
                    json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": "appprojects is forbidden", "reason": "Forbidden", "code": 403
                    })
                    .to_string(),
                ),
                ("/apis", _) if self.apis_status != 200 => {
                    (self.apis_status, "groups error".to_owned())
                }
                ("/apis", Err(404)) => (
                    200,
                    json!({ "kind": "APIGroupList", "apiVersion": "v1", "groups": [] }).to_string(),
                ),
                ("/apis", _) => (
                    200,
                    json!({ "kind": "APIGroupList", "apiVersion": "v1", "groups": [{
                        "name": "argoproj.io",
                        "versions": [{ "groupVersion": "argoproj.io/v1alpha1", "version": "v1alpha1" }]
                    }] })
                    .to_string(),
                ),
                ("/api/v1/namespaces", _) if self.namespace_pages > 0 => {
                    // The continuation token is `page-N` (requests page N). The last page returns
                    // an empty token.
                    let page: usize = request
                        .uri()
                        .query()
                        .and_then(|query| {
                            query
                                .split('&')
                                .find_map(|pair| pair.strip_prefix("continue=page-"))
                        })
                        .and_then(|page| page.parse().ok())
                        .unwrap_or(0);
                    if self.namespace_failure == Some(page) {
                        (
                            410,
                            json!({
                                "kind": "Status", "apiVersion": "v1", "status": "Failure",
                                "message": "continue parameter is too old", "reason": "Expired", "code": 410
                            })
                            .to_string(),
                        )
                    } else {
                        let next = if page + 1 < self.namespace_pages {
                            format!("page-{}", page + 1)
                        } else {
                            String::new()
                        };
                        (
                            200,
                            json!({
                                "metadata": { "continue": next },
                                "items": [{ "metadata": { "name": format!("ns-{page}"), "uid": format!("ns-{page}") } }]
                            })
                            .to_string(),
                        )
                    }
                }
                ("/api/v1/namespaces/ns-0", _) => (
                    200,
                    json!({ "metadata": { "name": "ns-0", "uid": "ns-0" } }).to_string(),
                ),
                ("/api/v1/namespaces/gone", _) => (
                    404,
                    json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": "namespaces \"gone\" not found", "reason": "NotFound", "code": 404
                    })
                    .to_string(),
                ),
                ("/api/v1/pods" | "/api/v1/namespaces/ns-0/pods", _) => {
                    (200, json!({ "rows": [] }).to_string())
                }
                _ => (200, json!({ "items": [] }).to_string()),
            };
            std::future::ready(Ok(http::Response::builder()
                .status(status)
                .body(kube::client::Body::from(body.into_bytes()))
                .unwrap()))
        }
    }

    fn fake_server(
        argo_cd: Result<&'static [(&'static str, &'static str)], u16>,
        paths: Arc<Mutex<Vec<String>>>,
    ) -> FakeServer {
        FakeServer {
            argo_cd,
            apis_status: 200,
            namespace_pages: 0,
            namespace_failure: None,
            paths,
        }
    }

    /// Reads the map of one namespace against the fake API server.
    fn scoped_map(
        namespace: Option<&str>,
        argo_cd: Result<&'static [(&'static str, &'static str)], u16>,
    ) -> (ClusterMap, Vec<String>) {
        tauri::async_runtime::block_on(async {
            let paths = Arc::new(Mutex::new(Vec::new()));
            let client = Client::new(fake_server(argo_cd, paths.clone()), "default");
            let map = cluster_map(&client, namespace, &[], &|_| {}, None)
                .await
                .unwrap();
            let paths = paths.lock().unwrap().clone();
            (map, paths)
        })
    }

    /// Reads the map against the fake API server. The third return value is the paths of requests
    /// the server received.
    fn fake_map(
        argo_cd: Result<&'static [(&'static str, &'static str)], u16>,
        apis_status: u16,
    ) -> (ClusterMap, Vec<Vec<MapStep>>, Vec<String>) {
        fake_map_with_namespace_pages(argo_cd, apis_status, 0)
    }

    fn fake_map_with_namespace_pages(
        argo_cd: Result<&'static [(&'static str, &'static str)], u16>,
        apis_status: u16,
        namespace_pages: usize,
    ) -> (ClusterMap, Vec<Vec<MapStep>>, Vec<String>) {
        fake_map_with_namespace_failure(argo_cd, apis_status, namespace_pages, None)
    }

    fn fake_map_with_namespace_failure(
        argo_cd: Result<&'static [(&'static str, &'static str)], u16>,
        apis_status: u16,
        namespace_pages: usize,
        namespace_failure: Option<usize>,
    ) -> (ClusterMap, Vec<Vec<MapStep>>, Vec<String>) {
        tauri::async_runtime::block_on(async {
            let paths = Arc::new(Mutex::new(Vec::new()));
            let server = FakeServer {
                argo_cd,
                apis_status,
                namespace_pages,
                namespace_failure,
                paths: paths.clone(),
            };
            let client = Client::new(server, "default");
            let reports = Mutex::new(Vec::new());
            let map = cluster_map(
                &client,
                None,
                &[],
                &|steps| reports.lock().unwrap().push(steps.to_vec()),
                None,
            )
            .await
            .unwrap();
            let paths = paths.lock().unwrap().clone();
            (map, reports.into_inner().unwrap(), paths)
        })
    }

    #[test]
    fn staged_reading_goes_outline_first_passes_partial_maps_and_returns_the_same_map() {
        let (staged, parts, paths) = tauri::async_runtime::block_on(async {
            let paths = Arc::new(Mutex::new(Vec::new()));
            let server = FakeServer {
                argo_cd: Ok(&[("applications", "Application")]),
                apis_status: 200,
                namespace_pages: 1,
                namespace_failure: None,
                paths: paths.clone(),
            };
            let client = Client::new(server, "default");
            let parts = Mutex::new(Vec::new());
            let map = cluster_map(
                &client,
                None,
                &[],
                &|_| {},
                Some(&|part: &ClusterMap| {
                    parts.lock().unwrap().push((
                        part.pending.clone(),
                        part.namespaces.len(),
                        part.argo_cd.is_some(),
                    ))
                }),
            )
            .await
            .unwrap();
            let paths = paths.lock().unwrap().clone();
            (map, parts.into_inner().unwrap(), paths)
        });
        let (together, _, _) =
            fake_map_with_namespace_pages(Ok(&[("applications", "Application")]), 200, 1);

        let workloads: Vec<String> = KINDS
            .iter()
            .filter(|kind| matches!(kind.slot, Slot::Workloads))
            .map(|kind| kind.kind.to_owned())
            .collect();
        let rest = ["Service", "Ingress", "NetworkPolicy", "Pod", "API groups"];
        // The 1st stage is a map with only Namespace read. All kinds still to come are in pending.
        assert_eq!(parts.len(), 3, "{parts:?}");
        assert_eq!(parts[0].1, 1);
        assert_eq!(parts[0].0.len(), KINDS.len() + 1);
        assert!(workloads.iter().all(|kind| parts[0].0.contains(kind)));
        // The 2nd stage goes up to workloads and the 3rd up to Pods. Argo CD is read in the last
        // stage.
        assert!(workloads.iter().all(|kind| !parts[1].0.contains(kind)));
        assert!(parts[1].0.contains(&"Pod".to_owned()));
        let mut last = parts[2].0.clone();
        last.sort();
        let mut expected: Vec<String> = rest
            .iter()
            .filter(|kind| **kind != "Pod")
            .map(|kind| (*kind).to_owned())
            .collect();
        expected.sort();
        assert_eq!(last, expected);
        assert!(parts.iter().all(|(_, _, argo_cd)| !argo_cd));
        // The returned map has no pending and is the same as when read in parallel.
        assert!(staged.pending.is_empty());
        assert_eq!(
            serde_json::to_value(&staged).unwrap(),
            serde_json::to_value(&together).unwrap()
        );
        assert!(
            !serde_json::to_value(&staged)
                .unwrap()
                .as_object()
                .unwrap()
                .contains_key("pending")
        );

        // Requests for the next stage are issued after the previous stage has been read.
        let first = |path: &str| paths.iter().position(|p| p == path).unwrap();
        let last_of = |path: &str| paths.iter().rposition(|p| p == path).unwrap();
        let namespaces = last_of("/api/v1/namespaces");
        let deployments = first("/apis/apps/v1/deployments");
        let cron_jobs = last_of("/apis/batch/v1/cronjobs");
        let pods = first("/api/v1/pods");
        let services = first("/api/v1/services");
        assert!(namespaces < deployments, "{paths:?}");
        assert!(cron_jobs < pods, "{paths:?}");
        assert!(last_of("/api/v1/pods") < services, "{paths:?}");
        assert!(last_of("/api/v1/pods") < first("/apis"), "{paths:?}");
    }

    #[test]
    fn in_staged_reading_if_the_first_stage_reads_nothing_no_partial_map_is_passed() {
        let parts = tauri::async_runtime::block_on(async {
            let server = FakeServer {
                argo_cd: Err(404),
                apis_status: 200,
                namespace_pages: 3,
                namespace_failure: Some(0),
                paths: Arc::new(Mutex::new(Vec::new())),
            };
            let client = Client::new(server, "default");
            let parts = Mutex::new(Vec::new());
            cluster_map(
                &client,
                None,
                &[],
                &|_| {},
                Some(&|part: &ClusterMap| parts.lock().unwrap().push(part.pending.clone())),
            )
            .await
            .unwrap();
            parts.into_inner().unwrap()
        });
        // Nothing is passed at the stage where Namespace could not be read; maps are passed from
        // the stage that read workloads.
        assert_eq!(parts.len(), 2, "{parts:?}");
        assert!(!parts[0].contains(&"Deployment".to_owned()));
    }

    #[test]
    fn with_argo_cd_reads_only_installed_kinds_and_puts_unreadable_kinds_in_failed() {
        let (map, reports, paths) = fake_map(
            Ok(&[
                ("applications", "Application"),
                ("applications/status", "Application"),
                ("appprojects", "AppProject"),
                ("rollouts", "Rollout"),
            ]),
            200,
        );

        // Progress starts out with only the fixed kinds before checking whether Argo CD is present.
        assert_eq!(reports[0].len(), BASE);
        // The group list is asked for only once, for both the Argo CD presence check and the API
        // groups item.
        assert_eq!(
            paths.iter().filter(|path| *path == "/apis").count(),
            1,
            "{paths:?}"
        );
        // Progress items increase only by Application and AppProject. Rollout and subresources are
        // not read.
        let last = reports.last().unwrap();
        let names: Vec<&str> = last.iter().map(|step| step.name.as_str()).collect();
        assert_eq!(names.len(), BASE + 2);
        assert_eq!(
            names[KINDS.len()..],
            ["Pod", "API groups", "Application", "AppProject"]
        );
        // Items increase before API groups is finished. The total never grows after the finished
        // count.
        let grown = reports
            .iter()
            .position(|steps| steps.len() == BASE + 2)
            .unwrap();
        assert_eq!(reports[grown][BASE - 1].state, StepState::Reading);
        assert_eq!(last[BASE].state, StepState::Done);
        assert_eq!(last[BASE].items, 1);
        assert_eq!(last[BASE + 1].state, StepState::Failed);

        assert_eq!(
            map.failed,
            [MapFailure {
                kind: "AppProject".to_owned(),
                reason: "appprojects is forbidden".to_owned(),
                partial: false,
                refused: true
            }]
        );
        let argo_cd = map.argo_cd.unwrap();
        assert!(argo_cd.application_sets.is_empty());
        assert!(argo_cd.app_projects.is_empty());
        // Only installed kinds are requested. Neither Rollout nor subresources are requested even
        // if installed.
        for requested in ["applications", "appprojects"] {
            assert!(
                paths.contains(&format!("/apis/argoproj.io/v1alpha1/{requested}")),
                "{paths:?}"
            );
        }
        for not_requested in ["rollouts", "applicationsets", "applications/status"] {
            assert!(
                !paths.contains(&format!("/apis/argoproj.io/v1alpha1/{not_requested}")),
                "{paths:?}"
            );
        }
        let application = serde_json::to_value(&argo_cd.applications[0]).unwrap();
        assert_eq!(application["kind"], "Application");
        // There is a source but it has none of the listed fields, so it becomes an empty object.
        assert_eq!(
            application["spec"],
            json!({ "project": "default", "source": {} })
        );
        assert_eq!(
            application["status"],
            json!({ "sync": { "status": "Synced" } })
        );
    }

    #[test]
    fn without_argo_cd_shows_no_failure_or_progress_and_if_unverifiable_puts_it_in_failed() {
        // The CRD is not installed. The group list shows it is absent, so the kind list is not
        // requested (requesting it gives 404, which would remain as a failure in the Operation Log
        // every time the map is re-read).
        let (map, reports, paths) = fake_map(Err(404), 200);
        assert!(map.argo_cd.is_none());
        assert_eq!(map.failed, []);
        assert_eq!(reports.last().unwrap().len(), BASE);
        assert!(
            !paths
                .iter()
                .any(|path| path.starts_with("/apis/argoproj.io")),
            "{paths:?}"
        );

        // Only Argo Rollouts, of the same group, is installed.
        let (map, reports, _) = fake_map(Ok(&[("rollouts", "Rollout")]), 200);
        assert!(map.argo_cd.is_none());
        assert_eq!(map.failed, []);
        assert_eq!(reports.last().unwrap().len(), BASE);

        // Any other failure. The rest of the map is read.
        let (map, reports, _) = fake_map(Err(500), 200);
        assert!(map.argo_cd.is_none());
        assert_eq!(
            map.failed,
            [MapFailure {
                kind: "Argo CD".to_owned(),
                reason: "plain error".to_owned(),
                partial: false,
                refused: false
            }]
        );
        assert_eq!(reports[0].len(), BASE);
        assert!(
            reports
                .last()
                .unwrap()
                .iter()
                .all(|step| step.state == StepState::Done)
        );
    }

    #[test]
    fn follows_continuation_tokens_and_ends_at_an_empty_token() {
        let (map, reports, paths) = fake_map_with_namespace_pages(Err(404), 200, 2);

        let names: Vec<&str> = map
            .namespaces
            .iter()
            .map(|namespace| namespace.metadata.name.as_str())
            .collect();
        assert_eq!(names, ["ns-0", "ns-1"]);
        assert!(map.truncated.is_empty());
        let requests = paths
            .iter()
            .filter(|path| *path == "/api/v1/namespaces")
            .count();
        assert_eq!(requests, 2, "{paths:?}");
        // The progress item count is added page by page.
        let namespace = &reports.last().unwrap()[0];
        assert_eq!(namespace.name, "Namespace");
        assert_eq!((namespace.items, namespace.state), (2, StepState::Done));
    }

    #[test]
    fn if_a_continuation_fails_keeps_what_was_read_and_marks_partial_in_truncated_and_failed() {
        let (map, reports, _) = fake_map_with_namespace_failure(Err(404), 200, 3, Some(1));

        let names: Vec<&str> = map
            .namespaces
            .iter()
            .map(|namespace| namespace.metadata.name.as_str())
            .collect();
        assert_eq!(names, ["ns-0"]);
        assert_eq!(map.truncated, ["Namespace"]);
        // So that it is not mistaken for a large number of items, report it as partial with a
        // reason.
        assert_eq!(
            map.failed,
            [MapFailure {
                kind: "Namespace".to_owned(),
                reason: "continue parameter is too old".to_owned(),
                partial: true,
                refused: false,
            }]
        );
        // So that the loading screen does not show "could not read" and erase the number of items
        // that were read, progress is treated as finished.
        let namespace = &reports.last().unwrap()[0];
        assert_eq!((namespace.items, namespace.state), (1, StepState::Done));

        // If it fails on page 1, it is a kind that could not be read.
        let (map, _, _) = fake_map_with_namespace_failure(Err(404), 200, 3, Some(0));
        assert!(map.namespaces.is_empty());
        assert!(map.truncated.is_empty());
        assert_eq!(map.failed.len(), 1);
        assert_eq!(map.failed[0].kind, "Namespace");
        assert!(!map.failed[0].partial);
    }

    #[test]
    fn after_reading_the_page_limit_cuts_off_even_with_more_and_puts_it_in_truncated() {
        let (map, reports, paths) = fake_map_with_namespace_pages(Err(404), 200, MAX_PAGES + 3);

        assert_eq!(map.namespaces.len(), MAX_PAGES);
        assert_eq!(map.truncated, ["Namespace"]);
        // Once the limit is reached, no more are requested.
        let requests = paths
            .iter()
            .filter(|path| *path == "/api/v1/namespaces")
            .count();
        assert_eq!(requests, MAX_PAGES, "{paths:?}");
        // Even when cut off, it is treated as a finished item, not a failure.
        assert_eq!(map.failed, []);
        let namespace = &reports.last().unwrap()[0];
        assert_eq!(
            (namespace.items, namespace.state),
            (MAX_PAGES, StepState::Done)
        );

        // If it ends at exactly the limit number of pages, it is not cut off.
        let (map, _, _) = fake_map_with_namespace_pages(Err(404), 200, MAX_PAGES);
        assert_eq!(map.namespaces.len(), MAX_PAGES);
        assert!(map.truncated.is_empty());
    }

    #[test]
    fn if_the_group_list_is_unreadable_fails_api_groups_argo_cd_and_gateway_api_adds_no_items() {
        let (map, reports, paths) = fake_map(Ok(&[("applications", "Application")]), 500);

        // The single failure becomes the reason for API groups and for Argo CD and Gateway API,
        // whose installation could not be checked. The rest of the map is read.
        assert_eq!(
            map.failed,
            [
                MapFailure {
                    kind: "API groups".to_owned(),
                    reason: "groups error".to_owned(),
                    partial: false,
                    refused: false,
                },
                MapFailure {
                    kind: "Argo CD".to_owned(),
                    reason: "groups error".to_owned(),
                    partial: false,
                    refused: false,
                },
                MapFailure {
                    kind: "Gateway API".to_owned(),
                    reason: "groups error".to_owned(),
                    partial: false,
                    refused: false,
                },
                MapFailure {
                    kind: "HorizontalPodAutoscaler".to_owned(),
                    reason: "groups error".to_owned(),
                    partial: false,
                    refused: false,
                },
            ]
        );
        assert!(map.argo_cd.is_none());
        assert!(map.other_policy_apis.is_empty());
        assert_eq!(
            paths.iter().filter(|path| *path == "/apis").count(),
            1,
            "{paths:?}"
        );
        assert!(
            !paths
                .iter()
                .any(|path| path.starts_with("/apis/argoproj.io")),
            "{paths:?}"
        );
        let last = reports.last().unwrap();
        assert_eq!(last.len(), BASE);
        assert_eq!(last[BASE - 1].name, "API groups");
        assert_eq!(last[BASE - 1].state, StepState::Failed);
    }

    /// A fake API server that returns 403 to every request. Keeps the paths of received requests.
    struct Forbidden(Arc<Mutex<Vec<String>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Forbidden {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            self.0.lock().unwrap().push(request.uri().path().to_owned());
            let body = json!({
                "kind": "Status", "apiVersion": "v1", "status": "Failure",
                "message": format!("{} is forbidden", request.uri().path()),
                "reason": "Forbidden", "code": 403
            });
            std::future::ready(Ok(http::Response::builder()
                .status(403)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// Reads the map from an API server that returns 403. The second return value is the paths of
    /// requests the server received.
    fn forbidden_map(
        namespace: Option<&str>,
        refused: &[KindRefusal],
    ) -> (ClusterMap, Vec<String>) {
        tauri::async_runtime::block_on(async {
            let paths = Arc::new(Mutex::new(Vec::new()));
            let client = Client::new(Forbidden(paths.clone()), "default");
            let map = cluster_map(&client, namespace, refused, &|_| {}, None)
                .await
                .unwrap();
            let paths = paths.lock().unwrap().clone();
            (map, paths)
        })
    }

    #[test]
    fn if_nothing_can_be_read_marks_unreadable_and_returns_each_kind_reason_and_refusal() {
        let (map, _) = forbidden_map(None, &[]);
        assert!(map.unreadable);
        assert_eq!(
            map.failed[0],
            MapFailure {
                kind: "Namespace".to_owned(),
                reason: "/api/v1/namespaces is forbidden".to_owned(),
                partial: false,
                refused: true,
            }
        );
        // Fixed kinds, Pod, API groups, and the APIs read only on clusters where they are installed
        // (same reason as the group list).
        assert_eq!(map.failed.len(), BASE + OPTIONAL_APIS.len());
        assert!(map.failed.iter().all(|failure| failure.refused));
    }

    #[test]
    fn previously_refused_kinds_are_not_requested_and_the_same_reason_is_returned() {
        let (first, _) = forbidden_map(None, &[]);
        let refused: Vec<KindRefusal> = first
            .failed
            .iter()
            .filter(|failure| failure.kind != "Pod")
            .map(|failure| KindRefusal {
                kind: failure.kind.clone(),
                reason: failure.reason.clone(),
            })
            .collect();
        let (map, paths) = forbidden_map(None, &refused);
        assert_eq!(paths, ["/api/v1/pods"]);
        assert_eq!(
            serde_json::to_value(&map.failed).unwrap(),
            serde_json::to_value(&first.failed).unwrap()
        );
    }

    #[test]
    fn narrowed_to_a_namespace_reads_only_its_url_and_only_one_namespace_item() {
        let (map, paths) = scoped_map(Some("ns-0"), Ok(&[("applications", "Application")]));
        assert_eq!(map.scope.as_deref(), Some("ns-0"));
        assert!(!map.missing && !map.unreadable);
        assert_eq!(map.namespaces.len(), 1);
        assert_eq!(map.namespaces[0].kind, "Namespace");
        assert_eq!(map.failed, []);
        // Checks the Namespace first, and reads everything else inside that namespace.
        assert_eq!(paths[0], "/api/v1/namespaces/ns-0");
        for path in &paths[1..] {
            assert!(
                path.contains("/namespaces/ns-0/")
                    || path == "/apis"
                    || path == "/apis/argoproj.io/v1alpha1",
                "{paths:?}"
            );
        }
        assert!(
            paths.contains(&"/apis/argoproj.io/v1alpha1/namespaces/ns-0/applications".to_owned())
        );
        // Namespace, fixed kinds, Pod, /apis, Argo CD kind list, Application.
        assert_eq!(paths.len(), KINDS.len() + 1 + 3, "{paths:?}");
    }

    #[test]
    fn if_the_narrowed_namespace_does_not_exist_returns_missing_without_reading_the_rest() {
        for staged in [false, true] {
            let (map, paths) = tauri::async_runtime::block_on(async {
                let paths = Arc::new(Mutex::new(Vec::new()));
                let client = Client::new(fake_server(Err(404), paths.clone()), "default");
                let on_part = |_: &ClusterMap| -> () { panic!("no partial map is passed") };
                let map = cluster_map(
                    &client,
                    Some("gone"),
                    &[],
                    &|_| {},
                    staged.then_some(&on_part as &(dyn Fn(&ClusterMap) + Sync)),
                )
                .await
                .unwrap();
                let paths = paths.lock().unwrap().clone();
                (map, paths)
            });
            assert!(map.missing);
            assert_eq!(map.scope.as_deref(), Some("gone"));
            assert_eq!(map.failed, []);
            assert_eq!(paths, ["/api/v1/namespaces/gone"]);
        }
    }

    #[test]
    fn a_narrowed_map_that_reads_no_kind_inside_is_marked_unreadable() {
        let (map, paths) = forbidden_map(Some("team-a"), &[]);
        assert!(map.unreadable);
        assert!(paths.contains(&"/api/v1/namespaces/team-a/pods".to_owned()));
        assert!(!paths.contains(&"/api/v1/pods".to_owned()), "{paths:?}");
    }

    #[test]
    fn a_namespace_with_an_invalid_name_is_refused_without_sending_a_request() {
        let error = tauri::async_runtime::block_on(async {
            let client = Client::new(Forbidden(Arc::default()), "default");
            cluster_map(&client, Some("a/b"), &[], &|_| {}, None)
                .await
                .unwrap_err()
        });
        assert_eq!(error, "invalid name: a/b");
    }

    /// A fake API server in which only the Pod list returns page 1, and that returns 403 to the
    /// continuation request and to every other request.
    struct PodsPartway;

    impl tower_service::Service<http::Request<kube::client::Body>> for PodsPartway {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let first_page = request.uri().path() == "/api/v1/pods"
                && !request
                    .uri()
                    .query()
                    .unwrap_or_default()
                    .contains("continue=");
            let (status, body) = if first_page {
                (
                    200,
                    json!({
                        "metadata": { "continue": "next" },
                        "rows": [{ "cells": [], "object": { "metadata": { "name": "web", "namespace": "shop", "uid": "p1" } } }]
                    }),
                )
            } else {
                (
                    403,
                    json!({
                        "kind": "Status", "apiVersion": "v1", "status": "Failure",
                        "message": format!("{} is forbidden", request.uri().path()),
                        "reason": "Forbidden", "code": 403
                    }),
                )
            };
            std::future::ready(Ok(http::Response::builder()
                .status(status)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    #[test]
    fn returns_the_map_even_if_only_pods_are_read_partway_and_other_kinds_fail_on_page_1() {
        let map = tauri::async_runtime::block_on(async {
            let client = Client::new(PodsPartway, "default");
            cluster_map(&client, None, &[], &|_| {}, None)
                .await
                .unwrap()
        });

        assert_eq!(map.pods.len(), 1);
        assert_eq!(map.truncated, ["Pod"]);
        let pod = map
            .failed
            .iter()
            .find(|failure| failure.kind == "Pod")
            .unwrap();
        assert_eq!(
            *pod,
            MapFailure {
                kind: "Pod".to_owned(),
                reason: "/api/v1/pods is forbidden".to_owned(),
                partial: true,
                refused: false,
            }
        );
        // Not a single item of the other kinds was read.
        assert!(
            map.failed
                .iter()
                .filter(|failure| failure.kind != "Pod")
                .all(|failure| !failure.partial)
        );
        assert!(map.failed.iter().any(|failure| failure.kind == "Namespace"));
    }

    type Answer = fn(&str) -> (u16, Value);

    /// An API server that decides the answer from the URL (including the query) and keeps the URLs
    /// received.
    struct Answering(Answer, Arc<Mutex<Vec<String>>>);

    impl tower_service::Service<http::Request<kube::client::Body>> for Answering {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let url = request.uri().to_string();
            let (status, body) = self.0(&url);
            self.1.lock().unwrap().push(url);
            std::future::ready(Ok(http::Response::builder()
                .status(status)
                .body(kube::client::Body::from(body.to_string().into_bytes()))
                .unwrap()))
        }
    }

    /// Returns the map, the last progress, and the URLs that requested EndpointSlice.
    fn answered_map(
        answer: Answer,
        refused: &[KindRefusal],
    ) -> (ClusterMap, Vec<MapStep>, Vec<String>) {
        tauri::async_runtime::block_on(async {
            let urls = Arc::new(Mutex::new(Vec::new()));
            let client = Client::new(Answering(answer, urls.clone()), "default");
            let last = Mutex::new(Vec::new());
            let map = cluster_map(
                &client,
                None,
                refused,
                &|steps| *last.lock().unwrap() = steps.to_vec(),
                None,
            )
            .await
            .unwrap();
            let mut urls = urls.lock().unwrap().clone();
            urls.retain(|url| url.contains("endpointslices"));
            (map, last.into_inner().unwrap(), urls)
        })
    }

    fn denied(what: &str) -> (u16, Value) {
        let status = json!({
            "kind": "Status", "apiVersion": "v1", "status": "Failure",
            "message": format!("{what} is forbidden"), "reason": "Forbidden", "code": 403
        });
        (403, status)
    }

    /// A cluster with 1 Service that provides the EndpointSlice API.
    fn slices_cluster(url: &str) -> (u16, Value) {
        let path = url.split('?').next().unwrap_or_default();
        let slice = |namespace: &str, service: &str, endpoints: Value| {
            json!({
                "metadata": { "name": "x", "namespace": namespace, "labels": { (SERVICE_NAME_LABEL): service } },
                "endpoints": endpoints
            })
        };
        let body = match path {
            "/apis" => json!({ "kind": "APIGroupList", "apiVersion": "v1", "groups": [{
                "name": "discovery.k8s.io",
                "versions": [{ "groupVersion": ENDPOINT_SLICE_GROUP_VERSION, "version": "v1" }]
            }] }),
            "/api/v1/services" => json!({ "items": [
                { "metadata": { "name": "web", "namespace": "shop", "uid": "s1" } }
            ] }),
            "/apis/discovery.k8s.io/v1/endpointslices" => json!({ "items": [
                slice("shop", "web", json!([{ "addresses": ["10.0.0.1"] }])),
                slice("shop", "web", json!([{ "addresses": ["10.0.0.2"] }])),
                // In the EndpointSlice of a Service with no endpoints, endpoints is null.
                slice("shop", "empty", Value::Null),
                slice("shop", "none", json!([])),
                slice("auth", "api", json!([{ "addresses": ["10.0.0.3"] }])),
            ] }),
            _ => json!({ "items": [] }),
        };
        (200, body)
    }

    /// A cluster with Gateway API v1 where only HTTPRoute and Gateway are installed (old CRD
    /// versions).
    fn gateway_cluster(url: &str) -> (u16, Value) {
        let body = match url.split('?').next().unwrap_or_default() {
            "/apis" => json!({ "kind": "APIGroupList", "apiVersion": "v1", "groups": [{
                "name": "gateway.networking.k8s.io",
                "versions": [
                    { "groupVersion": "gateway.networking.k8s.io/v1", "version": "v1" },
                    { "groupVersion": "gateway.networking.k8s.io/v1beta1", "version": "v1beta1" }
                ]
            }] }),
            "/apis/gateway.networking.k8s.io/v1" => json!({
                "kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "gateway.networking.k8s.io/v1",
                "resources": [
                    { "name": "gateways", "kind": "Gateway", "namespaced": true, "singularName": "", "verbs": ["list"] },
                    { "name": "httproutes", "kind": "HTTPRoute", "namespaced": true, "singularName": "", "verbs": ["list"] }
                ]
            }),
            "/apis/gateway.networking.k8s.io/v1/httproutes" => json!({ "items": [{
                "metadata": { "name": "web", "namespace": "shop", "uid": "r1", "generation": 2 },
                "spec": {
                    "parentRefs": [{ "name": "gw", "namespace": "infra", "sectionName": "https" }],
                    "hostnames": ["shop.example.com"],
                    "rules": [{
                        "matches": [{ "headers": [{ "name": "x-token", "value": "secret" }] }],
                        "filters": [{ "type": "RequestHeaderModifier", "requestHeaderModifier": { "set": [{ "name": "authorization", "value": "secret" }] } }],
                        "backendRefs": [{ "name": "web", "port": 80, "weight": 1 }]
                    }]
                },
                "status": { "parents": [{
                    "parentRef": { "name": "gw", "namespace": "infra", "sectionName": "https" },
                    "controllerName": "example.com/gateway",
                    "conditions": [{
                        "type": "Accepted", "status": "False", "reason": "NotAllowedByListeners", "message": "no",
                        "observedGeneration": 2, "lastTransitionTime": "2026-12-01T00:00:00Z"
                    }]
                }] }
            }] }),
            "/apis/gateway.networking.k8s.io/v1/gateways" => json!({ "items": [{
                "metadata": { "name": "gw", "namespace": "infra", "uid": "g1" },
                "spec": {
                    "gatewayClassName": "example",
                    "listeners": [{
                        "name": "https", "port": 443, "protocol": "HTTPS", "hostname": "*.example.com",
                        "allowedRoutes": { "namespaces": { "from": "Selector", "selector": { "matchLabels": { "team": "a" } } }, "kinds": [{ "kind": "HTTPRoute" }] },
                        "tls": { "certificateRefs": [{ "name": "cert" }] }
                    }]
                },
                "status": { "conditions": [{ "type": "Programmed", "lastTransitionTime": "2026-12-01T00:00:00Z" }] }
            }] }),
            _ => json!({ "items": [] }),
        };
        (200, body)
    }

    #[test]
    fn with_gateway_api_reads_only_installed_kinds_and_returns_only_used_fields() {
        let (map, steps, _) = answered_map(gateway_cluster, &[]);
        assert_eq!(map.failed, []);
        assert!(!map.gateway_api_outdated);
        let names: Vec<&str> = steps[BASE..]
            .iter()
            .map(|step| step.name.as_str())
            .collect();
        assert_eq!(names, ["HTTPRoute", "Gateway"]);
        let sent = serde_json::to_value(&map).unwrap();
        // Match conditions, header values, certificates, and status times and messages are not
        // passed.
        assert_eq!(
            sent["gatewayApi"],
            json!({
                "routes": [{
                    "kind": "HTTPRoute",
                    "metadata": { "name": "web", "namespace": "shop", "uid": "r1", "generation": 2 },
                    "spec": {
                        "parentRefs": [{ "name": "gw", "namespace": "infra", "sectionName": "https" }],
                        "hostnames": ["shop.example.com"],
                        "rules": [{ "filters": [{ "type": "RequestHeaderModifier" }], "backendRefs": [{ "name": "web" }] }]
                    },
                    "status": { "parents": [{
                        "parentRef": { "name": "gw", "namespace": "infra", "sectionName": "https" },
                        "conditions": [{
                            "type": "Accepted", "status": "False", "reason": "NotAllowedByListeners", "observedGeneration": 2
                        }]
                    }] }
                }],
                "gateways": [{
                    "kind": "Gateway",
                    "metadata": { "name": "gw", "namespace": "infra", "uid": "g1" },
                    "spec": { "listeners": [{ "name": "https", "port": 443, "protocol": "HTTPS", "hostname": "*.example.com",
                        "allowedRoutes": { "namespaces": { "from": "Selector" }, "kinds": [{ "kind": "HTTPRoute" }] } }] }
                }],
                "listenerSets": []
            })
        );
    }

    #[test]
    fn without_gateway_api_adds_no_requests_or_failures_and_sends_no_fields() {
        let paths = Arc::new(Mutex::new(Vec::new()));
        let map = tauri::async_runtime::block_on(async {
            let client = Client::new(Answering(slices_cluster, paths.clone()), "default");
            cluster_map(&client, None, &[], &|_| {}, None)
                .await
                .unwrap()
        });
        assert_eq!(map.failed, []);
        assert_eq!(paths.lock().unwrap().len(), BASE);
        let sent = serde_json::to_value(&map).unwrap();
        assert!(sent.get("gatewayApi").is_none());
        assert!(sent.get("gatewayApiOutdated").is_none());
    }

    #[test]
    fn on_versions_without_gateway_api_v1_does_not_read_and_only_reports_it_is_old() {
        let (map, steps, _) = answered_map(
            |url| match url {
                "/apis" => (
                    200,
                    json!({ "kind": "APIGroupList", "apiVersion": "v1", "groups": [{
                        "name": "gateway.networking.k8s.io",
                        "versions": [{ "groupVersion": "gateway.networking.k8s.io/v1beta1", "version": "v1beta1" }]
                    }] }),
                ),
                _ => (200, json!({ "items": [] })),
            },
            &[],
        );
        assert!(map.gateway_api_outdated);
        assert!(map.gateway_api.is_none());
        assert_eq!(map.failed, []);
        assert_eq!(steps.len(), BASE);
    }

    #[test]
    fn a_refused_route_goes_into_failed_and_is_not_requested_again_and_gateway_is_read() {
        let answer: Answer = |url| {
            if url.contains("httproutes") {
                denied("httproutes")
            } else {
                gateway_cluster(url)
            }
        };
        let (map, _, _) = answered_map(answer, &[]);
        assert_eq!(map.failed.len(), 1);
        assert_eq!(map.failed[0].kind, "HTTPRoute");
        assert!(map.failed[0].refused);
        assert_eq!(map.gateway_api.as_ref().unwrap().gateways.len(), 1);

        let refused = [KindRefusal {
            kind: "HTTPRoute".to_owned(),
            reason: map.failed[0].reason.clone(),
        }];
        // If it were requested, it would be read.
        let (again, _, _) = answered_map(gateway_cluster, &refused);
        assert_eq!(again.failed, map.failed);
        assert!(again.gateway_api.unwrap().routes.is_empty());
    }

    fn autoscaling_cluster(url: &str) -> (u16, Value) {
        let body = match url.split('?').next().unwrap_or_default() {
            "/apis" => json!({ "kind": "APIGroupList", "apiVersion": "v1", "groups": [{
                "name": "autoscaling",
                "versions": [
                    { "groupVersion": "autoscaling/v2", "version": "v2" },
                    { "groupVersion": "autoscaling/v1", "version": "v1" }
                ]
            }] }),
            "/apis/autoscaling/v2/horizontalpodautoscalers" => json!({ "items": [{
                "metadata": { "name": "web", "namespace": "shop", "uid": "h1" },
                "spec": {
                    "scaleTargetRef": { "apiVersion": "apps/v1", "kind": "Deployment", "name": "web" },
                    "minReplicas": 3, "maxReplicas": 20,
                    "metrics": [{ "type": "Resource", "resource": { "name": "cpu", "target": { "type": "Utilization", "averageUtilization": 60 } } }]
                },
                "status": {
                    "currentReplicas": 20, "desiredReplicas": 20, "lastScaleTime": "2026-12-01T00:00:00Z",
                    "conditions": [{
                        "type": "ScalingLimited", "status": "True", "reason": "TooManyReplicas", "message": "more",
                        "lastTransitionTime": "2026-12-01T00:00:00Z"
                    }]
                }
            }] }),
            // The kind list is not requested.
            "/apis/autoscaling/v2" => return denied("the resource list"),
            _ => json!({ "items": [] }),
        };
        (200, body)
    }

    #[test]
    fn with_autoscaling_v2_reads_hpa_without_the_kind_list_and_returns_only_used_fields() {
        let (map, steps, _) = answered_map(autoscaling_cluster, &[]);
        assert_eq!(map.failed, []);
        assert!(map.argo_cd.is_none());
        assert_eq!(steps.len(), BASE + 1);
        assert_eq!(steps[BASE].name, "HorizontalPodAutoscaler");
        assert_eq!(
            serde_json::to_value(&map).unwrap()["autoscalers"],
            json!([{
                "kind": "HorizontalPodAutoscaler",
                "metadata": { "name": "web", "namespace": "shop", "uid": "h1" },
                "spec": {
                    "scaleTargetRef": { "apiVersion": "apps/v1", "kind": "Deployment", "name": "web" },
                    "minReplicas": 3, "maxReplicas": 20
                },
                "status": { "currentReplicas": 20, "conditions": [{
                    "type": "ScalingLimited", "status": "True", "reason": "TooManyReplicas"
                }] }
            }])
        );
        // Without autoscaling/v2, it is not read and not reported as a failure.
        let (none, steps, _) = answered_map(slices_cluster, &[]);
        assert!(none.autoscalers.is_none());
        assert_eq!(none.failed, []);
        assert_eq!(steps.len(), BASE);
    }

    #[test]
    fn a_refused_hpa_goes_into_failed_and_is_not_requested_again() {
        let answer: Answer = |url| {
            if url.contains("horizontalpodautoscalers") {
                denied("horizontalpodautoscalers")
            } else {
                autoscaling_cluster(url)
            }
        };
        let (map, _, _) = answered_map(answer, &[]);
        assert_eq!(map.failed.len(), 1);
        assert_eq!(map.failed[0].kind, "HorizontalPodAutoscaler");
        assert!(map.failed[0].refused);
        assert!(!map.unreadable);

        let refused = [KindRefusal {
            kind: "HorizontalPodAutoscaler".to_owned(),
            reason: map.failed[0].reason.clone(),
        }];
        // If it were requested, it would be read.
        let (again, _, _) = answered_map(autoscaling_cluster, &refused);
        assert_eq!(again.failed, map.failed);
        assert!(again.autoscalers.is_none_or(|found| found.is_empty()));
    }

    #[test]
    fn a_map_that_read_all_pods_does_not_read_endpointslice() {
        let (map, steps, urls) = answered_map(slices_cluster, &[]);
        assert_eq!(urls, Vec::<String>::new());
        assert_eq!(map.served_services, None);
        assert_eq!(steps.len(), BASE);
    }

    #[test]
    fn if_pods_are_incomplete_returns_services_with_endpoints_sorted_without_duplicates() {
        let (map, steps, urls) = answered_map(
            |url| match url.starts_with("/api/v1/pods") {
                // Every page has a continuation, and it is cut at the limit.
                true => (
                    200,
                    json!({ "metadata": { "continue": "more" }, "rows": [] }),
                ),
                false => slices_cluster(url),
            },
            &[],
        );
        assert_eq!(map.truncated, ["Pod"]);
        assert_eq!(urls.len(), 1);
        assert_eq!(
            map.served_services.as_deref(),
            Some(["auth/api".to_owned(), "shop/web".to_owned()].as_slice())
        );
        let step = steps.last().unwrap();
        assert_eq!(
            (step.name.as_str(), step.state),
            ("EndpointSlice", StepState::Done)
        );
    }

    #[test]
    fn a_refused_endpointslice_goes_into_failed_and_is_not_requested_again() {
        let answer: Answer = |url| {
            if url.starts_with("/api/v1/pods") {
                denied("pods")
            } else if url.contains("endpointslices") {
                denied("endpointslices")
            } else {
                slices_cluster(url)
            }
        };
        let (map, _, urls) = answered_map(answer, &[]);
        assert_eq!(urls.len(), 1);
        assert_eq!(map.served_services, None);
        let failed: Vec<(&str, bool)> = map
            .failed
            .iter()
            .map(|failure| (failure.kind.as_str(), failure.refused))
            .collect();
        assert_eq!(failed, [("Pod", true), ("EndpointSlice", true)]);

        let refused: Vec<KindRefusal> = map
            .failed
            .iter()
            .map(|failure| KindRefusal {
                kind: failure.kind.clone(),
                reason: failure.reason.clone(),
            })
            .collect();
        let (again, _, urls) = answered_map(answer, &refused);
        assert_eq!(urls, Vec::<String>::new());
        assert_eq!(again.failed, map.failed);
    }

    // Actually connects to the development cluster (the k3s of compose). Run with cargo test --
    // --ignored.
    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_the_map_source_of_the_development_cluster() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let (client, _) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &log)
                .await
                .unwrap();

            let reports = Mutex::new(Vec::new());
            let map = cluster_map(
                &client,
                None,
                &[],
                &|steps| reports.lock().unwrap().push(steps.to_vec()),
                None,
            )
            .await
            .unwrap();

            assert_eq!(map.failed, []);
            // Of the Argo CD and Gateway API kinds, only those installed are added to progress.
            // Whether they are installed on the development cluster depends on the time. This is
            // the number of times this test itself calls api_resources. Together with the map's
            // calls, the request count is checked below.
            let own_calls = 1;
            // Per API: group/version, whether it is in the cluster, and the number of installed
            // kinds.
            let mut optional = Vec::new();
            for api in &OPTIONAL_APIS {
                let resources = api_resources(&client, api.group_version).await.unwrap();
                let kinds = resources.as_ref().map_or(0, |resources| {
                    api.kinds
                        .iter()
                        .filter(|kind| {
                            resources
                                .iter()
                                .any(|resource| resource.name == kind.plural)
                        })
                        .count()
                });
                optional.push((api.group_version, resources.is_some(), kinds));
            }
            let [
                (_, _, argo_cd_kinds),
                (_, _, gateway_kinds),
                (_, _, autoscaling_kinds),
            ] = optional[..]
            else {
                panic!("{optional:?}");
            };
            assert_eq!(map.argo_cd.is_some(), argo_cd_kinds > 0);
            assert_eq!(map.gateway_api.is_some(), gateway_kinds > 0);
            // It is a built-in API, so if the version exists the kinds always exist (it may be read
            // without asking for the kind list).
            assert_eq!(autoscaling_kinds, AUTOSCALING_KINDS.len());
            assert!(map.autoscalers.is_some());
            // Even when absent, the argoCd field is always sent as null.
            if argo_cd_kinds == 0 {
                assert_eq!(serde_json::to_value(&map).unwrap()["argoCd"], Value::Null);
            }
            // Progress starts with all fixed kinds in the reading state, adds the Argo CD and
            // Gateway API kinds, and ends with everything finished.
            let reports = reports.into_inner().unwrap();
            assert_eq!(reports[0].len(), BASE);
            assert_eq!(
                reports.last().unwrap().len(),
                BASE + argo_cd_kinds + gateway_kinds + autoscaling_kinds
            );
            assert!(
                reports[0]
                    .iter()
                    .all(|step| step.state == StepState::Reading)
            );
            let last = reports.last().unwrap();
            assert!(
                last.iter().all(|step| step.state == StepState::Done),
                "{last:?}"
            );
            let pods = last.iter().find(|step| step.name == "Pod").unwrap();
            assert_eq!(pods.items, map.pods.len());
            // All requests that read the map are recorded and have finished.
            let operations = log.entries();
            assert!(
                operations
                    .iter()
                    .any(|operation| operation.target.contains("/api/v1/pods?"))
            );
            // The kind list is requested only when the group is in the group list: once for the map
            // and once for this test's call.
            for (group_version, served, _) in optional {
                assert_eq!(
                    operations
                        .iter()
                        .filter(|operation| {
                            operation
                                .target
                                .ends_with(&format!("/apis/{group_version}"))
                        })
                        .count(),
                    if !served {
                        0
                    } else if group_version == OPTIONAL_APIS[2].group_version {
                        own_calls
                    } else {
                        1 + own_calls
                    },
                    "{group_version}"
                );
            }
            // Even on a cluster without Argo CD or Gateway API, no failure (400 or above) is
            // recorded.
            let failed: Vec<&str> = operations
                .iter()
                .filter(|operation| operation.status.is_some_and(|status| status >= 400))
                .map(|operation| operation.target.as_str())
                .collect();
            assert!(failed.is_empty(), "{failed:?}");
            assert!(
                operations
                    .iter()
                    .all(|operation| operation.duration_ms.is_some())
            );
            assert!(map.truncated.is_empty(), "{:?}", map.truncated);
            let system = map
                .namespaces
                .iter()
                .find(|namespace| namespace.metadata.name == "kube-system")
                .unwrap();
            assert_eq!(system.kind, "Namespace");
            // Labels used to evaluate namespaceSelector.
            assert_eq!(
                system.metadata.labels.as_ref().unwrap()["kubernetes.io/metadata.name"],
                "kube-system"
            );

            // The coredns Pod is owned by a ReplicaSet, and that ReplicaSet by a Deployment.
            let pod = map
                .pods
                .iter()
                .find(|pod| pod.name.starts_with("coredns-"))
                .expect("a coredns Pod");
            assert_eq!(pod.labels["k8s-app"], "kube-dns");
            // A running Pod has an IP.
            assert!(
                map.pods
                    .iter()
                    .filter(|pod| pod.phase == "Running")
                    .all(|pod| !pod.ips.is_empty())
            );
            assert!(pod.ports.iter().any(|port| port.name == "dns"));
            let owner = pod.owner.as_ref().expect("owner of the coredns Pod");
            assert_eq!(owner.kind, "ReplicaSet");
            let replica_set = map
                .workloads
                .iter()
                .find(|workload| workload.metadata.uid == owner.uid)
                .expect("the coredns ReplicaSet");
            assert_eq!(
                replica_set.spec["template"]["metadata"]["labels"]["k8s-app"],
                "kube-dns"
            );
            assert!(replica_set.spec["template"].get("spec").is_none());
            // Used by policy drafts to select Pods.
            assert_eq!(
                replica_set.spec["selector"]["matchLabels"]["k8s-app"],
                "kube-dns"
            );
            // CoreDNS itself resolves names with the Node's configuration.
            assert_eq!(pod.dns_policy.as_deref(), Some("Default"));
            let deployment = &replica_set.metadata.owner_references.as_ref().unwrap()[0];
            assert_eq!(
                (deployment.kind.as_str(), deployment.name.as_str()),
                ("Deployment", "coredns")
            );
            assert!(
                map.workloads
                    .iter()
                    .any(|workload| workload.metadata.uid == deployment.uid),
                "the coredns Deployment"
            );

            let dns = map
                .services
                .iter()
                .find(|service| service.metadata.name == "kube-dns")
                .unwrap();
            assert_eq!(dns.spec["selector"], json!({ "k8s-app": "kube-dns" }));
            assert_eq!(dns.spec["clusterIPs"][0], dns.spec["clusterIP"]);
        });
    }

    // Reads the map of one namespace, and a nonexistent namespace, on the development cluster.
    #[test]
    #[ignore = "requires the development cluster"]
    fn reads_one_namespace_map_on_dev_cluster_and_ends_at_1_item_for_a_missing_namespace() {
        tauri::async_runtime::block_on(async {
            let log = Arc::new(OperationLog::default());
            let (client, _) = connect(&KubeconfigSource::Default, DEV_CONTEXT, &log)
                .await
                .unwrap();
            let map = cluster_map(&client, Some("kube-system"), &[], &|_| {}, None)
                .await
                .unwrap();
            assert_eq!(map.failed, []);
            assert_eq!(map.namespaces.len(), 1);
            assert!(map.pods.iter().any(|pod| pod.name.starts_with("coredns-")));
            assert!(map.pods.iter().all(|pod| pod.namespace == "kube-system"));
            assert!(
                map.workloads
                    .iter()
                    .all(|workload| workload.metadata.namespace.as_deref() == Some("kube-system"))
            );

            let before = log.entries().len();
            let map = cluster_map(&client, Some("idea-c-no-such"), &[], &|_| {}, None)
                .await
                .unwrap();
            assert!(map.missing);
            let operations = log.entries();
            assert_eq!(operations.len(), before + 1);
            // It is the result of confirming absence, so it is not a failure in the Operation Log.
            let last = operations.last().unwrap();
            assert_eq!(last.status, Some(404));
            assert_eq!(last.expected.as_deref(), Some("not found"));
        });
    }
}
