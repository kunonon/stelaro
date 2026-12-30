import { useEffect, useId, useState } from "react"
import { ConnectedTabSelect } from "@/adapter/in/components/ConnectedTabSelect"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { clockTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type {
  ComparisonResult,
  RunningPair,
  SideName,
  WorkloadComparison,
} from "@/adapter/in/hooks/useWorkloadComparison"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { Input } from "@/adapter/in/ui/input"
import type { ComparedWorkload, WorkloadSide } from "@/domain/compare-workloads"
import { errorText } from "@/domain/error-text"
import { plural } from "@/domain/plural"

const RETAGGED = "Same tag, different digest"

function Images({
  side,
  state,
}: {
  side: WorkloadSide | null
  state: ComparedWorkload["state"]
}) {
  // A side not fully read cannot be said to lack it
  if (!side)
    return (
      <span className="text-muted-foreground">
        {state === "unknown" ? "Unknown" : "Not found"}
      </span>
    )
  return side.images.map(({ container, image }) => (
    <div key={container} className="font-mono text-xs">
      {side.images.length > 1 && (
        <span className="text-muted-foreground">{container}: </span>
      )}
      {image}
    </div>
  ))
}

const replicasText = ({ kind, left, right, state }: ComparedWorkload) => {
  if (kind.kind === "DaemonSet") return "One per matching node"
  if (kind.kind === "CronJob") return "By schedule"
  if (left && right && left.replicas === right.replicas)
    return `${left.replicas} on both`
  const unread = state === "unknown"
  return [
    ...(left ? [`${left.replicas} left`] : unread ? ["unknown left"] : []),
    ...(right ? [`${right.replicas} right`] : unread ? ["unknown right"] : []),
  ].join(", ")
}

// Rows that cannot be determined are counted separately, not called different
function countText(total: number, differing: readonly ComparedWorkload[]) {
  const unknown = differing.filter(({ state }) => state === "unknown").length
  const count = differing.length - unknown
  return [
    `${count} of ${plural(total, "workload")} ${count === 1 || total === 1 ? "differs" : "differ"}.`,
    ...(unknown > 0 ? [`${unknown} cannot be compared.`] : []),
  ].join(" ")
}

function differenceText(
  row: ComparedWorkload,
  names: ComparisonResult["names"],
  running: RunningPair | undefined,
): string[] {
  const absent = row.left ? names.right : names.left
  switch (row.state) {
    case "only-left":
      return [`Only in ${names.left}`]
    case "only-right":
      return [`Only in ${names.right}`]
    case "unknown":
      return [
        `Cannot tell: not all ${row.kind.label} in ${absent} could be read`,
      ]
    default:
      return [
        ...(row.images ? ["Images"] : []),
        ...(row.replicas ? ["Replicas"] : []),
        ...(running && running.retagged.length > 0 ? [RETAGGED] : []),
      ]
  }
}

// The running images of an opened row. Requests reading when drawn.
function Running({
  row,
  names,
  running,
  onOpen,
}: {
  row: ComparedWorkload
  names: ComparisonResult["names"]
  running: RunningPair | undefined
  onOpen: (row: ComparedWorkload) => void
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: request only once when opened
  useEffect(() => onOpen(row), [])
  if (running?.state !== "read")
    return <Loading label="Reading running images…" />
  const side = (name: SideName) => {
    const found = running[name]
    if (!found) return null
    return (
      <div className="min-w-0 flex-1 basis-72">
        <h4 className="font-medium">Running in {names[name]}</h4>
        {found.error ? (
          <p className="text-destructive">{errorText(found.error)}</p>
        ) : found.images.length === 0 ? (
          <p className="text-muted-foreground">
            No pods report a running image.
          </p>
        ) : (
          <ul className="space-y-1">
            {found.images.map(({ container, image, digests, unreadable }) => (
              <li key={`${container} ${image}`}>
                <span className="font-mono text-xs">
                  {container}: {image}
                </span>
                {digests.map((digest) => (
                  <div key={digest} className="font-mono text-xs">
                    {digest}
                  </div>
                ))}
                {unreadable && (
                  <div className="text-muted-foreground">
                    Some pods report an image ID that cannot be compared.
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-4">
        {side("left")}
        {side("right")}
      </div>
      {running.retagged.length > 0 && (
        <p className="text-warning">
          {`${RETAGGED}: ${running.retagged.join(", ")}. This can also happen when the nodes use different platforms, so the images are not necessarily different.`}
        </p>
      )}
    </div>
  )
}

// A comparison table of workloads in two places. By default only rows with differences are shown.
export function CompareWorkloadsTool({
  comparison,
}: {
  comparison: WorkloadComparison
}) {
  const id = useId()
  const [all, setAll] = useState(false)
  const { blocked, comparing, result, differing, running } = comparison
  const rows = result && (all ? result.rows : differing)
  const namespace = (
    side: SideName,
    value: string,
    onChange: (name: string) => void,
  ) => (
    <span className="flex items-center gap-2">
      <span className="text-muted-foreground">Namespace</span>
      <Input
        aria-label={
          side === "left" ? "Namespace on the left" : "Namespace on the right"
        }
        className="h-7 w-44"
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </span>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 text-sm">
      <form
        className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!comparing) comparison.onCompare()
        }}
      >
        <span className="font-medium">Left</span>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 truncate" title={comparison.ownName}>
            {comparison.ownName}
          </span>
          {namespace("left", comparison.left, comparison.onLeftNamespace)}
        </div>
        <span className="font-medium">Right</span>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ConnectedTabSelect
            size="sm"
            aria-label="Cluster on the right"
            tabs={comparison.tabs}
            value={comparison.rightId}
            onChange={comparison.onRight}
          />
          {namespace("right", comparison.right, comparison.onRightNamespace)}
          <DisabledHint reason={blocked}>
            <Button
              type="submit"
              size="sm"
              disabled={blocked !== null || comparing}
              focusableWhenDisabled
            >
              Compare
            </Button>
          </DisabledHint>
        </div>
      </form>
      {/* Always draw the container so that completion and the count are announced */}
      <div role="status">
        {comparing ? (
          <Loading label="Reading workloads on both sides…" />
        ) : !result ? (
          <p className="text-muted-foreground">
            {blocked
              ? `${blocked}.`
              : "Press Compare to read Deployments, StatefulSets, DaemonSets, and CronJobs on both sides."}
          </p>
        ) : result.problems.length === 0 ? (
          <p>
            {result.rows.length === 0
              ? result.notes.length > 0
                ? "No workloads were found in what could be read."
                : "Neither namespace has any workloads."
              : `${countText(result.rows.length, differing)} Read at ${clockTime(result.readAt)}.`}
          </p>
        ) : null}
      </div>
      {result?.problems.map((text) => (
        <p key={text} role="alert" className="wrap-anywhere text-destructive">
          {text}
        </p>
      ))}
      {result?.notes.map((text) => (
        <p key={text} className="wrap-anywhere text-warning">
          {text}
        </p>
      ))}
      {result && rows && result.rows.length > 0 && (
        <div className="flex flex-col gap-2">
          <label
            htmlFor={`${id}-all`}
            className="flex items-center gap-1.5 self-start"
          >
            <Checkbox
              id={`${id}-all`}
              checked={all}
              onChange={(event) => setAll(event.currentTarget.checked)}
            />
            Show all workloads
          </label>
          {rows.length > 0 && (
            <SectionTable
              // Close opened rows on a re-read (so previously read images are not left shown)
              key={result.readAt}
              label="Compared workloads"
              columns={[
                {
                  name: "Workload",
                  cell: ({ kind, name }: ComparedWorkload) =>
                    `${kind.kind}/${name}`,
                  sortValue: ({ key }) => key,
                  wrap: "wide",
                },
                {
                  // Headings do not wrap. Including the tab name would cut off the Difference
                  // column at detail pane width.
                  name: "Images on the left",
                  cell: ({ left, state }: ComparedWorkload) => (
                    <Images side={left} state={state} />
                  ),
                  wrap: "narrow",
                },
                {
                  name: "Images on the right",
                  cell: ({ right, state }: ComparedWorkload) => (
                    <Images side={right} state={state} />
                  ),
                  wrap: "narrow",
                },
                { name: "Replicas", cell: replicasText },
                {
                  name: "Difference",
                  cell: (row: ComparedWorkload) => {
                    const texts = differenceText(
                      row,
                      result.names,
                      running[row.key],
                    )
                    return texts.length === 0 ? (
                      <span className="text-muted-foreground">None</span>
                    ) : (
                      texts.map((text) => <div key={text}>{text}</div>)
                    )
                  },
                  wrap: "narrow",
                },
              ]}
              rows={rows}
              rowKey={({ key }) => key}
              detail={(row) => (
                <Running
                  row={row}
                  names={result.names}
                  running={running[row.key]}
                  onOpen={comparison.onOpenRow}
                />
              )}
            />
          )}
          <p className="text-muted-foreground">
            Images are compared as they are written in the manifests. Open a row
            to compare the digests that are running.
          </p>
        </div>
      )}
    </div>
  )
}
