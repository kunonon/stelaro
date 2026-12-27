import { useMemo, useRef, useState } from "react"
import { checkNamespaces } from "@/adapter/in/hooks/check-namespaces"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import {
  type ConnectedCluster,
  useConnectedTabs,
} from "@/adapter/in/hooks/useConnectedTabs"
import {
  COMPARED_FIELDS,
  COMPARED_KINDS,
  type ComparedWorkload,
  compareWorkloads,
  type KindRows,
  RUNNING_FIELDS,
  type RunningImage,
  retaggedContainers,
  runningImages,
  type WorkloadSide,
} from "@/domain/compare-workloads"
import {
  noNamespaceText,
  problemOf,
  problemText,
  signInText,
  uncheckedNamespaceText,
} from "@/domain/elsewhere"
import { record, text } from "@/domain/json"
import { labelSelectorText, uidOf } from "@/domain/overview"
import { isControlledBy } from "@/domain/owners"
import { cappedNote } from "@/domain/read-note"
import { POD_KIND, type ResourceKind } from "@/domain/resource"
import { JOB_KIND } from "@/domain/workload-events"
import type { ClusterApi } from "@/port/cluster-api"

type Api = Pick<ClusterApi, "readObject" | "readObjects">

// The limit on the number of Jobs used to filter a CronJob's Pods by label.
const JOB_LIMIT = 50

export type SideName = "left" | "right"

// The running images of one row.
export interface RunningPair {
  state: "reading" | "read"
  left: { images: RunningImage[]; error: string } | null
  right: { images: RunningImage[]; error: string } | null
  // Containers running with the same tag but different digests.
  retagged: string[]
}

export interface ComparisonResult {
  // Short names for each place. The namespace if the tab is the same, otherwise the tab name.
  names: Record<SideName, string>
  // The reason it could not be compared. No table is shown.
  problems: string[]
  // That part could not be read. The table is shown.
  notes: string[]
  rows: ComparedWorkload[]
  readAt: number
}

interface Place {
  tab: ConnectedCluster
  namespace: string
}

interface Held {
  key: string
  places: Record<SideName, Place>
  result: ComparisonResult
}

// Matches the workloads of two places by kind and name. The left is the tab that opened this tool.
// Reads only once, when Compare is pressed, and the running images are read per row when the row is
// opened.
export function useWorkloadComparison(
  api: Api,
  connectionId: string,
  initialNamespace: string,
) {
  const tabs = useConnectedTabs()
  const own = tabs.find((tab) => tab.connectionId === connectionId)
  const [rightId, setRightId] = useState<string | null>(() => {
    const others = tabs.filter((tab) => tab.connectionId !== connectionId)
    // If there is only one possible other tab, preselect it. If none, compare with another
    // namespace in the same tab.
    return others.length > 1 ? null : ((others[0] ?? own)?.id ?? null)
  })
  const [left, setLeft] = useState(initialNamespace)
  const [right, setRight] = useState(initialNamespace)
  const [comparing, setComparing] = useState(false)
  const [held, setHeld] = useState<Held | null>(null)
  const [running, setRunning] = useState<Record<string, RunningPair>>({})
  const run = useRef(0)
  const other = tabs.find(({ id }) => id === rightId)
  const leftNamespace = left.trim()
  const rightNamespace = right.trim()
  const key = JSON.stringify([
    own?.connectionId,
    leftNamespace,
    other?.connectionId,
    rightNamespace,
  ])
  const blocked =
    !other || !own
      ? "Select a connected tab first"
      : leftNamespace === "" || rightNamespace === ""
        ? "Enter a namespace on both sides first"
        : other.id === own.id && leftNamespace === rightNamespace
          ? "Select another cluster or another namespace first"
          : null

  const compare = async () => {
    if (blocked || !own || !other) return
    run.current += 1
    const number = run.current
    setComparing(true)
    setHeld(null)
    setRunning({})
    const places = {
      left: { tab: own, namespace: leftNamespace },
      right: { tab: other, namespace: rightNamespace },
    }
    const [here, there] = await Promise.all([
      readPlace(api, places.left),
      readPlace(api, places.right),
    ])
    if (number !== run.current) return
    setComparing(false)
    const names =
      own.id === other.id
        ? { left: leftNamespace, right: rightNamespace }
        : { left: own.name, right: other.name }
    const problems = [here, there].flatMap(({ problem }) => problem || [])
    setHeld({
      key,
      places,
      result: {
        names,
        problems,
        notes: [here, there].flatMap(({ notes }) => notes),
        rows:
          problems.length > 0 ? [] : compareWorkloads(here.kinds, there.kinds),
        readAt: Date.now(),
      },
    })
  }

  // A row was opened. A row already read or being read is not re-read (pressing Compare again
  // re-reads).
  const readRunning = async (row: ComparedWorkload) => {
    if (!held || running[row.key]) return
    const number = run.current
    const empty = { left: null, right: null, retagged: [] }
    setRunning((all) => ({ ...all, [row.key]: { ...empty, state: "reading" } }))
    const [here, there] = await Promise.all(
      (["left", "right"] as const).map((side) => {
        const workload = row[side]
        return (
          workload && readImages(api, held.places[side], row.kind, workload)
        )
      }),
    )
    if (number !== run.current) return
    setRunning((all) => ({
      ...all,
      [row.key]: {
        state: "read",
        left: here,
        right: there,
        retagged:
          here && there ? retaggedContainers(here.images, there.images) : [],
      },
    }))
  }

  const change = (go: () => void) => {
    run.current += 1
    setComparing(false)
    setHeld(null)
    setRunning({})
    go()
  }
  const result = held?.key === key ? held.result : null
  // The rows shown by default: rows with differences, rows where the difference cannot be
  // determined, and rows found on opening to have different digests under the same tag.
  const differing = useMemo(
    () =>
      (result?.rows ?? []).filter(
        (row) =>
          row.state !== "same" || (running[row.key]?.retagged.length ?? 0) > 0,
      ),
    [result, running],
  )
  return {
    tabs,
    ownName: own?.name ?? "",
    rightId: other?.id ?? null,
    onRight: (tabId: string) => change(() => setRightId(tabId)),
    left,
    onLeftNamespace: (name: string) => change(() => setLeft(name)),
    right,
    onRightNamespace: (name: string) => change(() => setRight(name)),
    blocked,
    comparing,
    onCompare: () => void compare(),
    result,
    differing,
    running,
    onOpenRow: (row: ComparedWorkload) => void readRunning(row),
  }
}

