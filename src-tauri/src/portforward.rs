//! Port forwarding to Pods, Services and workloads (kubectl port-forward).
//! It listens on a local port on 127.0.0.1 and ::1, and opens a tunnel to the Pod port for each
//! accepted connection.
//! For Services and workloads, one ready Pod is chosen and the same Pod is used while it is usable.
//! When it stops being usable, another Pod is chosen from the next accepted connection (kubectl
//! exits when the Pod it started with disappears).
//! It does not change the cluster, so it can be used in read-only mode too.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures::FutureExt;
use futures::future::FusedFuture;
use k8s_openapi::NamespaceResourceScope;
use k8s_openapi::api::apps::v1::{DaemonSet, Deployment, StatefulSet};
use k8s_openapi::api::core::v1::{Container, Pod, Service};
use k8s_openapi::apimachinery::pkg::util::intstr::IntOrString;
use kube::api::{Api, ListParams, Portforwarder};
use kube::core::{Selector, SelectorExt};
use kube::{Client, Resource, ResourceExt};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tokio::io::DuplexStream;
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;

use crate::cluster::{path_segment, within, within_code};
use crate::connect_failure::plain_with_details;
use crate::operations::{Batch, Purpose, expecting, grouped};

/// The target of a forward. kind is "group/kind" (core is "/Pod" and "/Service"), the same form as
/// saved in the settings file.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ForwardTarget {
    pub kind: String,
    pub name: String,
}

const POD: &str = "/Pod";
const SERVICE: &str = "/Service";

impl ForwardTarget {
    /// The name written in reason messages (service api).
    fn text(&self) -> String {
        let kind = self.kind.rsplit('/').next().unwrap_or_default();
        format!("{} {}", kind.to_lowercase(), self.name)
    }
}

/// A forward to start. Same shape as ForwardRequest in the UI.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRequest {
    pub namespace: String,
    pub target: ForwardTarget,
    pub port: u16,
    /// With None, a free port is chosen.
    pub local_port: Option<u16>,
}

/// The result of starting. A local port already in use is separated from other failures so that the
/// UI can suggest another number.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum StartOutcome {
    Started { forward: PortForward },
    PortInUse { local_port: u16 },
    Failed { error: String },
}

impl From<String> for StartOutcome {
    fn from(error: String) -> Self {
        Self::Failed { error }
    }
}

/// The reason it could not start.
#[derive(Debug)]
enum NotStarted {
    PortInUse(u16),
    Failed(String),
}

impl From<String> for NotStarted {
    fn from(error: String) -> Self {
        Self::Failed(error)
    }
}

/// The status of one port forward, sent to the UI.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PortForward {
    pub id: u64,
    /// Which cluster connection it belongs to.
    pub connection_id: String,
    pub namespace: String,
    pub target: ForwardTarget,
    /// The Pod currently connected to. None if no Pod matches.
    pub pod: Option<String>,
    /// The remote port. For a Service it is the Service port, which may differ from the number on
    /// the Pod side.
    pub port: u16,
    /// The local port being listened on.
    pub local_port: u16,
    /// The number of open TCP connections accepted on the listening port.
    pub tcp_connections: u32,
    /// The reason the last finished TCP connection failed (including accept failures). Cleared when
    /// a later connection ends successfully.
    pub error: Option<String>,
    /// The number of TCP connections that ended in failure. Accept failures and connections cut by
    /// the local side are not counted. Not cleared until Stop.
    pub failures: u32,
    /// The reason of the last TCP connection that ended in failure. Not cleared until Stop, even
    /// when a later connection ends successfully.
    pub last_failure: Option<String>,
}

/// The function that sends the list to the UI. If it cannot send, it returns false and the
/// subscription ends.
pub type Watcher = Box<dyn Fn(&[PortForward]) -> bool + Send>;

/// The list of running port forwards. The listener task rewrites the TCP connection count, so it is
/// shared with Arc.
#[derive(Default)]
pub struct PortForwards {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    forwards: BTreeMap<u64, Entry>,
    watchers: HashMap<u64, Watcher>,
}

/// One entry of the list. The Client is kept here rather than captured in the listener task.
/// It is read from here each time a connection is accepted, so swapping the Client applies from the
/// next connection without releasing the listener.
struct Entry {
    forward: PortForward,
    task: JoinHandle<()>,
    client: Client,
    /// The Pod to connect to. None if the last re-pick found no matching Pod.
    chosen: Option<Chosen>,
    /// The number of times the Pod was re-picked, and the reason when the last round failed. So
    /// that connections accepted at the same time do not read the same list repeatedly, later
    /// connections use the result of the connection that re-picked first (including finding none).
    round: u64,
    refused: Option<String>,
    /// Makes re-picks happen one at a time.
    gate: Arc<tokio::sync::Mutex<()>>,
}

/// The Pod to connect to.
#[derive(Clone, Debug, PartialEq)]
struct Chosen {
    pod: String,
    /// The UID at the time it was chosen. Not compared when absent.
    uid: Option<String>,
    /// The port on the Pod side.
    port: u16,
    /// The selector when the target is a Service or workload. None when the target is a Pod, and no
    /// other Pod is re-picked.
    selector: Option<Selector>,
}

/// The values read from the list when a connection is accepted.
struct Current {
    client: Client,
    request: ForwardRequest,
    chosen: Option<Chosen>,
    round: u64,
    gate: Arc<tokio::sync::Mutex<()>>,
}

/// The reason the Pod cannot be connected to.
#[derive(Debug, PartialEq)]
enum Refusal {
    /// That Pod cannot be used. Re-picking may connect to another Pod.
    Unusable(String),
    /// The API server could not be asked. It is not known that the Pod is unusable, so no re-pick
    /// happens.
    Failed(String),
}

impl Refusal {
    fn message(self) -> String {
        match self {
            Self::Unusable(message) | Self::Failed(message) => message,
        }
    }
}

impl Entry {
    fn new(
        forward: PortForward,
        task: JoinHandle<()>,
        client: Client,
        chosen: Option<Chosen>,
    ) -> Self {
        Self {
            forward,
            task,
            client,
            chosen,
            round: 0,
            refused: None,
            gate: Arc::default(),
        }
    }
}

/// The mark that groups entries into one line in the Operation Log. Requests of one forward go into
/// the same line from start to stop.
fn batch(forward: &PortForward) -> Batch {
    forward_batch(forward.id, forward.local_port)
}

fn forward_batch(id: u64, local_port: u16) -> Batch {
    Batch {
        id: format!("forward-{id}"),
        label: format!("Port forward 127.0.0.1:{local_port}"),
    }
}

impl Inner {
    fn notify(&mut self) {
        let list: Vec<PortForward> = self
            .forwards
            .values()
            .map(|entry| entry.forward.clone())
            .collect();
        self.watchers.retain(|_, watcher| watcher(&list));
    }
}

impl PortForwards {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts a subscription. Sends the current list immediately, and afterwards each time the list
    /// changes.
    pub fn watch(&self, id: u64, watcher: Watcher) {
        let mut inner = self.lock();
        let list: Vec<PortForward> = inner
            .forwards
            .values()
            .map(|entry| entry.forward.clone())
            .collect();
        if watcher(&list) {
            inner.watchers.insert(id, watcher);
        }
    }

    pub fn unwatch(&self, id: u64) {
        self.lock().watchers.remove(&id);
    }

    /// Ends all subscriptions, because reloading the UI leaves the previous UI's subscriptions
    /// without any signal to end them.
    pub fn unwatch_all(&self) {
        self.lock().watchers.clear();
    }

    /// Stops it. Stops listening and closes all open connections.
    pub fn stop(&self, id: u64) {
        let mut inner = self.lock();
        if let Some(entry) = inner.forwards.remove(&id) {
            entry.task.abort();
            inner.notify();
        }
    }

    /// Stops all port forwards of a cluster connection when that connection is closed.
    pub fn stop_for_connection(&self, connection_id: &str) {
        let mut inner = self.lock();
        let before = inner.forwards.len();
        inner.forwards.retain(|_, entry| {
            let keep = entry.forward.connection_id != connection_id;
            if !keep {
                entry.task.abort();
            }
            keep
        });
        if inner.forwards.len() != before {
            inner.notify();
        }
    }

    /// Rewrites the status and notifies the UI. Does nothing after a stop.
    /// It does not notify when nothing changes, so that the same list is not sent over and over
    /// while accept failures continue.
    fn update(&self, id: u64, change: impl FnOnce(&mut PortForward)) {
        let mut inner = self.lock();
        if let Some(entry) = inner.forwards.get_mut(&id) {
            let before = entry.forward.clone();
            change(&mut entry.forward);
            if entry.forward != before {
                inner.notify();
            }
        }
    }

