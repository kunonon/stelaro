import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { UnusedSection } from "@/adapter/in/hooks/useUnusedView"
import { errorText } from "@/domain/error-text"
import { asOfNote } from "@/domain/read-note"
import type { DataItem, DataUse } from "@/domain/reference-index"

const TITLES: Record<DataUse, string> = {
  none: "No reference found",
  revisions: "Only by old revisions",
  managed: "Managed by the system",
  used: "Used",
}
const NOTES: Record<DataUse, string> = {
  none: "They can still be used by what was not checked. See the notes above.",
  revisions: "Rolling back to one of these revisions needs them.",
  managed: "No reference found, but something else created or owns them.",
  used: "",
}

// A list of ConfigMaps or Secrets split by the references found. It does not call anything unneeded
// and offers no delete operation.
export function UnusedView({
  groups,
  kind,
  namespace,
  readAt,
  loading,
  error,
  total,
  partial,
  notes,
  openRelated,
}: UnusedSection) {
  const columns: SectionColumn<DataItem>[] = [
    {
      name: "Name",
      wrap: "narrow",
      cell: ({ name }) => (
        <div className="min-w-44">
          <RelatedLink
            target={{ group: "", kind, namespace, name }}
            openRelated={openRelated}
          >
            {name}
          </RelatedLink>
        </div>
      ),
      sortValue: ({ name }) => name,
    },
    {
      name: "Details",
      wrap: "wide",
      cell: ({ notes }) => notes.join(", ") || "—",
    },
  ]
  const shown = (groups ?? []).filter(({ items }) => items.length > 0)
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 text-sm">
      {error && (
        <p role="alert" className="pb-2 break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {loading && !groups && <Loading label="Reading what uses them…" />}
      {readAt !== null && (
        <p className="pb-2 text-muted-foreground">
          {asOfNote(dayTime(readAt, Date.now()))}
        </p>
      )}
      {notes.length > 0 && (
        <ul
          aria-label="What was checked"
          className="flex flex-col gap-1 pb-3 break-words text-muted-foreground"
        >
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {groups && shown.length === 0 && (
        <p className="text-muted-foreground">
          {total > 0
            ? `No ${kind}s match the search`
            : `No ${kind}s in namespace ${namespace}`}
        </p>
      )}
      {shown.map(({ use, items }) => {
        const title =
          use === "none" && partial
            ? "No reference found in what could be read"
            : TITLES[use]
        return (
          <section key={use} className="pb-4">
            <h3 className="font-medium">
              {title} ({items.length.toLocaleString("en-US")})
            </h3>
            {NOTES[use] && (
              <p className="pb-1 text-muted-foreground">{NOTES[use]}</p>
            )}
            <SectionTable
              label={title}
              columns={columns}
              rows={items}
              rowKey={({ name }) => name}
            />
          </section>
        )
      })}
    </div>
  )
}
