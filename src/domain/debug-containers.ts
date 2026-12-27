// Ephemeral containers added by Debug (including kubectl debug) that remain on the Pod.
import { isRecord, list, record, text } from "@/domain/json"

export const DEBUG_CONTAINERS_COLUMN = "Debug containers"

export interface DebugContainer {
  name: string
  // unknown means the kubelet has not yet written the state.
  state: "running" | "waiting" | "ended" | "unknown"
}

export function debugContainersOf(pod: unknown): DebugContainer[] {
  const { spec, status } = record(pod)
  const statuses = list(record(status).ephemeralContainerStatuses).filter(
    isRecord,
  )
  return list(record(spec).ephemeralContainers)
    .filter(isRecord)
    .map(({ name }) => {
      const state = record(
        statuses.find((status) => status.name === name)?.state,
      )
      return {
        name: text(name),
        state: isRecord(state.running)
          ? "running"
          : isRecord(state.terminated)
            ? "ended"
            : isRecord(state.waiting)
              ? "waiting"
              : "unknown",
      }
    })
}

// The list column text, such as "2 (1 running)" or "1 (none running)". Empty for Pods with none
// added.
export function debugContainersText(containers: DebugContainer[]): string {
  const count = (state: DebugContainer["state"]) =>
    containers.filter((container) => container.state === state).length
  if (containers.length === 0) return ""
  const [running, unknown] = [count("running"), count("unknown")]
  const parts = [
    ...(running > 0 ? [`${running} running`] : []),
    ...(unknown > 0
      ? [unknown === containers.length ? "state unknown" : `${unknown} unknown`]
      : []),
  ]
  return `${containers.length} (${parts.join(", ") || "none running"})`
}
