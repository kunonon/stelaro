import { useEffect, useState } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { gapsNote } from "@/adapter/in/components/scope-notes"
import type { WarningsSection } from "@/adapter/in/hooks/useWarningsView"
import { errorText } from "@/domain/error-text"
import { formatElapsed } from "@/domain/format"
import { asOfNote, cappedNote } from "@/domain/read-note"
import {
  isTraceablePod,
  type WarningGroup,
  type WarningObject,
} from "@/domain/warning-groups"

// Number of targets listed at first in one text. The rest appear with "Show all".
const SHOWN_OBJECTS = 20

// CRD kinds get their group appended to tell them apart from other kinds with the same name.
// Built-in groups do not.
const kindName = ({ group, kind }: WarningGroup) =>
  group.includes(".") && !group.endsWith(".k8s.io")
    ? `${kind} (${group})`
    : kind

const count = (value: number) => value.toLocaleString("en-US")

// "Warnings by reason" of the Events list. One row per reason and target kind; opening it lists the
// messages and targets.
export function WarningsView(view: WarningsSection) {
  const { groups, truncated, readAt, error } = view
  const ago = (last: number | null) => {
    const elapsed =
      last === null || readAt === null ? "" : formatElapsed(readAt - last)
    return elapsed && `${elapsed} ago`
  }
  const columns: SectionColumn<WarningGroup>[] = [
    {
      name: "Reason",
      cell: (group) => group.reason,
      sortValue: (group) => group.reason,
    },
    { name: "Kind", cell: kindName, sortValue: kindName },
    {
      name: "Objects",
      cell: (group) => count(group.objects),
      sortValue: (group) => group.objects,
    },
    {
      name: "Count",
      cell: (group) => count(group.count),
      sortValue: (group) => group.count,
    },
    {
      name: "Last seen",
      cell: (group) => ago(group.last),
      // Newest first in ascending order
      sortValue: (group) => (group.last === null ? null : -group.last),
    },
  ]
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {error && (
        <p role="alert" className="pb-2 text-sm break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {!error && !groups && (
        <p className="text-sm">
          <Loading label="Loading warnings…" />
        </p>
      )}
      {/* It is not re-read over time, so show what point in time the elapsed times are from */}
      {readAt !== null && (
        <p className="pb-2 text-sm text-muted-foreground">
          {asOfNote(dayTime(readAt, Date.now()))}
        </p>
      )}
      {truncated && (
        <p className="pb-2 text-sm text-muted-foreground">
          {cappedNote("warning events")}
        </p>
      )}
      {view.gaps.length > 0 && (
        <p className="pb-2 text-sm break-words text-warning">
          {gapsNote("warning events", view.gaps)?.text}
        </p>
      )}
      {view.namesNotes.map((note) => (
        <p
          key={note}
          className="pb-2 text-sm break-words text-muted-foreground"
        >
          {note}
        </p>
      ))}
      {/* When cut off at the limit, or when some namespaces cannot be read, there may be more in
          the rest, so do not say there is none */}
      {groups?.length === 0 && !truncated && view.gaps.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {view.total > 0
            ? "No warning events match the search"
            : "No warning events"}
        </p>
      )}
      {groups && groups.length > 0 && (
        // The table takes the full height of its parent. Wrap it in a div without a set height, so
        // that there is only the one outer vertical scroll.
        <div>
          <SectionTable
            label="Warnings by reason"
            columns={columns}
            rows={groups}
            rowKey={(group) => group.key}
            detail={(group) => (
              <WarningMessages group={group} view={view} ago={ago} />
            )}
          />
        </div>
      )}
    </div>
  )
}

function WarningMessages({
  group,
  view,
  ago,
}: {
  group: WarningGroup
  view: WarningsSection
  ago: (last: number | null) => string
}) {
  // Only opened rows are drawn, so request the workload names when drawn
  useEffect(view.onDetail, [])
  return (
    <>
      <ul className="flex flex-col gap-2">
        {group.messages.map(({ message, objects, count: times, last }) => (
          <li key={message}>
            <p>{message || "No message"}</p>
            <p className="text-muted-foreground">
              {[`Count ${count(times)}`, ago(last)].filter(Boolean).join(", ")}
            </p>
            <WarningObjects objects={objects} view={view} />
          </li>
        ))}
      </ul>
      {/* Placed at the end so that removing it after reading finishes does not move the rows
          above */}
      {view.namesLoading &&
        group.messages.some(({ objects }) => objects.some(isTraceablePod)) && (
          <Loading className="pt-2" label="Reading workload names…" />
        )}
    </>
  )
}

function WarningObjects({
  objects,
  view: { names, openRelated },
}: {
  objects: readonly WarningObject[]
  view: WarningsSection
}) {
  const [all, setAll] = useState(false)
  return (
    <>
      <ul className="pl-3">
        {(all ? objects : objects.slice(0, SHOWN_OBJECTS)).map((object) => {
          const { group, kind, namespace, name, uid } = object
          const workload = isTraceablePod(object) ? names?.get(uid) : undefined
          return (
            <li key={`${namespace}/${name}/${uid}`}>
              <RelatedLink
                target={{ group, kind, namespace, name, uid }}
                openRelated={openRelated}
              >
                {`${kind.toLowerCase()}/${name}`}
              </RelatedLink>
              {namespace && ` in ${namespace}`}
              {workload && `, part of ${workload}`}
            </li>
          )
        })}
      </ul>
      {objects.length > SHOWN_OBJECTS && (
        // Replaced by the reverse operation on the same button, so that pressing it does not remove
        // it (focus is not lost)
        <div className="mt-1.5 pl-3">
          <JumpButton onClick={() => setAll(!all)}>
            {all
              ? `Show first ${SHOWN_OBJECTS}`
              : `Show all ${count(objects.length)}`}
          </JumpButton>
        </div>
      )}
    </>
  )
}
