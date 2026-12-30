import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { Spinner } from "@/adapter/in/ui/spinner"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { TestRow } from "@/domain/test-row"

const WAITING: Partial<Record<TestRow["state"], string>> = {
  waiting: "Waiting",
  running: "Testing…",
}

function Result({ row: { state, result } }: { row: TestRow }) {
  if (state === "running")
    return (
      <span className="inline-flex items-center gap-1.5">
        <Spinner className="size-3.5" />
        {WAITING.running}
      </span>
    )
  const text = result || (WAITING[state] ?? "")
  return state === "ok" || state === "failed" ? (
    <span
      className={`inline-flex items-center gap-1.5 ${state === "failed" ? "text-destructive" : ""}`}
    >
      <StatusDot tone={state === "ok" ? "ok" : "failing"} />
      {text}
    </span>
  ) : (
    <span
      className={state === "answered" ? undefined : "text-muted-foreground"}
    >
      {text}
    </span>
  )
}

// The results verified by actually sending. Headings and layout are kept separate from the stages
// decided from configuration (TraceStages).
export function TestRows({
  label,
  rows,
}: {
  label: string
  rows: readonly TestRow[]
}) {
  return (
    <SectionTable
      label={label}
      columns={[
        { name: "Step", cell: ({ step }: TestRow) => step },
        {
          name: "To",
          wrap: "wide",
          cell: ({ to }) => <span className="font-mono text-xs">{to}</span>,
        },
        {
          name: "Result",
          wrap: "wide",
          cell: (row) => (
            <>
              <Result row={row} />
              {row.evidence.map((line) => (
                <p key={line} className="text-muted-foreground">
                  {line}
                </p>
              ))}
            </>
          ),
        },
        {
          name: "Time",
          cell: ({ ms }) => (
            <span className="tabular-nums">
              {ms === null ? "—" : ms < 10 ? "<10 ms" : `${ms} ms`}
            </span>
          ),
        },
      ]}
      rows={rows}
      rowKey={({ key }) => key}
    />
  )
}
