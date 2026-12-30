# Resource details

This document describes the pane that shows a single resource, its tabs, and the checks you can run from it.

## Detail pane

Pressing a row in a list opens the detail pane from the right. It has the tabs listed below. The refresh button (Refresh) at the right end re-reads the resource. After you press it, the button is shown as in progress until the sections on display have been read (automatic refreshes do not put it in progress). It can also be pressed while there are unsaved edits, and the edits are kept. When a re-read fails, the reason is shown and the current contents (terminals, logs, an editor being edited) are kept.

When the pane is opened from a list or from search results, the header shows the position, in the form "3 of 12", and previous and next buttons. `Alt+↑` and `Alt+↓` also move between items. The order and count follow the current list, and when the open item disappears from the list, "Not in list, 3 left" is shown. When opened from a search across multiple clusters, the order stays as it was when opened. If the other item's kind also has the current tab, the same tab is opened. When there are unsaved edits or open terminals, you are asked first. The button next to the name copies the name, and ▾ lets you copy namespace/name and a reference. In the Overview you can copy the Pod IP, Node, UID and container images. A reference is text that lists the name, namespace, API server URL, kind and UID, together with a `kubectl get` command.

- Overview: a summary that depends on the kind. From the top, it lists, in order: notices; "What is still here"; the reason it is not ready; "Compare with nodes"; "Rollout"; Argo Rollouts "Steps" or "Rollout" and "Analysis runs"; the main content of the kind (DaemonSet Nodes, Node Allocation, HorizontalPodAutoscaler "Autoscaling" and "Room to grow", ResourceQuota "Used", Node "Stuck on this node", Service Endpoints and Selected workloads, Ingress Routes, Gateway API Parents and Listeners, PersistentVolumeClaim Storage, CronJob Schedule, Certificate Issuance, Flux "Flux", ServiceMonitor and PodMonitor Scrape path, ConfigMap and Secret Data, TLS Certificate, the contents of Argo CD kinds, CustomResourceDefinition Versions, webhook configuration Webhooks, Role Rules and Bound to, RoleBinding Subjects, Node "Kubelet lease" and Taints); "Attempts" and "Queue"; the Pod table; Details; Resources; Startup; Containers; Applied to this workload; References; Used by; Environment; Volumes; Security; Reports; Backups; Conditions; Differs from template; Field managers; Labels; and Annotations. Everything except the notices is divided into sections, which you open and close by pressing their headings. Whether a section is open is remembered per kind of section until the cluster tab is closed, and is not saved in the settings file. A section table other than the Pod table that exceeds 40 rows shows the first 40, and "Show all" shows the rest. The times for Created, Deletion timestamp, and Argo CD's Started at, Finished at and Reconciled at are shown in the machine's time zone, in the form `2026-12-06 19:00:00`, as in the map panel. See the API values in the YAML tab.
  - Details: the name and namespace are in the header, so they are not shown. UID, Created and Finalizers (`metadata.finalizers`) are folded under "Show all". A resource being deleted shows "Deletion timestamp", and Finalizers are not folded. A Namespace's `spec.finalizers` appear as a "Spec finalizers" row only when there is a Deletion timestamp. If something manages the resource, "Managed by" and "Owner" rows are shown (see [What manages a resource (Managed by)](#what-manages-a-resource-managed-by)).
  - "Newest pod" in Details (Deployment, StatefulSet, DaemonSet): shows why the newest Pod was created, with the evidence. When no evidence remains in the cluster, such as a revision difference or an event, it shows "The reason can't be determined". Evictions such as a drain are not guessed, because who did it and why is not recorded.
  - "Cleanup" in Details (finished Jobs): shows when the Job will disappear, by TTL or by the CronJob's history limit.
  - "Cloud identity" in Details (Pod): lists the cloud role written on the ServiceAccount (EKS, AKS, GKE) and the settings injected into the Pod. The settings are injected only when a Pod is created. Permissions on the cloud side are not verified.
  - Containers: a row shows the name, the short form of the image, State, Restarts and the last termination (Last exit), and columns with no value are omitted. The short form is the image with the path of its location removed. An image specified by digest with no tag also shows the first 12 characters of the digest. In State and Last exit, a terminated state includes the exit code. Opening a row shows the full image, the time it started (Started) or finished (Finished), and the time of the last termination. The finish time includes how long it had run (ran for). A container with a previous run also has "Open previous run logs". For a CronJob, the containers of the template (`spec.jobTemplate.spec.template.spec`) are shown (a CronJob has no Logs tab). Opening a row also shows "Digest" if the registry digest is known, and "Image ID" if not.
  - Conditions: when there are abnormal rows, the section starts open, and the heading shows the count in the form "1 of 4 conditions not normal". When nothing is abnormal it starts closed, showing "4 conditions, all normal" if all are normal, and "4 conditions" if there are rows whose meaning cannot be determined. A section that opened because of an abnormality does not close while the resource is shown, even if a re-read returns it to normal. The judgment uses the table in `src/domain/conditions.ts`.
  - Data: lists the keys, values and sizes of ConfigMaps and Secrets. A Secret value is shown only for the key whose "Show" you pressed, and it is masked again when the pane is closed or you move to another resource. A copied value stays in the OS clipboard and also enters apps that keep a clipboard history.
  - Certificate: shows the names and expiry of the certificate in `tls.crt` of a `kubernetes.io/tls` Secret, and whether `tls.key` matches it. It notifies you when fewer than 30 days remain. When this cannot be verified, the reason is shown. For an Ingress, it is shown for each Secret in `spec.tls`, and you are notified when `hosts` are not covered by the certificate. A Secret is read from an Ingress only when you press "Read certificates", and Refresh does not read it. The certificate that Pods actually use is not checked.
  - Labels and Annotations start closed and show only the count.
  - Field managers: lists the managers that wrote fields, from `metadata.managedFields`. If there is a last-applied annotation, the "Changed since last apply" table shows the fields that differ from the applied values, with the applied value, the current value and the manager that wrote it. Only client-side apply writes this annotation, so without it no comparison is possible. Defaults filled in by the API server are not counted as differences, quantities are compared by value, and fields that are not in the applied content are not shown. Secret values are not shown.
  - "Last transition" in the Conditions table shows, on two lines, the time elapsed since `lastTransitionTime` and that time. This time may not advance even when only the reason or message changes.
  - Elapsed times are rounded with the same breakpoints as the AGE of `kubectl` (45s, 5m30s, 90m, 4h15m, 3d8h). They are recalculated in the UI every 10 seconds, and no requests are sent for this. The field is blank when there is no time or the time is 1970 or earlier. When the local clock is 2 seconds or more behind the cluster and the elapsed time would be negative, only the time is shown.
  - For a Node, the Taints table and "Kubelet lease" are also shown. "Kubelet lease" is the time the kubelet last renewed the Lease in `kube-node-lease` (`spec.renewTime`), and it is re-read every 10 seconds while the Overview is shown and this section is open. While Paused, it is read when the pane is opened, on Refresh and on reconnect, and "As of 14:03" is shown next to the time. Reading it requires permission to get leases in that namespace. If the first read fails, the reason is shown and reading stops; Refresh or Reconnect reads again. On a failure after a successful read, the previous time is cleared, the reason is shown and re-reading continues. It does not judge whether the Node is stopped.
  - Service "Endpoints": shows the number of backends per port (Ports) and the list of backends (Backends), from EndpointSlices. The number takes the form "2 of 3"; terminating endpoints are not included in the denominator and are counted as "1 terminating". Pods that match the selector but are not backends are also kept, with the verified facts written in Reason. Ready means the Pod is included as a backend; it does not verify that traffic arrives. When EndpointSlices cannot be read, it shows "Unknown". For ExternalName, only the external name is shown.
  - CronJob "Schedule": shows the expression, time zone, next time, previous scheduled time, last success and running Jobs. Times are listed in both the CronJob's time zone and the machine's time zone. Without `spec.timeZone`, it says that the times assume UTC (because the controller's time zone cannot be read from the API). When the schedule is late, it shows the scheduled time that did not start and the reason that can be stated from the CronJob's values (a previous Job is running and `concurrencyPolicy` is Forbid, or the starting deadline has passed). The time `schedule` or `timeZone` was changed cannot be read reliably, so it says that after a change it can appear late until the next scheduled time. Times are calculated with this machine's clock and time zone data.
  - HorizontalPodAutoscaler "Autoscaling": the target, replica range, current and desired replicas, a heading for the current state with the API server's message, and the current value and target of each metric. Metrics that cannot be read are written as Unknown. When conditions overlap, only one is chosen, in this order: the target cannot be changed, stopped at 0 replicas, metrics cannot be read, upper limit, lower limit, held, rate limit.
  - HorizontalPodAutoscaler "Room to grow": the number of Pods needed to reach maxReplicas, and the number that can be created with what remains of the ResourceQuota. The Pod size uses the per-field maximum across the target's running Pods. It is read when the section is opened and on Refresh. When there is no quota, it cannot be read, or there are no target Pods, the reason is shown instead of saying there is enough. Free capacity on Nodes is not checked.
  - ResourceQuota "Used": lists usage, limit and remainder for each item, fullest first. For a quota that narrows its targets with a scope, that condition is also written.
  - For an Argo CD Application, the contents of the kind are followed by "Last sync result", the managed resources and "Sync history" (closed). "Last sync result" is the state, time, revision, retry count and initiator of the last sync, and a table of the resources the sync handled. A resource that failed after being applied is shown as "Failed (Synced)", and a waiting one as "Running (Synced)". Failed and running rows come first, and you can open the resource from its row. For a hook Job, "Open logs" opens its logs. For an Application whose destination is another cluster, rows cannot be opened. "Sync history" lists the deployment time, revision, duration and initiator, newest first. Argo CD keeps only successful full syncs in its history, and those beyond the count limit (`spec.revisionHistoryLimit`, default 10) do not remain.
  - Service "Selected workloads": the workloads the selector selects and the number of Pods. When only some workloads declare a numbered targetPort, a warning is shown with the labels that can be used to tell them apart. Declaring a port is not mandatory, so this does not necessarily mean the connection fails.
  - Ingress "Routes": the backend of each route and the number of endpoints that can respond. When the Service is missing, the port is missing, or there are 0 endpoints, this is shown on the route's row. Backends are read only when the pane is opened and when a backend Service changes, and Refresh re-reads them. When the EndpointSlice list is cut off at the limit, the endpoint count is "Cannot be determined".
  - "Applied to this workload" for workloads: the Services, HorizontalPodAutoscalers, PodDisruptionBudgets and NetworkPolicies in effect. HorizontalPodAutoscalers are matched by `scaleTargetRef` and the others by the labels of the Pod template, so the result can differ if the labels of the actual Pods differ. Kinds that cannot be read show "Can't read" and the reason. It starts open for Deployments, StatefulSets and DaemonSets.
  - "Parents" of a Gateway API Route lists the listener, Accepted, ResolvedRefs and reason for each parent Gateway or ListenerSet. "Listeners" of a Gateway or ListenerSet lists the port, hostname, number of attached routes and status. Rows where the controller has not yet evaluated the current contents are noted "Not evaluated yet for the latest change". When the reason is RefNotPermitted, the references to other namespaces that need a ReferenceGrant are listed.
  - "References" and "Environment" of Pods and kinds with templates, and "Used by" of ConfigMaps and the like, are described in [References and users](#references-and-users). The Details of ConfigMaps and Secrets also show when a value was last written and by whom (Last write).
- Events: events about the resource. As in kubectl describe, they are listed with the one that last occurred longest ago first. The Namespace column, which would have the same value on every row, is omitted, and the Object column is shown only for workloads. When cut off at the same 5,000 limit as the lists, it says so. Events are filtered by the target's UID. Only for a Node are they filtered by kind, name and an empty namespace, because the events the kubelet emits for a Node do not carry the Node's real UID. As a result, events of an earlier Node with the same name can be mixed in, and the tab says so. For workloads, see also [A workload's Events tab](#a-workloads-events-tab).
  - Pressing "Record changes" lists the fields of the resource that change from then on, with who wrote them. Changes to `status` alone are not shown. Up to 200 records are kept, in memory only. Changes between two reads can be missed. Secrets are not recorded.
- Logs: only for Pods and for workloads that have Pods. Described in [Logs](logs-and-terminals.md#logs).
- App metrics: only for the same kinds as Logs. Described in [Application metrics](#application-metrics).
- Terminal: Pods and Nodes. Ports: Pods, Services, Deployments, StatefulSets and DaemonSets. Files: Pods only. Described in [Terminals](logs-and-terminals.md#terminals-shell-attach-debug) and [Pod operations](pod-operations.md#pod-operations-delete-kill-evict-resize-port-forwarding-file-transfer).
- Permissions: ServiceAccounts only. Described in [Tracing permissions](#tracing-permissions).
- Access: Secrets only. Described in [Tracing permissions](#tracing-permissions).
- Revisions: Deployments, StatefulSets and DaemonSets only. Described in [Revision diffs and rollback](#revision-diffs-and-rollback).
- Runs: CronJobs only. Lists the Jobs remaining in the cluster, newest first, with their results and failure reasons. Below the table is the limit on how many are kept. It is read every 60 seconds, only while the tab is shown.
- Pods: Nodes only. Lists the Pods placed on the Node. "Likely eviction order" in "Order" is an estimate of the order in which the kubelet would evict Pods when memory runs short. It is decided by whether usage exceeds requests, by priority, and by the amount of the excess. The values come from metrics-server, and the order can differ from what actually happens. Pods with no usage data (all of them when there is no metrics-server) show requests and limits instead of bars. Limits are totaled only when every container specifies them, and are otherwise "No limit".
- Recent writes: Namespaces only. Lists the resources written within a period (24 hours by default), across kinds, newest first. It is built from `managedFields`, so deletions and intermediate changes do not appear. Leases, EndpointSlices, Endpoints and Events are not shown either. Secrets are read only when you press "Include Secrets". It is read when the tab is shown and on Refresh.
- Related: shown for everything except Nodes and Namespaces. Described in [Parents and children (Related tab)](#parents-and-children-related-tab).
- YAML: view and edit the manifest.

When the tabs do not fit in the width, the tab row scrolls horizontally. The header holds at most two action buttons, and the other actions are in the "Actions" menu. Actions that cannot be pressed right now are not removed; they are shown with the reason.

### Application metrics

The "App metrics" tab in the detail pane of Pods, and of kinds that have Pods under them, reads the metrics that an application exposes in Prometheus format. Prometheus is not needed.

- They are read only when you press "Read" (after reading, the button is "Read again"). One HTTP GET is sent to the Pod's port over the same channel as port forwarding (`pods/portforward`). No port is opened on this computer. Nothing is changed, so it can be used in Read-only mode.
- The initial port and path are taken from the `prometheus.io/port` and `prometheus.io/path` annotations. Without the annotations, type a port or choose from the declared ports.
- Metrics can be filtered by name and label. For counters (including the count and sum of histograms and summaries), reading again shows the per-second rate of increase over the interval. If a value has decreased, "Counter reset" is shown.
- For a workload, up to 10 running Pods are read in name order and laid out in one column per Pod. Values whose rate of increase is known are shown as "12.3/s", and the others as the value read.
- One response is read up to 4 MiB and 10,000 entries. When it is truncated, this is stated.
- HTTPS ports and applications that require authentication cannot be read. The reason is shown. There are no graphs and nothing is saved.

### Moving to related resources

Pressing one of the following values in the Overview replaces the contents of the same pane with the details of that resource.

- The owner in "Managed by" and "Owner" (see [What manages a resource (Managed by)](#what-manages-a-resource-managed-by)).
- A Pod's Node and Service account.
- A PersistentVolume's Storage class.
- A PersistentVolumeClaim's PersistentVolume, Storage class and the Pods using it, and the Claim and PersistentVolume in a Pod's Volumes.
- The Pods in a Service's Backends and its Selected workloads, the Backend in an Ingress's Routes, and the names in a workload's Applied to this workload.

The other resource's kind is looked up by API group and kind among the kinds in the cluster. A kind that is not found stays as text that cannot be pressed. When the other resource is gone, or you have no permission to read it, the pane you moved to shows the API server's reason. When the owner's UID differs from the UID written in the reference, a notice at the top of the Overview says that it may not be the actual owner (this is not compared when you return to it). The name in a link can be selected by dragging and copied (selecting alone does not navigate).

The Overview of kinds that have a Pod template and a label selector (Deployment, StatefulSet, DaemonSet, ReplicaSet and so on) shows a table of their Pods. Jobs, JobSets and PyTorchJobs show "Attempts" instead. A Node's Overview shows "Allocation" (the total of requests, the DaemonSet share, usage, allocatable and free), and its Pods are listed in the Pods tab.

- Row colors are the same as in the Pod list. Pressing a heading sorts, and pressing a row, or Enter or Space, switches to that Pod's details.
- When the Pods can be selected by owner UID, the heading takes the form "Pods of this Deployment". Pods that match the selector but are owned by another controller are excluded, and their number is noted. When ownership cannot be verified (a Deployment whose ReplicaSets cannot be read, a CRD whose ownership rules are unknown, and so on), the heading is "Pods matching the selector", and Pods of other controllers with overlapping labels are mixed in. CronJobs have no table.
- The Pod table shows Name (with the Node and whether the revision is new or old below), Status (with the last termination and time elapsed below), Ready, Usage, Running for and Restarts, and is initially ordered as failed, in progress, normal, finished. Usage is that of the container closest to its limits, or the Pod's total memory if no container has limits. It is read every 15 seconds while the section is open.
- When two or more Pods are failing and they all share a value that no healthy Pod has (Node, revision, image and so on), this is written above the table. If Pods with different digests are running for the same image specification, that is written too.
- Only when there are Pods with different digests for the same image specification, the first 12 characters of the digest appear below the Pod name in the table.
- On a cluster whose Nodes are in two or more zones, the number of ready Pods per zone is shown above the table. If the template has zone `topologySpreadConstraints`, their values are noted, but whether they are satisfied is not judged.
- A Node's Pods tab, "Allocation" and "Compare with nodes" require permission to list Pods in all namespaces.
- When the table has never been read, the reason and "Retry" are shown, and it does not say there are 0. On a failure after a successful read, the previous table is kept, the reason is shown and automatic re-reading continues. When cut off at the 5,000 limit, it says so.
- For a StatefulSet, the Pod table is in ordinal order, with one row per ordinal. The range of ordinals is determined from `spec.ordinals.start` and `spec.replicas`. An ordinal without a Pod is shown as "Missing", and a Pod on its way out because the replicas were reduced as "to be removed". When the Pod list is cut off at the limit, it says "Not read" rather than that the Pod does not exist. Below Name are the Node and the revision number.
- A StatefulSet with `volumeClaimTemplates` has a "Claims" column with the PersistentVolumeClaim's name, status and capacity. It is read every 10 seconds while the section is open. When it cannot be read, the reason is shown instead of the column. PersistentVolumeClaims with ordinals outside the range are separated into "Claims without a replica" below the table. They are not necessarily unused, so it does not say they can be deleted.
- A "Labels" column is added only when some label has values that differ between Pods of the same workload (such as `role=primary`). The ordinal, Pod name, revision hash, zone and region labels are excluded. The meaning of the values is not guessed. When there is also a "Claims" column, Running for moves to the line below Restarts.

When there is a resource you came from, a back button appears to the left of the title. Pressing it returns to the previous resource, re-reads it, and shows the tab and the reading position you left. It drives the same history as ‹ in the connection row, so › takes you forward again (see [Going back, and jumping by typing](navigation.md#going-back-and-jumping-by-typing)). It does not appear when the pane was opened from a list, search results or the map. The destination does not inherit the selected tab or a Secret's Reveal. Running port forwards are not stopped.

When there are unsaved edits, open terminals or file transfers, you are asked before moving and before going back, just as before closing the pane. If you try to move while a Pod is being deleted, you are asked to confirm that the result will no longer appear here (closing with × or Escape does not ask).

### Opening in another cluster's tab

"Open in another tab…" under "⋯" in a list and under "Actions" in the details opens, in another connected tab, a list with the same kind and search conditions. When chosen from the details, it opens the resource with the same namespace and name. If the other cluster does not have it, you are told so. If the other tab has unsaved edits or open terminals, you are asked before its contents are replaced.

### Parents and children (Related tab)

The tab follows the open resource's owners up to 5 levels, and builds a tree of the children whose `ownerReferences` point to this resource. Only relationships written in `ownerReferences` appear, so the absence of children does not mean there are no related resources. Up to 200 children are shown, and status is read only for the first 100. Kinds that could not be read are shown with the reason. It is read once when the tab is opened, and re-read on Refresh or reconnect. While reading, it shows the number of kinds searched and the number of children whose status has been read. If you leave the tab, the remaining requests are not sent.

### What manages a resource (Managed by)

The "Managed by" row in the Details of the Overview shows what manages the resource.

- It follows the controller owners (`ownerReferences` with `controller: true`) up to 5 levels, also reads the annotations and labels of the topmost owner, and shows the result in the form "Deployment web, which is managed by Argo CD application shop". If an owner's UID differs, it stops there. Owners that are not controllers go in a separate "Owner" row.
- An Argo CD Application is taken as confirmed when its destination is this cluster and the resource is in its table of managed resources, and the sync policy is noted. If the resource can be deleted at the next sync, that is noted too. What rests on an annotation alone and cannot be verified is marked "from an annotation, not confirmed". When there are only labels, nothing is shown.
- Flux is verified against the status of the Kustomization and HelmRelease, and if it cannot be verified it is marked "from a label, not confirmed". For Helm, what the annotations reveal is shown as "from annotations".
- When there is neither a clue nor an owner, the row is not shown and no requests are sent. It is read once when the Overview or YAML tab is shown, and re-read on Refresh. When it cannot be read, "Could not check …" and the reason are shown, and a request rejected for lack of permission is not sent again until Refresh or reconnect.
- The YAML tab also shows a "Managed by …" line if something manages the resource.
- When you start changing the YAML, the fact that the manager may revert the change is shown below the editor and in the confirmation screen before saving. Saving is not blocked. The message differs by case: whether Argo CD has self-heal or manual sync, the next reconciliation for a Flux Kustomization, whether a HelmRelease has drift detection, and the next upgrade for Helm. For a resource with owners, the nearest owner is shown. Among the changed fields, those that managedFields records as written by the manager are named. When the manager cannot be read, "Can't tell if this change may be reverted" and the reason are shown. Nothing is shown for resources with a setting that stops Flux from rewriting them (`reconcile: disabled`, `ssa: Ignore`, `ssa: IfNotPresent`).

### Where Flux is stuck

The Overview of a Flux Kustomization or HelmRelease has a "Flux" section. It lists the source, the HelmChart that sits in between for a HelmRelease, the dependencies (`dependsOn`) and the open resource, in that order, each with its state. The upstream of anything that is not in order is followed with indentation.

- There are seven state words: Ready, Failed, Waiting, In progress, Suspended, Not found and Cannot determine.
- "Blocked here" is attached to anything stopped for its own reason. If there are several, all of them get it. Anything merely waiting on upstream is Waiting and gets no mark.
- Suspended is kept separate from failure. "Blocked here" is attached only when it was suspended while not in order.
- Circular dependencies, dependencies that cannot be read and dependencies with `readyExpr` are "Cannot determine", with the reason. At most 40 are followed.
- It is read when the section is opened, when the state of the open resource changes, when the detail pane's Refresh is pressed and on reconnect. When only a dependency has changed, Refresh re-reads it. The time of the read is shown at the right of the section.
- For a HelmRelease, "Open Helm release" opens the Helm release with the matching name. When the location cannot be determined, such as for one installed in another cluster (`spec.kubeConfig`), the reason is shown.

### A workload's Events tab

The Events tab of a Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob shows, in one table, its own events and the events of the objects it currently owns (ReplicaSets, Jobs, Pods).

- Ownership is decided by owner UID. Events with the same name but a different UID are not shown, and their number is reported.
- Each container's last termination (Last exit) and the latest change of each Condition (Condition) are also added as rows in time order.
- Unchecking "Include events from objects it owns now" shows only its own.
- Pressing a name in the Object column moves to that resource's details.
- It is not re-read on a timer. It is read when the tab is opened, on Refresh and on reconnect.

### Refreshing

While the Overview or YAML tab, or a workload's Logs tab, is shown, the resource itself is read again 10 seconds after the previous read finishes. While on the Overview and Logs, the Pods table is re-read too. For a Pod that is not ready and a Pending PersistentVolumeClaim, events are also re-read. While changes are being recorded, the resource itself is also re-read on the Events tab. Nothing is read while the window is hidden.

- The text in the YAML tab is updated along with it if you have not edited it. While you are editing, both the text and the version used for saving stay as they were when you started. If the resource is changed elsewhere in the meantime, "Changed on the cluster" and who wrote it are shown, along with "Reload and keep my edits". If only `status` changed, just that is stated.
- A Secret's body is not re-read automatically, so as not to add audit log entries.
- When a re-read fails, the previous contents are kept, the time they were read and the reason are shown at the top of the Overview, and re-reading continues.
- When the resource disappears while open, "This resource no longer exists" and the time of the last read are shown, and it is checked every 60 seconds. Pressing "Recreate…" opens the last-read body in the add-resource pane. Data in a PersistentVolumeClaim and resources that were inside a Namespace do not come back. For a Secret, it can be pressed only after "Reveal".
- A body that could not be read the first time, the Pods table, and the events of a Pod that is not ready or a Pending PersistentVolumeClaim are not re-read automatically. Refresh, Retry (Pods table only) and Reconnect re-read them.
- When the resource has been replaced by a different one with the same name (a different UID), it is not swapped silently: the previous one is kept and "This is a new resource with the same name" is shown. "Show the new one", or pressing Refresh again, shows the new one. If edits to the previous one remain, "Revert" before editing the new one.
- When re-reading is not happening as scheduled (Paused, a Secret's body, a failed re-read and so on), "As of 14:03", the time of the read, is shown next to the header description.
- While watching a saved YAML take effect, the body is read every 2 seconds (every 5 seconds after 30 seconds), and the re-reading described in this section stops.

### Operations you are not allowed to perform

Operations you are found not to have permission for (including Expand, Take snapshot, Resize and Roll back) have their buttons disabled, with the reason shown. They can be pressed before the answer arrives and when it cannot be determined. An answer is reused for only 60 seconds per tab, and is discarded on Refresh and Reconnect. Since Kubernetes 1.35, Shell, Attach and Port forward may also require create, so when you have only get, the button stays enabled with a note to that effect.

### Why a pod is not ready

Opening a Pod that is not ready shows "Why this Pod is not ready" at the head of the Overview sections. It is shown only while the Ready Condition is not True. It is not shown for Pods that succeeded (phase Succeeded) or Pods being deleted.

- Only facts that Kubernetes reported are shown. No guesses about causes and no fixes are written. Even with exit code 137, it does not say memory ran out unless the reason is OOMKilled. The source of each fact is noted (Pod status, Pod condition, container status, Pod spec, events).
- The first line shows the reason to look at first (such as "CrashLoopBackOff in container app"). It is chosen in this order: the Pod's `status.reason` (Evicted and so on), the reason it cannot be scheduled, a failing container, a container still starting or becoming ready, and the Ready Condition.
- Containers that are not ready are listed, init containers first. Each includes the full waiting reason, exit code, finish time, how long it ran and the termination message. If a waiting or running container has a run that terminated just before, it is shown as "Last exit". Containers that are merely waiting for init containers have their names combined on one line. Containers added with Debug do not affect the Pod's readiness, so they are not shown.
- Pressing "Open logs" selects that container and moves to the Logs tab. For a waiting container, "Previous run" is also selected, because the run that terminated just before is read. If a running container has a run that terminated just before, "Open previous run logs" is also shown. What opens is the log at that moment, so if the container restarted before you pressed, it is a different run from the one shown in the section.
- A container with a terminated run has "Show last lines". Only when you press it are the last 20 lines of that run's log read and shown inside the section. For a container whose current state is terminated, the current run is read; for a waiting or running container, the run that terminated just before is read. The log API cannot specify a run, so the times of the lines read are compared with the times of the run shown in the section, and if the lines are from a different run, it says so. Secrets in the lines are not masked (the same as the Logs tab). The lines read are held only in the UI and are kept neither in the settings nor in the Operation Log.
- "Warnings" shows up to 10 Warning events of the Pod, newest first. Events whose reason, container and message are all the same are combined into one. A remaining event is not necessarily the current cause, so when it last occurred is always listed. This value is the elapsed time returned by the API server, as of the time of the read. A FailedScheduling that remains after the Pod has been scheduled is not shown (it remains in the Events tab).
- If there is an event such as "Liveness probe failed", that probe's settings are listed with the container. `httpHeaders` can contain authentication values, so the values are not shown.
- When neither the Pod nor its events give a reason, "No reason was reported" is shown. Events disappear after 1 hour by the API server's default, so this does not mean there was no failure. When events cannot be read, "Events could not be read" and the reason are shown, and it does not say there is no reason.
- A container's termination message can contain secrets written by the application. It is shown unmasked, as in the YAML tab, but is not kept in the Operation Log or the settings file.

### Pod startup and contents

- "Startup" shows the time from creation to Ready as a horizontal bar per stage. Times are taken from the Pod's body, and unknown stages are Unknown.
- Opening a Containers row shows the probe settings, the approximate grace before the container is stopped, and the UID and GID of the first process ("Initial user").
- "Differs from template" lists the fields that differ from the owner's template. For StatefulSets and DaemonSets, the comparison is with the revision that created the Pod. What added a field is shown only when evidence remains on the Pod; otherwise it is "Source can't be determined".

### Rollout progress

The Overview of a Deployment, StatefulSet or DaemonSet shows "Rollout", and the text next to the heading states the status like `kubectl rollout status`. A Deployment update that has not progressed past its deadline shows "Stalled" even when the section is closed. The table lists, for each revision (ReplicaSet or ControllerRevision), Revision (the new one with "(new)"), Ready, Pods (Pods being removed are "+N terminating") and Images. While paused, or with `OnDelete` or a partition, a note about that setting is added. The list of revisions is read when opened and when the revision or progress changes, and every 10 seconds during an update.
A partition is the number of Pods, counted from the lowest ordinals, that stay on the old revision. In a StatefulSet with a changed `spec.ordinals.start`, only Pods whose ordinal is "start + partition" or higher are replaced.

The Overview of an Argo Rollouts Rollout shows "Steps" ("Rollout" for Blue/Green). It lists the sequence of canary steps and the current step, the numbers of stable and canary ReplicaSets and Pods, and the traffic weights reported by the controller. When no weights are reported, only the values written in the steps are shown, and the ratio of Pod counts is not called a weight. When stopped, it distinguishes a time-based pause (with the end time), a pause waiting for a person to promote, a stop by `spec.paused`, and an abort. When this cannot be determined from status, it says so. The step at which an abort happened does not remain in status, so no current step is shown. "Analysis runs" lists the results of the AnalysisRuns created by that Rollout, newest first. It is read only once, when the section is opened. Both only read; there are no promote or abort operations.

### Revision diffs and rollback

The "Revisions" tab lists the revisions remaining in the cluster (ReplicaSets or ControllerRevisions), newest first, and shows the diff between the Pod templates of two revisions. "Template created" is the time the template was created, not the time it was last deployed. Revisions are read when the tab is opened, on Refresh and after a rollback. The number of revisions that remain follows `revisionHistoryLimit`.

- "Preview…" lets you check the diff from the current template, the number of Pods that will be replaced, and whether what the target refers to exists, before rolling back. You can roll back even if a referenced object is missing. Whether images can be pulled is not checked.
- Only the Pod template is rolled back; the replicas and update strategy are not changed. For a Deployment, the `kubernetes.io/change-cause` annotation is also set to match the target.
- The values to restore are re-read from the original revision and built by Rust. Secret-looking values masked in the diff are never written.
- If the template has changed since you checked, the rollback is refused without changing anything.
- For a paused Deployment, the button is "Resume and roll back".
- You cannot roll back while there is unsaved YAML or while another change is being sent.

### Why a workload is not ready

The Overview of a Deployment, StatefulSet, DaemonSet or ReplicaSet shows a section in the form "Why this Deployment is not ready", and that of a Job shows "Why this Job has no pods" or "Why this Job is short of pods", in the following cases. It is not shown in the middle of a normal update or startup.

- A Deployment or ReplicaSet reports through a Condition that it cannot progress or cannot create Pods.
- A Pod under it is failing, or has not been ready for 60 seconds or more (except for Jobs).
- Replicas are short and there is an event of a rejected Pod creation within the last 10 minutes.
- The replica shortfall has lasted 20 seconds or more (for a Job, only when not a single Pod could be created).

The section shows the desired and created numbers, the reason Pods cannot be created, and groups of Pods with the same reason; opening a group lets you move to the Pod's details. No guesses about causes are written. Events of rejected creation are read every 30 seconds while a StatefulSet, DaemonSet or Job is short of replicas, even when the section is closed.

### Tracing the route to a destination (Trace connection)

Paste a destination copied from an error message (`http://api:8080`, `db-0.db:5432` and so on) into "Trace connection…" in a Pod's Actions and press "Trace" to trace, from the configuration, the route from that Pod to the destination. No actual traffic is sent. It reads only when you press the button, and can be used in Read-only mode.

| Step           | What it checks                                                         |
| -------------- | ---------------------------------------------------------------------- |
| Name           | Which Service or Pod the name or IP refers to                          |
| Service port   | Whether the Service has that number                                    |
| Endpoints      | Whether there is an endpoint that can respond; if not, why, per Pod    |
| Network policy | Whether the NetworkPolicies on both sides allow it, per responding Pod |

The search domains and ndots follow the Pod's `dnsPolicy` and `dnsConfig`. The Name step also shows whether traffic to the cluster DNS Service is blocked by a NetworkPolicy. A headless Service does not translate port numbers, so the pasted number is treated as the Pod port as is. If a NetworkPolicy blocks it, the policy and the conditions that did not match are shown.

The result is one of OK, Broken, Cannot tell and Not checked. Even if everything is OK, the connection does not necessarily work. Service meshes, policies other than NetworkPolicy, and whether the network plugin enforces policies are not checked. The cluster domain cannot be read from the API, so it is assumed to be `cluster.local`, and the node's search domains are not checked. If `dnsConfig` has a search domain outside the cluster, a name that matches no Service is Cannot tell rather than Broken. When there is no Ready endpoint but there is a terminating endpoint that is still responding, Endpoints is Cannot tell (except for headless Services; the same applies to [Trace URL](#tracing-a-route-from-a-url-trace-url) below).

Of the pasted text, the user name, password, path and query are discarded the moment you press Trace.

### Testing a connection from inside a pod

"Test from this pod", below "Trace connection", does not judge from the configuration; it runs commands inside the Pod's container and actually connects.

- Enter a Service name (`api` or `api.shop`) and press "Show test" to read the Service and EndpointSlices and see all the commands that will run. They run only when you press the button in the form "Run 3 checks".
- It tries name resolution, the Service IP and each Pod IP (up to 10) in order. Results are separated into connected, refused and timed out after 5 seconds. It only connects over TCP and sends no data.
- It uses whichever of the following the container has: `getent` or `nslookup` for name resolution, and `nc`, `bash` with `timeout`, or `curl` for connecting. With `nslookup`, the search entries of `/etc/resolv.conf` are appended in order for lookups. If none of them is present, or there is no shell, it shows "Not tested". If you add a container with the tools through Debug, you can test from there.
- Because it runs commands inside the container, it requires `pods/exec` permission and cannot be used in Read-only mode. UDP ports are not tried.

### Tracing a route from a URL (Trace URL)

Entering a URL into "Trace URL…" under the map's "⋯" lists, in order, the Ingress or HTTPRoute rule that accepts the request, the Service port, the endpoints that can respond and the TLS certificate, and shows where the chain is broken. "Trace…" on a row in an Ingress's Routes or an HTTPRoute's Parents opens it with the URL already entered. No actual traffic is sent. If IngressClasses or HTTPRoutes cannot be read in full, it says neither broken nor working, but Cannot tell. To write `@` in the path after a port, use `%40` (because it cannot be distinguished from part of a password).

- When there are several entry points (IngressClasses, or Gateway listeners), they are shown separately. If you write neither `http://` nor `https://`, both are examined.
- When the match cannot be decided because of regular expression paths, `ImplementationSpecific`, conditions such as headers, or controller-specific annotations, it shows "Cannot be determined" and the relevant places, and continues tracing with the rules that can be decided. For an Ingress with no IngressClass specified, and an HTTPRoute with an ExtensionRef filter, the Rule is Cannot tell.
- If the chosen Ingress has no TLS Secret, the Secret for the same host in another Ingress of the same IngressClass is examined. Whether it is used depends on the controller, so the TLS step is Cannot tell.
- If all namespaces cannot be read, only the namespace written in the search or the context's namespace is read, and the scope that was read is noted.
- Whether the URL's destination is this cluster, and NetworkPolicy, are not checked. GRPCRoute, TCPRoute, Traefik's IngressRoute and Istio's VirtualService are out of scope.
- The user name, password and query are discarded the moment you press Trace. The path remains.

### Testing a route

"Test…" on a row in an Ingress's "Routes" or an HTTPRoute's "Parents" sends one GET each to that route, and compares the response through the entry point with the response when sent directly to a Pod.

- Before sending, it shows the whole request and the targets. You can change the scheme, host, path, the entry point's address and port, and the target Pod.
- To the entry point, it connects directly from this computer and sends the GET.
- It shows the status code, the time until the response head arrives and the entry point's certificate. A certificate that this computer does not trust is still read, and the reason it is not trusted is shown.
- No credentials are attached and redirects are not followed (only the destination is shown). The body is not shown, and the values of cookie and authentication headers, and of headers such as `Location` that can contain a URL query, are "Hidden".
- If the entry point's address is a name, it is looked up with this computer's DNS and the IP is shown. If it cannot connect, "Not reachable from this computer" is shown. On macOS, an address on your local network also needs the Local Network permission (see [Connecting to clusters](clusters.md#connecting-to-clusters)). Whether it is reachable from outside the cluster is known only as seen from this computer.
- To the Pod, it uses the same channel as port forwarding and sends plain-text HTTP. It is a GET that changes nothing, so it can also be used in Read-only mode. The receiving application processes it as an ordinary request.

### Job attempts (Attempts) and Kueue

"Attempts" in the Overview of a Job, JobSet or PyTorchJob lists the attempt of each Pod, in the order failed, running, finished. When there are two or more failures, the earliest one and those within 5 seconds of it are marked "Earliest failure". Times are stamped by each Node's own clock, so the order of close times is not decided.

- The number of retries used is counted as the number of failed Pods when `restartPolicy` is Never, and as the number of container restarts when it is OnFailure. When `backoffLimitPerIndex` is set, the overall remainder is not shown.
- The attempts of Pods that are gone are unknown, so when a complete comparison is not possible, this is stated. At most 1,000 rows are shown.
- A Job for which a Kueue Workload is found shows "Queue", with the LocalQueue, ClusterQueue, state and position in line. For a Job with a queue name label, the section is shown even while the Workload is being read, and indicates that it is reading.

### Placement on nodes

- "Compare with nodes" for a Pod not yet on a Node reads Nodes and Pods only when you press "Compare", and shows, for each Node, the shortfall and the unmet conditions (taints, nodeSelector, required node affinity, cordon). Inter-Pod affinity, topology spread, volumes and the like are not judged, so having no unmet condition does not mean the Pod will be placed.
- A DaemonSet's "Nodes" divides Nodes into Running, Not ready, Pending, No pod, Not targeted and Cannot tell, with reasons. Nodes are read every 60 seconds, only while the section is open.

### References and users

**References** lists the ConfigMaps, Secrets, ServiceAccounts, PersistentVolumeClaims, StorageClasses, PriorityClasses and RuntimeClasses that the Pod definition refers to, and verifies that they and their keys exist. It starts closed and is read only once, when opened. While a reason for not being ready is shown, it starts open.

- The state is one of Found, Missing, Key missing, Can't tell (with a reason) and Not checked. A missing optional reference is "Missing (optional)" and is not counted as a problem. A missing pull Secret is counted as a problem only when some container is failing to pull its image.
- In this section, Secrets are read only when you press "Check Secrets". Neither opening the section nor Refresh reads them. Only the key names, the time of writing and the names of the registries for which pull credentials exist are passed to the app's UI; values and annotations are not. While reading, the number checked is shown.
- Checking pull Secrets shows, for reference, whether there is an entry that matches where each container image is pulled from. Matching follows the same rules as the kubelet, handling Docker Hub aliases (`index.docker.io`), ports, path prefix matching and `*` in hosts. If the template has no `imagePullSecrets`, those of the ServiceAccount are included. Even without a matching entry, a public image, or the node's credentials, may allow the pull, so it does not say the image cannot be pulled. Whether the credentials work is not verified.
- With "Check in", choose another connected tab and a namespace and press "Check" to verify that the same references are all there.
- For workloads, references that only the Pods under them have are also shown, noted "in Pods, not in the current template".

Environment variables and subPath files are read only when a container starts. If some container started before the last write to a ConfigMap or Secret, "Started before the last write" or "2 of 3 pods started before the last write" is shown. The time of writing is taken from `metadata.managedFields`, so this can appear even for a change to another key or only to labels. When the difference is 5 seconds or less, or there is no record, "Can't tell" and the reason are shown. Ordinary volumes are rewritten later by the kubelet, so they are not compared.

**Used by** searches the Pods and workloads in the same namespace for users of a ConfigMap, Secret, PersistentVolumeClaim or ServiceAccount. For a Secret, Ingress TLS and ServiceAccount pull settings are also searched. It is read only once, when opened.

- For ConfigMaps and Secrets, it shows, for each way of use, when a changed value takes effect. Environment variables are "After Pod restart", subPath is "After Pod restart (subPath)", and volumes are "Automatically, after a short delay".
- A StatefulSet's PVCs are found from the template name and the ordinal rule, so they appear even with 0 replicas. If one is not used at the current replicas, "not in use at the current scale" is noted.
- Pods being deleted are not counted. Custom resources, applications that read the API directly, old revisions of StatefulSets and DaemonSets and the like are not examined, so finding nothing does not mean it is unused.
- For ConfigMaps and Secrets, you can choose, from "Restart workloads…", the workloads that read them through environment variables or subPath, and restart them. Those that appear to be running with old values are selected from the start. They are sent one at a time, moving to the next after the previous workload's replacement has finished. If one fails partway, the rest are not sent. It continues even if the pane is closed, and progress also appears above the tab. Pressing "Stop" or switching to Read-only stops sending the rest and also stops watching. The one stopped while being watched is not included in the number done and is counted as "sent but not checked to the end". Restarts already sent are not undone.

**Environment** lists, for each container, the values of environment variables, where they come from, what they override and missing keys. What it shows are the values of the current ConfigMap, which can differ from the values the running container received. Secret values are "Hidden". Variables written in the image and variables injected from Services are not included. `$(NAME)` is not expanded.

### PersistentVolumeClaims and pod storage

"Storage" for a PersistentVolumeClaim shows the reason for its status, the capacity, the PersistentVolume, the reclaim policy, the rules of the StorageClass, the Pods using it and VolumeSnapshots. The reason states only what can be said from the facts that were read. The PersistentVolume is read every 60 seconds.

- "Expand" sends the request with the UID and the previous requested value for the API server to check. A volume cannot be shrunk after it has been expanded. It cannot be pressed when the StorageClass is known not to allow expansion. After a failure, you can request a smaller value again, within the range larger than the current capacity (clusters on old versions refuse this).
- Expanding a claim created from a StatefulSet template does not change the capacity in the template.
- A snapshot is read every 10 seconds until it becomes usable. One with an error is read every 60 seconds. If nothing is reported and nothing changes for 10 minutes, reading stops, and Refresh reads again.
- "Take snapshot" and "Restore to new PVC…" only open the body in "New"; nothing is created until you press Create.

"Volumes" of a Pod that uses a PersistentVolumeClaim shows the claim's status, the PersistentVolume and the Node it is attached to. The attached Node is determined from VolumeAttachment (hostPath, local and NFS are not examined). VolumeAttachment is read every 60 seconds until the Pod starts running, and after that when opened, on Refresh and when the Pod's state changes. Being attached does not by itself mean that writes are continuing.

### Volume usage

Pressing "Read usage", in a Pod's Volumes and in a PersistentVolumeClaim's Storage, runs `df` once in a running Pod that mounts the volume, and shows the used space, the total size and the inode usage. When two or more Pods use the PersistentVolumeClaim, choose one with "Read from pod" next to the button. The values are those of the filesystem underlying the mount, so for hostPath and local volumes they are the values for the whole node disk. Even if some volume does not respond, measurement continues for the other PersistentVolumeClaims.

### Tracing permissions

These views read Roles, ClusterRoles, RoleBindings and ClusterRoleBindings and show who can do what. They only read, so they can also be used in a Read-only tab. The data is read only once, when the tab or section is opened, and re-read on Refresh. Only RBAC is evaluated; other authorization (such as webhooks) is not looked at. If there are kinds that cannot be read, or kinds cut off at the limit, "Incomplete" and the reason are shown.

- A ServiceAccount's "Permissions": combines the Bindings that name it with the Bindings of the groups a ServiceAccount always belongs to (`system:serviceaccounts`, `system:serviceaccounts:<namespace>`, `system:authenticated`). Reading Secrets, creating Pods and the like are also listed at the top under "Sensitive".
- Users and Groups: open them by pressing the subject in places such as the "Subjects" of a RoleBinding or ClusterRoleBinding. Which groups a User belongs to cannot be determined from the API, so permissions granted to groups do not appear.
- Overview of a Role or ClusterRole: "Rules" shows the rules, and "Bound to" shows the Bindings that refer to it and their subjects. If Bindings cannot be read, "Could not read bindings" is shown, and it does not say the role is unused.
- A Secret's "Access": shows separately the subjects that can read the Secret, those that can create Pods in its namespace, those that can exec into Pods that use the Secret, and the Pods that use the Secret. The Secret's value is not read for this tab. Bindings whose referenced Role could not be read are listed under "Bindings without rules". Paths such as nodes, impersonation, issuing ServiceAccount tokens and rewriting Roles and Bindings are not counted.
- "Security" in a Pod's Overview: shows the API token mount, the ServiceAccount, the names of the Secrets passed to the Pod, and the settings flagged by the same criteria as the YAML tab. It starts closed. "Show permissions" opens the Permissions of that ServiceAccount. Pressing "Show on map" selects the Pod on the Cluster Map.

### Status of add-on products

The following sections appear only when the cluster has that product's API. All of them only read; they are read when the section is opened and re-read on Refresh. When a list is cut off at the limit, they do not say something is absent. They have not been verified in environments with the actual products installed.

- Issuance (cert-manager Certificate): shows CertificateRequest, Order and Challenge as steps, and attaches "Stops here" to the step where it is stopped. From a step that cannot be read onward, it is "Can't tell". While issuance is in progress, it is re-read every 15 seconds.
- Scrape path (ServiceMonitor and PodMonitor): checks, in order, whether Prometheus selects it, whether it can select a Service or Pod, and whether the port exists. Even if everything passes, it has not verified that metrics were collected.
- Backups (PersistentVolumeClaim and Namespace, Velero): for each Schedule that includes the namespace, shows the time of the last Completed backup and the failures since. Whether PVC data is included, and whether it can be restored, is not verified. Backups that did not go through a Schedule are not shown.
- Reports (workloads and Pods): shows PolicyReport (wgpolicyk8s.io), Report (openreports.io) and Trivy Operator vulnerability reports. Cluster-wide reports are not read.

### Checking CRD versions and webhooks

"Versions" of a CustomResourceDefinition shows, for each version, Served, Storage, Deprecated and whether it remains in `status.storedVersions`. "Find writers" reads up to 5,000 resources of that kind and groups them by version and manager from `managedFields`. What it reveals is the version written in the past, which is not necessarily still in use. Users that only read do not appear.

"Webhooks" of a webhook configuration counts the Ready endpoints of the target Service from EndpointSlices and notifies you in the following cases. When this cannot be determined, such as for one called by `url`, it is "Can't determine".

- No ready backend: `failurePolicy` is `Fail` and there is no Ready endpoint.
- All backends on …: all Ready endpoints are on the same Node.
- Can block its own recovery: it is `Fail`, Pod creation is in scope, and `namespaceSelector` does not exclude the target's namespace. `objectSelector` is not looked at.

### Namespaces that do not finish deleting

"What is still here" for a Namespace being deleted reads only the kinds that the Namespace's Conditions list as remaining, and lists their finalizers and the managers that wrote them. It is re-read every 60 seconds, and Secrets are not read until you press "Include Secrets". There is no operation to remove a finalizer.

### Keeping what you found

"Copy summary…" under "Actions" shows a summary of the open resource in Markdown, which you can edit and then copy. The YAML, and the last 100 lines of Pod logs, are included if you select them.

"Save evidence…" writes, for a Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob, the YAML, events, and the logs of the current and previous runs into a new folder. `contents.txt` lists the files written and what could not be read or was truncated. It shows the reading of the YAML and events separately from the writing of logs, and for logs also shows the number done. If you cancel, nothing remains. If the resource was recreated while it was open, the YAML that was on screen is also written out separately.

In summaries and YAML, Secret values and secrets recognizable by name or shape are masked. Not all can be found, and logs are written as they are, so read them before handing them over.

### Links to external pages

URLs built from values read from the cluster, or from settings, are shown in full for confirmation and then opened in the default browser. Only `http` and `https` are opened, and a user name and password written in the URL are removed.

- Annotations and an Application's URLs are turned into links only when the entire value is an `http` or `https` URL.
- "Open commit" and "Open folder" for a revision appear only when the repository is on `github.com` or `gitlab.com` and the revision is a commit ID. Otherwise, buttons that copy the revision and the repository URL are shown.
- "Open in Argo CD" in an Application's Actions, when pressed, reads `url` from the ConfigMap `argocd-cm` in Argo CD's own namespace (`status.controllerNamespace`) and opens the page. It cannot be pressed while reading. When the namespace is unknown, the ConfigMap cannot be read or there is no `url`, the reason is shown.
- URL templates registered under "Links" in Global Settings are listed by display name under "Links" in Actions. `{namespace}`, `{name}` and `{label:app.kubernetes.io/name}` are replaced with the URL-encoded values of the resource being viewed. Placeholders cannot be written in the host part. A link whose value is missing cannot be pressed, and what is missing is shown. Kinds are written as `group/Kind`, such as `apps/Deployment` (no version; core is `/Pod`). Built-in kinds can also be written in lowercase, in the plural or as the kind alone, and are corrected to the proper form on save. An empty context or kind matches everything. Templates remain in the settings file, so do not write tokens or passwords in them.
