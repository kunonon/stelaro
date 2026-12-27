import { use, useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import type {
  RestartRow,
  RestartUsersWork as RestartUsersValue,
} from "@/adapter/in/hooks/useRestartUsersWork"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { LockIcon } from "@/adapter/in/ui/icons"
import type { AccessNeed } from "@/domain/access"
import { plural } from "@/domain/plural"

function Pick({
  row,
  reason,
  picked,
  onPick,
}: {
  row: RestartRow
  reason: string | null
  picked: boolean
  onPick: (picked: boolean) => void
}) {
  const id = useId()
  return (
    <div className="min-w-44">
      <span className="flex items-start gap-2">
        <span className="flex h-5 items-center">
          <Checkbox
            id={id}
            checked={picked}
            disabled={reason !== null}
            aria-describedby={reason ? `${id}-reason` : undefined}
            onChange={(event) => onPick(event.target.checked)}
          />
        </span>
        <label htmlFor={id} className="wrap-anywhere">
          {`${row.kind} ${row.name}`}
        </label>
      </span>
      {row.stale && (
        <div className="pl-6 text-warning">May be running old values</div>
      )}
      {reason && (
        <div id={`${id}-reason`} className="pl-6 text-muted-foreground">
          {reason}
        </div>
      )}
    </div>
  )
}

// Chooses the workloads to restart so that they re-read a value. denied is why it is known that
// permission is missing.
export function RestartUsersWork({
  work,
  busy,
  denied,
}: {
  work: RestartUsersValue
  busy: string | null
  denied: (need: AccessNeed) => string | null
}) {
  const { rows, picked, readOnly } = work
  const lockReason = use(LockReasonContext)
  if (rows === null)
    return <Loading label="Reading the workloads…" progress={work.progress} />
  const reasonOf = (row: RestartRow) => row.blocked ?? denied(row.need)
  const chosen = rows.filter(
    (row) => picked.has(row.uid) && reasonOf(row) === null,
  )
  const reason =
    work.blocked ?? busy ?? (chosen.length === 0 ? "Choose a workload" : null)
  return (
    <div className="flex min-h-full flex-col gap-4">
      <p>
        These workloads read the values only when their containers start.
        Restart them to use the latest values.
      </p>
      <SectionTable
        label="Workloads to restart"
        columns={[
          {
            name: "Workload",
            wrap: "narrow",
            cell: (row: RestartRow) => (
              <Pick
                row={row}
                reason={reasonOf(row)}
                picked={chosen.includes(row)}
                onPick={(on) => work.onPick(row.uid, on)}
              />
            ),
          },
          { name: "Pods", cell: ({ pods }) => pods ?? "—" },
          { name: "Update strategy", cell: ({ strategy }) => strategy || "—" },
          {
            name: "What happens",
            wrap: "wide",
            cell: ({ notes }) => notes.map((note) => <p key={note}>{note}</p>),
          },
        ]}
        rows={rows}
        rowKey={({ uid }) => uid}
      />
      <ul className="flex flex-col gap-1 text-muted-foreground">
        <li>
          Workloads restart one at a time. The next one starts after the
          previous one is ready.
        </li>
        <li>If one fails or stops making progress, the rest are not sent.</li>
        <li>
          Restarting continues if you close this pane. Progress is also shown at
          the top of the tab.
        </li>
      </ul>
      <div className="flex-1" />
      <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-col gap-2 border-t bg-background px-4 py-2">
        {chosen.length > 0 && (
          <p className="font-medium wrap-anywhere">{work.questionOf(chosen)}</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={work.onCancel}>
            Cancel
          </Button>
          <DisabledHint
            reason={readOnly ? lockReason : reason}
            icon={readOnly && <LockIcon className="size-3" />}
          >
            <Button
              size="sm"
              disabled={readOnly || reason !== null}
              focusableWhenDisabled
              onClick={() => work.onConfirm(chosen)}
            >
              {readOnly && <LockIcon />}
              {chosen.length === 0
                ? "Restart"
                : `Restart ${plural(chosen.length, "workload")}`}
            </Button>
          </DisabledHint>
          <Button
            variant="outline"
            size="sm"
            disabled={work.loading}
            focusableWhenDisabled
            onClick={work.onReadAgain}
          >
            Read again
          </Button>
          {work.loading && (
            <Loading label="Reading again…" progress={work.progress} />
          )}
        </div>
      </div>
    </div>
  )
}
