import { useCallback, useEffect, useRef, useState } from "react"
import { readEvents } from "@/adapter/in/hooks/read-events"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useTransferRun } from "@/adapter/in/hooks/useFileTransfer"
import { stamp } from "@/adapter/in/hooks/useLogSave"
import { eventsText } from "@/domain/event-lines"
import {
  absentLogNotes,
  type EvidenceLogPlan,
  evidenceLogFile,
  evidenceLogs,
} from "@/domain/evidence"
import { record } from "@/domain/json"
import { editableManifest, toYaml } from "@/domain/manifest"
import { uidOf } from "@/domain/overview"
import { redactObject, redactText } from "@/domain/redact"
import { isSameKind, POD_KIND, refLabel } from "@/domain/resource"
import type { SummarySource } from "@/domain/summary"
import { hasOwnedEvents } from "@/domain/workload-events"
import type { EvidenceFiles } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// Fields read to export owned Pods as YAML. Writing just metadata would also deliver managedFields,
// which is heavy, so they are written separately.
const POD_FIELDS: readonly string[] = [
  ...[
    "name",
    "generateName",
    "namespace",
    "uid",
    "creationTimestamp",
    "deletionTimestamp",
    "deletionGracePeriodSeconds",
    "labels",
    "annotations",
    "ownerReferences",
    "finalizers",
  ].map((name) => `metadata/${name}`),
  "spec",
  "status",
]

type EvidenceContext = Pick<
  DetailContext,
  "api" | "connectionId" | "target" | "object"
> & {
  source: SummarySource
  // Turns an API time into a form with a time zone
  localTime: (value: string) => string
}

// Export of the investigation evidence (YAML, events, logs of all containers). Available for Pods
// and workloads whose owned events are read.
// The pane holds the state, so it continues after closing the work screen. Closing the pane cancels
// it.
export function useEvidence(
  desktop: Pick<DesktopApi, "pickDownloadFolder" | "revealPath">,
  context: EvidenceContext,
  // Export started. Replaces what is shown on the result line.
  onStart: () => void,
) {
  const { state, run, cancel, reveal } = useTransferRun(desktop)
  const { api, connectionId, target } = context
  // If canceled or the pane closed while the UI side was reading, answers arriving later do not
  // start the export
  const round = useRef(0)
  useEffect(
    () => () => {
      round.current += 1
    },
    [],
  )
  // Texts on what was not included in the export (unreadable or cut off)
  const [notes, setNotes] = useState<string[]>([])
  const [dismissed, setDismissed] = useState(false)
  // Number of logs to export. null while reading YAML and events, since it is not yet known.
  const [total, setTotal] = useState<number | null>(null)
  const save = () => {
    if (state.status === "running") return
    round.current += 1
    const mine = round.current
    void run(
      "download",
      () => desktop.pickDownloadFolder().then((path) => (path ? [path] : null)),
      async ([folder], onEvent) => {
        setNotes([])
        setTotal(null)
        setDismissed(false)
        onStart()
        const { files, unread } = await collect(context)
        if (round.current !== mine) return () => {}
        setNotes(unread)
        setTotal(files.logs.length)
        return api.saveEvidence(
          connectionId,
          files,
          folder,
          `${target.name}-evidence-${stamp(new Date())}`,
          onEvent,
        )
      },
    )
  }
  return {
    offered: isSameKind(target.kind, POD_KIND) || hasOwnedEvents(target.kind),
    status: state.status,
    bytes: state.bytes,
    // Export progress. Unreadable logs also count as done.
    logs: total === null ? null : { done: state.files ?? 0, total },
    path: state.path,
    error: state.error,
    // Reasons for unreadable logs and gaps known before reading. One per line.
    failures: [...notes, ...(state.warning ? state.warning.split("\n") : [])],
    save,
    cancel: useCallback(() => {
      round.current += 1
      cancel()
    }, [cancel]),
    reveal,
    // Whether the result line was dismissed
    dismissed,
    dismiss: () => setDismissed(true),
  }
}

export type Evidence = ReturnType<typeof useEvidence>

