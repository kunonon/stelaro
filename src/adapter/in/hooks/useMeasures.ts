import { useState } from "react"
import { heldRefusal, heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { runOnce } from "@/adapter/in/hooks/run-once"
import { EXEC_NEED } from "@/adapter/in/hooks/useDetailAccess"
import type { DetailAction } from "@/adapter/in/hooks/useDetailActions"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useMeasure } from "@/adapter/in/hooks/useMeasure"
import type { UsedBySection } from "@/adapter/in/hooks/useUsedBy"
import type { AccessNeed } from "@/domain/access"
import { type Probe, type RunOutcome, STOP_TEXT } from "@/domain/container-run"
import {
  limitedContainers,
  readThrottling,
  type Throttling,
} from "@/domain/cpu-throttling"
import {
  type ClaimMount,
  claimMounts,
  isRunning,
  lastMountRead,
  type MountUsage,
  type PodDiskLines,
  podDiskLines,
  readMountUsage,
  runningContainers,
} from "@/domain/disk-usage"
import { record, text } from "@/domain/json"
import {
  type ListeningPorts,
  readListeningPorts,
} from "@/domain/listening-ports"
import { defaultContainerOf, eventUidOf, uidOf } from "@/domain/overview"
import { podClaimsOf } from "@/domain/pod-volumes"
import {
  isSameKind,
  PERSISTENT_VOLUME_CLAIM_KIND,
  POD_KIND,
} from "@/domain/resource"
import { podsUsing } from "@/domain/storage"

// Whether a Pod or a PersistentVolumeClaim is open, what is needed is permission to run commands in
// a Pod.
export const POD_EXEC_NEED: AccessNeed = {
  ...EXEC_NEED,
  on: { group: POD_KIND.group, plural: POD_KIND.plural },
}

const BLOCK =
  "This claim is a block volume with no file system, so there is nothing to measure."

export interface ClaimUsageLine extends MountUsage {
  claim: string
  // The container that was measured. Empty if it could not be measured.
  container: string
  path: string
}

export interface ClaimUsage {
  at: number
  pod: string
  lines: ClaimUsageLine[]
  // Reason not a single one could be measured.
  error: string
}

type Measure = (
  pod: { name: string; uid: string },
  container: string,
  probe: Probe,
  signal: AbortSignal,
) => Promise<RunOutcome>

// Measures once per PersistentVolumeClaim in one of the containers mounting it. Those of the same
// container are done together in one run; if the container has no df or sh, measures in the next
// container mounting the same one. An unresponsive volume will not respond from another container
// either, so it is not repeated, and the others not yet measured are measured.
async function measureClaims(
  names: readonly string[],
  mounts: readonly ClaimMount[],
  run: (container: string, probe: Probe) => Promise<RunOutcome>,
): Promise<ClaimUsageLine[]> {
  const empty = { container: "", path: "", used: "", inodes: "" }
  const why = (claim: string) => {
    const own = mounts.filter((mount) => mount.claim === claim)
    if (own.length === 0)
      return "No running container in this pod mounts this claim."
    // Leaving it empty would mean it was measured. It is replaced when measured or canceled.
    return own.every(({ path }) => path === "") ? BLOCK : "Not measured."
  }
  const lines = new Map<string, ClaimUsageLine>(
    names.map((claim) => [claim, { ...empty, claim, error: why(claim) }]),
  )
  let left = mounts.filter(({ path }) => path !== "")
  while (left.length > 0) {
    const { container } = left[0]
    const here = left.filter((mount) => mount.container === container)
    const outcome = await run(container, {
      kind: "diskUsage",
      paths: here.map(({ path }) => path),
    })
    here.forEach((mount, at) => {
      lines.set(mount.claim, { ...mount, ...readMountUsage(outcome, at) })
    })
    left = left.filter(({ claim }) => lines.get(claim)?.error !== "")
    if (outcome.kind !== "stopped") {
      left = left.filter((mount) => mount.container !== container)
      continue
    }
    const { reason, stdout } = outcome
    if (reason !== "timedOut" && reason !== "lost") {
      // Cancellation and disconnection. Those not yet measured get the same reason.
      for (const { claim } of left)
        if (!here.some((mount) => mount.claim === claim))
          lines.set(claim, { ...empty, claim, error: STOP_TEXT[reason] })
      break
    }
    // If reading had not even started, what does not respond is the container, not the volume.
    const stuck =
      reason === "timedOut" ? here[lastMountRead(stdout)]?.claim : undefined
    left = left.filter((mount) =>
      stuck === undefined
        ? mount.container !== container
        : mount.claim !== stuck,
    )
  }
  return names.flatMap((name) => lines.get(name) ?? [])
}

