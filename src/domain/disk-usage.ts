// Usage per mount point measured with df, and the Pod disk usage measured by the kubelet.
import { measureProblem, type RunOutcome } from "@/domain/container-run"
import { isRecord, list, record, text } from "@/domain/json"
import { formatMemory } from "@/domain/usage"

// A mount point of one PersistentVolumeClaim.
export interface ClaimMount {
  claim: string
  container: string
  // Empty for block volumes (volumeDevices). They have no filesystem, so they cannot be measured.
  path: string
}

const listed = (value: unknown) => list(value).filter(isRecord)

// Names of the running containers (including those added by Debug).
export function runningContainers(pod: unknown): string[] {
  const status = record(record(pod).status)
  return [
    "containerStatuses",
    "initContainerStatuses",
    "ephemeralContainerStatuses",
  ].flatMap((key) =>
    listed(status[key]).flatMap(({ name, state }) =>
      isRecord(record(state).running) ? [text(name)] : [],
    ),
  )
}

// Mount points of PersistentVolumeClaims attached to running containers.
export function claimMounts(
  pod: unknown,
  claims: readonly { volume: string; claim: string }[],
): ClaimMount[] {
  const spec = record(record(pod).spec)
  const running = runningContainers(pod)
  const containers = [
    ...listed(spec.containers),
    ...listed(spec.initContainers),
  ].filter(({ name }) => running.includes(text(name)))
  return claims.flatMap(({ volume, claim }) =>
    containers.flatMap(({ name, volumeMounts, volumeDevices }) =>
      [...listed(volumeMounts), ...listed(volumeDevices)]
        .filter((mount) => mount.name === volume)
        .slice(0, 1)
        .map(({ mountPath }) => ({
          claim,
          container: text(name),
          path: text(mountPath),
        })),
    ),
  )
}

export const isRunning = (pod: unknown) =>
  record(record(pod).status).phase === "Running"

// The result for one mount point. If error is set, the rest is empty.
export interface MountUsage {
  used: string
  inodes: string
  error: string
}

const NOT_REPORTED = "Not reported"

const lastRow = (output: string) =>
  output
    .split("\n")
    .map((line) =>
      /\s(\d+|-)\s+(\d+|-)\s+(-?\d+|-)\s+(\d+%|-)\s+\/.*$/.exec(line),
    )
    .filter((found) => found !== null)
    .pop()

// The number of the mount point that DISK_USAGE in run.rs last started reading. -1 if it has not
// started on any.
export function lastMountRead(stdout: string): number {
  const started = stdout.match(/^@ \d+ /gm) ?? []
  return Number(started[started.length - 1]?.slice(2) ?? -1)
}

// Reads the result for the at-th mount point from the output of DISK_USAGE in run.rs.
export function readMountUsage(outcome: RunOutcome, at: number): MountUsage {
  const failed = (error: string) => ({ used: "", inodes: "", error })
  const stdout = outcome.kind === "notStarted" ? "" : outcome.stdout
  // From "@ 0 -k" to "= 0". If the end is missing, df has not responded.
  const part = (mode: string) =>
    new RegExp(`^@ ${at} ${mode}\\n([^]*?)^= (\\d+)$`, "m").exec(stdout)
  const [, space, code] = part("-k") ?? []
  if (space === undefined)
    return failed(
      measureProblem(outcome, "df") || "df did not report this mount.",
    )
  if (code === "126" || code === "127")
    return failed("This container has no df.")
  const row = lastRow(space)
  if (!row || row[1] === "-")
    return failed(
      space.trim().split("\n").pop() || "df did not report this mount.",
    )
  const [, inodes = ""] = part("-i") ?? []
  const nodes = lastRow(inodes)
  const bytes = (kibibytes: string) => formatMemory(Number(kibibytes) * 1024)
  return {
    used: `${bytes(row[2])} of ${bytes(row[1])} (${row[4]})`,
    // Filesystems without these counts (such as btrfs) return 0 or -.
    inodes:
      nodes && Number(nodes[1]) > 0 && nodes[4] !== "-"
        ? `${nodes[4]} of ${Number(nodes[1]).toLocaleString("en-US")}`
        : NOT_REPORTED,
    error: "",
  }
}

export interface PodDiskLines {
  containers: {
    name: string
    writable: string
    logs: string
    request: string
    limit: string
  }[]
  emptyDirs: { name: string; used: string; limit: string }[]
  total: string
}

const amount = (value: unknown) => {
  const { usedBytes } = record(value)
  return typeof usedBytes === "number" ? formatMemory(usedBytes) : NOT_REPORTED
}

// Lines up the kubelet response (pod_disk_usage) with the ephemeral-storage settings of the Pod
// itself. Null if the response does not include that Pod.
export function podDiskLines(
  usage: unknown,
  pod: unknown,
): PodDiskLines | null {
  if (!isRecord(usage)) return null
  const spec = record(record(pod).spec)
  const measured = (key: string, name: unknown) =>
    listed(usage[key]).find((entry) => entry.name === name)
  const given = [...listed(spec.containers), ...listed(spec.initContainers)]
  const names = new Set([
    ...given.map(({ name }) => text(name)),
    ...listed(usage.containers).map(({ name }) => text(name)),
  ])
  return {
    containers: [...names].flatMap((name) => {
      const found = measured("containers", name)
      // The kubelet does not return amounts for finished init containers.
      if (!found) return []
      const resources = record(
        given.find((entry) => entry.name === name)?.resources,
      )
      const asked = (key: string) =>
        text(record(resources[key])["ephemeral-storage"]) || "—"
      return [
        {
          name,
          writable: amount(found.rootfs),
          logs: amount(found.logs),
          request: asked("requests"),
          limit: asked("limits"),
        },
      ]
    }),
    emptyDirs: listed(spec.volumes)
      .filter(({ emptyDir }) => isRecord(emptyDir))
      .map(({ name, emptyDir }) => {
        const { medium, sizeLimit } = record(emptyDir)
        return {
          // tmpfs uses memory, not disk.
          name: medium === "Memory" ? `${text(name)} (in memory)` : text(name),
          used: amount(measured("volume", name)),
          limit: text(sizeLimit) || "—",
        }
      }),
    total: amount(usage["ephemeral-storage"]),
  }
}
