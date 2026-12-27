import type { KeyId } from "@/domain/keys"

// A menu entry. Menus opened from buttons and row right-click menus all take a list of this shape.
export interface MenuEntry {
  id: string
  label: string
  // If it differs from the previous entry, a separator line goes between them
  group?: string
  // Why it cannot be pressed. Shown on the second line of the entry. null or omitted if it can.
  disabled?: string | null
  // The row key for the same operation. The row right-click menu shows it at the right end of the
  // entry.
  key?: KeyId
  // The key for the same operation that works anywhere (the displayed text). Menus opened from
  // buttons show it at the right end of the entry.
  shortcut?: string
  select: () => void
  // If present, this entry opens a sublevel. select is not called.
  entries?: MenuEntry[]
}