    /// Replaces the Client of the forwards of that connection with the current Client in the
    /// connection table (after reconnecting).
    /// current is a function that reads the current Client from the table, and is called while
    /// holding the list lock (the same direction as the open of register).
    /// The Client is not passed as an argument so that, when reconnects overlap, the table and the
    /// forwards are not left with different Clients.
    /// If the connection has been removed (None), nothing is done (the side that disconnects stops
    /// them with stop_for_connection).
    /// The listener, the status (failure count and so on) and the UID are not replaced. The status
    /// does not change, so nothing is sent to subscribers.
    /// TCP connections accepted before the replacement continue with the previous Client to the
    /// end.
    pub fn refresh_client(&self, connection_id: &str, current: impl FnOnce() -> Option<Client>) {
        let mut inner = self.lock();
        let Some(client) = current() else {
            return;
        };
        for entry in inner.forwards.values_mut() {
            if entry.forward.connection_id == connection_id {
                entry.client = client.clone();
            }
        }
    }

    /// The current Client and Pod used when a connection is accepted. None after a stop.
    fn current(&self, id: u64) -> Option<Current> {
        let inner = self.lock();
        let entry = inner.forwards.get(&id)?;
        let forward = &entry.forward;
        Some(Current {
            client: grouped(entry.client.clone(), Purpose::PortForward, batch(forward)),
            request: ForwardRequest {
                namespace: forward.namespace.clone(),
                target: forward.target.clone(),
                port: forward.port,
                local_port: Some(forward.local_port),
            },
            chosen: entry.chosen.clone(),
            round: entry.round,
            gate: entry.gate.clone(),
        })
    }

    /// If another connection re-picked the Pod after seen, its result.
    fn repicked(&self, id: u64, seen: u64) -> Option<Result<Chosen, String>> {
        let inner = self.lock();
        let entry = inner.forwards.get(&id)?;
        if entry.round == seen {
            return None;
        }
        Some(match (&entry.refused, &entry.chosen) {
            (None, Some(chosen)) => Ok(chosen.clone()),
            (reason, _) => Err(reason.clone().unwrap_or_default()),
        })
    }

    /// Keeps the result of a re-pick and tells the UI the name of the Pod to connect to. If it
    /// merely could not be asked, the previous Pod is kept.
    fn settle(&self, id: u64, picked: &Result<Chosen, Refusal>) {
        if let Some(entry) = self.lock().forwards.get_mut(&id) {
            entry.round += 1;
            (entry.chosen, entry.refused) = match picked {
                Ok(chosen) => (Some(chosen.clone()), None),
                Err(Refusal::Unusable(reason)) => (None, Some(reason.clone())),
                Err(Refusal::Failed(reason)) => (entry.chosen.take(), Some(reason.clone())),
            };
        }
        match picked {
            Ok(chosen) => self.update(id, |forward| forward.pod = Some(chosen.pod.clone())),
            Err(Refusal::Unusable(_)) => self.update(id, |forward| forward.pod = None),
            Err(Refusal::Failed(_)) => {}
        }
    }

    /// Adds, with client, one entry holding a never-ending task in place of the listener task.
    #[cfg(test)]
    pub(crate) fn insert_idle(&self, forward: PortForward, client: Client) {
        let task = tauri::async_runtime::spawn(std::future::pending::<()>());
        let id = forward.id;
        let entry = Entry::new(forward, task, client, None);
        self.lock().forwards.insert(id, entry);
    }

    /// The default namespace of the Client that entry currently holds. Used to tell Clients apart.
    #[cfg(test)]
    pub(crate) fn client_namespace(&self, id: u64) -> Option<String> {
        self.lock()
            .forwards
            .get(&id)
            .map(|entry| entry.client.default_namespace().to_owned())
    }

    #[cfg(test)]
    pub(crate) fn watcher_count(&self) -> usize {
        self.lock().watchers.len()
    }

    #[cfg(test)]
    pub(crate) fn list(&self) -> Vec<PortForward> {
        self.lock()
            .forwards
            .values()
            .map(|entry| entry.forward.clone())
            .collect()
    }
}

/// Starts a port forward. It returns after listening on the local port, so an unusable port is
/// detected here.
/// client is used to choose and check the Pod.
/// Just before adding to the list, `open` returns the current Client in the connection table if the
/// connection is still open. If it is closed, this fails without adding.
pub async fn start(
    forwards: &Arc<PortForwards>,
    id: u64,
    client: Client,
    connection_id: String,
    request: ForwardRequest,
    open: impl FnOnce() -> Option<Client>,
) -> StartOutcome {
    match try_start(forwards, id, client, connection_id, request, open).await {
        Ok(forward) => StartOutcome::Started { forward },
        Err(NotStarted::PortInUse(local_port)) => StartOutcome::PortInUse { local_port },
        Err(NotStarted::Failed(error)) => StartOutcome::Failed { error },
    }
}

async fn try_start(
    forwards: &Arc<PortForwards>,
    id: u64,
    client: Client,
    connection_id: String,
    request: ForwardRequest,
    open: impl FnOnce() -> Option<Client>,
) -> Result<PortForward, NotStarted> {
    if request.port == 0 || request.local_port == Some(0) {
        return Err("ports must be between 1 and 65535".to_owned().into());
    }
    path_segment(&request.namespace)?;
    path_segment(&request.target.name)?;
    let listeners = listen(request.local_port.unwrap_or(0)).await?;
    let local_port = listeners
        .v4
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let client = grouped(client, Purpose::PortForward, forward_batch(id, local_port));
    let chosen = pick(&client, &request).await.map_err(Refusal::message)?;
    let forward = PortForward {
        id,
        connection_id,
        namespace: request.namespace,
        target: request.target,
        pod: Some(chosen.pod.clone()),
        port: request.port,
        local_port,
        tcp_connections: 0,
        error: None,
        failures: 0,
        last_failure: None,
    };
    Ok(register(forwards, forward, listeners, chosen, open)?)
}

/// Adds to the list and starts listening. Until here the local port is only held, so when not
/// adding, drop the listener to release it.
fn register(
    forwards: &Arc<PortForwards>,
    forward: PortForward,
    listeners: Listeners,
    chosen: Chosen,
    open: impl FnOnce() -> Option<Client>,
) -> Result<PortForward, String> {
    // The lock is held until the entry has been added, so that adding to the list finishes before
    // the listener task rewrites the count.
    // The disconnecting side removes the connection first and then empties the list, so checking
    // inside the lock misses nothing.
    // The Client kept is not the one from the start but the current one in the table, read here.
    // Even if the connection is re-established while starting, the reconnecting side takes this
    // lock after replacing the table and calls refresh_client, so the new Client remains in either
    // order.
    let mut inner = forwards.lock();
    let Some(client) = open() else {
        return Err("connection was closed; reopen the tab".to_owned());
    };
    let task = tauri::async_runtime::spawn(serve(forwards.clone(), forward.id, listeners));
    let entry = Entry::new(forward.clone(), task, client, Some(chosen));
    inner.forwards.insert(forward.id, entry);
    inner.notify();
    Ok(forward)
}

/// The number of items per page when reading a Pod list that has a continuation.
const PAGE_SIZE: u32 = 500;

/// Chooses the Pod to connect to. If the target is a Pod, it is that Pod, rejected unless Running.
/// For Services and workloads, the newest of the ready Pods is chosen, so as not to choose an old
/// Pod that will soon disappear in the middle of a rollout.
async fn pick(client: &Client, request: &ForwardRequest) -> Result<Chosen, Refusal> {
    let ForwardRequest {
        namespace, target, ..
    } = request;
    let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
    if target.kind == POD {
        let found = within(pods.get(&target.name))
            .await
            .map_err(Refusal::Failed)?;
        running(&found, &target.name).map_err(Refusal::Unusable)?;
        return Ok(Chosen {
            pod: target.name.clone(),
            uid: found.metadata.uid,
            port: request.port,
            selector: None,
        });
    }
    let (selector, port) = backend(client, request).await?;
    let matching = ListParams::default()
        .labels_from(&selector)
        .limit(PAGE_SIZE);
    let mut found = Vec::new();
    let mut page = matching.clone();
    loop {
        let list = within(pods.list(&page)).await.map_err(Refusal::Failed)?;
        found.extend(list.items);
        match list.metadata.continue_.filter(|token| !token.is_empty()) {
            Some(token) => page = matching.clone().continue_token(&token),
            None => break,
        }
    }
    choose(&found, target, &port).map(|(pod, port)| Chosen {
        pod: pod.name_any(),
        uid: pod.metadata.uid.clone(),
        port,
        selector: Some(selector),
    })
}

/// Reads the Service or workload and returns the selector for choosing Pods and the port on the Pod
/// side (number or name).
async fn backend(
    client: &Client,
    request: &ForwardRequest,
) -> Result<(Selector, IntOrString), Refusal> {
    let ForwardRequest {
        namespace, target, ..
    } = request;
    let port = IntOrString::Int(request.port.into());
    let labels = match target.kind.as_str() {
        SERVICE => return service_backend(&read(client, namespace, target).await?, request),
        "apps/Deployment" => {
            read::<Deployment>(client, namespace, target)
                .await?
                .spec
                .selector
        }
        "apps/StatefulSet" => {
            read::<StatefulSet>(client, namespace, target)
                .await?
                .spec
                .selector
        }
        "apps/DaemonSet" => {
            read::<DaemonSet>(client, namespace, target)
                .await?
                .spec
                .selector
        }
        // A different kind may be written in the settings file.
        other => {
            return Err(Refusal::Unusable(format!(
                "cannot forward to {other}; choose a Pod, a Service, a Deployment, a StatefulSet, or a DaemonSet"
            )));
        }
    };
    let selector =
        Selector::try_from(labels).map_err(|error| Refusal::Unusable(error.to_string()))?;
    // An empty selector would match every Pod in the namespace.
    if selector.selects_all() {
        return Err(Refusal::Unusable(format!(
            "{} has no selector",
            target.text()
        )));
    }
    Ok((selector, port))
}

