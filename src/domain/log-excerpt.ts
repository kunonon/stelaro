// The text for copying a range of log lines with its source.

export interface LogExcerpt {
  // The context name in the kubeconfig.
  context: string
  // The namespaces, Pods and containers of the copied lines (each counted without duplicates).
  namespaces: readonly string[]
  pods: readonly string[]
  containers: readonly string[]
  // Whether it is the previous run's log.
  previous: boolean
  // The search text when filtering. Null if not filtered.
  filter: string | null
  // The pattern when filtered to lines of the same pattern. Null if not filtered.
  pattern: string | null
  // Whether there is a divider within the range where lines may be missing.
  missed: boolean
  // The line time (UTC) and the body with the same prefix as in the UI. Control sequences are
  // removed from the body. Dividers stay in the body but are not included in the line count or time
  // range.
  lines: readonly {
    time: string | null
    text: string
    divider?: boolean
  }[]
}

const named = (label: string, names: readonly string[]) =>
  `${label}${names.length > 1 ? "s" : ""}: ${names.join(", ")}`

export function logExcerpt({
  context,
  namespaces,
  pods,
  containers,
  previous,
  filter,
  pattern,
  missed,
  lines,
}: LogExcerpt): string {
  const written = lines.filter((line) => !line.divider)
  const times = written.flatMap((line) =>
    line.time === null ? [] : [line.time],
  )
  const body = lines.map((line) => line.text).join("\n")
  // The fence is longer than the longest run of ` in the body.
  const fence = "`".repeat(
    Math.max(3, ...(body.match(/`+/g) ?? []).map((run) => run.length + 1)),
  )
  return [
    `Context: ${context}`,
    named("Namespace", namespaces),
    named("Pod", pods),
    named("Container", containers),
    `Previous run: ${previous ? "yes" : "no"}`,
    times.length > 0
      ? `Time (UTC): ${times[0]} to ${times[times.length - 1]}`
      : "Time (UTC): unknown",
    `Lines: ${written.length}`,
    ...(filter === null ? [] : [`Filter: only lines matching ${filter}`]),
    ...(pattern === null
      ? []
      : [`Filter: only lines of the pattern ${pattern || "(empty line)"}`]),
    ...(missed
      ? [
          "Some lines may be missing: the logs of a run in between could not be read.",
        ]
      : []),
    "",
    fence,
    body,
    fence,
  ].join("\n")
}
