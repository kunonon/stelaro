import { useEffect, useRef, useState } from "react"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { runOnce } from "@/adapter/in/hooks/run-once"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { changeQuestion } from "@/domain/change-question"
import { runningContainers } from "@/domain/disk-usage"
import { record } from "@/domain/json"
import { defaultContainerOf, podContainers, uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import { POD_KIND, type ResourceTable } from "@/domain/resource"
import {
  type PodResult,
  type PodRun,
  type RunResults,
  runResults,
  runSummary,
} from "@/domain/run-results"
import { ownsPods, type WorkloadPod } from "@/domain/workload-pods"

// Number of Pods run at once.
const CONCURRENCY = 4

export interface RunPod {
  uid: string
  name: string
  selected: boolean
  // Reason it cannot be selected. Empty if selectable.
  problem: string
  // What to tell before selecting. Empty if none.
  note: string
}

export interface RunWork extends DetailWorkFrame {
  question: string
  // Pods as of when the screen was opened or Reload pods was pressed. Pods created later are not
  // verified, so they are not added.
  pods: RunPod[] | null
  // Reason the list could not be read. Empty if none.
  podsError: string
  reading: boolean
  onReload: () => void
  podsNote: string
  onToggle: (uid: string) => void
  containers: string[]
  container: string
  onContainerChange: (container: string) => void
  command: string
  onCommandChange: (command: string) => void
  seconds: number
  onSecondsChange: (seconds: number) => void
  notes: string[]
  running: boolean
  stopping: boolean
  // Arrived results. null if not run yet.
  results: RunResults | null
  // While running, the number of finished Pods and the total. null while stopping and while not
  // running.
  progress: { done: number; total: number } | null
  summary: string
  blocked: string | null
  readOnly: boolean
  onRun: () => void
  onStop: () => void
  onCancel: () => void
}

const NOTHING = {
  pods: null as readonly WorkloadPod[] | null,
  // List at the time a re-read was requested. When another list arrives, pods is replaced and this
  // returns to null. ended is whether that re-read finished. Until it finishes, podsError is from
  // the previous failure.
  asked: null as { table: ResourceTable | null; ended: boolean } | null,
  // Only selections the user changed. Otherwise, Pods with a verified owner are selected.
  picked: {} as Record<string, boolean>,
  container: "",
  command: "",
  seconds: 60,
  results: null as PodResult[] | null,
  running: false,
  stopping: false,
}

// Work screen for running the same one-line command once on each child Pod. On leaving the screen,
// closing the pane or canceling, stops what is running and does not start on the remaining Pods.
export function useRunWork(context: DetailWorkContext): RunWork | null {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    podTable,
    podsError,
    reloadPods,
    reloadOwners,
    readOnly,
    workload,
    closeWork,
  } = context
  const isOpen = context.open === "run"
  const uid = uidOf(object)
  // On switching to another object, discards input and results.
  const slot = JSON.stringify([connectionId, uid])
  const [held, setHeld] = useState(slot)
  const [state, setState] = useState(NOTHING)
  if (held !== slot) {
    setHeld(slot)
    setState(NOTHING)
  } else if (isOpen && state.pods === null && state.asked === null) {
    // When the effect below does not re-read, shows the previous failure as is.
    const ended = podTable === null && podsError !== ""
    setState({ ...state, asked: { table: podTable, ended } })
  } else if (
    state.asked &&
    podTable &&
    podTable !== state.asked.table &&
    workload &&
    !workload.checking
  ) {
    // Fixes the order as of when read, so that Pods added after verifying and selecting are not
    // included.
    setState({ ...state, pods: workload.pods, asked: null })
  }
  const reload = () =>
    void reloadPods().then(() =>
      setState((now) =>
        now.asked ? { ...now, asked: { ...now.asked, ended: true } } : now,
      ),
    )
  const reads = isOpen && ownsPods(object)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads only when the screen is opened and on switching to another object
  useEffect(() => {
    // A list never read successfully is not resent until pressed (so as not to add failure records
    // for users without permission).
    if (reads && (podTable || !podsError)) reload()
  }, [reads, slot])
  const current = useRef<AbortController | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: stops on switching to another object too, the same as on unmount
  useEffect(
    () => () => {
      current.current?.abort()
      current.current = null
    },
    [slot],
  )
  if (!ownsPods(object)) return null

  const change = (next: Partial<typeof NOTHING>) =>
    setState((now) => ({ ...now, ...next }))
  const discard = () => {
    current.current?.abort()
    current.current = null
    setState(NOTHING)
  }
  const found = state.pods ?? []
  const containers = [
    ...new Set(
      found.flatMap(({ row }) =>
        podContainers(row.object)
          .filter(({ ephemeral }) => !ephemeral)
          .map(({ name }) => name),
      ),
    ),
  ]
  // List rows have no kind, so states that it is a Pod to have the Pod's own annotations read.
  const preferred = defaultContainerOf({
    ...record(found[0]?.row.object),
    kind: POD_KIND.kind,
  })
  const container = containers.includes(state.container)
    ? state.container
    : containers.includes(preferred)
      ? preferred
      : (containers[0] ?? "")
  // The owner may be found after the order is fixed.
  const confirmed = new Set(
    (workload?.pods ?? []).flatMap(({ row, owned }) =>
      owned ? [uidOf(row.object)] : [],
    ),
  )
  const pods = found.map((pod): RunPod => {
    const { row, terminating, finished } = pod
    const id = uidOf(row.object)
    const owned = pod.owned || (id !== "" && confirmed.has(id))
    const problem = finished
      ? "Finished"
      : terminating
        ? "Terminating"
        : id === ""
          ? "Its UID is not known"
          : runningContainers(row.object).includes(container)
            ? ""
            : `Container ${container} is not running`
    return {
      uid: id || row.key,
      name: row.name,
      selected: problem === "" && (state.picked[id] ?? owned),
      problem,
      note: owned
        ? ""
        : `Could not confirm that this pod belongs to this ${target.kind.kind}`,
    }
  })
  const chosen = pods.filter(({ selected }) => selected)
  const others = workload?.others ?? 0
  const results = state.results && runResults(state.results)
  const failed = state.asked?.ended === true && podsError !== ""
  const reading = state.asked !== null && !failed
  const blocked = state.running
    ? "The command is running"
    : reading || state.pods === null
      ? failed
        ? "The pods could not be read"
        : "The pods are being read"
      : chosen.length === 0
        ? "Select a pod first"
        : state.command.trim() === ""
          ? "Enter a command first"
          : null

  const run = async () => {
    if (blocked) return
    const controller = new AbortController()
    const { signal } = controller
    current.current = controller
    // Results arriving after leaving and discarding are not mixed into the next opened screen.
    const put = (keep: (pod: string) => boolean, run: PodRun) => {
      if (current.current !== controller) return
      setState((now) => ({
        ...now,
        results:
          now.results?.map((result) =>
            keep(result.pod) ? { ...result, run } : result,
          ) ?? null,
      }))
    }
    // Once canceled, does not start on Pods not yet started.
    const started = new Set<string>()
    signal.addEventListener("abort", () =>
      put((pod) => !started.has(pod), { state: "notRun" }),
    )
    change({
      running: true,
      stopping: false,
      results: chosen.map(({ name }) => ({
        pod: name,
        run: { state: "waiting" },
      })),
    })
    const batch = {
      id: `run ${uid} ${Date.now()}`,
      label: `Run a command in ${plural(chosen.length, "pod")}`,
    }
    const { command, seconds } = state
    await settleLimited(
      chosen.map(({ name, uid }) => async () => {
        started.add(name)
        put((pod) => pod === name, { state: "running" })
        const outcome = await runOnce(signal, () =>
          api.runInPod(
            connectionId,
            { namespace: target.namespace ?? "", pod: name, uid, container },
            { command, seconds, batch },
            signal,
          ),
        )
        put((pod) => pod === name, { state: "ended", outcome })
      }),
      () => signal.aborted,
      CONCURRENCY,
    )
    if (current.current !== controller) return
    current.current = null
    change({ running: false, stopping: false })
  }

  const active = results?.running ?? 0
  const waiting = results?.waiting ?? 0
  return {
    title: `Run command in pods of ${target.name}`,
    // A command already run is not something lost when discarded.
    dirty:
      !state.running && state.results === null && state.command.trim() !== "",
    discard,
    stops: state.running
      ? `The command is running in ${plural(active, "pod")}. Leaving stops it there${waiting > 0 ? `, and it does not start in the other ${waiting}` : ""}.`
      : null,
    question: changeQuestion({
      action: "Run a command in pods of",
      kind: target.kind.kind.toLowerCase(),
      name: target.name,
      namespace: target.namespace,
      connection: connectionName,
    }),
    pods: state.pods === null ? null : pods,
    podsError: failed ? `Could not read pods: ${podsError}` : "",
    reading,
    onReload: () => {
      if (reading || state.running) return
      change({ asked: { table: podTable, ended: false } })
      reload()
      if (pods.some(({ note }) => note !== "")) reloadOwners()
    },
    podsNote: [
      ...(others > 0
        ? [
            `${plural(others, "pod")} with the same labels but another owner ${others === 1 ? "is" : "are"} left out.`,
          ]
        : []),
      ...(podTable?.truncated
        ? ["Only the first pods were read, so some are missing here."]
        : []),
    ].join(" "),
    onToggle: (id) =>
      setState((now) => ({
        ...now,
        picked: {
          ...now.picked,
          [id]: !pods.find((pod) => pod.uid === id)?.selected,
        },
      })),
    containers,
    container,
    onContainerChange: (container) => change({ container }),
    command: state.command,
    onCommandChange: (command) => change({ command }),
    seconds: state.seconds,
    onSecondsChange: (seconds) => change({ seconds }),
    notes: [
      `Runs once in ${chosen.length > 1 ? `each of ${chosen.length} pods` : chosen.length === 1 ? "1 pod" : "each selected pod"}. A command that changes data changes it in every pod.`,
      "The command runs with sh -c, without input. The Operation Log hides it.",
    ],
    running: state.running,
    stopping: state.stopping,
    results,
    progress:
      state.running && !state.stopping && results && state.results
        ? {
            done: state.results.length - results.waiting - results.running,
            total: state.results.length,
          }
        : null,
    summary: state.stopping
      ? "Stopping the command in the containers…"
      : state.running
        ? "Running the command…"
        : state.results
          ? runSummary(state.results)
          : "",
    blocked,
    readOnly,
    onRun: () => void run(),
    onStop: () => {
      if (!current.current) return
      change({ stopping: true })
      current.current.abort()
    },
    onCancel: () => {
      discard()
      closeWork()
    },
  }
}
