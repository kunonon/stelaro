import { useMemo, useState } from "react"
import { readEvents } from "@/adapter/in/hooks/read-events"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import { errorText } from "@/domain/error-text"
import { logContainers, uidOf } from "@/domain/overview"
import { isSameKind, POD_KIND, refLabel } from "@/domain/resource"
import { HIDDEN_VALUE } from "@/domain/secret-values"
import { LOG_LINES, type SummaryLog, summaryText } from "@/domain/summary"

// Number of logs read at once.
const LOG_CONCURRENCY = 4

export interface SummaryWork extends DetailWorkFrame {
  // The generated text, or the rewritten text. null if not generated yet.
  text: string | null
  // Whether it was rewritten. Meanwhile, what to write cannot be re-chosen (because the rewrite
  // would be lost).
  edited: boolean
  onEdit: (text: string) => void
  onStartOver: () => void
  yaml: boolean
  onYamlChange: (on: boolean) => void
  // null if not a Pod.
  logs: boolean | null
  onLogsChange: (on: boolean) => void
  // Number of masked values in the body.
  hidden: number
  // Sentence about what could not be read, and about having read something different from what is
  // shown on screen. Empty if none.
  error: string
  loading: boolean
  onReadAgain: () => void
  onCopy: (text: string) => Promise<void>
}

// Work screen for building and copying a summary of the opened resource. Reads the object and
// events only once on open.
export function useSummaryWork(
  context: DetailWorkContext,
  open: boolean,
): SummaryWork {
  const { api, connectionId, target, reconnects, active, source, localTime } =
    context
  const isPod = isSameKind(target.kind, POD_KIND)
  const [yaml, setYaml] = useState(false)
  const [withLogs, setWithLogs] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const place = `${connectionId}/${JSON.stringify(target)}`
  const read = useRead(
    open
      ? async () => {
          // Uses readObject, which does not read Secret values.
          const outcome = await api.readObject(connectionId, target)
          if (outcome.kind === "refused") return outcome
          const { events, notes } = await readEvents(context, outcome.object)
          return { ...outcome, events, notes }
        }
      : null,
    { key: place, every: "open", active, reloads: reconnects },
  )
  const { value } = read
  const uid = uidOf(value?.object)
  const logs = useRead(
    open && withLogs && value
      ? async () => {
          const containers = logContainers(value.object)
          const results = await settleLimited(
            containers.map(
              (container) => () =>
                api.readLogTail(
                  connectionId,
                  {
                    namespace: target.namespace ?? "",
                    pod: target.name,
                    uid: uid || null,
                    container,
                    previous: false,
                  },
                  LOG_LINES,
                ),
            ),
            () => false,
            LOG_CONCURRENCY,
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            logs: results.map((result, at): SummaryLog => {
              const container = containers[at]
              return result.status === "fulfilled"
                ? { container, text: result.value, error: "" }
                : { container, text: null, error: errorText(result.reason) }
            }),
          }
        }
      : null,
    { key: `${place}/${value?.readAt}`, every: "open", active },
  )
  const readLogs = logs.value?.logs
  const shownUid = uidOf(context.object)
  const replaced = uid !== "" && shownUid !== "" && uid !== shownUid
  const problems = [
    ...(read.error === ""
      ? []
      : value === null
        ? [`Could not read this resource: ${read.error}`]
        : [
            `Could not read again, so this shows what was read at ${localTime(new Date(value.readAt).toISOString())}: ${read.error}`,
          ]),
    ...(replaced
      ? [
          `${refLabel(target)} was replaced by another ${target.kind.kind} with the same name. This summary is of the new one, not of the one shown in the pane.`,
        ]
      : []),
  ]
  const loading = read.loading || (withLogs && logs.loading)
  const made = useMemo(
    () =>
      value === null || (withLogs && !readLogs)
        ? null
        : summaryText(
            {
              source,
              target,
              object: value.object,
              readAt: value.readAt,
              events: value.events,
              eventNotes: value.notes,
              yaml,
              logs: withLogs && readLogs ? readLogs : [],
            },
            localTime,
          ).text,
    [value, withLogs, readLogs, source, target, yaml, localTime],
  )
  const text = draft ?? (loading ? null : made)
  const discard = () => setDraft(null)
  return {
    title: "Copy summary",
    dirty: draft !== null,
    discard,
    text,
    edited: draft !== null,
    onEdit: (next) => setDraft(next === made ? null : next),
    onStartOver: discard,
    yaml,
    onYamlChange: setYaml,
    logs: isPod ? withLogs : null,
    onLogsChange: setWithLogs,
    hidden: (text ?? "").split(HIDDEN_VALUE).length - 1,
    error: loading ? "" : problems.join(" "),
    loading,
    onReadAgain: () => {
      discard()
      read.refresh()
    },
    onCopy: context.copyText,
  }
}
