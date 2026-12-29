import type { ReactNode } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { FreshnessLines } from "@/adapter/in/components/overview/FreshnessLines"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type {
  UsedByLine,
  UsedBySection as UsedByValue,
} from "@/adapter/in/hooks/useUsedBy"
import { STALE_NOTE, VOLUME_NOTE } from "@/domain/config-freshness"

function columnsOf(
  openRelated: OpenRelated,
  hasValues: boolean,
): SectionColumn<UsedByLine>[] {
  const valueColumns: SectionColumn<UsedByLine>[] = [
    {
      name: "Keys",
      cell: ({ keys }) => keys && <div className="min-w-20">{keys}</div>,
      wrap: "narrow",
    },
    {
      name: "Changes take effect",
      cell: ({ effect }) => <div className="min-w-36">{effect}</div>,
      wrap: "narrow",
    },
    {
      name: "Container start",
      cell: ({ freshness }) =>
        freshness.length > 0 && (
          <div className="min-w-36">
            <FreshnessLines lines={freshness} />
          </div>
        ),
      wrap: "narrow",
    },
  ]
  return [
    {
      name: "Used by",
      cell: ({ label, target, note }) => (
        <div className="min-w-44">
          <RelatedLink target={target} openRelated={openRelated}>
            {label}
          </RelatedLink>
          {note && <div className="text-muted-foreground">{note}</div>}
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Where",
      cell: ({ where }) => <div className="min-w-32">{where}</div>,
      wrap: "narrow",
    },
    ...(hasValues ? valueColumns : []),
  ]
}

// What uses it and how a value change takes effect. It always writes the range examined and not
// examined, and never writes "unused".
export function UsedBySection({
  lines,
  count,
  loading,
  readAt,
  hasValues,
  immutable,
  empty,
  notes,
  actions,
  openRelated,
}: Omit<UsedByValue, "refresh" | "restartable"> & {
  // This section's operation (Restart workloads…)
  actions?: ReactNode
  openRelated: OpenRelated
}) {
  const freshness = (lines ?? []).flatMap((line) => line.freshness)
  const automatic = freshness.some(({ text }) =>
    text.startsWith("Not compared"),
  )
  return (
    <OverviewSection
      id="used-by"
      title="Used by"
      // "0" alone does not convey that some range was not examined, and reads as unused
      summary={count > 0 ? String(count) : undefined}
      readAt={readAt}
      initiallyOpen
    >
      {lines === null ? (
        loading && <Loading label="Reading Pods and workloads…" />
      ) : (
        <>
          {immutable && (
            <p className="mb-1.5">Immutable: values can't be changed</p>
          )}
          {freshness.some(({ stale }) => stale) && (
            <p className="mb-1.5">{STALE_NOTE}</p>
          )}
          {lines.length > 0 ? (
            <SectionTable
              label="Used by"
              columns={columnsOf(openRelated, hasValues)}
              rows={lines}
              rowKey={({ key }) => key}
            />
          ) : (
            <p>{empty}</p>
          )}
          {actions && <div className="mt-1.5 flex gap-2">{actions}</div>}
          <div className="mt-1.5 flex flex-col gap-1 break-words text-muted-foreground">
            {automatic && <p>{VOLUME_NOTE}</p>}
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        </>
      )}
    </OverviewSection>
  )
}
