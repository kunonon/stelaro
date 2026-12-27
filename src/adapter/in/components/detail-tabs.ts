import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import { CRON_JOB_KIND } from "@/domain/cronjob-runs"
import { isSecretKind } from "@/domain/manifest"
import { logContainers, podContainers } from "@/domain/overview"
import { canForward } from "@/domain/port-forward"
import {
  apiVersionOf,
  isSameKind,
  NAMESPACE_KIND,
  NODE_KIND,
  POD_KIND,
  type ResourceKind,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"
import { rolloutKindOf } from "@/domain/rollout"

export interface RowWork {
  id: string
  label: string
}

// The order and UI names of the detail pane tabs. Listed in this order regardless of kind. At most
// 9 per kind.
// Tabs without content yet are listed ahead of time so that the order to add them later is clear.
// detailTabsOf decides whether to show them.
export const DETAIL_TABS: readonly { value: DetailTab; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "runs", label: "Runs" },
  { value: "pods", label: "Pods" },
  { value: "permissions", label: "Permissions" },
  { value: "access", label: "Access" },
  { value: "writes", label: "Recent writes" },
  { value: "events", label: "Events" },
  { value: "logs", label: "Logs" },
  { value: "metrics", label: "App metrics" },
  { value: "terminal", label: "Terminal" },
  { value: "ports", label: "Ports" },
  { value: "files", label: "Files" },
  { value: "revisions", label: "Revisions" },
  { value: "related", label: "Related" },
  { value: "yaml", label: "YAML" },
]

// The tabs shown for a kind. object is null until loaded.
// Logs is decided not by the kind name but by whether there are containers whose logs can be read
// (a Pod, or a kind for which podSelectorOf returns a value), so that old ReplicaSets and Argo
// Rollouts also lead to logs.
export function detailTabsOf(kind: ResourceKind, object: unknown): DetailTab[] {
  const isPod = isSameKind(kind, POD_KIND)
  // The targets of the terminal and Files use the same list
  const enterable = isPod && podContainers(object).length > 0
  const shown: Partial<Record<DetailTab, boolean>> = {
    overview: true,
    runs: isSameKind(kind, CRON_JOB_KIND),
    pods: isSameKind(kind, NODE_KIND),
    permissions: isSameKind(kind, SERVICE_ACCOUNT_KIND),
    access: isSecretKind(kind),
    writes: isSameKind(kind, NAMESPACE_KIND),
    events: true,
    logs: logContainers(object).length > 0,
    metrics: logContainers(object).length > 0,
    terminal: enterable || isSameKind(kind, NODE_KIND),
    ports: canForward(kind),
    files: enterable,
    // Decided by the kind, even before the object is read
    revisions:
      rolloutKindOf({ apiVersion: apiVersionOf(kind), kind: kind.kind }) !==
      null,
    // What belongs under a Node or a Namespace is determined by placement or namespace, not
    // ownerReferences
    related: !isSameKind(kind, NODE_KIND) && !isSameKind(kind, NAMESPACE_KIND),
    yaml: true,
  }
  return DETAIL_TABS.map(({ value }) => value).filter((value) => shown[value])
}

// Kinds (group/kind) known from the name alone to have a selector for reading Logs. CRDs are not
// included because they are unknown until opened.
const LOG_KINDS = [
  "apps/Deployment",
  "apps/StatefulSet",
  "apps/DaemonSet",
  "apps/ReplicaSet",
  "batch/Job",
  "jobset.x-k8s.io/JobSet",
  "kubeflow.org/PyTorchJob",
  "argoproj.io/Rollout",
]

// Work screens that can be opened directly from a list row's menu (names of values of
// useDetailWorks)
export function rowWorksOf(kind: ResourceKind): RowWork[] {
  return isSameKind(kind, NODE_KIND)
    ? [{ id: "drain", label: "Drain check" }]
    : []
}

// Tabs that can be opened directly from a list row. Decided before reading details, so by kind
// alone.
export function rowTabsOf(kind: ResourceKind): DetailTab[] {
  if (isSameKind(kind, POD_KIND))
    return ["logs", "events", "yaml", "terminal", "ports"]
  const forward: DetailTab[] = canForward(kind) ? ["ports"] : []
  return LOG_KINDS.includes(`${kind.group}/${kind.kind}`)
    ? ["logs", "events", "yaml", ...forward]
    : ["events", "yaml", ...forward]
}
