import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { PaneHeader } from "@/adapter/in/components/PaneHeader"
import {
  closeConfirmation,
  lossOf,
  NO_LOSS,
  type TabLoss,
} from "@/adapter/in/components/pane-loss"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import type { LeaveTool } from "@/adapter/in/hooks/useToolPane"

// What the tab passes to the content of a tool pane. The content passes it on to ToolPane as is.
export interface ToolFrame {
  // The decision on whether it is OK to leave goes here
  leave: RefObject<LeaveTool | null>
  // Whether to move focus to the title when first drawn (when switching from another tool)
  focusTitle: boolean
  // Call when what would be lost by closing the tab or window (unsaved input) changes
  onLossChange: (loss: TabLoss) => void
  // Closes the pane
  onClose: () => void
}

// The content of a tool pane (add and so on) that slides over from the right. It has the heading
// and the question asked before leaving with unsaved input. The frame is PaneSheet.
export function ToolPane({
  title,
  description,
  dirty,
  saving = false,
  unconfirmed = null,
  result = null,
  leave,
  focusTitle,
  onLossChange,
  onClose,
  children,
}: ToolFrame & {
  title: string
  description: string
  // Whether there is input that has not been sent
  dirty: boolean
  // Whether the input has been sent and completion is pending
  saving?: boolean
  // The text about a request that got no response and whose result is not yet confirmed, if there
  // is one
  unconfirmed?: string | null
  // The result row after sending
  result?: DetailResult | null
  children: ReactNode
}) {
  // What to do after leaving, held while asking
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null)
  const state = {
    dirty,
    saving,
    unconfirmed,
    terminalLive: false,
    transferring: false,
  }
  const question = closeConfirmation(state)
  const busy = question !== null
  // Reports unsaved input to the tab, for the question asked on closing the tab or window. It is
  // passed during the render in which it changed (layout effect), so that closing right after
  // drawing does not decide on a stale value. When the pane is removed, it reports that there is
  // nothing to lose.
  const { unsavedChanges, saving: sending } = lossOf({
    dirty,
    saving,
  })
  useLayoutEffect(() => {
    onLossChange({
      ...NO_LOSS,
      unsavedChanges,
      saving: sending,
      unconfirmed: unconfirmed !== null,
    })
  }, [onLossChange, unsavedChanges, sending, unconfirmed])
  useLayoutEffect(() => () => onLossChange(NO_LOSS), [onLossChange])
  // If the input is restored to the original while asking, withdraw the question
  useEffect(() => {
    if (!busy) setLeaving(null)
  }, [busy])
  const request: LeaveTool = (go) => (busy ? setLeaving({ go }) : go())
  useLayoutEffect(() => {
    leave.current = request
  })
  useLayoutEffect(
    () => () => {
      leave.current = null
    },
    [leave],
  )
  const heading = useRef<HTMLHeadingElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once, on the first draw
  useLayoutEffect(() => {
    if (focusTitle) heading.current?.focus()
  }, [])

  return (
    <>
      <PaneHeader
        title={title}
        titleRef={heading}
        description={description}
        confirmation={leaving && question}
        result={result}
        onClose={() => request(onClose)}
        onConfirm={() => {
          setLeaving(null)
          leaving?.go()
        }}
        onCancel={() => setLeaving(null)}
      />
      {children}
    </>
  )
}
