import { type RefObject, useLayoutEffect, useRef } from "react"
import { Button } from "@/adapter/in/ui/button"

// The bar saying write access is about to expire. It states what will be cut off and allows
// extending.
// Extending or expiry removes the whole bar, so if focus is inside, move it to fallback (or the
// selected tab if none).
export function WriteAccessNotice({
  text,
  pending,
  fallback,
  onExtend,
}: {
  text: string
  pending: boolean
  fallback: RefObject<HTMLElement | null>
  onExtend: () => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(
    () => () => {
      if (bar.current?.contains(document.activeElement))
        (
          fallback.current ??
          document.querySelector<HTMLElement>(
            '[role="tab"][aria-selected="true"]',
          )
        )?.focus()
    },
    [fallback],
  )
  return (
    <div
      ref={bar}
      role="alert"
      className="flex items-center gap-2 bg-warning/10 px-3 py-1.5 text-sm"
    >
      <p className="min-w-0 flex-1 wrap-anywhere">{text}</p>
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        focusableWhenDisabled
        onClick={onExtend}
      >
        Extend 30 min
      </Button>
    </div>
  )
}
