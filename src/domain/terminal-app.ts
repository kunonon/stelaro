import type { SavedSource } from "@/domain/tabs"

// An external terminal app opened pinned to the connection.
export interface TerminalApp {
  // The value saved in the settings file.
  id: string
  name: string
  installed: boolean
}

// Why an external terminal cannot be opened. null if it can.
export function terminalBlocked(source: SavedSource | null): string | null {
  switch (source?.kind) {
    case "text":
      return "A pasted kubeconfig is not saved to a file."
    case "wsl":
      return "This kubeconfig is inside WSL. Open a terminal in WSL instead."
    case undefined:
      return "Connect to a cluster first."
    default:
      return null
  }
}

// Name of the terminal app used. null if not read yet.
export function terminalAppName(
  apps: readonly TerminalApp[] | null,
  chosen: string | null,
): string | null {
  if (chosen !== null)
    return apps?.find(({ id }) => id === chosen)?.name ?? chosen
  return apps?.find(({ installed }) => installed)?.name ?? null
}
