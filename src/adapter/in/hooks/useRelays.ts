import { use, useEffect, useLayoutEffect, useRef, useState } from "react"
import { PortForwardsContext } from "@/adapter/in/hooks/usePortForwards"
import { mayHaveApplied } from "@/domain/change"
import { errorMessage } from "@/domain/error-text"
import { list, record, text } from "@/domain/json"
import { portInUseText } from "@/domain/port-forward"
import { RELAY_PORT, type RelayRequest, relayGoneAt } from "@/domain/relay"
import { POD_KIND } from "@/domain/resource"
import { JOB_KIND } from "@/domain/workload-events"
import type { ClusterApi } from "@/port/cluster-api"

// Relays started in this tab to hosts reachable from the cluster. Kept until the Job has been
// deleted.
export interface RelayEntry {
  id: string
  namespace: string
  // Name of the Job.
  name: string
  uid: string
  holdId: number | null
  host: string
  port: number
  // Time it stops by deadline and disappears even if it cannot be deleted.
  goneAt: number
  // creating is while waiting for the response to creating the Job, starting until the Pod runs and
  // the forward starts, ready while usable, stopping while waiting for the delete response,
  // checking while checking whether Rust deleted it after read-only or disconnect, left that its
  // removal could not be verified, unconfirmed that its creation could not be verified, failed that
  // it could not be created.
  state:
    | "creating"
    | "starting"
    | "ready"
    | "stopping"
    | "checking"
    | "left"
    | "unconfirmed"
    | "failed"
  // Reason it is waiting for the Pod to start running. Empty if none.
  waiting: string
  // Reason it could not start or could not be deleted.
  error: string
  // The local port was in use. It can be restarted with a free number.
  portInUse: boolean
  pod: { name: string; uid: string } | null
  forwardId: number | null
  localPort: number | null
}

const POD_FIELDS = [
  "metadata/uid",
  "metadata/name",
  "status/phase",
  "status/reason",
  "status/message",
  "status/conditions",
  "status/containerStatuses",
]

const POLL_MS = 1_500

// Number of reads to check whether it is gone after becoming read-only.
const CHECKS = 10

// Whether the Pod is running, the reason it is not yet running, or the reason it ended.
function podProgress(pod: unknown): {
  state: "running" | "waiting" | "ended"
  reason: string
} {
  const status = record(record(pod).status)
  const container = record(record(list(status.containerStatuses)[0]).state)
  const { running, waiting, terminated } = container
  if (status.phase === "Failed" || status.phase === "Succeeded" || terminated) {
    const ended = record(terminated)
    return {
      state: "ended",
      reason:
        text(ended.message) ||
        text(status.message) ||
        text(ended.reason) ||
        text(status.reason) ||
        "The relay ended.",
    }
  }
  if (running) return { state: "running", reason: "" }
  const held = record(waiting)
  const unscheduled = list(status.conditions)
    .map(record)
    .find(({ type, status }) => type === "PodScheduled" && status === "False")
  return {
    state: "waiting",
    reason:
      [text(held.reason), text(held.message)].filter(Boolean).join(": ") ||
      text(unscheduled?.message),
  }
}