/// Reads the target. If it does not exist, gives a reason saying so.
async fn read<K>(client: &Client, namespace: &str, target: &ForwardTarget) -> Result<K, Refusal>
where
    K: Resource<Scope = NamespaceResourceScope, DynamicType = ()>
        + Clone
        + DeserializeOwned
        + std::fmt::Debug,
{
    let api: Api<K> = Api::namespaced(client.clone(), namespace);
    within_code(api.get(&target.name))
        .await
        .map_err(|failure| match failure {
            (Some(404), _) => Refusal::Unusable(format!("{} does not exist", target.text())),
            (_, message) => Refusal::Failed(message),
        })
}

fn service_backend(
    service: &Service,
    request: &ForwardRequest,
) -> Result<(Selector, IntOrString), Refusal> {
    let name = request.target.text();
    let refuse = |reason: String| Err(Refusal::Unusable(format!("{name} {reason}")));
    let spec = service.spec.clone().unwrap_or_default();
    if spec.type_.as_deref() == Some("ExternalName") {
        return refuse("is an ExternalName service, so it has no pods to forward to".to_owned());
    }
    let selector = spec.selector.unwrap_or_default();
    if selector.is_empty() {
        return refuse("has no selector, so its pods are not known".to_owned());
    }
    // There may be a UDP port with the same number, so look only at TCP.
    let Some(port) = spec
        .ports
        .unwrap_or_default()
        .into_iter()
        .find(|port| port.port == i32::from(request.port) && is_tcp(port.protocol.as_deref()))
    else {
        return refuse(format!("has no TCP port {}", request.port));
    };
    // A Service without a ClusterIP connects directly to Pods even from inside the cluster, with no
    // translation to targetPort.
    let headless = spec.cluster_ip.as_deref() == Some("None");
    let to = port
        .target_port
        .filter(|_| !headless)
        .unwrap_or(IntOrString::Int(port.port));
    Ok((selector.into_iter().collect(), to))
}

fn is_tcp(protocol: Option<&str>) -> bool {
    matches!(protocol, None | Some("" | "TCP"))
}

/// Chooses the Pod to connect to and its port from the list.
fn choose<'a>(
    pods: &'a [Pod],
    target: &ForwardTarget,
    port: &IntOrString,
) -> Result<(&'a Pod, u16), Refusal> {
    let refuse = |reason| Err(Refusal::Unusable(reason));
    if pods.is_empty() {
        return refuse(format!("no pods match {}", target.text()));
    }
    let ready: Vec<&Pod> = pods.iter().filter(|pod| ready(pod).is_ok()).collect();
    if ready.is_empty() {
        return refuse(format!(
            "no ready pod for {} (0 of {} ready)",
            target.text(),
            pods.len()
        ));
    }
    ready
        .iter()
        .filter_map(|pod| Some((*pod, port_on(pod, port)?)))
        .max_by(|(a, _), (b, _)| {
            let created = |pod: &Pod| pod.metadata.creation_timestamp.as_ref().map(|at| at.0);
            created(a)
                .cmp(&created(b))
                .then_with(|| b.metadata.name.cmp(&a.metadata.name))
        })
        .ok_or_else(|| {
            let port = match port {
                IntOrString::Int(number) => number.to_string(),
                IntOrString::String(name) => name.clone(),
            };
            Refusal::Unusable(format!(
                "no ready pod of {} has a TCP container port named {port}",
                target.text()
            ))
        })
}

/// The port number on the Pod side. A name is resolved from the containers' TCP ports, excluding
/// init containers that finish first.
fn port_on(pod: &Pod, port: &IntOrString) -> Option<u16> {
    let name = match port {
        IntOrString::Int(number) => return u16::try_from(*number).ok(),
        IntOrString::String(name) => name,
    };
    let spec = pod.spec.as_ref()?;
    let sidecars = spec.init_containers.iter().flatten();
    let sidecars = sidecars.filter(|one| one.restart_policy.as_deref() == Some("Always"));
    let ports = |container: &Container| container.ports.clone().unwrap_or_default();
    spec.containers
        .iter()
        .chain(sidecars)
        .flat_map(ports)
        .find(|port| port.name.as_ref() == Some(name) && is_tcp(port.protocol.as_deref()))
        .and_then(|port| u16::try_from(port.container_port).ok())
}

/// Whether the Pod may be chosen: Running, ready and not terminating.
fn ready(pod: &Pod) -> Result<(), String> {
    let name = pod.name_any();
    running(pod, &name)?;
    if pod.metadata.deletion_timestamp.is_some() {
        return Err(format!("pod {name} is terminating"));
    }
    let conditions = pod.status.as_ref().and_then(|it| it.conditions.as_ref());
    if !conditions
        .into_iter()
        .flatten()
        .any(|condition| condition.type_ == "Ready" && condition.status == "True")
    {
        return Err(format!("pod {name} is not ready"));
    }
    Ok(())
}

/// Does not start port forwarding unless the Pod is Running.
fn running(pod: &Pod, name: &str) -> Result<(), String> {
    let phase = pod
        .status
        .as_ref()
        .and_then(|status| status.phase.as_deref())
        .unwrap_or("Unknown");
    if phase != "Running" {
        return Err(format!("pod {name} is not running (phase: {phase})"));
    }
    Ok(())
}

const NEW_FORWARD: &str = "start a new forward to reach it";

/// Re-reads the Pod of an accepted connection and checks that it is the same Pod as at the start
/// and is Running.
/// It does not connect to a Pod that has disappeared, a Pod recreated with the same name, or a Pod
/// that is not Running.
fn same_pod(pod: &Pod, name: &str, uid: Option<&str>) -> Result<(), String> {
    if let Some(uid) = uid
        && pod.metadata.uid.as_deref() != Some(uid)
    {
        return Err(format!(
            "pod {name} was recreated (its UID changed); {NEW_FORWARD}"
        ));
    }
    running(pod, name)
}

/// The pair of listeners. v6 is None in environments where IPv6 is unavailable.
struct Listeners {
    v4: TcpListener,
    v6: Option<TcpListener>,
}

/// The number of retries when choosing a free number, because the number chosen on 127.0.0.1 may be
/// in use on ::1.
const PICK_ATTEMPTS: usize = 3;

/// Listens on the same number on local 127.0.0.1 and ::1 (same as kubectl port-forward). Other
/// machines cannot connect.
/// If another process uses the same number on ::1, connections to localhost would silently reach
/// it, so this refuses to start.
/// If listening on ::1 fails for any other reason (an environment without IPv6 and so on), it
/// starts with 127.0.0.1 only.
/// It does not rely on OS-specific error values and only distinguishes whether the error is
/// AddrInUse.
async fn listen(port: u16) -> Result<Listeners, NotStarted> {
    let attempts = if port == 0 { PICK_ATTEMPTS } else { 1 };
    let mut taken = port;
    for _ in 0..attempts {
        let v4 = TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::AddrInUse if port != 0 => NotStarted::PortInUse(port),
                _ => format!("cannot listen on local port {port}: {error}").into(),
            })?;
        let chosen = v4.local_addr().map_err(|error| error.to_string())?.port();
        match TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, chosen)).await {
            Ok(v6) => return Ok(Listeners { v4, v6: Some(v6) }),
            // Drop v4 to release it, and pick again when choosing a free number.
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => taken = chosen,
            Err(_) => return Ok(Listeners { v4, v6: None }),
        }
    }
    // When a free number was requested but the chosen ones kept being in use, suggesting another
    // number would be no different, so it is separated from "in use".
    Err(match port {
        0 => format!("local port {taken} is already in use").into(),
        _ => NotStarted::PortInUse(taken),
    })
}

/// Accepts the next connection on one of the listeners. With no listener, waits forever (disables
/// the select! branch).
async fn accept(
    listener: Option<&TcpListener>,
) -> std::io::Result<(TcpStream, std::net::SocketAddr)> {
    match listener {
        Some(listener) => listener.accept().await,
        None => std::future::pending().await,
    }
}

