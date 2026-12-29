import { useEffect, useLayoutEffect, useRef } from "react"

// Mouse back and forward buttons (MouseEvent.button).
const BACK_BUTTON = 3
const FORWARD_BUTTON = 4

// Moves the app's history, not the WebView's, with the mouse back and forward buttons.
export function useMouseHistory(move: (by: 1 | -1) => void) {
  const latest = useRef(move)
  useLayoutEffect(() => {
    latest.current = move
  })
  useEffect(() => {
    const onMouse = (event: MouseEvent) => {
      if (event.button !== BACK_BUTTON && event.button !== FORWARD_BUTTON)
        return
      // Stopped both on press and release (WebViews differ in when they move history).
      event.preventDefault()
      event.stopPropagation()
      if (event.type === "mouseup")
        latest.current(event.button === BACK_BUTTON ? -1 : 1)
    }
    window.addEventListener("mousedown", onMouse, true)
    window.addEventListener("mouseup", onMouse, true)
    return () => {
      window.removeEventListener("mousedown", onMouse, true)
      window.removeEventListener("mouseup", onMouse, true)
    }
  }, [])
}
