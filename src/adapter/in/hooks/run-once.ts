import type { RunOutcome } from "@/domain/container-run"
import { errorMessage } from "@/domain/error-text"

// Requests a one-shot command. A rejection before sending is also returned as a failure-to-start
// result.
export async function runOnce(
  signal: AbortSignal,
  go: () => Promise<RunOutcome>,
): Promise<RunOutcome> {
  try {
    return await go()
  } catch (cause) {
    return {
      kind: "notStarted",
      code: null,
      error: signal.aborted ? "Cancelled." : errorMessage(cause),
      noShell: false,
    }
  }
}
