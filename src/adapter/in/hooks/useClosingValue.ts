import { useCallback, useState } from "react"

// A value for continuing to draw what was closed during the close animation.
// Even when value becomes null, the previous value stays in shown until onClosed is called (closing
// finished).
// open is whether it is open now (whether value is not null).
// value must be the same reference while it refers to the same thing (passing a new object on every
// render makes re-rendering never stop).
export function useClosingValue<T>(value: T | null) {
  const [last, setLast] = useState<T | null>(value)
  // Remember the previous value again during render (waiting for an effect would draw once with the
  // old value right after opening)
  if (value !== null && value !== last) setLast(value)
  const onClosed = useCallback(() => setLast(null), [])
  return { shown: value ?? last, open: value !== null, onClosed }
}
