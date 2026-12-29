import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { BackupsValue } from "@/adapter/in/hooks/useBackups"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ScheduleLine } from "@/domain/backups"
import { plural } from "@/domain/plural"

const columnsOf = (openRelated: OpenRelated): SectionColumn<ScheduleLine>[] => [
  {
    name: "Schedule",
    cell: ({ name, target, paused, included, filters, unknownBackups }) => (
      <div className="min-w-56 break-words">
        <RelatedLink target={target} openRelated={openRelated}>
          {target.namespace}/{name}
        </RelatedLink>
        {paused && <div>Paused</div>}
        {included === "unknown" && (
          <div>Can't tell whether it includes this namespace (pattern)</div>
        )}
        {filters.map((filter) => (
          <div key={filter} className="text-muted-foreground">
            {filter}
          </div>
        ))}
        {unknownBackups > 0 && (
          <div className="text-muted-foreground">
            Can't tell whether {plural(unknownBackups, "Backup")}{" "}
            {unknownBackups === 1 ? "includes" : "include"} this namespace
          </div>
        )}
      </div>
    ),
    wrap: "narrow",
  },
  {
    name: "Last completed",
    cell: ({ completed, completedNote }) => (
      <div className="min-w-44">
        {completed && (
          <>
            <Elapsed at={completed.at} />
            <div className="break-all text-muted-foreground">
              {completed.name}
            </div>
          </>
        )}
        {completedNote && <div>{completedNote}</div>}
      </div>
    ),
    wrap: "narrow",
  },
  {
    name: "Later failures",
    cell: ({ failures }) =>
      failures && (
        <div className="min-w-44">
          <div>{plural(failures.count, "failure")}, latest:</div>
          <Elapsed at={failures.at} />
          <div className="break-words">
            {failures.name}: {failures.reason}
          </div>
        </div>
      ),
    wrap: "narrow",
  },
]

// Velero Schedules that include this namespace, and the time of the last one that Completed. It
// does not write "backed up".
export function BackupsSection({
  lines,
  empty,
  notes,
  snapshotsInStorage,
  loading,
  readAt,
  error,
  openRelated,
}: Omit<BackupsValue, "refresh"> & { openRelated: OpenRelated }) {
  return (
    <OverviewSection id="backups" title="Backups" readAt={readAt} error={error}>
      {!lines ? (
        loading && <Loading label="Reading Velero Schedules and Backups…" />
      ) : (
        <>
          {lines.length > 0 && (
            <SectionTable
              label="Velero Schedules"
              columns={columnsOf(openRelated)}
              rows={lines}
              rowKey={({ key }) => key}
            />
          )}
          {empty && <p className="break-words">{empty}</p>}
          <div className="mt-1.5 flex flex-col gap-1 break-words text-muted-foreground">
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
            <p>
              This does not show whether the data in the volumes is included or
              can be restored.
            </p>
            <p>Backups made without a Schedule are not listed.</p>
            {snapshotsInStorage && (
              <p>Snapshots of this claim are listed in Storage.</p>
            )}
          </div>
        </>
      )}
    </OverviewSection>
  )
}
