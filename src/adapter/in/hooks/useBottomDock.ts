import { useCallback, useState } from "react"

// ID of the Operation Log item
export const OPERATIONS = "operations"

// Among what the bottom panel shows, what a cluster tab draws the content of
export interface DockItem {
  id: string
  kind: "terminal" | "log"
  label: string
}

const NO_ITEMS: readonly DockItem[] = []

// The bottom panel. Switches between the Operation Log and the terminals and logs moved there by
// the selected cluster tab.
// Terminals of other clusters are not shown (so as not to type into a different target). Terminals
// and logs continue while it is closed.
export function useBottomDock(activeTab: string) {
  const [open, setOpen] = useState(false)
  // Items and the selected item per cluster tab
  const [items, setItems] = useState<Record<string, readonly DockItem[]>>({})
  const [chosen, setChosen] = useState<Record<string, string>>({})
  // The frame that draws item content. null while there are no items.
  const [host, setHost] = useState<HTMLElement | null>(null)
  const report = useCallback((tabId: string, next: readonly DockItem[]) => {
    setItems((current) => {
      if (JSON.stringify(current[tabId] ?? NO_ITEMS) === JSON.stringify(next))
        return current
      const { [tabId]: _, ...rest } = current
      return next.length === 0 ? rest : { ...rest, [tabId]: next }
    })
  }, [])
  const shown = items[activeTab] ?? NO_ITEMS
  const wanted = chosen[activeTab]
  return {
    open,
    setOpen,
    items: shown,
    // Whether any tab has items. While so, the frame is not removed even when hidden (keeping the
    // terminal screen and the log reading position).
    kept: Object.keys(items).length > 0,
    selected: shown.some(({ id }) => id === wanted) ? wanted : OPERATIONS,
    select: (id: string) =>
      setChosen((current) => ({ ...current, [activeTab]: id })),
    // Selects that tab's item and opens
    show: useCallback((tabId: string, id: string) => {
      setChosen((current) => ({ ...current, [tabId]: id }))
      setOpen(true)
    }, []),
    report,
    host,
    setHost,
  }
}

export type BottomDock = ReturnType<typeof useBottomDock>