export type WorkloadComparison = ReturnType<typeof useWorkloadComparison>

// Reads the lists of 4 kinds in one place.
async function readPlace(
  api: Api,
  { tab, namespace }: Place,
): Promise<{ kinds: KindRows[]; problem: string; notes: string[] }> {
  if (tab.signIn) return { kinds: [], problem: signInText(tab.name), notes: [] }
  const [check, lists] = await Promise.all([
    checkNamespaces(api, tab.connectionId, [namespace]),
    settleLimited(
      COMPARED_KINDS.map(
        (kind) => () =>
          sendAlways("", () =>
            api.readObjects(tab.connectionId, kind, {
              namespace,
              fields: COMPARED_FIELDS,
            }),
          ),
      ),
    ),
  ])
  if (check.missing.length > 0)
    return {
      kinds: [],
      problem: noNamespaceText(check.missing, tab.name),
      notes: [],
    }
  const kinds: KindRows[] = []
  const notes: string[] = []
  let signIn = false
  lists.forEach((settled, at) => {
    const kind = COMPARED_KINDS[at]
    // sendAlways returns rejections as reasons, so it is always fulfilled.
    if (settled.status === "rejected") return
    const outcome = settled.value
    if (outcome.kind === "read") {
      const { rows, truncated } = outcome.table
      kinds.push({ kind, rows, complete: !truncated })
      if (truncated) notes.push(`${tab.name}: ${cappedNote(kind.label)}`)
      return
    }
    // 404 means the cluster does not serve that version. It did not read by name.
    const problem =
      outcome.code === 404
        ? { kind: "unserved" as const, what: kind.label }
        : problemOf(outcome.code, outcome.error)
    if (problem.kind === "sign-in") signIn = true
    kinds.push({ kind, rows: [], complete: false })
    notes.push(
      problemText(problem, `${kind.label} in namespace ${namespace}`, tab.name),
    )
  })
  if (signIn) return { kinds: [], problem: signInText(tab.name), notes: [] }
  // If there is not a single item and it is unknown whether the namespace exists, it cannot be
  // decided whether there is simply nothing.
  const [unchecked] = check.unchecked
  if (unchecked && kinds.every(({ rows }) => rows.length === 0))
    notes.push(uncheckedNamespaceText(namespace, tab.name, unchecked.reason))
  return { kinds, problem: "", notes }
}

// The images running in the Pods of that workload.
// ponytail: whether a Pod belongs is decided by selector only. If other Pods with the same labels
// get mixed in, also filter by the owner's uid.
async function readImages(
  api: Api,
  { tab: { connectionId }, namespace }: Place,
  kind: ResourceKind,
  { object }: WorkloadSide,
): Promise<{ images: RunningImage[]; error: string }> {
  const read = (
    resource: ResourceKind,
    fields: readonly string[],
    labelSelector?: string,
  ) =>
    sendAlways("", () =>
      api.readObjects(connectionId, resource, {
        namespace,
        labelSelector,
        fields,
      }),
    )
  const scheduled = kind.kind === "CronJob"
  let selector = labelSelectorText(record(record(object).spec).selector)
  if (scheduled) {
    const jobs = await read(JOB_KIND, [
      "metadata/ownerReferences",
      "metadata/creationTimestamp",
    ])
    if (jobs.kind === "refused") return { images: [], error: jobs.error }
    const names = jobs.table.rows
      .filter((row) => isControlledBy(row.object, uidOf(object)))
      .sort((a, b) => createdAt(b.object).localeCompare(createdAt(a.object)))
      .slice(0, JOB_LIMIT)
      .map(({ name }) => name)
    if (names.length === 0) return { images: [], error: "" }
    selector = `job-name in (${names.join(",")})`
  }
  // Without a selector, every Pod in the namespace matches.
  if (selector === "") return { images: [], error: "" }
  const pods = await read(POD_KIND, RUNNING_FIELDS, selector)
  if (pods.kind === "refused") return { images: [], error: pods.error }
  const objects = pods.table.rows.map((row) => row.object)
  return {
    images: runningImages(
      // CronJob Pods are usually finished.
      scheduled ? objects : objects.filter((pod) => !isFinished(pod)),
    ),
    error: "",
  }
}

const createdAt = (object: unknown) =>
  text(record(record(object).metadata).creationTimestamp)

const isFinished = (pod: unknown) =>
  ["Succeeded", "Failed"].includes(text(record(record(pod).status).phase))