/// Keeps accepting connections. Stopping aborts this task, and the connection tasks held by the
/// JoinSet are aborted with it.
async fn serve(forwards: Arc<PortForwards>, id: u64, listeners: Listeners) {
    let mut open = JoinSet::new();
    loop {
        let accepted = tokio::select! {
            accepted = listeners.v4.accept() => accepted,
            accepted = accept(listeners.v6.as_ref()) => accepted,
            // Clean up the tasks of finished connections.
            Some(_) = open.join_next(), if !open.is_empty() => continue,
        };
        match accepted {
            Ok((socket, _)) => {
                forwards.update(id, |forward| forward.tcp_connections += 1);
                let forwards = forwards.clone();
                // The Pod is re-read inside the connection task so that accepting is not held up.
                open.spawn(async move {
                    let error = relay(&forwards, id, socket).await.err();
                    forwards.update(id, |forward| connection_closed(forward, error));
                });
            }
            // For example, when the number of open files is exhausted. Wait a little so as not to
            // repeat immediately.
            Err(error) => {
                forwards.update(id, |forward| accept_failed(forward, &error));
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

/// Relays one accepted connection after checking the Pod. If it cannot be verified, it closes
/// without sending the local connection's data to the Pod and returns the reason.
/// If the target is a Service or workload and the current Pod cannot be used, it re-picks just
/// once.
async fn relay(forwards: &PortForwards, id: u64, socket: TcpStream) -> Result<(), String> {
    // After a stop, close without doing anything.
    let Some(current) = forwards.current(id) else {
        return Ok(());
    };
    let first = match &current.chosen {
        Some(chosen) => connect(&current.client, &current.request.namespace, chosen)
            .await
            .map(|opened| (opened, chosen.port)),
        None => Err(Refusal::Unusable(String::new())),
    };
    let (opened, port) = match first {
        Err(Refusal::Unusable(_)) if current.request.target.kind != POD => {
            let chosen = repick(forwards, id, &current).await?;
            let opened = connect(&current.client, &current.request.namespace, &chosen)
                .await
                .map_err(Refusal::message)?;
            (opened, chosen.port)
        }
        first => first.map_err(Refusal::message)?,
    };
    forward(opened, port, socket).await
}

/// Re-picks the Pod. If another connection re-picked while this one waited, uses that result
/// (including finding no matching Pod).
async fn repick(forwards: &PortForwards, id: u64, current: &Current) -> Result<Chosen, String> {
    let _turn = current.gate.lock().await;
    if let Some(known) = forwards.repicked(id, current.round) {
        return known;
    }
    let picked = pick(&current.client, &current.request).await;
    forwards.settle(id, &picked);
    picked.map_err(Refusal::message)
}

/// Opens a tunnel to the chosen Pod and checks that the Pod is still usable.
/// portforward is opened first, and then the Pod is read and checked. Opening after checking could
/// connect to a new Pod if it was swapped for one with the same name in between. Reading after
/// opening means the Pod read is the one opened to or a newer one, so if it was swapped the UID
/// differs and the connection is closed. So a portforward may be opened even to a swapped Pod, but
/// the local connection is not read until the check finishes, so the user's data does not reach it.
/// That an opened portforward does not flow to a Pod recreated later was verified on the
/// development cluster (k3s) (check_replaced in lib.rs).
async fn connect(
    client: &Client,
    namespace: &str,
    chosen: &Chosen,
) -> Result<AbortOnDrop, Refusal> {
    let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
    let pod = &chosen.pod;
    // Dropping it aborts the background task even when the check rejects. A 404 from failing to
    // open because the Pod is gone is not shown in red in the Operation Log, since the 404 of the
    // following Pod read gives the reason.
    let opened = expecting(
        404,
        "already gone",
        within(pods.portforward(pod, &[chosen.port])),
    )
    .await
    .map(|forwarder| AbortOnDrop(Some(forwarder)));
    let read = within_code(pods.get(pod));
    let found = match &chosen.selector {
        // Another Pod is re-picked, so its being gone is not a failure.
        Some(_) => expecting(404, "pod is gone", read).await,
        None => read.await,
    };
    // Even when opening failed, report first the reason that the Pod is gone, was swapped or is not
    // running.
    let found = found.map_err(|failure| match failure {
        (Some(404), _) => Refusal::Unusable(format!("pod {pod} no longer exists")),
        (_, message) => Refusal::Failed(message),
    })?;
    usable(&found, chosen).map_err(Refusal::Unusable)?;
    opened.map_err(Refusal::Failed)
}

/// Whether the re-read Pod is the same Pod as when it was chosen and is still usable. When the
/// target is a Pod, readiness and labels are not checked.
fn usable(found: &Pod, chosen: &Chosen) -> Result<(), String> {
    same_pod(found, &chosen.pod, chosen.uid.as_deref())?;
    let Some(selector) = &chosen.selector else {
        return Ok(());
    };
    ready(found)?;
    if !selector.matches(found.labels()) {
        return Err(format!("pod {} no longer matches the selector", chosen.pod));
    }
    Ok(())
}

/// A connection ended. error holds the result of the last finished connection, so a successful end
/// clears the previous failure.
/// The failure count and the last failure message are kept until Stop as past failures.
fn connection_closed(forward: &mut PortForward, error: Option<String>) {
    forward.tcp_connections = forward.tcp_connections.saturating_sub(1);
    if let Some(error) = &error {
        forward.failures += 1;
        forward.last_failure = Some(error.clone());
    }
    forward.error = error;
}

fn accept_failed(forward: &mut PortForward, error: &std::io::Error) {
    forward.error = Some(format!("failed to accept a connection: {error}"));
}

/// Dropping it closes the tunnel (WebSocket) to the Pod. Portforwarder leaves its background task
/// running when dropped, so it is aborted.
struct AbortOnDrop(Option<Portforwarder>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        if let Some(forwarder) = &self.0 {
            forwarder.abort();
        }
    }
}

/// How long to wait for the background task to finish after relaying ends, so that the connection
/// count can be restored even if the peer does not answer the close.
const JOIN_TIMEOUT: Duration = Duration::from_secs(5);

/// Relays one accepted connection to the Pod port through the opened portforward (same shape as the
/// kube-rs pod_portforward_bind example).
async fn forward(mut guard: AbortOnDrop, port: u16, mut socket: TcpStream) -> Result<(), String> {
    let forwarder = guard.0.as_mut().expect("the forwarder is set by relay");
    let mut upstream = forwarder
        .take_stream(port)
        .ok_or("the port is missing from the forwarder")?;
    // It is also looked at after relaying, so it is fused to avoid breaking if awaited after it has
    // finished.
    let mut error = std::pin::pin!(
        forwarder
            .take_error(port)
            .ok_or("the port is missing from the forwarder")?
            .fuse()
    );
    // Failures on the Pod side (nothing listening on the port and so on) arrive on the error
    // stream.
    // When one arrives, stop relaying. None means it closed without failing.
    let copied = tokio::select! {
        biased;
        Some(message) = &mut error => return Err(message),
        copied = tokio::io::copy_bidirectional(&mut socket, &mut upstream) => copied,
    };
    drop(upstream);
    // A copy_bidirectional failure does not tell which side failed. The upstream side is an
    // in-memory duplex created by kube, so failures on the Pod side arrive on the error stream or
    // join. So wait for those below, and if none arrives, treat it as a disconnect on the local
    // side (the browser cut the connection midway and so on) and do not count it as a failure.
    drop(copied);
    // join consumes the Portforwarder, and giving up on waiting would leave no way to abort the
    // background task.
    // So it is left in guard while waiting for the error stream to close (None), which happens when
    // the background task ends.
    // On timeout, or if stopped while waiting, guard aborts the background task.
    // The stream closes when kube's relay loop has ended, so the following join finishes
    // immediately.
    if !wait_closed(error, JOIN_TIMEOUT).await? {
        return Ok(());
    }
    if let Some(forwarder) = guard.0.take() {
        match forwarder.join().await {
            Ok(()) => {}
            // If the Pod side closes first, kube tries to send Close to the already closed
            // WebSocket and returns this failure.
            // The relay is complete, so it is not kept as a failure.
            Err(error) if error.to_string().contains(SEND_AFTER_CLOSING) => {}
            Err(error) => return Err(plain_with_details(error.to_string())),
        }
    }
    Ok(())
}

/// A tunnel opened to the port of one Pod. It opens no local port. Dropping it closes the tunnel.
pub(crate) struct PodStream {
    guard: AbortOnDrop,
    port: u16,
}

/// Checks that the Pod is the one with uid and opens a tunnel to that port. It does not change the
/// cluster, so it can be used in read-only mode too.
pub(crate) async fn open_pod(
    client: &Client,
    namespace: &str,
    pod: &str,
    uid: &str,
    port: u16,
) -> Result<PodStream, String> {
    path_segment(namespace)?;
    path_segment(pod)?;
    if port == 0 {
        return Err("ports must be between 1 and 65535".to_owned());
    }
    if uid.is_empty() {
        return Err("the UID of this pod is not known; refresh and try again".to_owned());
    }
    let chosen = Chosen {
        pod: pod.to_owned(),
        uid: Some(uid.to_owned()),
        port,
        selector: None,
    };
    match connect(client, namespace, &chosen).await {
        Ok(guard) => Ok(PodStream { guard, port }),
        Err(refusal) => Err(refusal
            .message()
            .replace(NEW_FORWARD, "refresh and try again")),
    }
}

/// How long to wait, after a request fails once fully sent, for the reason from the Pod side (not
/// listening and so on) to arrive.
const REASON_TIMEOUT: Duration = Duration::from_secs(1);

/// The kubelet message lists the container ID and internal paths of the container runtime. Common
/// failures are reworded briefly.
fn pod_failure(message: String, port: u16) -> String {
    if message.contains("connection refused") {
        format!("connection refused; nothing in the pod is listening on port {port}")
    } else {
        message
    }
}

impl PodStream {
    /// Performs work over the tunnel. If a failure from the Pod side arrives, ends with that
    /// reason.
    pub(crate) async fn run<T, F>(
        mut self,
        work: impl FnOnce(DuplexStream) -> F,
    ) -> Result<T, String>
    where
        F: Future<Output = Result<T, String>>,
    {
        const MISSING: &str = "the port is missing from the forwarder";
        let forwarder = self.guard.0.as_mut().ok_or(MISSING)?;
        let stream = forwarder.take_stream(self.port).ok_or(MISSING)?;
        let mut error = std::pin::pin!(forwarder.take_error(self.port).ok_or(MISSING)?.fuse());
        let failure = tokio::select! {
            biased;
            Some(message) = &mut error => return Err(pod_failure(message, self.port)),
            done = work(stream) => match done {
                Ok(value) => return Ok(value),
                Err(failure) => failure,
            },
        };
        // The stream closing may arrive before the reason from the Pod side. If the reason becomes
        // known, report it.
        wait_closed(error, REASON_TIMEOUT)
            .await
            .map_err(|message| pod_failure(message, self.port))?;
        Err(failure)
    }
}

/// After relaying ends, waits up to limit for the error stream to close.
/// Returns true if it closed (safe to join), false on timeout, and Err if a failure from the Pod
/// side arrived.
async fn wait_closed(
    error: std::pin::Pin<&mut impl FusedFuture<Output = Option<String>>>,
    limit: Duration,
) -> Result<bool, String> {
    // If it already closed during relaying, the fused stream never ends again, so do not wait.
    if error.is_terminated() {
        return Ok(true);
    }
    match tokio::time::timeout(limit, error).await {
        // A failure from the Pod side arrived after relaying ended.
        Ok(Some(message)) => Err(message),
        Ok(None) => Ok(true),
        // The relay is complete, so cleanup not finishing is not kept as a failure.
        Err(_) => Ok(false),
    }
}

/// The tungstenite failure message when trying to send on a closed WebSocket
/// (ProtocolError::SendAfterClosing).
const SEND_AFTER_CLOSING: &str = "Sending after closing is not allowed";

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::json;

    use super::*;

    /// A Client whose destination is closed. Requests fail immediately.
    /// Taking a free port and then closing it would hand the same number to another test's listener
    /// running in parallel, and the request would reach it, so a number that is never assigned
    /// automatically is used.
    fn refusing_client() -> Client {
        Client::try_from(kube::Config::new("http://127.0.0.1:9".parse().unwrap())).unwrap()
    }

    fn target(kind: &str, name: &str) -> ForwardTarget {
        ForwardTarget {
            kind: kind.into(),
            name: name.into(),
        }
    }

    #[test]
    fn port_nothing_listens_on_gives_a_short_reason() {
        let raw = "error forwarding port 81 to pod 2d2e: failed to connect to localhost:81 inside namespace \"2d2e\", IPv4: dial tcp4 127.0.0.1:81: connect: connection refused";
        assert_eq!(
            pod_failure(raw.to_owned(), 81),
            "connection refused; nothing in the pod is listening on port 81"
        );
        assert_eq!(pod_failure("lost".to_owned(), 81), "lost");
    }

    /// The values chosen when the target is a Pod.
    fn chosen(uid: Option<&str>) -> Chosen {
        Chosen {
            pod: "web".into(),
            uid: uid.map(str::to_owned),
            port: 80,
            selector: None,
        }
    }

    /// One entry holding a never-ending task in place of the listener task.
    fn idle(forward: PortForward, client: Client, chosen: Chosen) -> Entry {
        let task = tauri::async_runtime::spawn(std::future::pending::<()>());
        Entry::new(forward, task, client, Some(chosen))
    }

    /// The status of one list entry. The values the tests add.
    fn sample(local_port: u16) -> PortForward {
        PortForward {
            id: 1,
            connection_id: "1".into(),
            namespace: "default".into(),
            target: target(POD, "web"),
            pod: Some("web".into()),
            port: 80,
            local_port,
            tcp_connections: 0,
            error: None,
            failures: 0,
            last_failure: None,
        }
    }

    /// Adds to the list one entry holding a never-ending task in place of the listener task.
    fn insert(forwards: &PortForwards, forward: PortForward) {
        let mut inner = forwards.lock();
        let id = forward.id;
        let entry = idle(forward, refusing_client(), chosen(None));
        inner.forwards.insert(id, entry);
        inner.notify();
    }

    /// Whether ::1 can be bound in the test environment. If not, the ::1 checks are skipped.
    fn has_ipv6_loopback() -> bool {
        let available = std::net::TcpListener::bind("[::1]:0").is_ok();
        if !available {
            eprintln!("skipped: ::1 is not available in this environment");
        }
        available
    }

    /// Whether the released number can be listened on again. When a parallel test starts a child
    /// process, that child holds a duplicate of the listener until it execs.
    /// A parallel test may also take the same number, so wait a little until it is free.
    fn assert_released(host: &str, port: u16) {
        let released = (0..500).any(|_| {
            std::net::TcpListener::bind((host, port)).is_ok() || {
                std::thread::sleep(Duration::from_millis(10));
                false
            }
        });
        assert!(released, "local port {port} on {host} is still held");
    }

    async fn start_on(
        forwards: &Arc<PortForwards>,
        pod: &str,
        port: u16,
        local_port: Option<u16>,
    ) -> StartOutcome {
        let request = ForwardRequest {
            namespace: "default".into(),
            target: target(POD, pod),
            port,
            local_port,
        };
        let client = refusing_client();
        start(forwards, 1, client, "1".into(), request, || {
            Some(refusing_client())
        })
        .await
    }

    fn failure(outcome: StartOutcome) -> String {
        match outcome {
            StartOutcome::Failed { error } => error,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn does_not_start_when_the_port_is_0_or_the_local_port_is_in_use() {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            let refused = failure(start_on(&forwards, "web", 0, None).await);
            assert!(refused.contains("between 1 and 65535"), "{refused}");
            let refused = failure(start_on(&forwards, "web", 80, Some(0)).await);
            assert!(refused.contains("between 1 and 65535"), "{refused}");

            let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = taken.local_addr().unwrap().port();
            let refused = start_on(&forwards, "web", 80, Some(port)).await;
            assert_eq!(refused, StartOutcome::PortInUse { local_port: port });

            // If another process uses the same number on ::1, do not start even if 127.0.0.1 is
            // free.
            if has_ipv6_loopback() {
                // Picking with [::1]:0 can hit a number on which a finished connection (TIME_WAIT)
                // remains on 127.0.0.1.
                // Take on ::1 a number that was free on 127.0.0.1.
                let (port, _taken) = loop {
                    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                    let port = free.local_addr().unwrap().port();
                    if let Ok(taken) = std::net::TcpListener::bind(("::1", port)) {
                        break (port, taken);
                    }
                };
                let refused = start_on(&forwards, "web", 80, Some(port)).await;
                assert_eq!(refused, StartOutcome::PortInUse { local_port: port });
                // When refusing, the 127.0.0.1 number is released too.
                assert_released("127.0.0.1", port);
            }

            // The name goes into the URL, so separator characters are not let through.
            let refused = failure(start_on(&forwards, "../web", 80, None).await);
            assert!(refused.contains("invalid name"), "{refused}");
            assert!(forwards.list().is_empty());
        });
    }

    #[test]
    fn closed_connection_adds_nothing_to_the_list_and_releases_the_local_port() {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            let client = refusing_client;

            let listeners = listen(0).await.unwrap();
            let local_port = listeners.v4.local_addr().unwrap().port();
            let closed = register(
                &forwards,
                sample(local_port),
                listeners,
                chosen(None),
                || None,
            );
            let refused = closed.unwrap_err();
            assert_eq!(refused, "connection was closed; reopen the tab");
            assert!(forwards.list().is_empty());
            // A released port can be used again on both 127.0.0.1 and ::1.
            assert_released("127.0.0.1", local_port);
            if has_ipv6_loopback() {
                assert_released("::1", local_port);
            }

            let listeners = listen(0).await.unwrap();
            let local_port = listeners.v4.local_addr().unwrap().port();
            register(
                &forwards,
                sample(local_port),
                listeners,
                chosen(None),
                || Some(client()),
            )
            .unwrap();
            assert_eq!(forwards.list().len(), 1);
            forwards.stop(1);
        });
    }

    #[test]
    fn watching_delivers_the_current_list_immediately_and_again_on_each_change() {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            let received = Arc::new(Mutex::new(Vec::<usize>::new()));
            let collected = received.clone();
            forwards.watch(
                7,
                Box::new(move |list| {
                    collected.lock().unwrap().push(list.len());
                    true
                }),
            );
            // Checks only the part that adds to the list (relaying to Pods is checked by the
            // development cluster tests).
            insert(&forwards, sample(8080));
            forwards.update(1, |forward| forward.tcp_connections += 1);
            forwards.stop_for_connection("other");
            forwards.stop_for_connection("1");
            assert_eq!(*received.lock().unwrap(), vec![0, 1, 1, 0]);

            // A subscription that can no longer be sent to is ended.
            let calls = Arc::new(AtomicUsize::new(0));
            let counted = calls.clone();
            forwards.watch(
                8,
                Box::new(move |_| {
                    counted.fetch_add(1, Ordering::SeqCst);
                    false
                }),
            );
            forwards.unwatch(7);
            assert!(forwards.lock().watchers.is_empty());
            assert_eq!(calls.load(Ordering::SeqCst), 1);

            // unwatch_all ends every subscription.
            forwards.watch(9, Box::new(|_| true));
            forwards.watch(10, Box::new(|_| true));
            forwards.unwatch_all();
            assert!(forwards.lock().watchers.is_empty());
        });
    }

    /// A Client identifiable by its default namespace. Sends no requests.
    fn client_in(namespace: &str) -> Client {
        let mut config = kube::Config::new("http://127.0.0.1:1".parse().unwrap());
        config.default_namespace = namespace.to_owned();
        Client::try_from(config).unwrap()
    }

    /// The default namespace of the Client that entry currently holds, and the UID.
    fn target_of(forwards: &PortForwards, id: u64) -> (String, Option<String>) {
        let uid = forwards.current(id).unwrap().chosen.unwrap().uid;
        (forwards.client_namespace(id).unwrap(), uid)
    }

    #[test]
    fn adding_to_the_list_keeps_the_current_client_from_open_not_the_initial_one() {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            let listeners = listen(0).await.unwrap();
            let local_port = listeners.v4.local_addr().unwrap().port();
            register(
                &forwards,
                sample(local_port),
                listeners,
                chosen(Some("uid-1")),
                || Some(client_in("new")),
            )
            .unwrap();
            assert_eq!(
                target_of(&forwards, 1),
                ("new".into(), Some("uid-1".into()))
            );
            forwards.stop(1);
        });
    }

    #[test]
    fn client_swap_changes_only_that_connections_forwards_keeping_status_and_uid_silently() {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            let add = |id: u64, connection_id: &str| {
                let mut inner = forwards.lock();
                let forward = PortForward {
                    id,
                    connection_id: connection_id.into(),
                    failures: 2,
                    tcp_connections: 1,
                    last_failure: Some("refused".into()),
                    ..sample(8080 + id as u16)
                };
                inner.forwards.insert(
                    id,
                    idle(
                        forward,
                        client_in("old"),
                        chosen(Some(&format!("uid-{id}"))),
                    ),
                );
            };
            add(1, "1");
            add(2, "2");
            let before = forwards.list();
            let sent = Arc::new(AtomicUsize::new(0));
            let counted = sent.clone();
            forwards.watch(
                7,
                Box::new(move |_| {
                    counted.fetch_add(1, Ordering::SeqCst);
                    true
                }),
            );

            forwards.refresh_client("1", || Some(client_in("new")));

            assert_eq!(
                target_of(&forwards, 1),
                ("new".into(), Some("uid-1".into()))
            );
            assert_eq!(
                target_of(&forwards, 2),
                ("old".into(), Some("uid-2".into()))
            );
            assert_eq!(forwards.list(), before);
            // Only the single time when the subscription started.
            assert_eq!(sent.load(Ordering::SeqCst), 1);

            // Nothing is done if the connection has been removed.
            forwards.refresh_client("2", || None);
            assert_eq!(
                target_of(&forwards, 2),
                ("old".into(), Some("uid-2".into()))
            );
            forwards.stop(1);
            forwards.stop(2);
        });
    }

    #[test]
    fn does_not_start_port_forwarding_for_a_pod_that_is_not_running() {
        let pod = |phase: Option<&str>| -> Pod {
            serde_json::from_value(json!({
                "metadata": { "name": "web" },
                "status": phase.map(|phase| json!({ "phase": phase })),
            }))
            .unwrap()
        };
        assert_eq!(running(&pod(Some("Running")), "web"), Ok(()));
        assert_eq!(
            running(&pod(Some("Pending")), "web"),
            Err("pod web is not running (phase: Pending)".to_owned())
        );
        assert_eq!(
            running(&pod(None), "web"),
            Err("pod web is not running (phase: Unknown)".to_owned())
        );
    }

    #[test]
    fn later_success_clears_the_failure_but_keeps_count_and_last_and_accept_failure_notifies_once()
    {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            insert(
                &forwards,
                PortForward {
                    tcp_connections: 2,
                    ..sample(8080)
                },
            );
            let received = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
            let collected = received.clone();
            forwards.watch(
                7,
                Box::new(move |list| {
                    collected.lock().unwrap().push(list[0].error.clone());
                    true
                }),
            );

            // Even while accept failures continue, nothing is sent if the list does not change.
            let error = std::io::Error::other("too many open files");
            forwards.update(1, |forward| accept_failed(forward, &error));
            forwards.update(1, |forward| accept_failed(forward, &error));
            let failed = Some("failed to accept a connection: too many open files".to_owned());
            assert_eq!(*received.lock().unwrap(), vec![None, failed.clone()]);

            // Accept failures are not counted as connection failures.
            assert_eq!(forwards.list()[0].failures, 0);

            // When another connection ends successfully after a failed one, the current failure
            // (error) is cleared.
            forwards.update(1, |forward| {
                connection_closed(forward, Some("refused".into()))
            });
            forwards.update(1, |forward| connection_closed(forward, None));
            assert_eq!(
                *received.lock().unwrap(),
                vec![None, failed, Some("refused".into()), None]
            );
            let [forward] = forwards.list().try_into().unwrap();
            assert_eq!(forward.tcp_connections, 0);
            // The failure count and the last failure message remain even when a later connection
            // ends successfully.
            assert_eq!(forward.failures, 1);
            assert_eq!(forward.last_failure.as_deref(), Some("refused"));
        });
    }

    #[test]
    fn wire_format_with_the_ui() {
        let forward = PortForward {
            id: 3,
            connection_id: "1".into(),
            namespace: "default".into(),
            target: target(SERVICE, "api"),
            pod: Some("web".into()),
            port: 80,
            local_port: 8080,
            tcp_connections: 2,
            error: None,
            failures: 1,
            last_failure: Some("refused".into()),
        };
        let value = json!({
            "id": 3, "connectionId": "1", "namespace": "default",
            "target": { "kind": "/Service", "name": "api" }, "pod": "web",
            "port": 80, "localPort": 8080, "tcpConnections": 2, "error": null,
            "failures": 1, "lastFailure": "refused"
        });
        assert_eq!(serde_json::to_value(&forward).unwrap(), value);
        for (outcome, expected) in [
            (
                StartOutcome::Started { forward },
                json!({ "kind": "started", "forward": value }),
            ),
            (
                StartOutcome::PortInUse { local_port: 8080 },
                json!({ "kind": "portInUse", "localPort": 8080 }),
            ),
            (
                "refused".to_owned().into(),
                json!({ "kind": "failed", "error": "refused" }),
            ),
        ] {
            assert_eq!(serde_json::to_value(outcome).unwrap(), expected);
        }
        // With a wrong field name, the local port setting would silently be lost.
        let request: ForwardRequest = serde_json::from_value(json!({
            "namespace": "shop", "target": { "kind": "/Service", "name": "api" },
            "port": 80, "localPort": 8080
        }))
        .unwrap();
        assert_eq!(
            request,
            ForwardRequest {
                namespace: "shop".into(),
                target: target(SERVICE, "api"),
                port: 80,
                local_port: Some(8080),
            }
        );
    }

    /// A fake API server that returns predetermined responses and records requests. portforward is
    /// rejected with 500.
    #[derive(Clone, Default)]
    struct Fake(Arc<Mutex<FakeState>>);

    #[derive(Default)]
    struct FakeState {
        requests: Vec<String>,
        /// The bodies of Services and workloads. The key is the name.
        objects: HashMap<String, serde_json::Value>,
        pods: Vec<serde_json::Value>,
        /// The number of items per page of the list. 0 means no paging.
        page: usize,
        /// The code used when rejecting the list.
        list_code: Option<u16>,
    }

    impl Fake {
        fn client(&self) -> Client {
            Client::new(self.clone(), "default")
        }

        fn edit<T>(&self, change: impl FnOnce(&mut FakeState) -> T) -> T {
            change(&mut self.0.lock().unwrap())
        }

        fn count(&self, end: &str) -> usize {
            self.edit(|state| {
                let sent = state.requests.iter();
                sent.filter(|request| request.ends_with(end)).count()
            })
        }
    }

    fn status(code: u16, message: &str) -> (u16, serde_json::Value) {
        let body =
            json!({ "kind": "Status", "status": "Failure", "message": message, "code": code });
        (code, body)
    }

    impl FakeState {
        fn answer(&self, path: &str, query: &str) -> (u16, serde_json::Value) {
            if path.ends_with("/portforward") {
                return status(500, "cannot dial");
            }
            if path.ends_with("/pods") {
                if let Some(code) = self.list_code {
                    return status(code, "list refused");
                }
                let from = query
                    .split('&')
                    .find_map(|pair| pair.strip_prefix("continue="))
                    .map_or(0, |token| token.parse().unwrap());
                let size = if self.page == 0 {
                    usize::MAX
                } else {
                    self.page
                };
                let to = size.saturating_add(from).min(self.pods.len());
                let token = (to < self.pods.len()).then(|| to.to_string());
                return (
                    200,
                    json!({
                        "apiVersion": "v1", "kind": "PodList",
                        "metadata": { "continue": token }, "items": self.pods[from..to],
                    }),
                );
            }
            let name = path.rsplit('/').next().unwrap();
            let found = if path.contains("/pods/") {
                self.pods.iter().find(|pod| pod["metadata"]["name"] == name)
            } else {
                self.objects.get(name)
            };
            found.map_or_else(|| status(404, "not found"), |found| (200, found.clone()))
        }
    }

    impl tower_service::Service<http::Request<kube::client::Body>> for Fake {
        type Response = http::Response<kube::client::Body>;
        type Error = std::convert::Infallible;
        type Future = futures::future::BoxFuture<'static, Result<Self::Response, Self::Error>>;

        fn poll_ready(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), Self::Error>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn call(&mut self, request: http::Request<kube::client::Body>) -> Self::Future {
            let uri = request.uri();
            let (code, body) = self.edit(|state| {
                state
                    .requests
                    .push(format!("{} {}", request.method(), uri.path()));
                state.answer(uri.path(), uri.query().unwrap_or_default())
            });
            Box::pin(async move {
                // Wait a little before returning so that requests sent at the same time overlap.
                tokio::time::sleep(Duration::from_millis(20)).await;
                Ok(http::Response::builder()
                    .status(code)
                    .body(kube::client::Body::from(body.to_string().into_bytes()))
                    .unwrap())
            })
        }
    }

    /// A ready Pod. at is the minute it was created, and larger is newer.
    fn ready_pod(name: &str, at: u32) -> serde_json::Value {
        json!({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": {
                "name": name, "uid": format!("uid-{name}"), "labels": { "app": "api" },
                "creationTimestamp": format!("2026-01-01T00:{at:02}:00Z"),
            },
            "spec": { "containers": [{ "name": "app", "ports": [
                { "name": "http", "containerPort": 9000 + at, "protocol": "UDP" },
                { "name": "http", "containerPort": 8000 + at },
            ] }] },
            "status": {
                "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }],
            },
        })
    }

    fn service(spec: serde_json::Value) -> serde_json::Value {
        json!({ "apiVersion": "v1", "kind": "Service", "metadata": { "name": "api" }, "spec": spec })
    }

    fn api_service(target_port: serde_json::Value) -> serde_json::Value {
        service(json!({
            "selector": { "app": "api" },
            "ports": [
                { "port": 80, "targetPort": 53, "protocol": "UDP" },
                { "port": 80, "targetPort": target_port, "protocol": "TCP" },
            ],
        }))
    }

    fn fake(service: serde_json::Value, pods: Vec<serde_json::Value>) -> Fake {
        let fake = Fake::default();
        fake.edit(|state| {
            state.objects.insert("api".into(), service);
            state.pods = pods;
        });
        fake
    }

    fn picked(fake: &Fake, target: ForwardTarget) -> Result<(String, u16), Refusal> {
        let request = ForwardRequest {
            namespace: "default".into(),
            target,
            port: 80,
            local_port: None,
        };
        tauri::async_runtime::block_on(async { pick(&fake.client(), &request).await })
            .map(|chosen| (chosen.pod, chosen.port))
    }

    fn unusable(reason: &str) -> Result<(String, u16), Refusal> {
        Err(Refusal::Unusable(reason.into()))
    }

    #[test]
    fn chooses_the_newest_ready_pod_and_resolves_a_named_port_from_it() {
        let mut ending = ready_pod("ending", 9);
        ending["metadata"]["deletionTimestamp"] = json!("2026-01-01T01:00:00Z");
        let mut starting = ready_pod("starting", 8);
        starting["status"]["conditions"][0]["status"] = json!("False");
        let mut failed = ready_pod("failed", 7);
        failed["status"]["phase"] = json!("Failed");
        let pods = vec![
            ready_pod("old", 1),
            ending,
            starting,
            failed,
            ready_pod("new", 2),
        ];
        let api = || target(SERVICE, "api");

        let named = fake(api_service(json!("http")), pods.clone());
        // Also read what does not fit on one page.
        named.edit(|state| state.page = 2);
        assert_eq!(picked(&named, api()), Ok(("new".into(), 8002)));
        assert_eq!(named.count("/pods"), 3);
        let numbered = fake(api_service(json!(8080)), pods.clone());
        assert_eq!(picked(&numbered, api()), Ok(("new".into(), 8080)));
        // A Service without a ClusterIP does not translate to targetPort even inside the cluster.
        let mut headless = api_service(json!("http"));
        headless["spec"]["clusterIP"] = json!("None");
        assert_eq!(
            picked(&fake(headless, pods.clone()), api()),
            Ok(("new".into(), 80))
        );
        // Sidecar port names can be resolved too, but those of init containers that finish first
        // cannot.
        for (policy, expected) in [
            (json!("Always"), Ok(("new".into(), 15000))),
            (
                json!(null),
                unusable("no ready pod of service api has a TCP container port named admin"),
            ),
        ] {
            let mut pod = ready_pod("new", 2);
            pod["spec"]["initContainers"] = json!([{
                "name": "proxy", "restartPolicy": policy,
                "ports": [{ "name": "admin", "containerPort": 15000 }],
            }]);
            assert_eq!(
                picked(&fake(api_service(json!("admin")), vec![pod]), api()),
                expected
            );
        }

        // For workloads, the chosen number is used as the Pod number as is.
        for kind in ["Deployment", "StatefulSet", "DaemonSet"] {
            let workload = json!({
                "apiVersion": "apps/v1", "kind": kind, "metadata": { "name": "api" },
                "spec": {
                    "serviceName": "api",
                    "selector": { "matchLabels": { "app": "api" } },
                    "template": { "metadata": {}, "spec": { "containers": [] } },
                },
            });
            let target = target(&format!("apps/{kind}"), "api");
            assert_eq!(
                picked(&fake(workload, pods.clone()), target),
                Ok(("new".into(), 80)),
                "{kind}"
            );
        }
    }

    #[test]
    fn gives_separate_reasons_when_nothing_can_be_chosen_distinct_from_failing_to_ask() {
        let api = || target(SERVICE, "api");
        let mut waiting = ready_pod("web", 1);
        waiting["status"]["conditions"] = json!([]);
        for (object, pods, reason) in [
            (
                service(json!({ "type": "ExternalName", "externalName": "db.example.com" })),
                vec![],
                "service api is an ExternalName service, so it has no pods to forward to",
            ),
            (
                service(json!({ "ports": [{ "port": 80 }] })),
                vec![],
                "service api has no selector, so its pods are not known",
            ),
            (
                service(json!({
                    "selector": { "app": "api" },
                    "ports": [{ "port": 80, "protocol": "UDP" }, { "port": 443 }],
                })),
                vec![],
                "service api has no TCP port 80",
            ),
            (api_service(json!(80)), vec![], "no pods match service api"),
            (
                api_service(json!(80)),
                vec![waiting],
                "no ready pod for service api (0 of 1 ready)",
            ),
        ] {
            assert_eq!(picked(&fake(object, pods), api()), unusable(reason));
        }
        assert_eq!(
            picked(&Fake::default(), api()),
            unusable("service api does not exist")
        );
        let other = picked(&Fake::default(), target("batch/Job", "api")).unwrap_err();
        assert!(matches!(other, Refusal::Unusable(reason) if reason.contains("batch/Job")));

        let refused = fake(api_service(json!(80)), vec![]);
        refused.edit(|state| state.list_code = Some(403));
        assert_eq!(
            picked(&refused, api()),
            Err(Refusal::Failed("list refused".into()))
        );
    }

    /// One entry targeting a Service, started by choosing old.
    fn forwarding(fake: &Fake) -> PortForwards {
        let forwards = PortForwards::default();
        let forward = PortForward {
            target: target(SERVICE, "api"),
            pod: Some("old".into()),
            ..sample(0)
        };
        let old = Chosen {
            pod: "old".into(),
            uid: Some("uid-old".into()),
            port: 80,
            selector: Some([("app".to_owned(), "api".to_owned())].into_iter().collect()),
        };
        let entry = idle(forward, fake.client(), old);
        forwards.lock().forwards.insert(1, entry);
        forwards
    }

    /// Accepts one local connection, relays it, and returns the rejection reason (the fake API
    /// server always rejects portforward).
    async fn relayed(forwards: &PortForwards) -> String {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (_client, accepted) = tokio::join!(TcpStream::connect(address), listener.accept());
        relay(forwards, 1, accepted.unwrap().0).await.unwrap_err()
    }

    fn pod_of(forwards: &PortForwards) -> Option<String> {
        forwards.list()[0].pod.clone()
    }

    #[test]
    fn repicks_when_the_pod_is_unusable_but_not_while_usable_or_on_api_failure() {
        tauri::async_runtime::block_on(async {
            // While it is usable, no other Pod is chosen even if connecting fails.
            let kept = fake(
                api_service(json!(80)),
                vec![ready_pod("old", 1), ready_pod("new", 2)],
            );
            let forwards = forwarding(&kept);
            assert_eq!(relayed(&forwards).await, "cannot dial");
            assert_eq!(kept.count("/pods"), 0);
            assert_eq!(pod_of(&forwards).as_deref(), Some("old"));

            // Deleted, recreated, not ready, terminating, label removed.
            type Change = fn(&mut serde_json::Value);
            let changes: [Change; 5] = [
                |pod| pod["metadata"]["name"] = json!("renamed"),
                |pod| pod["metadata"]["uid"] = json!("other"),
                |pod| pod["status"]["conditions"][0]["status"] = json!("False"),
                |pod| pod["metadata"]["deletionTimestamp"] = json!("2026-01-01T01:00:00Z"),
                |pod| pod["metadata"]["labels"]["app"] = json!("canary"),
            ];
            for (at, change) in changes.into_iter().enumerate() {
                let mut old = ready_pod("old", 1);
                change(&mut old);
                let moved = fake(api_service(json!(80)), vec![old, ready_pod("new", 2)]);
                let forwards = forwarding(&moved);
                relayed(&forwards).await;
                assert_eq!(pod_of(&forwards).as_deref(), Some("new"), "{at}");
                assert_eq!(moved.count("/pods/new/portforward"), 1, "{at}");
                // After a re-pick, keep using that Pod.
                relayed(&forwards).await;
                assert_eq!(moved.count("/pods"), 1, "{at}");
            }

            // If the list cannot be read, the current Pod name is not changed.
            let refused = fake(api_service(json!(80)), vec![]);
            refused.edit(|state| state.list_code = Some(403));
            let forwards = forwarding(&refused);
            assert_eq!(relayed(&forwards).await, "list refused");
            assert_eq!(pod_of(&forwards).as_deref(), Some("old"));
        });
    }

    #[test]
    fn concurrent_connections_repick_once_and_share_a_no_matching_pod_result() {
        tauri::async_runtime::block_on(async {
            let several = async |forwards: &PortForwards| {
                futures::future::join_all((0..6).map(|_| relayed(forwards))).await
            };
            let replaced = fake(api_service(json!(80)), vec![ready_pod("new", 2)]);
            let forwards = forwarding(&replaced);
            assert_eq!(several(&forwards).await, vec!["cannot dial"; 6]);
            assert_eq!(replaced.count("/pods"), 1);

            let empty = fake(api_service(json!(80)), vec![]);
            let forwards = forwarding(&empty);
            let reasons = several(&forwards).await;
            assert_eq!(reasons, vec!["no pods match service api"; 6]);
            assert_eq!(empty.count("/pods"), 1);
            assert_eq!(pod_of(&forwards), None);
            // While no Pod matches, re-pick without trying the previous Pod.
            let opened = empty.count("/portforward");
            relayed(&forwards).await;
            assert_eq!(empty.count("/portforward"), opened);
            assert_eq!(empty.count("/pods"), 2);
            // Once a Pod is back, connections work from the next one.
            empty.edit(|state| state.pods = vec![ready_pod("back", 3)]);
            relayed(&forwards).await;
            assert_eq!(pod_of(&forwards).as_deref(), Some("back"));
        });
    }

    #[test]
    fn pod_target_opens_portforward_then_reads_the_pod_and_never_repicks_when_swapped() {
        tauri::async_runtime::block_on(async {
            let mut web = ready_pod("web", 1);
            // Not being ready is not a reason to reject.
            web["status"]["conditions"] = json!([]);
            let api = fake(json!(null), vec![web]);
            for (uid, expected) in [("uid-web", "cannot dial"), ("a", "was recreated")] {
                let forwards = PortForwards::default();
                let entry = idle(sample(0), api.client(), chosen(Some(uid)));
                forwards.lock().forwards.insert(1, entry);
                api.edit(|state| state.requests.clear());
                let error = relayed(&forwards).await;
                // Even when portforward cannot be opened, report the reason that the Pod was
                // swapped.
                assert!(error.contains(expected), "{error}");
                api.edit(|state| {
                    let [opened, read] = &state.requests[..] else {
                        panic!("{:?}", state.requests);
                    };
                    assert!(opened.ends_with("/pods/web/portforward"));
                    assert_eq!(read, "GET /api/v1/namespaces/default/pods/web");
                });
                assert_eq!(pod_of(&forwards).as_deref(), Some("web"));
            }
        });
    }

    #[test]
    fn accepted_connection_is_not_connected_if_the_pod_changed_or_is_not_running() {
        let pod = |uid: Option<&str>, phase: &str| -> Pod {
            serde_json::from_value(json!({
                "metadata": { "name": "web", "uid": uid },
                "status": { "phase": phase },
            }))
            .unwrap()
        };
        assert_eq!(
            same_pod(&pod(Some("a"), "Running"), "web", Some("a")),
            Ok(())
        );
        assert_eq!(
            same_pod(&pod(Some("b"), "Running"), "web", Some("a")),
            Err(
                "pod web was recreated (its UID changed); start a new forward to reach it"
                    .to_owned()
            )
        );
        // If there is no UID from the start, do not compare.
        assert_eq!(same_pod(&pod(Some("b"), "Running"), "web", None), Ok(()));
        assert_eq!(
            same_pod(&pod(Some("a"), "Failed"), "web", Some("a")),
            Err("pod web is not running (phase: Failed)".to_owned())
        );
    }

    #[test]
    fn accepts_on_both_listeners_and_closes_and_counts_a_failure_when_the_pod_cannot_be_read() {
        tauri::async_runtime::block_on(async {
            let forwards = Arc::new(PortForwards::default());
            let listeners = listen(0).await.unwrap();
            let local_port = listeners.v4.local_addr().unwrap().port();
            let ipv6 = listeners.v6.is_some();
            if !ipv6 {
                eprintln!("skipped: ::1 is not available in this environment");
            }
            // The Client's destination is closed, so each accept fails because the Pod cannot be
            // read.
            register(
                &forwards,
                sample(local_port),
                listeners,
                chosen(Some("uid-1")),
                || Some(refusing_client()),
            )
            .unwrap();

            let mut addresses = vec![std::net::SocketAddr::from(([127, 0, 0, 1], local_port))];
            if ipv6 {
                addresses.push(std::net::SocketAddr::from((
                    std::net::Ipv6Addr::LOCALHOST,
                    local_port,
                )));
            }
            for (at, address) in addresses.into_iter().enumerate() {
                let mut socket = TcpStream::connect(address).await.unwrap();
                // Closed without connecting to the Pod.
                let mut buffer = [0; 1];
                let read = tokio::time::timeout(
                    Duration::from_secs(10),
                    tokio::io::AsyncReadExt::read(&mut socket, &mut buffer),
                )
                .await
                .expect("the connection was not closed");
                assert!(matches!(read, Ok(0) | Err(_)), "{address}");
                let mut counted = false;
                for _ in 0..100 {
                    let [forward] = forwards.list().try_into().unwrap();
                    if forward.failures == at as u32 + 1 && forward.tcp_connections == 0 {
                        counted = true;
                        assert!(forward.error.is_some());
                        assert_eq!(forward.last_failure, forward.error);
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                assert!(counted, "{address}: {:?}", forwards.list());
            }
            forwards.stop(1);
        });
    }

    #[test]
    fn after_relay_joins_on_closed_error_stream_fails_on_a_failure_and_times_out_otherwise() {
        tauri::async_runtime::block_on(async {
            let limit = Duration::from_millis(10);
            let closed = std::pin::pin!(futures::future::ready(None).fuse());
            assert_eq!(wait_closed(closed, limit).await, Ok(true));

            let failed = std::pin::pin!(futures::future::ready(Some("refused".to_owned())).fuse());
            assert_eq!(wait_closed(failed, limit).await, Err("refused".to_owned()));

            // The peer does not answer the close.
            let silent = std::pin::pin!(futures::future::pending::<Option<String>>().fuse());
            assert_eq!(wait_closed(silent, limit).await, Ok(false));

            // If it already closed during relaying, proceed to join without waiting.
            let mut done = std::pin::pin!(futures::future::ready(None::<String>).fuse());
            done.as_mut().await;
            assert_eq!(wait_closed(done, limit).await, Ok(true));
        });
    }
}
