import { type ReactNode, useId } from "react"
import { ConnectedTabSelect } from "@/adapter/in/components/ConnectedTabSelect"
import { clockTime } from "@/adapter/in/components/date-time"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { CheckSecretsButton } from "@/adapter/in/components/overview/CheckSecretsButton"
import { FreshnessLines } from "@/adapter/in/components/overview/FreshnessLines"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type {
  ReferenceLine,
  ReferenceSections,
} from "@/adapter/in/hooks/useReferences"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { STALE_NOTE, VOLUME_NOTE } from "@/domain/config-freshness"

type References = ReferenceSections["references"]

// Where to read. Initially the current namespace of the current cluster; after changing it, nothing
// is read until Check is pressed.
function Place({ place }: Pick<References, "place">) {
  const id = useId()
  const { elsewhere, ready, checking, checked, missing } = place
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (elsewhere && ready && !checking) place.onCheck()
      }}
    >
      <label htmlFor={id} className="text-muted-foreground">
        Check in
      </label>
      <ConnectedTabSelect
        id={id}
        size="sm"
        tabs={[...place.tabs]}
        value={place.tabId}
        onChange={place.onTab}
      />
      <Input
        aria-label="Namespace to check in"
        className="h-7 w-44"
        value={place.namespace}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => place.onNamespace(event.currentTarget.value)}
      />
      {elsewhere && (
        <Button
          type="submit"
          variant="outline"
          size="xs"
          disabled={!ready || checking}
          // Focus is not lost even though it is disabled while checking
          focusableWhenDisabled={checking}
        >
          Check
        </Button>
      )}
      <span role="status" className="text-muted-foreground">
        {!elsewhere ? (
          ""
        ) : place.tabId === null ? (
          "This tab was closed. Select a connected tab."
        ) : !ready ? (
          "Enter a namespace to check in."
        ) : checking ? (
          <Loading label="Checking…" />
        ) : !checked ? (
          "Press Check to read this place."
        ) : missing > 0 ? (
          `${missing} missing there`
        ) : (
          "Nothing missing in what was checked."
        )}
      </span>
    </form>
  )
}

const muted = (text: ReactNode) => (
  <div className="text-muted-foreground">{text}</div>
)

function columnsOf(
  openRelated: OpenRelated,
  elsewhere: boolean,
): SectionColumn<ReferenceLine>[] {
  return [
    {
      name: "Resource",
      cell: ({ label, target, note }) => (
        <div className="min-w-40">
          {target ? (
            <RelatedLink target={target} openRelated={openRelated}>
              {label}
            </RelatedLink>
          ) : (
            label
          )}
          {note && muted(note)}
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Keys",
      cell: ({ keys }) => keys && <div className="min-w-20">{keys}</div>,
      wrap: "narrow",
    },
    {
      name: "Used in",
      cell: ({ where }) => (
        <div className="min-w-32">
          {where.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Status",
      cell: ({ status: { text, problem, found, notes } }) => (
        <div className="min-w-32">
          <div
            className={
              problem
                ? "font-medium text-destructive"
                : found
                  ? undefined
                  : "text-muted-foreground"
            }
          >
            {text}
          </div>
          {notes.map((note) => (
            <div key={note} className="text-muted-foreground">
              {note}
            </div>
          ))}
        </div>
      ),
      wrap: "narrow",
    },
    ...(elsewhere
      ? []
      : [
          {
            name: "Last write",
            cell: ({ lastWrite, freshness }: ReferenceLine) =>
              lastWrite && (
                <div className="min-w-44">
                  <Elapsed at={lastWrite.time} />
                  {lastWrite.manager && muted(`by ${lastWrite.manager}`)}
                  <FreshnessLines lines={freshness} />
                </div>
              ),
            wrap: "narrow" as const,
          },
        ]),
  ]
}

// Whether the targets referenced by a Pod or workload exist. Containers possibly still running with
// old values appear on the same row.
export function ReferencesSection({
  lines,
  initiallyOpen,
  summary,
  problem,
  readAt,
  secretsReadAt,
  finishedNote,
  notes,
  place,
  secrets,
  openRelated,
}: References & { openRelated: OpenRelated }) {
  const freshness = lines.flatMap((line) => line.freshness)
  return (
    <OverviewSection
      id="references"
      title="References"
      summary={summary}
      problem={problem || undefined}
      readAt={readAt}
      initiallyOpen={initiallyOpen}
    >
      <div className="mb-1.5 flex flex-col gap-1.5">
        <Place place={place} />
        {secrets.count > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <CheckSecretsButton
              {...secrets}
              disabled={place.elsewhere && !place.ready}
            />
            <span className="text-muted-foreground">
              {secretsReadAt === null
                ? "Secrets are read only when you press this."
                : `Secrets checked at ${clockTime(secretsReadAt)}. Refresh does not read them again.`}
            </span>
          </div>
        )}
        {finishedNote && muted(finishedNote)}
        {freshness.some(({ stale }) => stale) && <p>{STALE_NOTE}</p>}
      </div>
      <SectionTable
        label="References"
        columns={columnsOf(openRelated, place.elsewhere)}
        rows={lines}
        rowKey={({ key }) => key}
      />
      {(notes.length > 0 ||
        freshness.some(({ text }) => text.startsWith("Not compared"))) && (
        <div className="mt-1.5 flex flex-col gap-1 break-words text-muted-foreground">
          {freshness.some(({ text }) => text.startsWith("Not compared")) && (
            <p>{VOLUME_NOTE}</p>
          )}
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}
    </OverviewSection>
  )
}
