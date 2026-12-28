import { AUTOSCALER } from "@/domain/autoscaler"
import {
  isSameKind,
  kindKey,
  POD_KIND,
  type ResourceKind,
} from "@/domain/resource"
import { RESOURCE_QUOTA_FIELDS } from "@/domain/resource-quota"

// Fields read by lists of every kind. Creation time is used to advance Age in the UI without
// re-reading (live-cells.ts). Labels are used by the label: search (row-labels.ts).
const LIST_FIELDS: readonly string[] = [
  "metadata/creationTimestamp",
  // Read by deleting=true searches.
  "metadata/deletionTimestamp",
  "metadata/labels",
]

// Read by reason classification (pod-cause.ts), the By cause view and the Last exit column.
const CONTAINER_STATE_FIELDS = [
  "name",
  "ready",
  "state/waiting/reason",
  "state/waiting/message",
  "state/running/startedAt",
  // Also used for the exit code of vanished Pods. For unterminated containers only the name
  // remains.
  "state/terminated/exitCode",
  "state/terminated/reason",
  "state/terminated/signal",
  "lastState/terminated/exitCode",
  "lastState/terminated/reason",
  "lastState/terminated/signal",
  "lastState/terminated/finishedAt",
]

// Fields added to Pod rows read by the list (they stay in ResourceRow.object). Written the same way
// as the port's readObjects. To show another value on rows, add one line here rather than a type in
// Rust. While empty, object is not attached and the response equals a list without field selection.
// Pod rows are already read whole to get requests and limits, so adding does not grow the API
// server response. What grows is what Rust passes to the UI, so write only the needed fields, down
// to the depth needed (not just "metadata" or "status"). Measured with 5,000 items (optimized
// build, Pods of about 10 KB each): data passed to the UI is 1.5 MB when empty, 2.9 MB with labels,
// 7.8 MB adding status/containerStatuses (re-reads freeze the UI for 10-20 ms), and 50 MB for
// everything (70-220 ms).

// Rows of the left list. Up to the 5,000 limit are held, so keep them especially small.
export const POD_LIST_FIELDS: readonly string[] = [
  "spec/containers/name",
  "spec/containers/image",
  "spec/initContainers/name",
  "spec/initContainers/image",
  "spec/initContainers/restartPolicy",
  "spec/ephemeralContainers/name",
  "status/ephemeralContainerStatuses/name",
  "status/ephemeralContainerStatuses/state/running/startedAt",
  "status/ephemeralContainerStatuses/state/waiting/reason",
  "status/ephemeralContainerStatuses/state/terminated/exitCode",
  "status/phase",
  "status/reason",
  "status/message",
  "status/conditions/type",
  "status/conditions/status",
  "status/conditions/reason",
  "status/conditions/message",
  ...["initContainerStatuses", "containerStatuses"].flatMap((statuses) =>
    CONTAINER_STATE_FIELDS.map((field) => `status/${statuses}/${field}`),
  ),
]

// Rows of the Pod table in the detail pane (podTable). Do not include values that may contain
// secrets, such as environment variables.
export const POD_TABLE_FIELDS: readonly string[] = [
  // Matching the target of a command and the initially selected container (useRunWork.ts).
  "metadata/uid",
  "metadata/annotations/kubectl.kubernetes.io~1default-container",
  "metadata/labels",
  "metadata/ownerReferences",
  "metadata/creationTimestamp",
  "metadata/deletionTimestamp",
  // The Attempts number column. / in keys is written ~1.
  "metadata/annotations/batch.kubernetes.io~1job-completion-index",
  "status/startTime",
  "spec/nodeName",
  // Pod-level requests, overhead and eviction order (pod-requests.ts, eviction-order.ts).
  "spec/resources",
  "spec/overhead",
  "spec/priority",
  "metadata/annotations/kubernetes.io~1config.source",
  "metadata/annotations/kubernetes.io~1config.mirror",
  // The destination Node of DaemonSet Pods not yet placed (daemon-nodes.ts).
  "spec/affinity/nodeAffinity/requiredDuringSchedulingIgnoredDuringExecution/nodeSelectorTerms/matchFields",
  ...["containers", "initContainers"].flatMap((containers) =>
    ["name", "image", "resources", "restartPolicy"].map(
      (field) => `spec/${containers}/${field}`,
    ),
  ),
  "status/phase",
  "status/reason",
  "status/message",
  "status/conditions",
  "status/containerStatuses",
  "status/initContainerStatuses",
  // Containers added by Debug. Shown in the Logs options.
  "spec/ephemeralContainers/name",
  "status/ephemeralContainerStatuses/name",
  "status/ephemeralContainerStatuses/state",
]

