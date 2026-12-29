import { useEffect, useLayoutEffect, useRef } from "react"
import { keyPlaceOf } from "@/adapter/in/ui/shortcut"
import { KEYS, type KeyId, type KeyStroke, matchesKey } from "@/domain/keys"
import type { AppCommand, MenuCommand } from "@/port/desktop-api"

// Mapping between operations and the key binding table (domain/keys.ts)
const APP_KEYS: Record<AppCommand, KeyId> = {
  zoomIn: "app.zoomIn",
  zoomOut: "app.zoomOut",
  zoomReset: "app.zoomReset",
  shortcuts: "app.shortcuts",
}
const APP_COMMANDS = Object.keys(APP_KEYS) as AppCommand[]

export const isAppCommand = (command: MenuCommand): command is AppCommand =>
  command in APP_KEYS

export const appKeyCommand = (stroke: KeyStroke): AppCommand | null =>
  APP_COMMANDS.find((command) => matchesKey(APP_KEYS[command], stroke)) ?? null

// Keys for overall zoom and the key list. Handled at the window on every OS.
// Listens on window bubbling, which arrives last, so that places that handle them first (map zoom,
// Ctrl+_ in the terminal, the editor's second keystroke) take precedence.
export function useAppKeys(run: (command: AppCommand) => void) {
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const command = appKeyCommand(event)
      if (command === null) return
      const place = keyPlaceOf(event)
      if (place !== null && KEYS[APP_KEYS[command]].except.includes(place))
        return
      event.preventDefault()
      latest.current(command)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
}
