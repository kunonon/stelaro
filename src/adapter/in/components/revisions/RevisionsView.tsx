import { useId, useMemo, useRef, useState } from "react"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { TemplateDiff } from "@/adapter/in/components/revisions/TemplateDiff"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { plural } from "@/domain/plural"
import { cappedNote } from "@/domain/read-note"
import { revisionTexts, templateChanges } from "@/domain/revision-diff"
import type { Revision } from "@/domain/rollout"
import type { ColorScheme } from "@/domain/settings"

// Rolling back makes that row the current revision and removes the button. Focus at that time moves
// to the panel.
function PreviewButton({
  label,
  onClick,
}: {
  label: string
  onClick: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button)
  return (
    <Button
      ref={button}
      variant="outline"
      size="xs"
      aria-label={`Preview rollback to revision ${label}`}
      onClick={onClick}
    >
      Preview…
    </Button>
  )
}

function Compare({
  owned,
  newest,
  colorScheme,
}: {
  // Highest number first
  owned: readonly Revision[]
  newest: string | null
  colorScheme: ColorScheme
}) {
  const id = useId()
  const [picked, setPicked] = useState<{ from?: string; to?: string }>({})
  const keyed = (key: string | undefined) =>
    owned.find((revision) => revision.key === key)
  const nameOf = ({ key, label }: Revision) =>
    key === newest ? `${label} (current)` : label
  // Initially the current revision and the one numbered just before it
  const current = keyed(newest ?? undefined) ?? owned[0]
  const first = keyed(picked.to) ?? current
  const second =
    keyed(picked.from) ??
    owned.find(({ number }) => number < current.number) ??
    owned.filter((revision) => revision !== current)[0]
  // Regardless of selection order, the lower number goes on the left
  const [before, after] =
    second.number <= first.number ? [second, first] : [first, second]
  const [from, to] = useMemo(
    () => revisionTexts(before.template, after.template),
    [before.template, after.template],
  )
  const count = useMemo(
    () => templateChanges(before.template, after.template).length,
    [before.template, after.template],
  )
  const select = (label: string, side: "from" | "to", { key }: Revision) => (
    <>
      <label htmlFor={`${id}-${side}`}>{label}</label>
      <NativeSelect
        id={`${id}-${side}`}
        size="sm"
        aria-label={`${label} revision`}
        value={key}
        onChange={(event) =>
          setPicked({
            from: before.key,
            to: after.key,
            [side]: event.currentTarget.value,
          })
        }
      >
        {owned.map((revision) => (
          <NativeSelectOption key={revision.key} value={revision.key}>
            {nameOf(revision)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </>
  )
  return (
    <section
      aria-label="Compare revisions"
      className="flex min-h-0 flex-1 flex-col gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        {select("Compare", "from", before)}
        {select("with", "to", after)}
        <span role="status" className="text-muted-foreground">
          {before === after
            ? "Select two different revisions."
            : count === 0
              ? "The pod templates are the same."
              : `${plural(count, "field")} changed in the pod template.`}
        </span>
      </div>
      {count > 0 && (
        <TemplateDiff
          before={from}
          after={to}
          beforeLabel={`Revision ${nameOf(before)}`}
          afterLabel={`Revision ${nameOf(after)}`}
          colorScheme={colorScheme}
        />
      )}
    </section>
  )
}

// The list of revisions remaining in the cluster and the diff of two revisions' templates. Rollback
// is done by opening a work screen from a row.
export function RevisionsView({
  history,
  podsError,
  onPreview,
  colorScheme,
}: {
  // null if the label selector cannot be read and revisions cannot be selected
  history: WorkloadSections["history"]
  // Why the owned Pods could not be read. Empty if read.
  podsError: string
  onPreview: (revision: Revision) => void
  colorScheme: ColorScheme
}) {
  if (!history)
    return (
      <p>
        The label selector could not be read, so revisions can&apos;t be listed.
      </p>
    )
  const {
    owned,
    newest,
    note,
    pending,
    read,
    truncated,
    error,
    members,
    counts,
  } = history
  const failure = error && (
    <p role="alert" className="break-words text-destructive">
      Could not read revisions: {error}
    </p>
  )
  if (!read) return failure || <Loading label="Reading revisions…" />
  const notes = [
    pending ? "" : note,
    truncated ? "Only some of the revisions could be loaded." : "",
    !truncated && owned.length < 2 ? "No earlier revision is kept." : "",
    podsError
      ? `Pods could not be counted: ${podsError}`
      : members?.truncated
        ? `Pods could not be counted. ${cappedNote("pods")}`
        : members && !counts
          ? "Pods could not be counted: some of them could not be matched to a revision."
          : "",
  ].filter((line) => line !== "")
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {failure}
      {notes.length > 0 && (
        <div className="flex flex-col gap-1 text-muted-foreground">
          {notes.map((line) => (
            <p key={line} className="break-words">
              {line}
            </p>
          ))}
        </div>
      )}
      {owned.length > 0 && (
        <div className="shrink-0">
          <SectionTable
            label="Revisions"
            columns={[
              {
                name: "Revision",
                cell: ({ key, label }) =>
                  key === newest ? `${label} (current)` : label,
              },
              {
                name: "Template created",
                cell: ({ created }) => <Elapsed at={created} />,
              },
              {
                name: "Images",
                wrap: "wide",
                cell: ({ images }) =>
                  images.map(({ container, image }) => (
                    <div key={container}>
                      {images.length > 1 ? `${container}: ${image}` : image}
                    </div>
                  )),
              },
              {
                name: "Change cause",
                wrap: "narrow",
                // Narrower than "wide", so that Preview is not hidden in a narrow window
                cell: ({ changeCause }) => (
                  <div className="min-w-32">{changeCause || "—"}</div>
                ),
              },
              {
                name: "Pods",
                cell: ({ key }) =>
                  counts
                    ? (counts.get(key) ?? 0)
                    : members || podsError
                      ? "Can't tell"
                      : "…",
              },
              {
                name: "Roll back",
                cell: (revision) =>
                  revision.key !== newest && (
                    <PreviewButton
                      label={revision.label}
                      onClick={() => onPreview(revision)}
                    />
                  ),
              },
            ]}
            rows={owned}
            rowKey={({ key }) => key}
          />
        </div>
      )}
      {owned.length > 1 && (
        <Compare owned={owned} newest={newest} colorScheme={colorScheme} />
      )}
    </div>
  )
}
