import { type ReactNode, use, useLayoutEffect, useRef } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { cappedNote } from "@/domain/read-note"
import type { RevisionRow } from "@/domain/workload-pods"

// Update progress and Pod counts per revision. It does not give the reason for no progress; it only
// offers a button to the reason section (why).
export function RolloutSection({
  status,
  rows,
  note,
  pending,
  grouped,
  error,
  unresolved,
  truncated,
  hasTrouble,
  podsError,
  action,
}: NonNullable<WorkloadSections["rollout"]> & {
  // Whether the reason section is shown
  hasTrouble: boolean
  // Why the owned Pods could not be read
  podsError: string
  // The action placed to the right of the progress row (Pause rollout, Resume rollout). null if
  // none.
  action?: ReactNode
}) {
  const { setOpen } = use(SectionStateContext)
  const line = useRef<HTMLDivElement>(null)
  const goToTrouble = () => {
    setOpen("why", true, true)
    line.current
      ?.closest('[role="tabpanel"]')
      ?.querySelector<HTMLElement>('[data-section="why"] h3 button')
      ?.focus()
  }
  // The action button disappears when the update finishes. If focus that was on the button, or on
  // the question bar that disappears at the same time, is lost, move it to the section heading.
  // Do not move it when focus was nowhere before drawing.
  const actionArea = useRef<HTMLSpanElement>(null)
  const hasAction = Boolean(action)
  const mayLose =
    !hasAction &&
    actionArea.current !== null &&
    document.activeElement !== null &&
    document.activeElement !== document.body
  useLayoutEffect(() => {
    const focused = document.activeElement
    if (mayLose && (focused === null || focused === document.body))
      line.current
        ?.closest('[data-section="rollout"]')
        ?.querySelector<HTMLElement>("h3 button")
        ?.focus()
  }, [mayLose])
  return (
    <OverviewSection
      id="rollout"
      title="Rollout"
      summary={status.text}
      problem={status.phase === "stalled" ? "Stalled" : undefined}
      initiallyOpen
    >
      <div ref={line} className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex min-w-0 items-center gap-2 font-medium">
          <StatusDot tone={status.tone} />
          <span className="min-w-0 wrap-anywhere">{status.text}</span>
        </p>
        {hasTrouble && (
          <JumpButton onClick={goToTrouble}>
            {status.phase === "stalled"
              ? "Stalled, see above"
              : "See why above"}
          </JumpButton>
        )}
        {hasAction && <span ref={actionArea}>{action}</span>}
      </div>
      {status.settings.map((setting) => (
        <p key={setting} className="pl-4.5 text-muted-foreground">
          {setting}
        </p>
      ))}
      {note && <p className="pl-4.5 text-muted-foreground">{note}</p>}
      <div className="mt-1.5 flex flex-col gap-1.5">
        {error && (
          <p className="break-words text-muted-foreground">
            {grouped
              ? `Could not read revisions: ${error}`
              : `Pods cannot be grouped by revision: ${error}`}
          </p>
        )}
        {rows === null && podsError ? (
          <p className="break-words text-muted-foreground">
            Pods cannot be grouped by revision: {podsError}
          </p>
        ) : pending || (!error && (rows === null || !grouped)) ? (
          <Loading label="Reading revisions…" />
        ) : null}
        {grouped && rows !== null && rows.length > 0 && (
          <SectionTable
            label="Revisions"
            columns={[
              {
                name: "Revision",
                cell: ({ label, isNew }: RevisionRow) =>
                  isNew ? `${label} (new)` : label,
              },
              {
                name: "Ready",
                cell: ({ ready, pods }) => `${ready}/${pods}`,
              },
              {
                name: "Pods",
                cell: ({ pods, terminating }) =>
                  terminating > 0
                    ? `${pods} +${terminating} terminating`
                    : String(pods),
              },
              {
                name: "Images",
                wrap: "wide",
                // The difference between revisions can be only the registry path, so it is not
                // shortened
                cell: ({ images }) =>
                  images.length === 0
                    ? "—"
                    : images.map(({ container, image }) => (
                        <div key={container}>
                          {images.length > 1 ? `${container}: ${image}` : image}
                        </div>
                      )),
              },
            ]}
            rows={rows}
            rowKey={({ key }) => key}
          />
        )}
        {grouped && truncated && (
          <p className="text-muted-foreground">{cappedNote("pods")}</p>
        )}
        {grouped && unresolved > 0 && (
          <p className="text-muted-foreground">
            {unresolved === 1 ? "1 pod is" : `${unresolved} pods are`} not
            counted here, because the controller could not be determined.
          </p>
        )}
      </div>
    </OverviewSection>
  )
}