// Relays are held by the tab, so that the names of remaining Jobs keep being shown even after the
// pane is closed or another screen is opened. For both creation and deletion, Rust checks whether
// writing is allowed.
export function useRelays(
  api: Pick<
    ClusterApi,
    | "createRelay"
    | "releaseTemporaryPod"
    | "deleteObject"
    | "readObject"
    | "readObjects"
    | "startPortForward"
    | "stopPortForward"
  >,
  connectionId: string,
  readOnly: boolean,
  nameOf: (connectionId: string) => string,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const [relays, setRelays] = useState<RelayEntry[]>([])
  const { forwards } = use(PortForwardsContext)
  // Sees whether it was stopped while waiting, without waiting for a re-render.
  const latest = useRef(relays)
  const latestForwards = useRef(forwards)
  latestForwards.current = forwards
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const put = (make: (current: RelayEntry[]) => RelayEntry[]) => {
    latest.current = make(latest.current)
    if (mounted.current) setRelays(latest.current)
  }
  const update = (id: string, next: Partial<RelayEntry>) =>
    put((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, ...next } : entry)),
    )
  const drop = (id: string) =>
    put((current) => current.filter((entry) => entry.id !== id))
  const find = (id: string) => latest.current.find((entry) => entry.id === id)
  const release = (holdId: number | null) => {
    if (holdId !== null) void api.releaseTemporaryPod(connectionId, holdId)
  }
  const stopForward = ({ forwardId }: RelayEntry) => {
    if (forwardId !== null) void api.stopPortForward(forwardId).catch(() => {})
  }

  // Reads until the Job that Rust should have deleted is gone.
  const confirmGone = async (id: string) => {
    let error = ""
    for (let at = 0; at < CHECKS && mounted.current; at += 1) {
      const entry = find(id)
      if (entry?.state !== "checking") return
      try {
        const read = await api.readObject(
          connectionId,
          { kind: JOB_KIND, namespace: entry.namespace, name: entry.name },
          ["metadata/uid"],
        )
        if (
          read.kind === "refused"
            ? read.code === 404
            : text(record(record(read.object).metadata).uid) !== entry.uid
        )
          return drop(id)
        error = read.kind === "refused" ? read.error : ""
      } catch (cause) {
        error = errorMessage(cause)
      }
      await wait(POLL_MS)
    }
    if (find(id)?.state === "checking") update(id, { state: "left", error })
  }

  // When made read-only, Rust deletes the Job. The local port is closed too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only once when it becomes read-only
  useLayoutEffect(() => {
    if (!readOnly) return
    for (const entry of latest.current) {
      if (entry.state !== "starting" && entry.state !== "ready") continue
      stopForward(entry)
      update(entry.id, { state: "checking", holdId: null, error: "" })
      void confirmGone(entry.id)
    }
  }, [readOnly])

  const forward = async (id: string, localPort: number | null) => {
    const entry = find(id)
    if (entry?.state !== "starting" || !entry.pod) return
    update(id, { error: "", portInUse: false })
    try {
      const outcome = await api.startPortForward(connectionId, {
        namespace: entry.namespace,
        target: { kind: "/Pod", name: entry.pod.name },
        port: RELAY_PORT,
        localPort,
      })
      const now = find(id)
      if (outcome.kind === "started") {
        const { id: forwardId, localPort } = outcome.forward
        // If stopped while waiting, also closes the port that was opened.
        if (now?.state === "starting")
          update(id, { state: "ready", waiting: "", forwardId, localPort })
        else void api.stopPortForward(forwardId).catch(() => {})
        return
      }
      if (outcome.kind === "failed") {
        update(id, { error: outcome.error })
        return
      }
      const other = latestForwards.current.find(
        (one) => one.localPort === outcome.localPort,
      )
      update(id, {
        portInUse: true,
        error: portInUseText(
          outcome.localPort,
          other
            ? { forward: other, cluster: nameOf(other.connectionId) }
            : null,
        ),
      })
    } catch (cause) {
      update(id, { error: errorMessage(cause) })
    }
  }

  // Reads until the Pod starts running, then starts the forward. Reasons such as failing to pull
  // the image are shown while waiting.
  const follow = async (id: string, localPort: number | null) => {
    while (mounted.current) {
      const entry = find(id)
      if (entry?.state !== "starting") return
      let next: Partial<RelayEntry> = {}
      try {
        const read = await api.readObjects(connectionId, POD_KIND, {
          namespace: entry.namespace,
          labelSelector: `batch.kubernetes.io/job-name=${entry.name}`,
          fields: POD_FIELDS,
        })
        if (read.kind === "refused") {
          if (!read.retryable) return update(id, { error: read.error })
          next = { waiting: read.error }
        } else {
          const [row] = read.table.rows
          const progress = row && podProgress(row.object)
          if (progress?.state === "ended")
            return update(id, { waiting: "", error: progress.reason })
          if (progress?.state === "running") {
            const { name, uid } = record(record(row.object).metadata)
            update(id, {
              waiting: "",
              pod: { name: text(name) || row.name, uid: text(uid) },
            })
            return forward(id, localPort)
          }
          next = { waiting: progress?.reason ?? "" }
        }
      } catch (cause) {
        return update(id, { error: errorMessage(cause) })
      }
      update(id, next)
      await wait(POLL_MS)
    }
  }

  const stop = async (id: string) => {
    const entry = find(id)
    if (!entry || !["starting", "ready", "left"].includes(entry.state)) return
    update(id, { state: "stopping", error: "", waiting: "" })
    stopForward(entry)
    const { namespace, name, uid } = entry
    try {
      const outcome = await api.deleteObject(
        connectionId,
        { kind: JOB_KIND, namespace, name, uid },
        { purpose: "delete", propagation: "background" },
      )
      if (
        outcome.kind === "done" ||
        (outcome.kind === "rejected" && outcome.replaced)
      ) {
        release(entry.holdId)
        drop(id)
      } else
        update(id, {
          state: "left",
          forwardId: null,
          error: errorMessage(outcome.error),
        })
    } catch (cause) {
      update(id, {
        state: "left",
        forwardId: null,
        error: errorMessage(cause),
      })
    }
  }

  // If only the local port is closed with Stop in the forward list, also deletes the Job.
  const listed = useRef(new Set<number>())
  // biome-ignore lint/correctness/useExhaustiveDependencies: checks only when the list changes
  useEffect(() => {
    const ids = new Set(forwards.map(({ id }) => id))
    for (const { id, state, forwardId } of latest.current) {
      if (state !== "ready" || forwardId === null) continue
      if (ids.has(forwardId)) listed.current.add(forwardId)
      else if (listed.current.has(forwardId)) void stop(id)
    }
  }, [forwards, relays])

  const made = useRef(0)
  return {
    relays,
    // Returns empty if created, otherwise the reason.
    start: async (
      request: RelayRequest & { localPort: number | null },
      manifest: Record<string, unknown>,
      // Whether the requesting pane can still show the reason it could not be created. If not, it
      // is kept on the tab's row.
      showsError: () => boolean,
    ): Promise<string> => {
      const { host, port, namespace, hours, localPort } = request
      const id = `relay ${++made.current}`
      const nothingCreated = (reason: string) => {
        if (showsError()) drop(id)
        else update(id, { state: "failed", error: reason })
        return `Nothing was created: ${reason}`
      }
      put((current) => [
        ...current,
        {
          id,
          namespace,
          name: text(record(manifest.metadata).name),
          uid: "",
          holdId: null,
          host,
          port,
          goneAt: relayGoneAt(Date.now(), hours),
          state: "creating",
          waiting: "",
          error: "",
          portInUse: false,
          pod: null,
          forwardId: null,
          localPort: null,
        },
      ])
      try {
        const { outcome, holdId } = await api.createRelay(
          connectionId,
          manifest,
        )
        if (outcome.kind === "done") {
          const uid = text(record(record(outcome.object).metadata).uid)
          if (holdId === null) {
            update(id, { uid, state: "checking" })
            void confirmGone(id)
          } else {
            update(id, { uid, holdId, state: "starting" })
            void follow(id, localPort)
          }
          return ""
        }
        const reason = errorMessage(outcome.error)
        if (outcome.kind === "unanswered" || mayHaveApplied(outcome.code)) {
          update(id, { state: "unconfirmed", error: reason })
          return ""
        }
        return nothingCreated(reason)
      } catch (cause) {
        return nothingCreated(errorMessage(cause))
      }
    },
    stop: (id: string) => void stop(id),
    onFreePort: (id: string) => void forward(id, null),
    // Removes only the row. The cleanup registration remains, and Rust deletes again on disconnect
    // any Job that could not be deleted.
    dismiss: drop,
  }
}

export type Relays = ReturnType<typeof useRelays>
