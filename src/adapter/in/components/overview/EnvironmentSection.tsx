import { CheckSecretsButton } from "@/adapter/in/components/overview/CheckSecretsButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { ReferenceSections } from "@/adapter/in/hooks/useReferences"
import { ENVIRONMENT_NOTE, type EnvironmentRow } from "@/domain/environment"

// A ConfigMap sometimes holds an entire config file as one value
const VALUE_LIMIT = 300

function Value({ value, hidden }: EnvironmentRow) {
  if (hidden) return <span className="text-muted-foreground">Hidden</span>
  if (value === null) return null
  if (value === "") return <span className="text-muted-foreground">Empty</span>
  return (
    <div className="min-w-40 whitespace-pre-wrap">
      {value.length > VALUE_LIMIT
        ? `${value.slice(0, VALUE_LIMIT)}… (${value.length.toLocaleString("en-US")} characters)`
        : value}
    </div>
  )
}

// Where environment variables come from, per container. It reads the same things as References and
// adds no requests.
export function EnvironmentSection({
  containers,
  summary,
  readAt,
  secrets,
}: NonNullable<ReferenceSections["environment"]>) {
  return (
    <OverviewSection
      id="environment"
      title="Environment"
      summary={summary}
      readAt={readAt}
    >
      <p className="text-muted-foreground">{ENVIRONMENT_NOTE}</p>
      {secrets.count > 0 && (
        <div className="mt-1.5">
          <CheckSecretsButton {...secrets} />
        </div>
      )}
      {containers.map(({ name, role, rows }) => (
        <div key={name} className="mt-2">
          <h4 className="mb-1 font-medium">
            {role === "container" ? name : `${name} (${role})`}
          </h4>
          <SectionTable
            label={`Environment of ${name}`}
            columns={[
              {
                name: "Name",
                cell: (row) => <div className="min-w-32">{row.name}</div>,
                wrap: "narrow",
              },
              {
                name: "Value",
                cell: (row) => <Value {...row} />,
                wrap: "narrow",
              },
              {
                name: "Source",
                cell: ({ source, notes }) => (
                  <div className="min-w-40">
                    {source}
                    {notes.map((note) => (
                      <div key={note} className="text-muted-foreground">
                        {note}
                      </div>
                    ))}
                  </div>
                ),
                wrap: "narrow",
              },
              {
                name: "Status",
                cell: ({ status, problem }) =>
                  status && (
                    <div
                      className={`min-w-28 ${problem ? "font-medium text-destructive" : "text-muted-foreground"}`}
                    >
                      {status}
                    </div>
                  ),
                wrap: "narrow",
              },
            ]}
            rows={rows}
            rowKey={(row, at) => `${at}:${row.name}`}
          />
        </div>
      ))}
    </OverviewSection>
  )
}
