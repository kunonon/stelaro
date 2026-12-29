import { useEffect, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import type { TerminalApp } from "@/domain/terminal-app"
import type { DesktopApi } from "@/port/desktop-api"

// The terminal being shown for confirmation before opening
export interface TerminalRequest {
  tabId: string
  connectionId: string
  // The namespace the list is narrowed to, or the context's namespace. null until the tab is
  // selected and rendered.
  namespace: string | null
  // From the request until it opens or fails
  opening: boolean
  error: string
}

// The list of external terminal apps and the question before opening a terminal pinned to the
// connection target.
// It asks before opening so as to show first the target namespace and that Read-only does not
// apply.
export function useExternalTerminal(
  desktop: Pick<DesktopApi, "terminalApps" | "openInTerminal">,
  app: string | null,
  {
    activeId,
    selectTab,
    namespaceOf,
  }: {
    activeId: string
    selectTab: (id: string) => void
    // Namespace of the selected tab
    namespaceOf: () => string
  },
) {
  // null if not read yet
  const [apps, setApps] = useState<TerminalApp[] | null>(null)
  const [appsError, setAppsError] = useState("")
  const [asked, setAsked] = useState<TerminalRequest | null>(null)
  // Even if pressed twice before a re-render, do not open two
  const opening = useRef(false)

  useEffect(() => {
    let stale = false
    desktop.terminalApps().then(
      (found) => {
        if (!stale) setApps(found)
      },
      (cause) => {
        if (!stale) setAppsError(errorMessage(cause))
      },
    )
    return () => {
      stale = true
    }
  }, [desktop])

  // After selecting the right-clicked tab, decide once its content reports the scope
  // biome-ignore lint/correctness/useExhaustiveDependencies: decide only once when the tab with the question is selected
  useEffect(() => {
    if (asked?.namespace !== null || asked.tabId !== activeId) return
    const namespace = namespaceOf()
    setAsked((current) => current && { ...current, namespace })
  }, [asked, activeId])

  const ask = (tabId: string, connectionId: string) => {
    if (opening.current) return
    selectTab(tabId)
    setAsked({
      tabId,
      connectionId,
      namespace: null,
      opening: false,
      error: "",
    })
  }

  const open = async () => {
    if (opening.current || asked === null || asked.namespace === null) return
    opening.current = true
    const { connectionId, namespace } = asked
    setAsked({ ...asked, opening: true, error: "" })
    try {
      await desktop.openInTerminal(connectionId, { app, namespace })
      setAsked(null)
    } catch (cause) {
      setAsked({ ...asked, opening: false, error: errorMessage(cause) })
    } finally {
      opening.current = false
    }
  }

  return {
    apps,
    appsError,
    asked: asked?.tabId === activeId ? asked : null,
    ask,
    open,
    cancel: () => {
      if (!opening.current) setAsked(null)
    },
  }
}
