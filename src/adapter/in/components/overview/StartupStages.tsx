import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { SpanBar } from "@/adapter/in/ui/span-bar"
import { formatElapsed } from "@/domain/format"
import type { PodStartup, StartupStage } from "@/domain/pod-startup"

// The duration of a stage. If not finished, the duration up to the read time.
function tookText({ from, to, state }: StartupStage, asOf: number): string {
  if (state === "unknown") return "Unknown"
  if (from === null) return "—"
  return state === "waiting"
    ? `${formatElapsed(asOf - from)} so far`
    : formatElapsed((to ?? from) - from)
}

const sentence = (text: string) => text && text[0].toUpperCase() + text.slice(1)

// The elapsed time per stage from Pod creation to Ready. The same information as the bar lengths is
// also shown in text.
export function StartupStages({
  stages,
  created,
  asOf,
  summary,
  pulls,
}: PodStartup & {
  // When the Pod was read
  asOf: number
  summary: string
  // Image pull time per container
  pulls: ReadonlyMap<string, string>
}) {
  const waiting = stages.some(({ state }) => state === "waiting")
  const end = Math.max(
    ...stages.flatMap(({ from, to }) => [from ?? created, to ?? created]),
    ...(waiting ? [asOf] : []),
  )
  // For a Pod that finished in the same second it was created, the length is 0
  const at = (time: number) => (time - created) / Math.max(end - created, 1)
  const barOf = (stage: StartupStage) => {
    const { label, from, to, state } = stage
    const since = (time: number) => formatElapsed(time - created)
    if (state === "unknown")
      return (
        <SpanBar
          aria-label={`${label}: unknown`}
          state="unknown"
          from={0}
          to={1}
        />
      )
    // A stage that is only waiting its turn has not started, so it is not drawn
    if (state === "waiting" && from === null) return null
    const waits = state === "waiting"
    const stop = waits ? asOf : (to ?? created)
    const span =
      from === null
        ? `finished ${since(stop)} after the pod was created`
        : waits
          ? `from ${since(from)} after the pod was created, not finished yet`
          : `from ${since(from)} to ${since(stop)} after the pod was created`
    return (
      <SpanBar
        aria-label={`${label}: ${span}`}
        state={waits ? "running" : "done"}
        from={from === null ? null : at(from)}
        to={at(stop)}
      />
    )
  }
  const noteOf = ({ container, reason }: StartupStage) => {
    const pulled = pulls.get(container)
    return [
      sentence(reason),
      ...(pulled ? [`Pulled the image in ${pulled}`] : []),
    ]
      .filter(Boolean)
      .join(". ")
  }
  return (
    <>
      <p className="mb-1.5 font-medium wrap-anywhere">{summary}</p>
      <SectionTable
        label="Startup"
        columns={[
          { name: "Step", cell: ({ label }: StartupStage) => label },
          { name: "Timeline", cell: barOf },
          { name: "Took", cell: (stage) => tookText(stage, asOf) },
          ...(stages.some((stage) => noteOf(stage) !== "")
            ? [{ name: "Note", wrap: "wide" as const, cell: noteOf }]
            : []),
        ]}
        rows={stages}
        rowKey={({ label }) => label}
      />
      <p className="mt-1.5 text-muted-foreground">
        The Ready step shows the last time the pod became ready.
      </p>
    </>
  )
}
