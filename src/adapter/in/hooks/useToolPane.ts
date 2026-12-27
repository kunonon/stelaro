import { useRef, useState } from "react"
import type { Place } from "@/adapter/in/hooks/place"
import { useClosingValue } from "@/adapter/in/hooks/useClosingValue"
import type { BulkAction, BulkItem } from "@/domain/bulk-change"
import type { CreateStart } from "@/domain/create-start"
import type { GoneRow } from "@/domain/list-diff"
import type { NamespaceScope } from "@/domain/namespace-scope"
import type { ResourceKind, ResourceTable } from "@/domain/resource"

// What the tool pane shows. To add one, add one line here and one line that draws it in toolPane in
// App.tsx,
// and put the content in components/tools/<topic>Tool.tsx.
// If all the values written here are the same, it is treated as the same tool.
export type Tool =
  // start is the body passed instead of the template (recreate and copy).
  | { kind: "create"; resource: ResourceKind; start?: CreateStart }
  // A temporary Pod. namespace is the initial value written into the template.
  | { kind: "temporary-pod"; namespace: string }
  // The last values and events of a resource that disappeared from the list. table is the columns
  // of that row.
  | {
      kind: "gone"
      resource: ResourceKind
      gone: GoneRow
      table: Pick<ResourceTable, "columns" | "wideColumns">
    }
  // The Pod, Service or Node that currently holds the IP address. namespaces is the range read
  // instead when all namespaces cannot be read.
  | { kind: "ip-owner"; ip: string; namespaces: readonly string[] }
  // What you can do.
  | { kind: "my-access" }
  // Missing permissions found from the 403s left in the Operation Log. Shows them for all clusters.
  | { kind: "missing-permissions" }
  // Opens the current place in another cluster's tab.
  | { kind: "open-elsewhere"; place: Place }
  // Creates resources together from multi-document YAML.
  | { kind: "import-yaml" }
  // Compares local YAML with the live objects in the cluster.
  | { kind: "compare-yaml" }
  // A comparison table of the workloads in two places. namespace is the initial value for both
  // sides.
  | { kind: "compare-workloads"; namespace: string }
  // The APIService that serves an API group that could not be read, and what is behind it.
  | { kind: "api-service"; groupVersion: string }
  // The history and contents of a Helm release. namespace is where the revision Secrets are stored.
  | { kind: "helm-release"; namespace: string; name: string }
  // Deletes or restarts the selected rows together.
  | { kind: "bulk-change"; action: BulkAction; items: readonly BulkItem[] }
  // Cleans up finished Pods together. scope is the namespace range read by the list.
  | { kind: "clean-up"; scope: NamespaceScope }
  // The route that receives a URL. When opened from a route row, that URL is filled in. When empty,
  // the user writes it.
  | { kind: "trace-url"; url: string }
  // The MCP server that lets a local AI tool read this connection.
  | { kind: "mcp-server" }
  // Forwards to a host reachable from the cluster through a relay Job.
  | { kind: "relay" }

// Calls go if it is OK to leave the current tool. If there is unsaved input, asks before calling.
export type LeaveTool = (go: () => void) => void

function sameTool(a: Tool, b: Tool) {
  const values = (tool: Tool): Record<string, unknown> => ({ ...tool })
  return Object.keys({ ...a, ...b }).every(
    (key) => values(a)[key] === values(b)[key],
  )
}

// State of the tool pane that slides over from the right. Only one is shown at a time.
// Connection rows can be pressed while the pane is open, so opening another tool also asks about
// unsaved input, the same as closing.
export function useToolPane() {
  const [opened, setOpened] = useState<{
    tool: Tool
    // Changes on each open. Reopening the same tool does not show the previous unsaved input.
    id: number
    // Whether another tool has replaced it. The frame stays and only the content changes, so the
    // content receives focus.
    replaced: boolean
  } | null>(null)
  const count = useRef(0)
  // A closed pane keeps being drawn until it has slid away to the right.
  const { shown, open, onClosed } = useClosingValue(opened)
  // The decision whether it is OK to leave. The content (ToolPane) knows about unsaved input, so
  // the content fills this in.
  const leave = useRef<LeaveTool | null>(null)
  const leaving = (go: () => void) => {
    if (open && leave.current) leave.current(go)
    else go()
  }
  const close = () => setOpened(null)
  return {
    shown,
    open,
    onClosed,
    leave,
    // Opens a tool. Every entry point goes through here.
    request: (tool: Tool) => {
      if (opened && sameTool(opened.tool, tool)) return
      leaving(() => {
        count.current += 1
        setOpened({ tool, id: count.current, replaced: shown !== null })
      })
    },
    // A request to close. Asks if there is unsaved input.
    requestClose: () => leaving(close),
    // Closes the tool, then calls go. Asks if there is unsaved input.
    closeThen: (go: () => void) =>
      leaving(() => {
        close()
        go()
      }),
    // Closes without asking.
    close,
  }
}
