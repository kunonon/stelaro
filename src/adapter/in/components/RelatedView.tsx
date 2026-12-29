import { useState } from "react"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { useRelated } from "@/adapter/in/hooks/useRelated"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { errorText } from "@/domain/error-text"
import { plural } from "@/domain/plural"

type Related = NonNullable<ReturnType<typeof useRelated>>
type Row = NonNullable<Related["value"]>["rows"][number]

// Indent of one level (px). Stop at 8 levels so that room for the name remains even in a deep tree.
const INDENT = 14
const MAX_INDENT = 8

// Related tab. Lists parents connected by owner references above and children below.
export function RelatedView({
  value,
  error,
  loading,
  progress,
  openRelated,
}: Related & { openRelated: OpenRelated }) {
  const [showUnchecked, setShowUnchecked] = useState(false)
  // When searching for kinds finishes, the states of the children found are counted again. Use
  // different sentences for what is being counted.
  const step =
    progress?.step === "status"
      ? "Reading the status of related resources…"
      : null
  if (!value)
    return error ? (
      <p role="alert" className="break-words text-destructive">
        {errorText(error)}
      </p>
    ) : (
      <Loading
        label={step ?? "Searching all kinds for related resources…"}
        progress={progress}
      />
    )
  const { rows, unchecked, notes } = value
  const current = rows.find((row) => row.current)
  const count = (wanted: (typeof unchecked)[number]["scope"]) =>
    unchecked.filter(({ scope }) => scope === wanted).length
  const missed = [
    ...(count("custom") > 0 ? ["custom resources"] : []),
    ...(count("kind") > 0 ? [plural(count("kind"), "kind")] : []),
    ...(count("group") > 0 ? [plural(count("group"), "API group")] : []),
  ].join(" and ")
  return (
    <div className="flex flex-col items-start gap-3">
      {loading && (
        <Loading label={step ?? "Reading again…"} progress={progress} />
      )}
      <p className="text-muted-foreground">
        Only relationships written in owner references are shown.
      </p>
      {notes.map((note) => (
        <p key={note} className="text-warning">
          {note}
        </p>
      ))}
      {/* The table takes the full width. */}
      <div className="w-full min-w-0">
        <SectionTable
          label="Related resources"
          columns={[
            {
              name: "Resource",
              wrap: "wide",
              cell: ({ ref, level, current: self, aside }: Row) => (
                <span
                  className="block"
                  style={{
                    paddingLeft: Math.min(level - 1, MAX_INDENT) * INDENT,
                  }}
                >
                  {/* The indent is visual only, so convey the level in text too. */}
                  <span className="sr-only">{`Level ${level}: `}</span>
                  {self ? (
                    <span className="font-semibold">
                      {ref.kind}/{ref.name} (this resource)
                    </span>
                  ) : (
                    <RelatedLink target={ref} openRelated={openRelated}>
                      {ref.kind}/{ref.name}
                    </RelatedLink>
                  )}
                  {aside && (
                    <span className="text-muted-foreground">
                      {" "}
                      (also an owner of this resource)
                    </span>
                  )}
                  {/* From a cluster-scoped starting point, children are in several namespaces. */}
                  {ref.namespace !== current?.ref.namespace &&
                    ref.namespace && (
                      <span className="text-muted-foreground">
                        {" "}
                        in {ref.namespace}
                      </span>
                    )}
                </span>
              ),
            },
            {
              name: "Status",
              cell: ({ readiness, problem }: Row) =>
                readiness ? (
                  <span className="inline-flex items-center gap-1.5">
                    {readiness.abnormal && <StatusDot tone="failing" />}
                    <span
                      className={readiness.abnormal ? "text-destructive" : ""}
                    >
                      {readiness.status}
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {problem ? "Could not read" : "Not read"}
                  </span>
                ),
            },
            {
              name: "Reason",
              wrap: "wide",
              cell: ({ readiness, problem }: Row) =>
                problem ? errorText(problem) : (readiness?.reason ?? ""),
            },
            {
              name: "Last change",
              cell: ({ readiness }: Row) =>
                readiness?.changedAt ? (
                  <Elapsed at={readiness.changedAt} />
                ) : (
                  <span className="text-muted-foreground">—</span>
                ),
            },
          ]}
          rows={rows}
          rowKey={({ ref }) =>
            ref.uid || `${ref.kind}/${ref.namespace ?? ""}/${ref.name}`
          }
        />
      </div>
      {unchecked.length > 0 && (
        <div>
          <Disclosure
            open={showUnchecked}
            onOpenChange={setShowUnchecked}
            className="text-warning"
          >
            {`Could not check ${missed}`}
          </Disclosure>
          {showUnchecked && (
            <ul className="mt-1 space-y-1">
              {unchecked.map(({ what, reason }) => (
                <li key={what} className="wrap-anywhere">
                  {what}: {reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
