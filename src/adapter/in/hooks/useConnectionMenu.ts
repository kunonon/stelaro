import { use } from "react"
import { type IdentityState, useIdentity } from "@/adapter/in/hooks/useIdentity"
import { McpServersContext } from "@/adapter/in/hooks/useMcpServers"
import type { Tool } from "@/adapter/in/hooks/useToolPane"
import {
  type ClientCertificate,
  certificateWarning,
  periodText,
} from "@/domain/certificate"
import type { ServerVersion } from "@/domain/server-version"
import type { ClusterApi } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// Items of the connection name menu (in the shape of MenuEntry in components)
export interface ConnectionEntry {
  id: string
  label: string
  // Why it cannot be pressed. null or omitted if it can.
  disabled?: string | null
  // The key of the same operation (the characters shown)
  shortcut?: string
  select: () => void
}

// A row of Connection Details. Multiple values are joined with line breaks.
export interface ConnectionDetail {
  label: string
  value: string
  // An attention color. The text itself also says attention is needed.
  tone?: "warning" | "destructive"
}

export interface ConnectionMenuContext {
  // Connection of the selected tab
  connectionId: string
  version: ServerVersion | null
  // Number of successful reconnects of that connection
  reconnects: number
  // Whether Connection Details is open. It is also opened from below a 403 reason, so App holds it.
  detailsOpen: boolean
  onDetailsOpenChange: (open: boolean) => void
  // Opens a tool pane in that tab. If there is a half-written pane, the tab asks first.
  openTool: (tool: Tool) => void
  // Expiry of this connection's client certificate. null for users who do not use one.
  certificate: ClientCertificate | null
  now: number
  // Items to start or stop watching
  watchEntries: ConnectionEntry[]
  // The namespace used as a tool's initial value (that of the open resource or the list scope)
  suggestNamespace: () => string
  // Opens an external terminal pointed at this connection target. disabled is why it cannot open.
  terminal: { disabled: string | null; open: () => void }
  // The box for typing where to go. On Linux and Windows, this is the only way to open it besides
  // the key.
  goTo: { shortcut: string; open: () => void }
}

// The operations (entries) of the selected tab's connection name menu and the rows (details) of
// Connection Details.
// To add one, make a hook in hooks/use<Topic>.ts and add one line each here. The order is as
// follows.
// entries: Go To…, My Access, Compare YAML…, Compare Workloads…, Watch This Cluster, Open in
// Terminal, Start MCP Server…
// (the leading Connection Details… is added by the component)
// details: identity, full version, client certificate
// When adding an item that reads the cluster, add ClusterApi to the arguments as a Pick of only the
// methods used.
export function useConnectionMenu(
  api: Pick<ClusterApi, "whoAmI">,
  desktop: Pick<DesktopApi, "writeClipboardText">,
  {
    connectionId,
    version,
    reconnects,
    detailsOpen,
    onDetailsOpenChange,
    openTool,
    suggestNamespace,
    terminal,
    goTo,
    certificate,
    now,
    watchEntries,
  }: ConnectionMenuContext,
): {
  entries: ConnectionEntry[]
  details: ConnectionDetail[]
  // Whether identity is being read, or why it could not be
  identity: IdentityState
  open: boolean
  onOpenChange: (open: boolean) => void
  // Copies a Connection Details value
  onCopy: (text: string) => Promise<void>
} {
  const { details, ...identity } = useIdentity(
    api,
    connectionId,
    detailsOpen,
    reconnects,
  )
  const { servers } = use(McpServersContext)
  return {
    entries: [
      {
        id: "go-to",
        label: "Go To…",
        shortcut: goTo.shortcut,
        select: goTo.open,
      },
      {
        id: "my-access",
        label: "My Access",
        select: () => openTool({ kind: "my-access" }),
      },
      {
        id: "compare-yaml",
        label: "Compare YAML…",
        select: () => openTool({ kind: "compare-yaml" }),
      },
      {
        id: "compare-workloads",
        label: "Compare Workloads…",
        select: () =>
          openTool({
            kind: "compare-workloads",
            namespace: suggestNamespace(),
          }),
      },
      ...watchEntries,
      {
        id: "open-in-terminal",
        label: "Open in Terminal",
        disabled: terminal.disabled,
        select: terminal.open,
      },
      {
        id: "mcp-server",
        label: servers.some((server) => server.connectionId === connectionId)
          ? "MCP Server…"
          : "Start MCP Server…",
        select: () => openTool({ kind: "mcp-server" }),
      },
    ],
    details: [
      ...details,
      ...(version
        ? [
            {
              label: "Kubernetes version",
              value: version.gitVersion || `${version.major}.${version.minor}`,
            },
          ]
        : []),
      ...certificateDetails(certificate, now),
    ],
    identity,
    open: detailsOpen,
    onOpenChange: onDetailsOpenChange,
    onCopy: (text) => desktop.writeClipboardText(text),
  }
}

function certificateDetails(
  certificate: ClientCertificate | null,
  now: number,
): ConnectionDetail[] {
  if (certificate === null) return []
  const label = "Client certificate"
  if (certificate.kind === "unread")
    return [{ label, value: certificate.reason }]
  const warning = certificateWarning(certificate, now)
  return [
    {
      label,
      value: periodText(certificate, now),
      tone: warning ? (warning.expired ? "destructive" : "warning") : undefined,
    },
  ]
}
