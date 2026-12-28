import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import type { ChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { PROGRESS_FAST_MS, useProgress } from "@/adapter/in/hooks/useProgress"
import { DISRUPTION_BUDGET } from "@/domain/applied"
import type { HeldChange, QueuedChange } from "@/domain/change"
import {
  type Drain,
  type DrainPlan,
  type DrainPod,
  drainLine,
  drainProgress,
  sentPods,
} from "@/domain/drain-plan"
import { errorText } from "@/domain/error-text"
import {
  EVICTION_BUDGET_FIELDS,
  type EvictionCheck,
  evictionCheck,
  evictionOutcome,
  isBudgetRefusal,
} from "@/domain/eviction"
import { parseForbidden } from "@/domain/forbidden"
import { cordonChange } from "@/domain/node-change"
import { inGrace, NODE_POD_FIELDS, onNode } from "@/domain/node-pods"
import { uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import { NODE_KIND, POD_KIND, type ResourceTable } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

type ListOutcome = ReadOutcome<{ table: ResourceTable }>

const EMPTY: ListOutcome = {
  kind: "read",
  readAt: 0,
  table: { columns: [], rows: [], truncated: false },
}

// Time before resending when the same Pod was rejected, even if the PodDisruptionBudget values do
// not change.
const RESEND_MS = 30_000
// Upper limit of the interval, which doubles with each consecutive rejection.
const RESEND_MAX_MS = 5 * 60_000

// Whether to wait until a list that could not be read can be read. Without permission, waiting will
// not make it readable, so proceeds on the API server's answers alone.
const isWaitable = (outcome: ListOutcome) =>
  outcome.kind === "refused" && outcome.code !== 403

const listedOf = (outcome: ListOutcome) =>
  outcome.kind === "read"
    ? {
        items: outcome.table.rows.map(({ object }) => object),
        error: "",
        truncated: outcome.table.truncated,
      }
    : { items: null, error: outcome.error, truncated: false }

const without = (map: ReadonlyMap<string, string>, key: string) =>
  new Map([...map].filter(([at]) => at !== key))

// Process that empties a Node. A cluster tab holds only one, and it continues even when the pane is
// closed. Sending is done by useChangeQueue, which after cordoning evicts only the Pods with the
// uids shown in the plan. This part holds the reads that check whether sending is allowed, and the
// watching of Pods remaining on the Node. Both use the same lists, and anything read within 2
// seconds is not re-read.
export function useNodeDrain({
  api,
  connectionId,
  kinds,
  kindList,
  refusals,
  reconnects,
  queue,
  until,
  copies,
  onChanged,
}: Pick<
  DetailContext,
  "api" | "connectionId" | "kinds" | "kindList" | "refusals" | "reconnects"
> & {
  queue: ChangeQueue
  // Deadline for writing in this tab. null if none.
  until: number | null
  // uids of the copies this tab created with Debug.
  copies: ReadonlySet<string>
  // A Node or Pod was changed. Re-reads the shown screen.
  onChanged: () => void
}) {
  const [drain, setDrain] = useState<Drain | null>(null)
  // Pods on the Node as last read. null if not read yet. The count is computed from the current
  // drain on every render. Holding the count would make it look like some were left unsent right
  // after the last eviction completes.
  const [found, setFound] = useState<readonly unknown[] | null>(null)
  // uids of waiting Pods and the names of the PodDisruptionBudgets not allowing them.
  const [waitingOn, setWaitingOn] = useState<ReadonlyMap<string, string>>(
    new Map(),
  )
  const latest = useRef({ kinds, kindList, reconnects, onChanged })
  useEffect(() => {
    latest.current = { kinds, kindList, reconnects, onChanged }
  })
  const cache = useRef<
    Partial<
      Record<"pods" | "budgets", { at: number; outcome: Promise<ListOutcome> }>
    >
  >({})
  const cached = useCallback(
    (what: "pods" | "budgets", read: () => Promise<ListOutcome>) => {
      const known = cache.current[what]
      if (known && Date.now() - known.at < PROGRESS_FAST_MS)
        return known.outcome
      const outcome = read()
      cache.current[what] = { at: Date.now(), outcome }
      return outcome
    },
    [],
  )
  const readPods = useCallback(
    (node: string) =>
      cached("pods", () =>
        heldRefusals(refusals, latest.current.reconnects)(
          listOf(POD_KIND, "*"),
          () =>
            api.readObjects(connectionId, POD_KIND, {
              fieldSelector: onNode(node),
              fields: NODE_POD_FIELDS,
            }),
        ),
      ),
    [api, connectionId, refusals, cached],
  )
  const readBudgets = useCallback(
    () =>
      cached("budgets", async () => {
        const { kinds, kindList, reconnects } = latest.current
        const { kind, absent, error } = listedKind(
          kinds,
          kindList,
          DISRUPTION_BUDGET,
        )
        if (!kind)
          return absent
            ? EMPTY
            : { kind: "refused", code: null, error, retryable: true }
        return heldRefusals(refusals, reconnects)(listOf(kind, "*"), () =>
          api.readObjects(connectionId, kind, {
            fields: EVICTION_BUDGET_FIELDS,
          }),
        )
      }),
    [api, connectionId, refusals, cached],
  )

  const running = drain !== null && queue.id === drain.id && queue.remaining > 0
  const waiting = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { target, state } of running ? queue.items : []) {
      const name = waitingOn.get(target.uid)
      if (state === "waiting" && name !== undefined)
        counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return counts
  }, [running, queue.items, waitingOn])
  const watch = useProgress(
    drain && (() => readPods(drain.node)),
    (outcome) => {
      // The reason it cannot be read is attached to the row that keeps reading.
      if (outcome.kind === "refused") throw outcome.error
      const pods = listedOf(outcome).items ?? []
      setFound(pods)
      return drain
        ? drainLine(drain, drainProgress(drain, pods), { running, waiting })
        : { tone: "done", text: "" }
    },
    // On each send and when sending finishes, restarts the 10-minute count and reads right away.
    drain && `${drain.id} ${drain.evicted.size} ${running}`,
  )
  const line =
    drain &&
    drainLine(drain, found && drainProgress(drain, found), { running, waiting })
  const ended = line !== null && line.tone !== "progress"
  useEffect(() => {
    if (ended) latest.current.onChanged()
  }, [ended])

  const evictions = (
    id: string,
    node: string,
    pods: readonly DrainPod[],
    planned: ReadonlySet<string>,
    batch: { id: string; label: string },
  ): QueuedChange[] => {
    // Status of the PodDisruptionBudget at rejection, the next time it may be sent and the number
    // of consecutive rejections with the same status.
    const refused = new Map<
      string,
      { print: string; until: number; times: number }
    >()
    // Status last checked.
    const checked = new Map<
      string,
      { print: string; check: EvictionCheck; seen: string }
    >()
    let evicted = false
    let blind = false
    const wait = (uid: string, budget: string | null) =>
      setWaitingOn((now) =>
        budget === null
          ? now.has(uid)
            ? without(now, uid)
            : now
          : new Map(now).set(uid, budget),
      )
    const hold = async (pod: DrainPod): Promise<HeldChange | null> => {
      const [found, budgets] = await Promise.all([
        readPods(node),
        readBudgets(),
      ])
      for (const outcome of [found, budgets])
        if (outcome.kind === "refused" && isWaitable(outcome))
          return {
            text: `Could not check whether it can be evicted now: ${outcome.error}`,
          }
      blind = budgets.kind === "refused"
      const now =
        listedOf(found).items?.find((object) => uidOf(object) === pod.uid) ??
        pod.object
      const check = evictionCheck(now, listedOf(budgets))
      const print = JSON.stringify(check)
      // While earlier evicted Pods are terminating within their grace period, keeps waiting even
      // without changes.
      const stopping = listedOf(found).items?.some(
        (object) => planned.has(uidOf(object)) && inGrace(object, Date.now()),
      )
      const seen = JSON.stringify([
        print,
        found.kind === "read" ? found.table.rows.length : "unknown",
        stopping ? Date.now() : null,
      ])
      checked.set(pod.uid, { print, check, seen })
      if (check.state === "blocked") {
        wait(pod.uid, check.budget.name)
        return { text: check.reason, seen }
      }
      const before = refused.get(pod.uid)
      if (before?.print === print && Date.now() < before.until)
        return { text: "The API server refused to evict it a moment ago", seen }
      return null
    }
    return pods.map((pod) => {
      const target = {
        kind: POD_KIND,
        namespace: pod.namespace,
        name: pod.name,
        uid: pod.uid,
      }
      return {
        target,
        done: "Evicted",
        problem: pod.problem,
        hold: () => hold(pod),
        send: async () => {
          const outcome = evictionOutcome(
            await api.evictPod(connectionId, target, batch),
          )
          if (outcome.kind !== "done") return outcome
          evicted = true
          wait(pod.uid, null)
          const check = checked.get(pod.uid)?.check
          // This eviction reduced the allowed count. Does not send the next Pod of the same
          // PodDisruptionBudget on the remembered value.
          if (check?.state !== "open" || check.budget)
            cache.current.budgets = undefined
          setDrain((now) =>
            now?.id === id
              ? { ...now, evicted: new Set(now.evicted).add(pod.uid) }
              : now,
          )
          return outcome
        },
        heldBy: (outcome) => {
          if (outcome.kind !== "rejected" || outcome.code !== 429) return null
          const last = checked.get(pod.uid)
          // Without permission to read PodDisruptionBudgets, waiting cannot reveal whether it has
          // become allowed.
          if (isBudgetRefusal(outcome) && blind) return null
          // When it looks allowed but keeps being rejected, doubles the interval, so as not to line
          // up failure records.
          const print = last?.print ?? ""
          const before = refused.get(pod.uid)
          const times = before?.print === print ? before.times + 1 : 1
          refused.set(pod.uid, {
            print,
            until:
              Date.now() +
              Math.min(RESEND_MS * 2 ** (times - 1), RESEND_MAX_MS),
            times,
          })
          cache.current.budgets = undefined
          const { check } = last ?? {}
          if (check?.state === "open" && check.budget)
            wait(pod.uid, check.budget.name)
          return { text: errorText(outcome.error), seen: last?.seen }
        },
        // If the first one shows there is no eviction permission, the rest are not sent. Does not
        // stop for reasons specific to that Pod, such as a webhook.
        stopsOn: (outcome) =>
          !evicted &&
          outcome.kind === "rejected" &&
          outcome.code === 403 &&
          parseForbidden(outcome.error) !== null,
      }
    })
  }

  // Starts. While another change is being sent, does nothing and returns false.
  const start = (node: { name: string; uid: string }, plan: DrainPlan) => {
    const id = `drain/${node.uid}/${Date.now()}`
    const batch = {
      id,
      label: `Drain ${node.name} (${plural(sentPods(plan).length, "pod")})`,
    }
    const planned = new Set(
      plan.pods
        .filter(({ groups }) => !groups.includes("stays"))
        .map(({ uid }) => uid),
    )
    const target = { kind: NODE_KIND, namespace: null, ...node }
    const cordon: QueuedChange = {
      target,
      done: "Cordoned",
      send: async () => {
        const outcome = await api.changeObject(connectionId, target, {
          ...cordonChange(true),
          batch,
        })
        if (outcome.kind === "done") {
          setDrain((now) => (now?.id === id ? { ...now, cordoned: true } : now))
          latest.current.onChanged()
        }
        return outcome
      },
      // Does not evict from a Node that new Pods still keep arriving on.
      stopsOn: () => true,
    }
    const started = queue.start(
      [cordon, ...evictions(id, node.name, plan.evict, planned, batch)],
      { stopOnFailure: false, id, leaves: `Node ${node.name} stays cordoned.` },
    )
    if (!started) return false
    cache.current = {}
    setFound(null)
    setWaitingOn(new Map())
    setDrain({
      id,
      node: node.name,
      pods: planned,
      cordoned: false,
      evicted: new Set(),
    })
    return true
  }

  const stalled = watch.stopped && !running && line?.tone === "progress"
  const unread =
    watch.line?.text === "Still waiting" && watch.line.detail
      ? `Could not read the pods on this node: ${watch.line.detail}`
      : undefined
  const result: DetailResult | null = line && {
    ...line,
    ...(stalled && {
      tone: "note" as const,
      text: `Stopped checking, because nothing changed for 10 minutes. ${line.text}`,
      onCheckAgain: watch.refresh,
    }),
    detail: unread,
    ...(!running && { onDismiss: () => setDrain(null) }),
  }
  return {
    result,
    // Whether the list of the eviction-sending process (queue.items) belongs to this drain.
    queued: drain !== null && queue.id === drain.id && queue.items.length > 0,
    // Whether evictions from that Node are being sent. After sending finishes, no further evictions
    // happen even if the Node is uncordoned.
    isDraining: (node: string) => running && drain.node === node,
    // Reason it cannot start now.
    busy: running
      ? `${drain.node} is being drained in this tab`
      : queue.remaining > 0
        ? "Other changes are still being sent in this tab"
        : line?.tone === "progress"
          ? `The pods of ${drain?.node} are still stopping. Wait, or dismiss that line at the top of the tab`
          : null,
    until,
    copies,
    start,
  }
}

export type NodeDrain = ReturnType<typeof useNodeDrain>
