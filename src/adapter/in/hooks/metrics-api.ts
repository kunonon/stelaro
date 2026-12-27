import { errorMessage } from "@/domain/error-text"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

const METRICS_VERSION = "metrics.k8s.io/v1beta1"
export const NODE_METRICS_KIND: ResourceKind = {
  group: "metrics.k8s.io",
  version: "v1beta1",
  plural: "nodes",
  kind: "NodeMetrics",
  namespaced: false,
  label: "Node metrics",
}

export const POD_METRICS_KIND: ResourceKind = {
  group: "metrics.k8s.io",
  version: "v1beta1",
  plural: "pods",
  kind: "PodMetrics",
  namespaced: true,
  label: "Pod metrics",
}

// Connections confirmed to have the usage API. Reading an absent API leaves a failure in the
// Operation Log.
const offered = new WeakMap<object, Set<string>>()

// Confirms once per connection that the usage API exists, then reads with go.
// So that it appears if metrics-server is installed later, it keeps checking without stopping while
// absent.
export async function readMetrics<T>(
  api: Pick<ClusterApi, "listApiResources">,
  connectionId: string,
  go: () => Promise<ReadOutcome<T>>,
): Promise<ReadOutcome<T>> {
  const known = offered.get(api) ?? new Set<string>()
  offered.set(api, known)
  if (!known.has(connectionId)) {
    const refused = (error: string) =>
      ({ kind: "refused", code: null, error, retryable: true }) as const
    try {
      if (!(await api.listApiResources(connectionId, METRICS_VERSION)))
        return refused(
          `the cluster does not serve ${METRICS_VERSION} (metrics-server may not be installed)`,
        )
    } catch (cause) {
      return refused(errorMessage(cause))
    }
    known.add(connectionId)
  }
  const outcome = await go()
  if (outcome.kind !== "refused" || outcome.code !== 404) return outcome
  // If it is removed while in use, check for its presence again from the next time.
  // A Node that just started also returns 404 until metrics-server measures it. It becomes readable
  // once measured, so keep re-reading.
  known.delete(connectionId)
  return { ...outcome, retryable: true }
}