// Reads what to export and makes it into file content. What could not be read is returned as text.
async function collect(
  context: EvidenceContext,
): Promise<{ files: EvidenceFiles; unread: string[] }> {
  const {
    api,
    connectionId,
    target,
    object: shown,
    source,
    localTime,
  } = context
  const time = (at: number) => localTime(new Date(at).toISOString())
  const unread: string[] = []
  const read = await api.readObject(connectionId, target)
  // When it is gone or unreadable, export the content the UI holds (the feature exists to preserve
  // what is about to vanish)
  if (read.kind === "refused") {
    if (shown === null) throw read.error
    unread.push(
      `Couldn't read ${refLabel(target)} again, so its YAML is the copy shown in the app: ${read.error}`,
    )
  }
  const object = read.kind === "refused" ? shown : read.object
  const {
    events,
    notes,
    pods: owned,
  } = await readEvents(context, object, POD_FIELDS)
  unread.push(...notes)
  const isPod = isSameKind(target.kind, POD_KIND)
  const kindFile = target.kind.kind.toLowerCase()
  // If what is on screen was recreated with the same name, also export what the UI holds (it cannot
  // be read again)
  const shownUid = uidOf(shown)
  const uid = uidOf(object)
  const replaced = shownUid !== "" && uid !== "" && shownUid !== uid
  const shownFile = `${kindFile}_replaced.yaml`
  if (replaced)
    unread.push(
      `${refLabel(target)} was replaced by another ${target.kind.kind} with the same name. ${shownFile} is the copy shown in the app (UID ${shownUid}). Everything else is from the new one (UID ${uid}), so the events and logs of the old one are missing.`,
    )
  if (!isPod && owned === null)
    unread.push("The pods were not read, so their YAML and logs are missing.")
  const pods = isPod ? [object] : (owned ?? [])

  let hidden = 0
  const yaml = (value: unknown) => {
    // Mask all environment variable values regardless of name
    const redacted = redactObject(editableManifest(value), "all")
    hidden += redacted.hidden
    return toYaml(redacted.object)
  }
  const documents = [
    { file: `${kindFile}.yaml`, text: yaml(object) },
    ...(replaced ? [{ file: shownFile, text: yaml(shown) }] : []),
    ...(isPod
      ? []
      : pods.map((pod) => ({
          file: `pod_${podName(pod)}.yaml`,
          // List items do not have apiVersion and kind
          text: yaml({ apiVersion: "v1", kind: "Pod", ...record(pod) }),
        }))),
    {
      file: "events.txt",
      // Do not write that there were no events when they could not be read
      text:
        events.length === 0 && notes.length > 0
          ? "No events were read. See contents.txt for what is missing.\n"
          : events.length === 0
            ? eventsText(events, time)
            : // One event at a time, so that an unclosed bracket does not mask the events after it
              events
                .map((event) => {
                  const line = eventsText([event], time).slice(0, -1)
                  return `${redactText(line).text}\n`
                })
                .join(""),
    },
  ]
  const plans = pods.map(evidenceLogs)
  const logs = plans.flatMap((plan) => plan.logs)
  const about = [
    `Evidence for ${refLabel(target)}`,
    "",
    `Cluster: ${source.cluster} (context ${source.context})`,
    `API server: ${source.server}`,
    ...(target.namespace ? [`Namespace: ${target.namespace}`] : []),
    `UID: ${uid || "unknown"}`,
    `Read at: ${time(Date.now())}`,
    "",
    `Hidden in the YAML files: ${hidden} (all environment variable values, and values that look secret).`,
    "Logs are saved as they are and may contain secrets. They start at the oldest line that the node still keeps.",
  ].join("\n")
  return {
    files: {
      documents,
      contents: { about, notes: [...unread, ...absentLogNotes(plans)] },
      logs: logs.map((plan) => fileOf(plan, logs.length > 1)),
    },
    unread,
  }
}

const podName = (pod: unknown) => String(record(record(pod).metadata).name)

const fileOf = (plan: EvidenceLogPlan, several: boolean) => ({
  namespace: plan.namespace,
  pod: plan.pod,
  uid: plan.uid || null,
  container: plan.container,
  previous: plan.previous,
  file: evidenceLogFile(plan),
  label: several
    ? `${plan.pod} ${plan.container}${plan.previous ? " (previous run)" : ""}`
    : "",
})
