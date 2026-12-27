// Probe settings and grace, and the first process user, shown inside an opened container row. All
// decided only from the body already read.
import { formatElapsed } from "@/domain/format"
import { isRecord, list, record, text } from "@/domain/json"
import { readyWithinText } from "@/domain/pod-startup"
import { PROBE_FIELDS, probeSettings } from "@/domain/pod-trouble"
import { podSpecOf } from "@/domain/references"

export interface ContainerFact {
  label: string
  lines: string[]
}

// Fields per container name (the API name). Empty for kinds without a Pod definition.
export function containerFactsOf(
  object: unknown,
): ReadonlyMap<string, ContainerFact[]> {
  const spec = podSpecOf(object)
  const pod = record(object).kind === "Pod" ? object : null
  return new Map(
    ["initContainers", "containers", "ephemeralContainers"].flatMap((group) =>
      list(spec?.[group])
        .filter(isRecord)
        .map((container): [string, ContainerFact[]] => {
          const sidecar =
            group === "initContainers" && container.restartPolicy === "Always"
          return [
            text(container.name),
            [
              // Ordinary init containers and containers added by Debug cannot have probes.
              ...(group === "containers" || sidecar
                ? [
                    {
                      label: "Probes",
                      lines: probeLines(record(spec), container, pod),
                    },
                  ]
                : []),
              ...(pod
                ? [
                    {
                      label: "Initial user",
                      lines: userLines(record(spec), container, pod, group),
                    },
                  ]
                : []),
            ],
          ]
        }),
    ),
  )
}

function probeLines(
  spec: Record<string, unknown>,
  container: Record<string, unknown>,
  pod: unknown,
): string[] {
  const probes = (["Startup", "Liveness", "Readiness"] as const).flatMap(
    (kind) => {
      const probe = container[PROBE_FIELDS[kind]]
      return isRecord(probe) ? [{ kind, probe }] : []
    },
  )
  const killing = probes.find(({ kind }) => kind !== "Readiness")
  const kept = "No probe restarts this container."
  if (probes.length === 0) return [`Not set. ${kept}`]
  // A reference value. No judgment against the grace is attached (readiness decides Ready, and a
  // different probe decides restarts).
  const actual = readyWithinText(pod, text(container.name))
  const stops =
    (text(container.restartPolicy) || text(spec.restartPolicy)) === "Never"
  return [
    ...probes.map(({ kind, probe }) => `${kind}: ${probeSettings(probe)}`),
    killing
      ? `${stops ? "Stopped" : "Restarted"} if startup takes longer than about ${formatElapsed(graceOf(killing.probe) * 1000)}`
      : kept,
    ...(actual ? [actual] : []),
  ]
}

// The approximate seconds until a probe that never succeeds stops the container. Omitted values are
// filled with API defaults.
function graceOf(probe: Record<string, unknown>): number {
  const value = (key: string, fallback: number) => {
    const found = probe[key]
    return typeof found === "number" ? found : fallback
  }
  return (
    value("initialDelaySeconds", 0) +
    value("periodSeconds", 10) * value("failureThreshold", 3)
  )
}

const STATUS_KEYS: Record<string, string> = {
  initContainers: "initContainerStatuses",
  containers: "containerStatuses",
  ephemeralContainers: "ephemeralContainerStatuses",
}

function userLines(
  spec: Record<string, unknown>,
  container: Record<string, unknown>,
  pod: unknown,
  group: string,
): string[] {
  const own = record(container.securityContext)
  const shared = record(spec.securityContext)
  // The value the manifest sets and where. The container setting takes precedence over the Pod
  // setting.
  const written = (key: string) =>
    typeof own[key] === "number"
      ? { value: own[key], where: "set on the container" }
      : typeof shared[key] === "number"
        ? { value: shared[key], where: "set on the pod" }
        : null
  const status = list(record(record(pod).status)[STATUS_KEYS[group]]).find(
    (status) => record(status).name === container.name,
  )
  const user = record(record(record(status).user).linux)
  const { uid, gid } = user
  const ids = [
    ["UID", uid, written("runAsUser")],
    ["GID", gid, written("runAsGroup")],
  ] as const
  if (typeof uid !== "number" || typeof gid !== "number")
    return [
      ...ids.map(
        ([label, , given]) =>
          `${label} ${given ? `${given.value} (${given.where})` : "not set in the manifest"}`,
      ),
      "The status does not report the user, so the actual user can't be determined.",
    ]
  const groups = list(user.supplementalGroups).map((id) => {
    const from = [
      ...(id === gid ? ["primary group"] : []),
      ...(id === shared.fsGroup ? ["fsGroup"] : []),
      ...(list(shared.supplementalGroups).includes(id)
        ? ["supplementalGroups"]
        : []),
    ]
    return `${id} (${from.join(", ") || "not set in the manifest"})`
  })
  return [
    ...ids.map(([label, value, given]) =>
      given === null
        ? `${label} ${value} (not set in the manifest)`
        : given.value === value
          ? `${label} ${value} (${given.where})`
          : `${label} ${value} (${given.value} is ${given.where})`,
    ),
    ...(groups.length > 0
      ? [`Supplementary groups: ${groups.join(", ")}`]
      : []),
  ]
}