// Pods matching a Service selector (read by service-endpoints.ts and service-workloads.ts). Do not
// include values that may contain secrets, such as environment variables.
export const SERVICE_POD_FIELDS: readonly string[] = [
  "metadata/uid",
  "metadata/labels",
  "metadata/ownerReferences",
  "metadata/deletionTimestamp",
  "spec/hostNetwork",
  "spec/containers/ports",
  "spec/initContainers/ports",
  "spec/initContainers/restartPolicy",
  "status/phase",
  "status/podIP",
  "status/podIPs",
  "status/conditions/type",
  "status/conditions/status",
  "status/conditions/message",
]

// Per-kind fields added to left list rows. Read by the columns added to that kind. The key is the
// kindKey string. This and resource.ts import each other, so kind values are not used at load time.
const KIND_LIST_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["/v1/pods", POD_LIST_FIELDS],
  ["/v1/resourcequotas", RESOURCE_QUOTA_FIELDS],
  // Next schedule and delay (cron-schedule.ts), and last success.
  [
    "batch/v1/cronjobs",
    [
      "spec/schedule",
      "spec/timeZone",
      "spec/suspend",
      "spec/startingDeadlineSeconds",
      "spec/concurrencyPolicy",
      "status/active/name",
      "status/lastScheduleTime",
      "status/lastSuccessfulTime",
    ],
  ],
  // Unused duration appended to the Used by column (claim-users.ts).
  [
    "/v1/persistentvolumeclaims",
    [
      "status/conditions/type",
      "status/conditions/status",
      "status/conditions/lastTransitionTime",
    ],
  ],
])

// HorizontalPodAutoscaler row color and marks (read by autoscaler-status.ts).
const AUTOSCALER_LIST_FIELDS: readonly string[] = [
  "status/conditions/type",
  "status/conditions/status",
  "status/conditions/reason",
  "status/conditions/message",
]

// The version HorizontalPodAutoscaler lists use differs by cluster, so ignore the version.
const kindFields = (kind: ResourceKind): readonly string[] =>
  kind.group === AUTOSCALER.group && kind.kind === AUTOSCALER.kind
    ? AUTOSCALER_LIST_FIELDS
    : (KIND_LIST_FIELDS.get(kindKey(kind)) ?? [])

// The field list passed when reading the left list, its continuation (watch, searching beyond the
// limit) and all-kinds search. annotations are annotation keys added as columns for that kind; only
// the selected keys go onto rows.
export function listFieldsOf(
  kind: ResourceKind,
  annotations: readonly string[] = [],
): readonly string[] {
  const fields = [...LIST_FIELDS, ...kindFields(kind)]
  return annotations.length === 0
    ? fields
    : [
        ...fields,
        // / and ~ in keys are rewritten as in JSON Pointer (see the `shown` function in read.rs).
        ...annotations.map(
          (key) =>
            `metadata/annotations/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`,
        ),
      ]
}

// The field list passed when reading the detail Pod table. undefined (a list without field
// selection) for kinds other than Pod and when the list is empty.
export const fieldsFor = (kind: ResourceKind, podFields: readonly string[]) =>
  isSameKind(kind, POD_KIND) && podFields.length > 0 ? podFields : undefined
