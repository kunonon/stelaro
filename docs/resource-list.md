# Lists of resources

This document describes how stelaro lists resources, keeps them current, and lets you act on them.

## Resource list

After first reading all items, the list in the selected tab receives changed rows through a watch and applies them without waiting for the next re-read. Changes are gathered for about 0.3 seconds before they are put into the table, and while changes keep coming they are put in every 2 seconds. A watch closes about every 5 minutes, and each time the list is re-read and a new watch is received. Elapsed times such as Age advance on screen every 10 seconds without re-reading.
The following lists do not use a watch and are re-read every 10 seconds without pressing the refresh button.

- A list cut off at the limit of 5,000 items.
- A list narrowed to two or more namespaces. When narrowed to seven or more, the interval is 30 seconds.
- A kind for which you have no watch permission. The reason is shown, as in "Live updates are not available for Pod: …", and no watch is attempted for that kind and range until you reconnect.

While searching all kinds, one list per kind is read each time, so no watch is used, and the results are re-read every 30 seconds.
A search of all kinds reads at most 6 kinds at a time. The kinds are those that exist in the cluster (see the paragraph below and [Search](search.md#search)), so on a cluster with many CRDs, one 30-second refresh reads as many lists as there are kinds (from several dozen to over a hundred), and the same number of rows appear in the Operation Log. With 60 kinds, the 1,000 entries that the Operation Log keeps locally scroll away in about 8 minutes.

While searching, results appear kind by kind as each is read. The heading shows the number of items so far and the number of kinds searched, as in "10 so far" and "Searching… 34 of 104", and the number of remaining kinds is shown after the results (while there are no results yet, "Searching all kinds… 34 of 104").

- Kinds read later are only appended after the results already shown, so the row you are looking at or have selected does not move. A kind that responds slowly is moved to the end after waiting 3 seconds.
- For a search such as `NOT status:Running`, where whether an item matches cannot be decided until the remaining kinds are read, no results are shown until it is decided.
- Refresh while there are previous results reads with the previous results still shown and replaces them after reading finishes.
- Notices such as kinds that could not be read are shown below the results.

If you cancel with "Stop", the results of the kinds already searched and of the kinds that could be read earlier in the same range are shown, and they are not re-read automatically until you press Refresh. They are re-read when you change a resource in this tab and when you reconnect.
Hidden tabs are not re-read; they are re-read when you return to them. The only exception is the waits and monitoring that you started ("Notify when done", "Notify on text…", "Watch This Cluster"), which keep reading even while hidden. This monitoring continues even when automatic refresh is Paused (see [Notifications for completion and failure](operation-log.md#notifications-for-completion-and-failure)). When a refresh comes due while the window is hidden, it is skipped, and the list is re-read as soon as the window becomes visible. If it was hidden for less than the refresh interval, there is no extra read, and the list is re-read at the next interval. When a re-read fails, the reason is shown and the current list is kept. A list received by watch closes the watch when hidden and is re-read on return, however long it was hidden.
When a list is rejected for lack of permission (403), it is not re-read automatically. It is re-read when you press Refresh, when you reconnect, after you change a resource in this tab, and when you change the kind or range. For namespaced kinds, a field is shown where you can type a namespace name and open it with "Open namespace".
While searching all kinds, the list of the kind you were viewing, hidden behind the search results, is not re-read. When you end the search, it is re-read immediately.
The menu shown by right-clicking (or long-pressing) a row opens only on a row. It does not open on the headings or outside the rows.
The tables of the list and of the all-kinds search results are a single Tab stop. Inside the table, ↑ ↓ move between rows, Page Up and Page Down move one screen at a time (the number of rows fully visible below the heading; in all-kinds search results, the kind headings and table headings are not counted), and Home and End move to the first and last rows. Enter or Space opens a row. Neither key opens rows while held down (because after moving to a row with Enter in the search box, the repeating key would reach the row). The all-kinds search results behave like a single table across the per-kind tables. Tables render only the visible rows, so scrolling does not get heavy even when the number of rows grows to the limit.
Refreshing of the detail pane is separate from that of the list and is described in [Refreshing](detail-pane.md#refreshing).
At most two lines of notices are shown at once above the list and the all-kinds search results. In a list, they are ordered as refresh failure, item limit, and the reason usage cannot be read. From the third on, they are folded into a button with a count, such as "1 more note", and pressing it shows the rest.

In the pod list, rows are colored by the severity of Status. Purple tints only the text, and the other colors tint both text and background. All-kinds search results do the same.

| Color  | Status                                                                                                       |
| ------ | ------------------------------------------------------------------------------------------------------------ |
| Red    | Failing (Error, CrashLoopBackOff, ImagePullBackOff, and so on)                                               |
| Orange | Waiting to be scheduled or for containers (Pending, ContainerCreating, SchedulingGated)                      |
| Yellow | Containers are starting up or not ready (`Init:1/2`, PodInitializing, Running with not all containers Ready) |
| Purple | Being deleted (Terminating)                                                                                  |
| Gray   | Finished successfully (Completed)                                                                            |

A row whose Status or row color changed on a re-read has its background softly flash once in the color after the change. When it changed to an uncolored state (Running with all containers Ready), it flashes in the text color (white in the dark theme, gray in the light theme). Newly appeared rows, and rows not visible because of scrolling, do not flash. Nothing flashes when the OS is set to reduce animations (`prefers-reduced-motion`).

Lists other than pods also color rows that can be judged from the values of the standard columns alone.

- Yellow: Deployments, StatefulSets, DaemonSets, ReplicaSets, and ReplicationControllers whose Ready count is below the desired count. A Deployment is also yellow when its Up-to-date count is short. Kinds not listed here (such as CRDs) are yellow when a column named Ready is False.
- Red: a NotReady Node, a Lost PersistentVolumeClaim, and a Failed PersistentVolume or Job.
- Orange: a Pending PersistentVolumeClaim or PersistentVolume.
- Purple: a Terminating PersistentVolumeClaim, PersistentVolume, Namespace, or Job.
- Gray: a Complete Job.

No color does not mean that all is well. For example, a stalled update of a Deployment with 1 replica, and a StatefulSet that keeps old pods because of OnDelete or partition, get no color. A paused Deployment is yellow when it has not-yet-updated replicas. Check the details to see whether it is stalled.

When you open a tab, the app checks which kinds exist in the cluster (core `v1` and the preferred version of each API group; the same information as `kubectl api-resources`). If there are Argo CD CRDs (`argoproj.io/v1alpha1`), an "Argo CD" category appears in the left list. It contains only those of Applications, ApplicationSets, and AppProjects that exist in the cluster. Kinds that do not fall into a fixed category (built-in kinds such as ServiceAccount and Role, and other CRDs) are listed at the end of the left list under a heading per API group (the core group is "Core"). The display name is the kind, and when the same kind name exists in another group, the group name is added. `metrics.k8s.io` (usage values) and `events.k8s.io` (the same as core Events) are not shown.
If the check fails (for example because of a timeout right after connecting), it is re-read at most 4 times, every 15 seconds. If it still cannot be read, the reason and "Retry" are shown at the end of the left list. When only some API groups could not be read, the kinds of those groups are also missing from the left list, so the unreadable groups and reasons are shown in the same place, one group at a time (the Argo CD group is shown as "Argo CD"; `metrics.k8s.io` and `events.k8s.io` are not listed, so they are not mentioned). Pressing "Why?" lets you check the status of the APIService that serves the group, and the Service and pods it calls. For a group that the API server rejected with 403, "Connection Details…" is shown instead. It is also re-read when you reconnect with "Reconnect" on the connection row, and the previous result stays on screen while it is being read. A CRD installed later appears when you press the re-read button next to "Kinds" in the left list. When you create a CRD in this app, it is re-read after a short wait for it to become usable as an API. There is no periodic re-read. When the kind you are viewing disappears from the cluster, the list stays and "This kind is no longer served by the cluster." is shown. Failed requests remain in the Operation Log.

Right-click a kind in the left list and choose "Pin" to list it under "Pinned" at the top. Change the order with "Move up" and "Move down". Pins are remembered by API group and plural name, so clusters with different versions treat them as the same kind. A kind that the target does not have is not shown, but it is not removed from the settings. Pressing a heading collapses it. Pinned kinds and collapsed headings are saved to the settings file.

- These kinds can be selected in search with `kind=Application` and the like, and are included in searches of all kinds.
- The detail Overview adds the following for each kind. It only reads; it does not perform Argo CD operations such as Sync.
  - Application: project, source, destination, sync status and synced revision, health, automated sync, the last operation, and a table of managed resources. When no row has health (the default in Argo CD 3), the table has no Health column.
  - ApplicationSet: the generator types, the project and destination of the template, and a table of the Applications it created. The contents of generators (such as list elements) are not shown.
  - AppProject: description, allowed sources and destinations, and the time windows in which syncing is possible (Sync windows, including the time zone and the target Applications, namespaces, and clusters; UTC if no time zone is specified).

### Finding pods and events that need attention

- The pod list has a "Last exit" column. Among containers that have a previous run, it shows the reason, container name, and elapsed time of the one that ended most recently ("OOMKilled (app) 12m ago"), and it sorts by the end time. You can search with `lastexit:OOMKilled`. This condition also works in all-kinds searches, but the column is not shown there.
- The CronJob list has "Last success" and "Next run" columns. Last success is the time elapsed since the last success, and "None recorded" is shown when it has run but there is no record of success. Sorting ascending puts those that have not succeeded for a long time first. Next run is the time until the next schedule, shown in the form "Overdue 2h" when it has not started more than 2 minutes after the schedule. Sorting ascending puts the late ones first. An expression with no `spec.timeZone` whose times vary by time zone shows "Time zone unknown". `@every` and unreadable expressions show "Can't be determined".
- Overdue in Next run is judged only on schedules that passed by the time the list was last read. Schedules that passed while refreshing was Paused or while not connected are not considered late. After you change `schedule` or `timeZone`, it may show Overdue until the next schedule. A schedule past its start deadline (`startingDeadlineSeconds`) will no longer start, so it is shown in the form "in 25m (missed)" without red. Disappeared rows show no Next run.
- The pod list has a "Debug containers" column, hidden at first. It shows the number of containers added by Debug that remain on the pod, and you can search as in `debugcontainers:running` (also `ended`, `waiting`, `unknown`).
- When the pod list has failing rows, rows waiting to be scheduled or for containers, or rows that stay Running with not all containers Ready, the heading shows a count such as "7 need attention". Pressing it moves to the next matching row. When a row has focus, n moves to the next matching row and Shift+n to the previous one.
- Choosing "By cause" in "View" in the pod list heading groups the pods that have not started (phase Pending) by cause, ordered by count. Pods whose images cannot be pulled are grouped by image name, and when known, authentication failure, not found, and unreachable registry are also distinguished. Pods that cannot be scheduled are grouped by the reason with the node counts removed.
- Choosing "Deployments" in "View" in the Application list heading lists the sync history of all Applications, newest first, adding the latest failures and running operations with marks. Failures and running operations are only the latest one of each Application, and dry runs are not listed. It follows the namespace range and search conditions. It is read only when you choose it and on Refresh. For an Application whose history has reached the limit, its oldest row says that there is no earlier history.
- In the Events list, you can choose "Warnings by reason" in "View". It reads only Warning events and shows, for each reason and involved kind, the number of objects, the count, and the last time. Opening a row shows the message and the objects, and pressing an object opens its details. You can also narrow it with search conditions. It is not re-read on a timer; it is read when you choose it and on Refresh.

### How automatic refresh works

With the timer button on the connection row, choose the automatic refresh mode of the tab. It applies to lists, all-kinds search, usage, the map, and the detail pane. It does not apply to log following or terminals. The chosen mode is remembered until the tab is closed and is not saved to the settings file. The refresh intervals written in this document are those for Auto.

- Auto (default): reads with the intervals and watches written in this document.
- Every 60s: intervals shorter than 60 seconds are extended to 60 seconds. No watch is used.
- Paused: nothing is re-read on a timer. It reads when you press Refresh, when you open a kind or resource, and after you change a resource in this tab. When you reconnect, it reads the lists and searches that could not be read, and also reads the map and the node Kubelet leases. The connection row shows "Auto-refresh paused · last read 14:32".

When the API server rejects requests because it is busy (429) two or more times within 30 seconds, the interval is extended to 60 seconds even in Auto, and "API server is busy. Refreshing less often." is shown. It returns to normal 60 seconds after the last rejection.

### How old the contents are

Hovering over Refresh of a list or the map shows the time of the last successful read ("Refresh (last read 14:03:12)"). When nothing newer arrives after three times the refresh interval (3 minutes while receiving by watch), "4 min old" is shown in the warning color next to Refresh of the list, the all-kinds search, and the map. It is not shown while Paused.

### What changed since the last read

Pressing "Set baseline" in the list's "⋯" remembers the list at that moment as a baseline. After that, differences from the baseline are shown, as in "Since 14:05: 3 changed, 2 new, 1 gone." "Show only these" narrows the list to the rows with differences. While narrowed, changed cells show the previous value, as in "was Running". A baseline is remembered per combination of kind and range until the tab is closed. To remove it, choose "Clear baseline from 14:05". Baselines are not saved to the settings file, because a baseline is a copy of rows and would be too old to compare against at the next startup.
When you return to a list after refreshing has been stopped for 5 minutes or more, it is compared with the list as it was before you left, even if you have not set a baseline.
Rows are identified by UID, so a resource recreated with the same name is split into a disappeared row and a new row. Differences in elapsed-time columns such as Age are not counted. For lists cut off at the limit, and for namespaces that could not be read, additions and disappearances are not counted, and this is stated.
In the pod list, pods that disappear while you are watching are kept with a "gone" mark. The elapsed times of Restarts, Last exit, and Age stop at the last read. The number of disappeared pods, and "Clear gone pods" to remove them from the list, are shown below the table. Pressing a "gone" row shows the time range in which it disappeared, the values last read, and the remaining events. At most 500 disappeared rows are kept.

### CPU and memory usage

The pod list adds CPU and Memory columns and shows usage as horizontal bars. The values are read from metrics-server (`metrics.k8s.io`) every 15 seconds. For lists narrowed to more than three namespaces, the interval is 30 seconds. When a refresh comes due while the window is hidden, it is read as soon as the window becomes visible (the same applies to "Resources" in the pod details).

- The full width of a bar represents limits, the filled length is usage, and the vertical line is requests. It turns yellow at 80% or more of limits and red at 95% or more.
- The color of the Memory bar in the list is decided by the container closest to its limits, because limits apply per container. When it differs from the color decided by the pod total, the container name and ratio are added, as in "app 98%".
- From the menu on the CPU and Memory column headings, choose the sort basis: "Usage", "% of limits" (the ratio of the container closest to its limits), or "% of requests" (the ratio of the pod total). Choosing one sorts from largest. The basis is remembered until the tab is closed and is not saved to the settings file.
- For a pod without limits, the width is twice requests and the right end is faded. The vertical line is at the center. When usage does not fit in the width, `›` is shown on the right.
- For a pod with neither requests nor limits, there is nothing to compare against, so a dotted empty frame is shown instead of a bar, with the usage written on the right.
- While usage is being loaded for the first time, the CPU and Memory column headings show "Reading…", and screen readers announce "Reading CPU and memory usage…" once. Even after loading finishes, pods that are not running, and pods just created that metrics-server has not yet measured, show `—`.
- Hovering over a bar shows a large bar with the same rules. Usage is labeled above the bar, and requests and limits below it, with leader lines. The heading shows usage and its ratio to limits and requests.
  - When requests and limits are equal, the labels are combined into one, "Requests & Limits".
  - When there are no limits, a line is drawn from the right end as for limits, labeled "No limits".
  - When there are neither requests nor limits, the dotted frame says "No requests / No limits".
  - The bars in "Resources" in the pod details are the same.
- Requests are the sum of the containers that specify them. The sum of limits is used only when all containers specify them. An init container with `restartPolicy: Always` (a native sidecar) also runs for as long as the pod does, so it is counted. If a sidecar does not specify limits, the pod has no limits. Ordinary init containers finish first, so they are not counted.

Before reading usage, the app checks in the group list (`/apis`) that `metrics.k8s.io/v1beta1` exists. On a cluster without it, no usage requests are sent, no columns are shown, and the reason (the cluster does not serve metrics.k8s.io/v1beta1 (metrics-server may not be installed)) is shown on one line above the list. When it is in the group list but usage cannot be read, for example for lack of permission, the columns are likewise not shown, and the reason for the failure is shown on one line above the list. With "Why?" on that line, you can check the APIService of `metrics.k8s.io/v1beta1` and the pods behind it.
When reading fails permanently, such as for lack of permission (4xx except 408 and 429), the 15-second refresh stops. Pressing Refresh on the list, or changing the kind or the `namespace=…` narrowing, reads again. When there is no usage API, on communication failures, and on 5xx, refreshing continues. So if you install metrics-server later, usage appears within 15 seconds.
All-kinds search results do not show these columns, and they cannot be used in search conditions either.

The Overview of the pod detail pane shows, under "Resources", the CPU and memory usage, requests, and limits of each container. With two or more containers, a row for the pod total (decided in the same way as in the list) is added at the end. Sidecar rows come after the containers, with "(sidecar)" added to the name.

- The bar rules are the same as in the list. Unspecified requests and limits, and the usage of unmeasured containers, show `—`.
- Only after that pod has been read, and only when it is running (Running), the app checks in the group list that `metrics.k8s.io/v1beta1` exists and then reads the pod's usage (one `metrics.k8s.io` object). It is re-read every 15 seconds only while the Overview is shown and the "Resources" section is open.
- Even when usage cannot be read (such as when there is no metrics-server), requests and limits are shown, with the reason above the table. For a pod that is not running, usage is not requested, and the pod is not running is shown.
- On a permanent failure such as lack of permission (4xx except 408 and 429), usage refreshing stops. Pressing Refresh in the details, or reopening Overview, reads again. When there is no usage API, for a pod that is not running, and for a pod that has just started and has not yet been measured by metrics-server (404), refreshing continues.

For a container whose specified values differ from the values actually in effect, the effective values are listed below requests and limits in "Resources" as "In use: …". While a Resize has not progressed, the section shows the state and the reason the cluster returned. This is shown for a Resize started by another tool too.
For a container with a CPU limit, the "Measure throttling" button in "Resources" ("Measure throttling of …" when there are two or more containers) measures the proportion of time it was stopped by the CPU limit. It reads `cpu.stat` inside the container twice, 5 seconds apart, and shows the proportion for that period and the cumulative value since startup. It does not include load during unmeasured time. The measurement itself also uses a little CPU.

"Read disk usage" in "Resources" reads from the kubelet the usage of the container's writable layer, logs, and emptyDir. It requires get permission on `nodes/proxy`. With this permission you can run commands in any container on that node, so be careful whom you grant it to. After being rejected for lack of permission, it is not re-read until you press Refresh. For a pod just created, the kubelet may not have measured it yet, and "Not reported" may be shown.

Opening "History" in "Resources" reads the CPU and memory trends of each container from the Prometheus in the cluster.

- It uses the API server's Service proxy, so `get` on `services/proxy` is required. It looks for Services whose name or `app` or `app.kubernetes.io/name` label contains `prometheus` and that have port 9090 (including a port that forwards to port 9090). When two or more are found, you can choose one (the choice is not saved). The Service and PromQL used are shown below the chart.
- Requests, limits, and restart marks are overlaid only when Prometheus has kube-state-metrics series. Without them, they are not filled in with current values; the app says the series are missing. Gaps without values are not joined by lines. Series are looked up by pod name, so values of an earlier pod with the same name are included too. A "Pod created" vertical line is drawn at the time the current pod was created.
- Move the pointer over the chart, or Tab to the chart and press the left and right arrow keys, to read the values at that time.

For extended resources such as `nvidia.com/gpu`, "Resources" shows the number of units per container. For NVIDIA GPUs, the app looks for dcgm-exporter on the same node and, with `get` on `pods/proxy`, reads per-GPU utilization and memory every 30 seconds. When it is not found, cannot be read, or has no mapping to the pod, the number of units remains and the reason is shown. The GPU display was verified with a mock exporter that returns fixed values. It has not been verified on real GPUs.

### ResourceQuota and HorizontalPodAutoscaler

The ResourceQuota list has a "Used" column that shows the name, ratio, and bar of the most filled item. The values are built from the list response, so no extra requests are made. An item with a limit of 0 and usage of 0 is written "Not allowed (limit 0)" and is not counted as filled.

While a list is narrowed to one namespace, the ResourceQuotas of that namespace are read every 60 seconds. Only when an item is 90% or more filled, a notice of the form "Quota team-quota: requests.cpu is 95% used (7.6 of 8)" and "Open quota" are shown above the list. Without read permission, nothing is shown. The same request is not sent again until you reconnect or press Refresh on a section that reads quotas.

In the HorizontalPodAutoscaler list and search results, rows that have reached the maximum, and rows that cannot read a metric or cannot change the target's replicas, are colored, with a reason such as "At maxReplicas" or "Cannot read metric" after the name.

### Node allocation

The Node list shows "CPU" and "Memory" columns. The bar width is allocatable, the fill is usage, and the vertical line is the sum of pod requests. Requests are counted the same way as `kubectl describe node`. Nodes, pods in all namespaces, and node usage are read every 60 seconds only while the columns are shown. When not all pods can be read, no vertical line is drawn and the reason is shown.

"Allocation" in the heading's "View" picks one resource (CPU, Memory, or an extended resource) and shows the allocation and free capacity per node. Cordoned nodes are put in a separate table and are not counted as free. Capacity on tainted nodes is included in free capacity, with its amount written separately. Devices allocated through DRA (Dynamic Resource Allocation) are not counted. While something other than List is selected in "View", the heading adds the view name, as in "Nodes · Allocation".

### Total columns in the namespace list

In the Namespaces list, "Display" can add columns for the sums of requests and usage, running pods, workloads, PVCs, LoadBalancers, and the last change. The necessary kinds are read from all namespaces every 60 seconds only while the columns are shown.

- Requests are summed excluding finished pods. The number of containers with no requests is added as "(2 unset)".
- "Last change" is the time of the last write to workloads, Services, and PVCs; other kinds are not considered.
- Values of kinds that could not be read are "Unknown". When a list was cut off at the limit, "+" is added to sums, and counts are "Unknown".

### Workload requests

"Requests" in "View" of the Deployment, StatefulSet, and DaemonSet lists shows, side by side per container, requests, limits, the maximum usage, and the surplus (the sum of the positive parts of requests minus usage). Usage is a single measurement, so no recommended values are given. It is not re-read on a timer; it is read when you choose it and on Refresh.

### Node replacement progress (Upgrade)

Choosing "Upgrade" in "View" of the Node list shows the number of nodes per kubelet version and the number of remaining pods on each cordoned node. DaemonSet pods are counted separately, and static pods are not counted. A node whose kubelet version is outside the allowed skew from the API server (up to three minor versions behind; two for kubelets older than 1.25; newer than the API server is not allowed) is marked. The API server version used is the value read at connection.

Opening the row of a cordoned node lists the remaining pods with the time since termination began, the grace period, the remaining finalizers, and the number allowed by the PodDisruptionBudget. All of these are facts that could be read, not necessarily the reason it is stuck. It does not judge whether the upgrade has finished. It is read every 60 seconds only while shown. Up to 5 cordoned nodes are read per node; from 6 on, all pods are read in one request. When pods cannot be read, or the list was cut off at the limit, "Can't count" and the reason are shown instead of the number. When the PodDisruptionBudget kind could not be looked up, that reason is shown too.

### Who uses a PersistentVolumeClaim (Used by)

The "Used by" column of the PersistentVolumeClaim list shows the names of the pods using that PersistentVolumeClaim. By default it is placed before the Volume column, which has long names. An order you set with "Display" is not changed. When no pod uses it, it says "No Pods", and if the cluster has set the Unused condition, it adds since when, in the form "unused since …". Names are added for claims that match a StatefulSet template name, or that are referenced by workloads with 0 replicas (including DaemonSets), suspended Jobs, or CronJobs, because they may be used again. When pods cannot be read, or the list was cut off at the limit, it says "Unknown". Pods, Deployments, StatefulSets, DaemonSets, Jobs, and CronJobs are read every 60 seconds only while the column is shown.

### Finding unreferenced ConfigMaps and Secrets (Unused check)

When a ConfigMap or Secret list is narrowed to one namespace, "Unused check" can be chosen in "View". The referrers are read just once, and items are divided into the following four groups. Empty groups are not shown.

- No reference found: there is no reference within the examined range.
- Only by old revisions: referenced only by old ReplicaSets or ControllerRevisions. Needed when rolling back to that revision.
- Managed by the system: created by a mechanism, such as Helm releases, ServiceAccount tokens, and items with an owner.
- Used: referenced by current workloads and the like.

The examined kinds and what was not examined are listed above the results. If some kind cannot be read, the heading becomes "No reference found in what could be read". When the current template of a StatefulSet or DaemonSet could not be read, what that revision uses is not put under Only by old revisions; it is shown under Used with the reason. Custom resources and applications that read the API directly are not examined, so finding no reference does not mean the item is unneeded.

### Choosing and sorting columns

Opening "Display" at the top right of a list lets you choose the row height and which columns to show and in what order. Columns are saved per kind, and one row height is saved for the whole app, in the settings file.
When you change columns and save again, saved columns that are not in the current table (such as columns that exist on another cluster) are not removed and stay in their original positions.
Pressing "Add label column…" in "Display" shows the label keys attached to the loaded rows, with the number of rows that have each. A chosen key becomes a column (the equivalent of `kubectl get -L`). Pressing "Read annotation keys" lets you choose annotation keys in the same way. Annotation keys are read from the first 500 items of the list. For a list narrowed to two or more namespaces, they are read per namespace. `kubectl.kubernetes.io/last-applied-configuration` is not offered. Adding an annotation column while showing the result of searching a list beyond the limit to the end discards the result and returns to the ordinary list.
Columns that `kubectl get -o wide` adds (such as pod IP and Node) are hidden by default and can be shown here. These columns are searched only when named as fields, as in `node=worker-3` or `ip:10.0.3`. Words without a field do not search them. The pod list also has a container image column (Images), likewise hidden by default. If a column named in a search is hidden, it is shown only during the search. Saved columns are not changed.
All-kinds search results show the same columns in the same order.

Pressing a heading sorts by that column. Each press cycles through ascending, descending, and unsorted.
Durations (`5d3h`) are compared by length. Other values are compared as text, with numbers inside the text compared as numbers (`web-2` comes before `web-10`).
Cells without a value (empty, and `<none>` written by the API server) are placed at the end in both ascending and descending order.
Sorting is remembered per kind until the tab is closed and is not saved to the settings file.
While a list whose count exceeds the limit, and of which only the first part was read, is sorted or filtered, "Only the first 5,000 items were read. Sorting and filtering cover those items only. Narrow with namespace=… or label:key=value to read the rest." is shown above the table, because sorting and filtering act only on the items read.

### Opening things directly from a row

Pressing one of the following keys while a row has focus opens the detail pane on that tab. Held-down keys and keys with modifiers are not accepted.

- `L`: Logs (Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, JobSet, PyTorchJob, Argo Rollout)
- `E`: Events
- `Y`: YAML
- `T`: Terminal (Pod only; it only opens the tab, and you start the connection with a button)
- `P`: Ports (Pod, Service, Deployment, StatefulSet, DaemonSet)

The row's right-click menu has the same items, plus "Copy name", "Copy namespace/name", and "Copy reference". The menu of a row that has disappeared from the list (gone) has only "Open details" and "Copy name".
The menu of a Node row also has "Drain check", which opens the detail pane on the check screen for before draining a node. It can also be opened from rows of all-kinds search and open-cluster search results.

### Selecting rows and acting on them together

In lists and all-kinds search results, you can select multiple rows and delete or restart them together.

- Ctrl-click (⌘-click on macOS) or `X`: select or deselect the row.
- Shift-click, Shift+`↑`, and Shift+`↓`: select a range from the anchor row. In all-kinds search results, the selection can span the per-kind tables.
- `Escape`: clear the selection.

Selected rows are marked, and only while rows are selected, the number selected and "Delete…", "Restart…", and "Clear" appear in place of the count in the heading. The table does not shift. When the width is narrow, "View" and "New" are hidden during that time. "Restart…" can be pressed only when only Deployments, StatefulSets, and DaemonSets are selected. Lists of kinds that cannot be restarted do not show the button. The right-click menu acts only on that one row, however many rows are selected. Changing the kind, or the namespace range being read, discards the selection.

Pressing a button opens a pane that lists the target, the count per namespace, all the names, and what will not be sent and why. The count in the question and on the confirm button counts only what can be sent. On confirmation, the requests are sent one at a time, and the rest continue even if one fails. Targets are determined by the uid at the time of selection, so a resource recreated with the same name is not changed. Namespaces, CustomResourceDefinitions, and PersistentVolumeClaims cannot be deleted in bulk (delete them by typing the name in the detail pane). When some namespaces cannot be read, those namespaces and the API server's reason are shown, and the count of targets that could not be checked because the list was cut off at the limit is shown. If there are labels whose values differ from those of other pods of the same owner, the question shows up to 5 per pod. Progress and results are shown below the search box, separating the numbers finished, already gone, failed, and not sent. Failures are listed with their reasons. Pressing "Stop" or switching to Read-only stops sending the rest. You cannot start while another bulk operation is running.

Items that you were told before starting would not be sent are counted as not sent, not as failed, with the reason. Items that remain while waiting for finalizers are not reported as gone; "Terminating. Waiting for finalizers: …" is shown.

### Cleaning up finished pods (Clean up finished pods)

With "Clean up finished pods…" in the pod list's "⋯", you select, by reason for finishing and by owner, pods whose phase is Succeeded or Failed, and delete them. The range read is the same as the namespaces the list is reading. When the range covers several namespaces, the namespace is added to the row name. Pods of unfinished Jobs, pods that finished within the last hour, and pods whose finish time is unknown are not selected at first. A range where pods or Jobs could not be read is shown with the reason, even when there are no finished pods at all. "Read again" also retries rejected reads and asks about your permissions again. The logs and termination records of deleted pods can no longer be read.

### Copying the table

"Copy table as Markdown" and "Copy table as TSV" in the list's "⋯" copy the rows, including those off screen, with the current filter, order, and columns. Disappeared rows are not included. Markdown puts the context, search text, count, and read time as a bulleted list before the table. If the list was cut off at the limit, or there are namespaces or kinds that could not be read, that is written too. TSV has only the headings and values. A `'` is added to values starting with `=`, `+`, or `@`, and to values starting with `-` that are not numbers, so that spreadsheet software does not read them as formulas. All-kinds search results are split into one table per kind.

### Counting by value (Count by)

Choosing a column from "Count by…" in the list's "⋯", or from ▾ on a column heading, counts the displayed rows by the values of that column and lists up to 20 of them, most frequent first. Pressing a value adds that condition to the search. Only columns in which the same values repeat (the number of distinct values is at most half the number of rows) can be chosen; Name and columns with elapsed times cannot. Empty values and values containing `"` cannot be written in search conditions, so they cannot be pressed. For a list cut off at the limit, the range counted is shown next to the count.
