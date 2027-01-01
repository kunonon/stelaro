// A summary (Markdown) of the open resource's state, for pasting to others.
import type { EventLine } from "@/domain/event-lines"
import { record, text } from "@/domain/json"
import { editableManifest, toYaml } from "@/domain/manifest"
import { overviewOf, uidOf } from "@/domain/overview"
import { redactObject, redactText } from "@/domain/redact"
import {
  isSameKind,
  POD_KIND,
  type ResourceRef,
  refLabel,
} from "@/domain/resource"
import { HIDDEN_VALUE } from "@/domain/secret-values"
import { markdownText } from "@/domain/table-text"

// The connection.
export interface SummarySource {
  cluster: string
  context: string
  server: string
}

export interface SummaryLog {
  container: string
  // The last lines. null if unreadable, with the reason in error.
  text: string | null
  error: string
}

export interface SummaryInput {
  source: SummarySource
  target: ResourceRef
  object: unknown
  // The time the object was read (UNIX milliseconds).
  readAt: number
  events: readonly EventLine[]
  // Text for unreadable events and cut-off at the limit.
  eventNotes: readonly string[]
  // Whether to write YAML too.
  yaml: boolean
  // Logs to write. Empty if not included.
  logs: readonly SummaryLog[]
}

// Use a fence longer than any run of ` in the body.
function fenced(content: string, language = ""): string {
  const longest = Math.max(
    2,
    ...[...content.matchAll(/`+/g)].map(([run]) => run.length),
  )
  const fence = "`".repeat(longest + 1)
  return `${fence}${language}\n${content.replace(/\n$/, "")}\n${fence}`
}

const hiddenIn = (value: string) => value.split(HIDDEN_VALUE).length - 1

export const LOG_LINES = 100

// The note that the log reader appends to a cut log (LOG_CUT_NOTE in cluster.rs).
const LOG_CUT_NOTE =
  "\n(cut off after 1 MiB, so the newest lines are missing)\n"

// The summary body and the number of masked values. time turns API times (RFC 3339) into a form
// with time zone.
export function summaryText(
  {
    source,
    target,
    object,
    readAt,
    events,
    eventNotes,
    yaml,
    logs,
  }: SummaryInput,
  time: (value: string) => string,
): { text: string; hidden: number } {
  const manifest = redactObject(editableManifest(object), "secret").object
  const { containers, conditions } = overviewOf(manifest, time)
  const clean = (value: string) => redactText(value).text
  // The note is left out while masking, so that an unclosed bracket does not mask it.
  const cleanLog = (value: string) =>
    value.endsWith(LOG_CUT_NOTE)
      ? clean(value.slice(0, -LOG_CUT_NOTE.length)) + LOG_CUT_NOTE
      : clean(value)
  const at = (value: number) => time(new Date(value).toISOString())
  const sections = [
    `## ${refLabel(target)}${target.namespace ? ` in ${target.namespace}` : ""}`,
    markdownText(
      [
        `Cluster: ${source.cluster}${source.cluster === source.context ? "" : ` (context ${source.context})`}`,
        `API server: ${source.server}`,
        ...(target.namespace ? [`Namespace: ${target.namespace}`] : []),
        `Kind: ${target.kind.kind} (${text(record(object).apiVersion) || target.kind.version})`,
        `Name: ${target.name}`,
        `UID: ${uidOf(object) || "unknown"}`,
        `Read at: ${at(readAt)}`,
      ],
      [],
    ),
  ]
  const section = (
    title: string,
    columns: string[],
    rows: string[][],
    notes: readonly string[] = [],
  ) => {
    if (rows.length === 0 && notes.length === 0) return
    sections.push(
      `### ${title}`,
      ...(notes.length > 0 ? [markdownText(notes.map(clean), [])] : []),
      ...(rows.length > 0
        ? [markdownText([], [{ columns, rows }]).trimStart()]
        : []),
    )
  }
  const during = ({
    startedAt,
    finishedAt,
  }: {
    startedAt: string
    finishedAt: string
  }) =>
    [
      startedAt && `started ${time(startedAt)}`,
      finishedAt && `finished ${time(finishedAt)}`,
    ].filter(Boolean)
  section(
    "Containers",
    // Kinds other than Pod hold templates and have no state. Do not show empty columns as if
    // unreadable.
    isSameKind(target.kind, POD_KIND)
      ? ["Container", "State", "Restarts", "Last state", "Image"]
      : ["Container", "Image"],
    containers.map((container) =>
      isSameKind(target.kind, POD_KIND)
        ? [
            container.name,
            [container.state, ...during(container.stateTimes)]
              .filter(Boolean)
              .join(", "),
            container.restarts === null ? "" : String(container.restarts),
            [container.lastState, ...during(container.lastStateTimes)]
              .filter(Boolean)
              .join(", "),
            container.image,
          ]
        : [container.name, container.image],
    ),
  )
  section(
    "Conditions",
    ["Type", "Status", "Reason", "Last change", "Message"],
    conditions.map((condition) => [
      condition.type,
      condition.status,
      condition.reason,
      condition.lastTransition && time(condition.lastTransition),
      condition.message,
    ]),
  )
  section(
    "Events",
    ["Last seen", "Type", "Reason", "Object", "Count", "Message"],
    events.map((event) => [
      event.at === null ? "" : at(event.at),
      event.type,
      event.reason,
      event.object,
      String(event.count),
      clean(event.message),
    ]),
    // Distinguish read with zero from unreadable.
    events.length === 0 && eventNotes.length === 0
      ? ["No events were returned."]
      : eventNotes,
  )
  if (yaml) sections.push("### YAML", fenced(toYaml(manifest), "yaml"))
  for (const log of logs)
    sections.push(
      `### Logs of ${log.container} (last ${LOG_LINES} lines)`,
      log.text === null
        ? `- Could not read: ${clean(log.error)}`
        : log.text === ""
          ? "- No log lines"
          : fenced(cleanLog(log.text)),
    )
  const result = `${sections.join("\n\n")}\n`
  return { text: result, hidden: hiddenIn(result) }
}
