import { type ReactNode, useEffect, useRef } from "react"
import {
  KEPT_ABOVE,
  MIN_PANEL_HEIGHT,
  maxPanelHeight,
} from "@/adapter/in/components/bottom-panel-size"
import { Button } from "@/adapter/in/ui/button"
import { CloseIcon } from "@/adapter/in/ui/icons"
import { ResizeHandle } from "@/adapter/in/ui/resize-handle"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/adapter/in/ui/tabs"

// One item shown in the bottom area.
export interface BottomTab {
  id: string
  // Used for the heading and for the names of the handle and ×.
  label: string
  // Actions placed on the heading row.
  actions?: ReactNode
  // If absent, the owner renders into the dockRef frame.
  body?: ReactNode
}

// Frame of the area that opens from the bottom of the screen. Its content is switched by tabs, only
// one is shown at a time, and it has only one height. To add one, add it to tabs (BottomDock in
// App.tsx). While there is only one, a heading is shown instead of the switcher.
export function BottomPanel({
  id,
  tabs,
  selected,
  onSelect,
  height,
  onHeightChange,
  open,
  onClosed,
  onClose,
  hidden = false,
  dockRef,
}: {
  // id of the frame. The aria-controls of the status bar button points to it.
  id: string
  tabs: readonly BottomTab[]
  // id of the tab shown. If it is gone, the first one is shown.
  selected: string
  onSelect: (id: string) => void
  // Height set by dragging the top edge. null until set (one third of the window).
  height: number | null
  onHeightChange: (height: number) => void
  // Setting false starts sliding it down and out. Call onClosed once it has gone (the parent keeps
  // rendering until then).
  open: boolean
  onClosed: () => void
  onClose: () => void
  // Hidden rather than removed even after closing finishes.
  hidden?: boolean
  // Frame that renders the content of a tab without a body. It is not removed whichever tab is
  // selected.
  dockRef?: (element: HTMLElement | null) => void
}) {
  const section = useRef<HTMLElement>(null)
  // Wait for the exit animation to finish. With reduced motion, and in the test environment
  // (jsdom), it finishes immediately.
  useEffect(() => {
    if (open) return
    let stale = false
    const running = section.current?.getAnimations?.() ?? []
    Promise.allSettled(running.map((animation) => animation.finished)).then(
      () => {
        if (!stale) onClosed()
      },
    )
    return () => {
      stale = true
    }
  }, [open, onClosed])
  const current = tabs.find((tab) => tab.id === selected) ?? tabs[0]
  const several = tabs.length > 1
  const docked = current.body === undefined
  const header = (
    <header className="flex items-center gap-2 border-b px-3 py-1">
      {several ? (
        <div className="min-w-0 overflow-x-auto">
          <TabsList aria-label="Bottom panel">
            {tabs.map((tab) => (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                // Terminal and log names can be long enough to be cut off.
                title={tab.body === undefined ? tab.label : undefined}
                className="max-w-56"
              >
                <span className="truncate">{tab.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      ) : (
        <h2 className="shrink-0 font-heading text-sm font-semibold">
          {current.label}
        </h2>
      )}
      {current.actions}
      <Button
        variant="ghost"
        size="icon-xs"
        // Terminals and logs continue when closed. They are hidden together even while another tab
        // is shown.
        aria-label={
          several || docked ? "Hide the bottom panel" : `Close ${current.label}`
        }
        className="ml-auto shrink-0"
        onClick={onClose}
      >
        <CloseIcon />
      </Button>
    </header>
  )

  return (
    // The size is set by this frame, and the content slides inside it (the overflow is hidden
    // rather than overlapping the status bar).
    <div
      hidden={hidden}
      className="relative h-1/3 shrink-0 overflow-hidden"
      style={{
        height: height ?? undefined,
        minHeight: MIN_PANEL_HEIGHT,
        maxHeight: `calc(100% - ${KEPT_ABOVE}px)`,
      }}
    >
      <ResizeHandle
        edge="top"
        aria-label={`Resize ${current.label}`}
        size={height}
        min={MIN_PANEL_HEIGHT}
        max={() => maxPanelHeight(window.innerHeight)}
        onResize={onHeightChange}
        // The frame hides it, so do not let it stick out at the top.
        className="top-0"
      />
      <section
        ref={section}
        id={id}
        aria-label={current.label}
        data-closing={open ? undefined : ""}
        className="flex h-full flex-col border-t bg-background duration-200 ease-out animate-in slide-in-from-bottom data-closing:animate-out data-closing:fill-mode-forwards data-closing:slide-out-to-bottom motion-reduce:animate-none motion-reduce:data-closing:animate-none"
      >
        <Tabs
          value={current.id}
          onValueChange={onSelect}
          className="min-h-0 flex-1 gap-0"
        >
          {header}
          {!docked &&
            (several ? (
              <TabsContent
                key={current.id}
                value={current.id}
                className="flex min-h-0 flex-col"
              >
                {current.body}
              </TabsContent>
            ) : (
              current.body
            ))}
          {dockRef && (
            <div
              ref={dockRef}
              data-bottom-dock=""
              role="tabpanel"
              aria-label={current.label}
              hidden={!docked}
              className="min-h-0 flex-1"
            />
          )}
        </Tabs>
      </section>
    </div>
  )
}
