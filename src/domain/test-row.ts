// One line of the result of actually sending. Typed separately from judgments derived from settings
// (domain/stages.ts), and under a separate heading in the UI.
export interface TestRow {
  key: string
  // What was checked.
  step: string
  // Where it was sent.
  to: string
  // answered means the peer replied but it is neither success nor failure (404 and so on).
  state:
    | "waiting"
    | "running"
    | "ok"
    | "answered"
    | "failed"
    | "notTested"
    | "notRun"
  // A short result text. Empty if not yet arrived.
  result: string
  // Time taken. null if unknown.
  ms: number | null
  // The text the result came from.
  evidence: string[]
}

export type TestResult = Pick<TestRow, "state" | "result" | "ms" | "evidence">
