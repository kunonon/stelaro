import { formatTerm } from "@/domain/search-query"
import type { ConnectionTarget } from "@/domain/tabs"

// The connection passed when launching from a terminal. It only opens a cluster picker tab;
// connecting happens after the user presses Connect. kubeconfig is null if it is this app's
// standard path. It can also be multiple files joined by the same separator as KUBECONFIG.
export interface LaunchRequest {
  kubeconfig: string | null
  // current-context if null.
  context: string | null
  // The namespace shown first after connecting. Null if not written.
  namespace: string | null
}

// Of the passed connections, the one preselected in the cluster picker. Null if no context is
// written (lets current-context be chosen).
export function launchTarget(launch: LaunchRequest): ConnectionTarget | null {
  const { kubeconfig, context } = launch
  if (context === null) return null
  return {
    source:
      kubeconfig === null
        ? { kind: "default" }
        : { kind: "file", path: kubeconfig, seal: null },
    context,
    fingerprint: null,
    awsProfile: null,
  }
}

// Whether it is the passed connection. If the user chooses another connection in the cluster
// picker, the namespace is not used.
export function isLaunched(
  { kubeconfig, context }: LaunchRequest,
  target: Pick<ConnectionTarget, "context"> & {
    source: { kind: string; path?: string | null }
  },
): boolean {
  const { source } = target
  const same =
    kubeconfig === null
      ? source.kind === "default"
      : source.kind === "file" && source.path === kubeconfig
  return same && (context === null || context === target.context)
}

// The search right after connecting. Adds the passed namespace to the default search (kind=Pod).
export const launchSearch = (namespace: string): string =>
  `${formatTerm("kind", "Pod")} ${formatTerm("namespace", namespace)} `
