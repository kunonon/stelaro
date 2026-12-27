import type * as React from "react"
import { useLayoutEffect, useRef } from "react"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"
import { PaneResult } from "@/adapter/in/components/PaneResult"
import type {
  DetailQuestion,
  DetailResult,
} from "@/adapter/in/hooks/useDetailActions"
import { Button } from "@/adapter/in/ui/button"
import { ArrowLeftIcon, CloseIcon } from "@/adapter/in/ui/icons"
import { SheetDescription, SheetTitle } from "@/adapter/in/ui/sheet"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// Question text and two button labels of the bar. Warning lines, an input, and the reason confirm
// cannot be pressed can also be added.
export type PaneConfirmation = Omit<DetailQuestion, "onConfirm" | "onCancel">

interface PaneHeaderProps {
  title: string
  description: string
  // When the content was read ("As of 14:03"). Shown next to the description.
  asOf?: string
  // Button to the left of the title that returns to the previous resource. label is the destination
  // ("Back to Deployment/web"). Not shown if absent.
  back?: { label: string; onSelect: () => void }
  // Whether to move focus to the title when rendering starts, because when moving within a pane
  // replaces the content, the pressed element disappears. Focus already moved outside the pane is
  // not stolen (such as after deleting a Pod and returning to the previous resource).
  focusTitle?: boolean
  // Receives the title element. Used to move focus after replacing the content.
  titleRef?: React.RefObject<HTMLHeadingElement | null>
  // What is shown next to the title (where the copy name button is) and before the actions (where
  // moving to the previous or next resource is).
  besideTitle?: React.ReactNode
  beforeActions?: React.ReactNode
  // Actions shown on the right of the header.
  children?: React.ReactNode
  // What is being asked in the bar: whether it may be closed (unsaved edits, open terminal, and so
  // on), and also whether a Pod may be deleted. No bar if null.
  confirmation: PaneConfirmation | null
  // Marker identifying the current question. When it changes, recreate the bar and move focus to
  // the new bar.
  confirmationKey?: string
  // Progress and result after an operation is sent. While asking, the bar that appears in the same
  // place takes priority.
  result?: DetailResult | null
  onClose: () => void
  onConfirm: () => void
  onCancel: () => void
}

// Header of a pane that slides in from the right. When there are unsaved edits or an open terminal,
// ask before closing.
export function PaneHeader({
  title,
  description,
  asOf,
  back,
  focusTitle = false,
  titleRef,
  besideTitle,
  beforeActions,
  children,
  confirmation,
  confirmationKey,
  result = null,
  onClose,
  onConfirm,
  onCancel,
}: PaneHeaderProps) {
  const ownRef = useRef<HTMLHeadingElement>(null)
  const heading = titleRef ?? ownRef
  // Move only once, at first render. The cleanup in which the previous bar (ConfirmationBar)
  // returns focus has finished before this.
  // biome-ignore lint/correctness/useExhaustiveDependencies: do not move focus even if it changes later
  useLayoutEffect(() => {
    if (!focusTitle) return
    const focused = document.activeElement
    if (
      focused === null ||
      focused === document.body ||
      heading.current?.closest("[role=dialog]")?.contains(focused)
    )
      heading.current?.focus()
  }, [])
  // The bar is the same component as the bar below the tab bar, matching appearance and focus
  // handling (move to cancel when shown, return to the previous element when removed).
  return (
    <>
      <header className="border-b">
        <div className="flex items-start gap-3 px-4 py-3">
          {back && (
            <Tooltip content={back.label}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={back.label}
                onClick={back.onSelect}
              >
                <ArrowLeftIcon />
              </Button>
            </Tooltip>
          )}
          {/* If width is short, move the actions to the line below the title. The back button
              and × always stay at the ends of the first line. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-2">
            <div className="min-w-0 flex-1 basis-64">
              <div className="flex min-w-0 items-center gap-1">
                {/* What does not fit the width is cut, so make the full text readable via title.
                    px-1 and -mx-1 keep the focus outline from overlapping the title text. */}
                <SheetTitle
                  ref={heading}
                  tabIndex={-1}
                  title={title}
                  className="-mx-1 truncate px-1 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {title}
                </SheetTitle>
                {besideTitle}
              </div>
              <div className="flex min-w-0 gap-1.5 text-sm text-muted-foreground">
                <SheetDescription title={description} className="truncate">
                  {description}
                </SheetDescription>
                {asOf && (
                  <span className="shrink-0 whitespace-nowrap">
                    <span aria-hidden="true">· </span>
                    {asOf}
                  </span>
                )}
              </div>
            </div>
            {(beforeActions || children) && (
              <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2">
                {beforeActions}
                {children}
              </div>
            )}
          </div>
          <Tooltip content="Close">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close"
              data-sheet-close=""
              onClick={onClose}
            >
              <CloseIcon />
            </Button>
          </Tooltip>
        </div>
      </header>
      {confirmation && (
        <ConfirmationBar
          key={confirmationKey}
          confirmation={confirmation}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      )}
      <PaneResult result={confirmation ? null : result} />
    </>
  )
}
