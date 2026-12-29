import { invoke } from "@tauri-apps/api/core"
import { ConnectFailed, type ConnectFailure } from "@/domain/connect-failure"

// The number attached to attempts. It returns to 1 when the screen reloads, so the time is also put
// in the ID.
let attempts = 0

// Performs one cancellable attempt. It starts with an ID, and when the signal fires, asks Rust to
// cancel that ID.
// A failure carrying a stage where it stopped (ConnectFailure in connect_failure.rs) is rethrown as
// ConnectFailed.
export async function attempt<T>(
  signal: AbortSignal | undefined,
  start: (attempt: string) => Promise<T>,
): Promise<T> {
  // If canceled before starting, do not run the command.
  if (signal?.aborted) throw signal.reason
  attempts += 1
  const id = `${attempts}-${Date.now()}`
  const cancel = () => void invoke<void>("cancel_attempt", { attempt: id })
  signal?.addEventListener("abort", cancel)
  try {
    return await start(id)
  } catch (cause) {
    if (typeof cause === "object" && cause !== null && "stage" in cause)
      throw new ConnectFailed(cause as ConnectFailure)
    throw cause
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}
