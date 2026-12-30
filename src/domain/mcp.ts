import type { Operation } from "@/domain/operation"

// An MCP server that lets local AI tools and the like read one connection. Listening and masking
// are handled by mcp.rs in Rust.

// The scope the user allowed at start. Neither is shared by default (same as Shared in Rust).
export interface McpShared {
  // Lets container logs be read.
  logs: boolean
  // Passes ConfigMap values and directly written environment variable values.
  values: boolean
}

export interface McpServer {
  id: number
  url: string
  // The secret passed to the connecting tool. It can be received only once, at start, and is kept
  // in neither settings nor records.
  token: string
}

// The text shown in place of the token in the UI.
export const HIDDEN_TOKEN = "<token>"

// JSON to paste into the MCP tool's configuration. Characters not usable in names become -.
export function mcpConfig(
  { url, token }: Pick<McpServer, "url" | "token">,
  context: string,
): string {
  const name = context.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "")
  return JSON.stringify(
    {
      mcpServers: {
        [name ? `stelaro-${name}` : "stelaro"]: {
          type: "http",
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  )
}

// The sentence of what is shared.
export const sharedText = ({ logs, values }: McpShared): string =>
  [
    "Lists, resources, and events",
    ...(logs ? ["pod logs"] : []),
    ...(values ? ["ConfigMap and environment variable values"] : []),
  ].join(", ")

// The last read through that server. Records are in oldest-first order. Null if none yet.
export function lastMcpRead(
  operations: readonly Operation[],
  { connectionId, startedAt }: { connectionId: string; startedAt: number },
): Operation | null {
  for (let at = operations.length - 1; at >= 0; at--) {
    const operation = operations[at]
    if (
      operation.purpose === "mcp" &&
      operation.connectionId === connectionId &&
      operation.startedAt >= startedAt
    )
      return operation
  }
  return null
}
