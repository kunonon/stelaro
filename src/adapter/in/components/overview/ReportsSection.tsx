import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import type { ReportsValue } from "@/adapter/in/hooks/useReports"
import type {
  PolicyFinding,
  PolicyReportLine,
  Vulnerability,
  VulnerabilityLine,
} from "@/domain/inspection-reports"

// The creation time is always included. The result or scan time is shown too if present.
function Times({ created, updated }: { created: string; updated: string }) {
  return (
    <>
      <Elapsed at={created} verb="created" />
      <Elapsed at={updated} verb="updated" />
    </>
  )
}

const FINDINGS: SectionColumn<PolicyFinding>[] = [
  {
    name: "Policy",
    cell: ({ policy, rule }) => (
      <div className="min-w-44 break-words">
        <div>{policy}</div>
        <div className="text-muted-foreground">{rule}</div>
      </div>
    ),
    wrap: "narrow",
  },
  {
    name: "Result",
    cell: ({ result, severity }) => (
      <div>
        <div>{result}</div>
        <div className="text-muted-foreground">{severity}</div>
      </div>
    ),
  },
  {
    name: "Message",
    cell: ({ message }) => <div className="min-w-44">{message}</div>,
    wrap: "wide",
  },
  {
    name: "Reported on",
    cell: ({ target, created, updated }) => (
      <div className="min-w-36">
        <div className="break-all">{target}</div>
        <Times created={created} updated={updated} />
      </div>
    ),
    wrap: "narrow",
  },
]

const REPORTS: SectionColumn<PolicyReportLine>[] = [
  {
    name: "Report",
    cell: ({ name, targets }) => (
      <div className="min-w-44 break-all">
        <div>{name}</div>
        <div className="text-muted-foreground">{targets.join(", ")}</div>
      </div>
    ),
    wrap: "narrow",
  },
  {
    name: "Results",
    cell: ({ counts }) =>
      Object.entries(counts)
        .filter(([, count]) => count > 0)
        .map(([result, count]) => `${count} ${result}`)
        .join(", ") || "none",
  },
  {
    name: "Times",
    cell: ({ created, updated }) => (
      <Times created={created} updated={updated} />
    ),
  },
]

const count = (
  name: string,
  value: (line: VulnerabilityLine) => number,
): SectionColumn<VulnerabilityLine> => ({
  name,
  cell: (line) => <span className="tabular-nums">{value(line)}</span>,
  sortValue: value,
})

const SCANS: SectionColumn<VulnerabilityLine>[] = [
  {
    name: "Container",
    cell: ({ container, target, counts }) => (
      <div className="min-w-32 break-all">
        <div>{container}</div>
        <div className="text-muted-foreground">{target}</div>
        {counts.unknown > 0 && (
          <div className="text-muted-foreground">
            {counts.unknown} of unknown severity
          </div>
        )}
      </div>
    ),
    wrap: "narrow",
  },
  count("Critical", ({ counts }) => counts.critical),
  count("High", ({ counts }) => counts.high),
  count("Medium", ({ counts }) => counts.medium),
  count("Low", ({ counts }) => counts.low),
  count("Fixable", ({ fixable }) => fixable),
  {
    name: "Report",
    cell: ({ created, updated }) => (
      <Times created={created} updated={updated} />
    ),
  },
]

const VULNERABILITIES: SectionColumn<Vulnerability>[] = [
  { name: "ID", cell: ({ id }) => id },
  { name: "Severity", cell: ({ severity }) => severity },
  {
    name: "Package",
    cell: (one) => <div className="min-w-32 break-all">{one.package}</div>,
    wrap: "narrow",
  },
  {
    name: "Installed",
    cell: ({ installed }) => <div className="min-w-24">{installed}</div>,
    wrap: "narrow",
  },
  {
    name: "Fixed in",
    cell: ({ fixed }) => <div className="min-w-24">{fixed || "no fix"}</div>,
    wrap: "narrow",
  },
]

function Notes({ notes }: { notes: readonly string[] }) {
  return notes.map((note) => (
    <p key={note} className="break-words text-muted-foreground">
      {note}
    </p>
  ))
}

// Reports of policy violations and vulnerabilities. None, 0 and unreadable are separate texts.
export function ReportsSection({
  apiError,
  gaps,
  policy,
  vulnerabilities,
  loading,
  readAt,
  error,
}: Omit<ReportsValue, "refresh">) {
  return (
    <OverviewSection id="reports" title="Reports" readAt={readAt} error={error}>
      {loading && !policy && !vulnerabilities && (
        <Loading label="Reading reports…" />
      )}
      <div className="flex flex-col gap-2">
        <Notes notes={[apiError, ...gaps].filter(Boolean)} />
        {policy && (
          <div className="flex flex-col gap-1">
            <h3 className="font-semibold">Policy results</h3>
            {policy.summary && <p>{policy.summary}</p>}
            {policy.findings.length > 0 && (
              <SectionTable
                label="Policy violations"
                columns={FINDINGS}
                rows={policy.findings}
                rowKey={({ key }) => key}
              />
            )}
            {policy.findings.length === 0 && policy.reports.length > 0 && (
              <SectionTable
                label="Policy reports"
                columns={REPORTS}
                rows={policy.reports}
                rowKey={({ key }) => key}
              />
            )}
            <Notes notes={policy.notes} />
          </div>
        )}
        {vulnerabilities && (
          <div className="flex flex-col gap-1">
            <h3 className="font-semibold">Vulnerabilities</h3>
            {vulnerabilities.summary && <p>{vulnerabilities.summary}</p>}
            {vulnerabilities.lines.length > 0 && (
              <SectionTable
                label="Vulnerability reports"
                columns={SCANS}
                rows={vulnerabilities.lines}
                rowKey={({ key }) => key}
                detail={(line) =>
                  line.vulnerabilities.length > 0 ? (
                    // The table frame fits its parent's height, so wrap it to keep it from
                    // shrinking to the height of the row's cell
                    <div>
                      <SectionTable
                        label={`Vulnerabilities of ${line.container}`}
                        columns={VULNERABILITIES}
                        rows={line.vulnerabilities}
                        rowKey={({ key }) => key}
                      />
                    </div>
                  ) : null
                }
              />
            )}
            <Notes notes={vulnerabilities.notes} />
          </div>
        )}
      </div>
    </OverviewSection>
  )
}