// Value measured once, only when clicked, in the container or by the kubelet. null for anything
// other than a Pod or PersistentVolumeClaim. It changes nothing, so it can be used in read-only
// too. Cancels on moving to another resource or closing the pane.
export function useMeasures(
  {
    api,
    connectionId,
    target,
    object,
    refusals,
    reconnects,
    brief,
  }: DetailContext,
  usedBy: UsedBySection | null,
) {
  const isPod = isSameKind(target.kind, POD_KIND)
  const isClaim = isSameKind(target.kind, PERSISTENT_VOLUME_CLAIM_KIND)
  const uid = uidOf(object)
  const slot = JSON.stringify([connectionId, target.kind.plural, uid])
  const ports = useMeasure<{
    at: number
    container: string
    read: ListeningPorts
  }>(slot)
  const throttling = useMeasure<Throttling & { at: number }>(slot)
  const usage = useMeasure<ClaimUsage>(slot)
  const disk = useMeasure<{
    at: number
    lines: PodDiskLines | null
    error: string
  }>(slot)
  // The chosen container to read in and Pod to measure.
  const [chosen, setChosen] = useState({ slot, container: "", pod: "" })
  const choice =
    chosen.slot === slot ? chosen : { slot, container: "", pod: "" }
  if (!isPod && !isClaim) return null

  const namespace = target.namespace ?? ""
  const measure: Measure = (pod, container, probe, signal) =>
    runOnce(signal, () =>
      api.measureContainer(
        connectionId,
        { namespace, pod: pod.name, uid: pod.uid, container },
        probe,
        signal,
      ),
    )
  const self = { name: target.name, uid }
  const running = isPod ? runningContainers(object) : []
  const unread =
    uid === ""
      ? `This ${isPod ? "pod" : "claim"} has not been read yet`
      : isPod && running.length === 0
        ? "No container of this pod is running"
        : null

  // While measuring, the same button becomes cancel. The button is not swapped out, so focus also
  // stays.
  const action = (
    id: string,
    section: DetailAction["section"],
    labels: { idle: string; cancel: string },
    entry: { busy: string },
    needs: AccessNeed,
    disabled: string | null,
    select: () => void,
    cancel: () => void,
  ): DetailAction => ({
    id,
    section,
    group: "inspect",
    primary: false,
    changes: false,
    ...(entry.busy
      ? {
          label: labels.cancel,
          disabled:
            entry.busy === "stopping" ? "Stopping it in the container" : null,
          select: cancel,
        }
      : { label: labels.idle, disabled, needs, select }),
  })

  const readable = running.includes(choice.container)
    ? choice.container
    : running.includes(defaultContainerOf(object))
      ? defaultContainerOf(object)
      : (running[0] ?? "")

  const claimNames = isPod
    ? [...new Set(podClaimsOf(object).map(({ claim }) => claim))]
    : [target.name]
  const users = isClaim
    ? podsUsing(target.name, (usedBy?.pods ?? []).filter(isRunning))
        .filter(({ deleting }) => !deleting)
        .map(({ name }) => name)
    : []
  const user = users.includes(choice.pod) ? choice.pod : (users[0] ?? "")

  const measureUsage = async (signal: AbortSignal): Promise<ClaimUsage> => {
    const failed = (error: string) => ({
      at: Date.now(),
      pod: user,
      lines: [],
      error,
    })
    let pod = object
    if (isClaim) {
      const read = await api
        .readObject(connectionId, { kind: POD_KIND, namespace, name: user })
        .catch((cause) => ({ kind: "refused" as const, error: String(cause) }))
      if (read.kind === "refused")
        return failed(`Could not read pod ${user}: ${brief(read.error)}`)
      if (signal.aborted) return failed("Cancelled.")
      pod = read.object
    }
    const claims = podClaimsOf(pod).filter(({ claim }) =>
      claimNames.includes(claim),
    )
    const name = isClaim ? user : target.name
    const lines = await measureClaims(
      claimNames,
      claimMounts(pod, claims),
      (container, probe) =>
        measure({ name, uid: uidOf(pod) }, container, probe, signal),
    )
    return { at: Date.now(), pod: name, lines, error: "" }
  }

  const { nodeName } = record(record(object).spec)
  const node = text(nodeName)
  const diskKey = `kubelet stats of ${node}`
  const refused = isPod ? heldRefusal(refusals, reconnects, diskKey) : null
  const limited = isPod ? limitedContainers(object) : []

  const actions: DetailAction[] = [
    ...(isPod
      ? [
          action(
            "check-ports",
            "ports",
            { idle: "Check listening ports", cancel: "Cancel check" },
            ports.of(""),
            EXEC_NEED,
            unread,
            () =>
              ports.start("", async (signal) => {
                const outcome = await measure(
                  self,
                  readable,
                  { kind: "listeningPorts" },
                  signal,
                )
                return {
                  at: Date.now(),
                  container: readable,
                  read: readListeningPorts(outcome),
                }
              }),
            () => ports.cancel(""),
          ),
          ...limited.map((container) =>
            action(
              `throttling-${container}`,
              "resources",
              {
                idle:
                  limited.length > 1
                    ? `Measure throttling of ${container}`
                    : "Measure throttling",
                cancel:
                  limited.length > 1
                    ? `Cancel measuring ${container}`
                    : "Cancel measuring",
              },
              throttling.of(container),
              EXEC_NEED,
              unread,
              () =>
                throttling.start(container, async (signal) => ({
                  ...readThrottling(
                    await measure(
                      self,
                      container,
                      { kind: "cpuThrottling" },
                      signal,
                    ),
                  ),
                  at: Date.now(),
                })),
              () => throttling.cancel(container),
            ),
          ),
          // It only reads the kubelet, so permission to run in a container is not needed. There is
          // nothing to cancel either.
          {
            id: "disk-usage",
            section: "resources",
            group: "inspect",
            primary: false,
            changes: false,
            label: "Read disk usage",
            disabled: disk.of("").busy
              ? "Reading from the kubelet"
              : (unread ??
                (refused === null
                  ? null
                  : `${refused}. If your access changed, press Refresh.`)),
            select: () =>
              disk.start("", async () => {
                const outcome = await heldRefusals(refusals, reconnects)(
                  diskKey,
                  () =>
                    api.podDiskUsage(connectionId, node, [
                      ...new Set([uid, eventUidOf(object)]),
                    ]),
                )
                const lines =
                  outcome.kind === "read"
                    ? podDiskLines(outcome.pod, object)
                    : null
                return {
                  at: Date.now(),
                  lines,
                  error:
                    outcome.kind === "refused"
                      ? brief(outcome.error)
                      : lines
                        ? ""
                        : "The kubelet did not report this pod.",
                }
              }),
          } satisfies DetailAction,
        ]
      : []),
    ...(isClaim || claimNames.length > 0
      ? [
          action(
            "claim-usage",
            isPod ? "volumes" : "storage",
            { idle: "Read usage", cancel: "Cancel reading" },
            usage.of(""),
            isPod ? EXEC_NEED : POD_EXEC_NEED,
            unread ??
              (isClaim && user === ""
                ? usedBy?.pods
                  ? "No running pod uses this claim"
                  : usedBy?.podsNote || "The pods have not been read yet"
                : null),
            () => usage.start("", measureUsage),
            () => usage.cancel(""),
          ),
        ]
      : []),
  ]

  return {
    actions,
    ports: {
      ...ports.of(""),
      containers: running,
      container: readable,
      onContainerChange: (container: string) =>
        setChosen({ ...choice, container }),
      hostNetwork: record(record(object).spec).hostNetwork === true,
    },
    throttling: limited.map((container) => ({
      container,
      ...throttling.of(container),
    })),
    usage: {
      ...usage.of(""),
      pods: users,
      pod: user,
      onPodChange: (pod: string) => setChosen({ ...choice, pod }),
    },
    // A Pod that is not running cannot be measured, so no description is shown either.
    disk: running.length > 0 ? disk.of("") : null,
    refresh: undefined,
  }
}

export type MeasuresValue = NonNullable<ReturnType<typeof useMeasures>>
