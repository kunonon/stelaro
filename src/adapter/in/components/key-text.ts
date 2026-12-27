import { type KeyId, type KeyOs, pressesOf } from "@/domain/keys"

// The key notation passed to aria-keyshortcuts. With multiple keystrokes, the first one is
// returned.
// Pass os for bindings that differ by OS. Empty string if unassigned on that OS.
export function keyText(id: KeyId, os: KeyOs | null = null): string {
  const press = pressesOf(id, os)[0]
  if (!press) return ""
  const { key, ctrl, mod, alt, shift, meta } = press
  const name =
    key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key
  return [
    (ctrl || (mod && os !== "macos")) && "Control",
    alt && "Alt",
    shift === true && "Shift",
    (meta || (mod && os === "macos")) && "Meta",
    name,
  ]
    .filter(Boolean)
    .join("+")
}

const KEY_LABELS: Record<string, string> = {
  " ": "Space",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  PageUp: "Page Up",
  PageDown: "Page Down",
  Escape: "Esc",
}

// The key notation shown in the UI. On macOS symbols are written together (⇧⌘T); on other OSes they
// are joined with + (Ctrl+Shift+T).
// Returns all bindings if there are several (excluding keystrokes that only accommodate layout
// differences). Empty on an OS with no binding.
export function keyLabels(id: KeyId, os: KeyOs | null): string[] {
  const mac = os === "macos"
  return pressesOf(id, os)
    .filter(({ alias }) => !alias)
    .map(({ key, ctrl, mod, alt, shift, meta }) => {
      const parts = [
        (ctrl || (mod && !mac)) && (mac ? "⌃" : "Ctrl"),
        alt && (mac ? "⌥" : "Alt"),
        shift === true && (mac ? "⇧" : "Shift"),
        (meta || (mod && mac)) && "⌘",
        KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key),
      ]
      return parts.filter(Boolean).join(mac ? "" : "+")
    })
}

// The first one, shown in tooltips and menus. Empty if none.
export const keyLabel = (id: KeyId, os: KeyOs | null = null): string =>
  keyLabels(id, os)[0] ?? ""
