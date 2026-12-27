import { useMemo } from "react"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { type AppliedChanges, changedSinceApply } from "@/domain/last-applied"
import { type FieldManager, ownedFields } from "@/domain/managed-fields"

function OwnedFields({ entry }: { entry: FieldManager }) {
  const fields = ownedFields(entry)
  if (fields.length === 0) return "No fields are recorded."
  return (
    <ul aria-label={`Fields of ${entry.manager}`} className="font-mono text-xs">
      {fields.map((field) => (
        <li key={field}>{field}</li>
      ))}
    </ul>
  )
}

// The text for why they cannot be compared, or that there is no difference. Empty when there are
// differences.
function changesNote(result: AppliedChanges): string {
  switch (result.state) {
    case "missing":
      return "Cannot compare: there is no last-applied-configuration annotation. Only client-side apply writes it."
    case "unreadable":
      return "Cannot compare: the last-applied-configuration annotation could not be read."
    case "version":
      return `Cannot compare: ${result.applied || "an unknown version"} was applied, but this resource was read as ${result.live}.`
    case "compared":
      return result.changes.length > 0
        ? ""
        : "No applied field differs from the live resource. If a tool still reports a difference, its source, such as Git, may have changed since the last apply."
  }
}

function ChangedSinceApply({
  object,
  secret,
}: {
  object: unknown
  secret: boolean
}) {
  const result = useMemo(
    () => changedSinceApply(object, secret),
    [object, secret],
  )
  const note = changesNote(result)
  return (
    <div className="mt-3">
      <h4 className="mb-1.5 text-xs font-semibold text-muted-foreground">
        Changed since last apply
      </h4>
      {note && <p className="text-muted-foreground">{note}</p>}
      {result.state === "compared" && result.changes.length > 0 && (
        <SectionTable
          label="Changed since last apply"
          columns={[
            { name: "Field", cell: ({ field }) => field, wrap: "wide" },
            { name: "Applied", cell: ({ applied }) => applied, wrap: "narrow" },
            { name: "Live", cell: ({ live }) => live, wrap: "narrow" },
            {
              name: "Manager",
              cell: ({ managers }) => (
                <div className="min-w-36">
                  {managers.join(", ") || "Not recorded"}
                </div>
              ),
              wrap: "narrow",
            },
          ]}
          rows={result.changes}
          // A difference only in order can be listed together with differences within the same
          // field
          rowKey={({ field }, at) => `${at}:${field}`}
        />
      )}
    </div>
  )
}

// The writers of fields (metadata.managedFields). The time is per writer, not the time the field
// changed.
export function FieldManagersSection({
  managers,
  object,
  secret,
}: {
  managers: FieldManager[]
  object: unknown
  // Whether it is a Secret. Masks the applied and current values.
  secret: boolean
}) {
  return (
    <OverviewSection
      id="field-managers"
      title="Field managers"
      summary={String(managers.length)}
    >
      {managers.length === 0 ? (
        <p className="text-muted-foreground">No field managers are recorded.</p>
      ) : (
        <SectionTable
          label="Field managers"
          columns={[
            { name: "Manager", cell: ({ manager }) => manager },
            { name: "Operation", cell: ({ operation }) => operation },
            { name: "Subresource", cell: ({ subresource }) => subresource },
            {
              name: "Last write by this manager",
              // Records such as an HPA changing replicas have no time
              cell: ({ time }) =>
                time ? <Elapsed at={time} /> : "Not recorded",
            },
          ]}
          rows={managers}
          rowKey={({ manager, operation, subresource, apiVersion }) =>
            [manager, operation, subresource, apiVersion].join(" ")
          }
          detail={(entry) => <OwnedFields entry={entry} />}
        />
      )}
      <ChangedSinceApply object={object} secret={secret} />
    </OverviewSection>
  )
}
