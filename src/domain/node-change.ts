// Requests that change a Node: cordon, and the out-of-service taint put on a stopped Node.
import type { ObjectChange } from "@/domain/change"
import { list, record } from "@/domain/json"

// spec.unschedulable may be absent and cannot be used for a json test. Neither changes anything if
// already in that state.
export const cordonChange = (cordoned: boolean): ObjectChange => ({
  patch: { type: "merge", body: { spec: { unschedulable: cordoned || null } } },
})

export const OUT_OF_SERVICE = {
  key: "node.kubernetes.io/out-of-service",
  value: "nodeshutdown",
  effect: "NoExecute",
}

const taintsOf = (node: unknown) => list(record(record(node).spec).taints)

const isOutOfServiceTaint = (taint: unknown) =>
  record(taint).key === OUT_OF_SERVICE.key

export const isOutOfService = (node: unknown): boolean =>
  taintsOf(node).some(isOutOfServiceTaint)

// Taints are replaced as a whole array, so the array as read is matched. On a Node with none,
// nothing can be matched, and only the resourceVersion the caller passes protects it.
export function outOfServiceChange(
  node: unknown,
  marked: boolean,
): ObjectChange {
  const taints = taintsOf(node)
  const rest = taints.filter((taint) => !isOutOfServiceTaint(taint))
  const next = marked ? [...rest, OUT_OF_SERVICE] : rest
  return {
    patch: {
      type: "json",
      body: [
        next.length > 0
          ? { op: "add", path: "/spec/taints", value: next }
          : { op: "remove", path: "/spec/taints" },
      ],
    },
    expect:
      taints.length > 0 ? [{ pointer: "/spec/taints", value: taints }] : [],
  }
}
