import { expect } from "vitest"
import {
  KEYS,
  type KeyId,
  type KeyOs,
  type KeyPress,
  pressesOf,
} from "@/domain/keys"

const PLATFORMS: Record<KeyOs, string> = {
  macos: "darwin",
  linux: "linux",
  windows: "win32",
}

// Those that differ in Monaco's key names.
const NAMES: Record<string, string> = {
  ArrowUp: "UpArrow",
  ArrowDown: "DownArrow",
  ArrowLeft: "LeftArrow",
  ArrowRight: "RightArrow",
  // Symbols typed with Shift take the key position name in Monaco.
  "+": "=",
  _: "-",
}

// It loads the real Monaco, which alone takes several seconds. On a busy machine it exceeds the
// default limit of 5 seconds.
export const MONACO_LOAD_MS = 30_000

interface Chord {
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  keyCode: number
}

// Confirms that keys also received while the editor has focus do not overlap Monaco's default
// bindings (for that OS).
// Monaco decides the OS when loaded and cannot be reloaded within one test file, so it is called
// from separate files per OS.
// For keys with a second stroke (⌘K ⌘I), only the first stroke is compared.
export async function checkMonacoKeys(os: KeyOs) {
  Object.defineProperty(
    (globalThis as unknown as { process: object }).process,
    "platform",
    { value: PLATFORMS[os] },
  )
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
  })) as unknown as typeof window.matchMedia
  // The features that monaco.ts loads.
  await import("monaco-editor/features/register.all.js")
  const { KeybindingsRegistry } = (await import(
    // @ts-expect-error no type declarations
    "monaco-editor/platform/keybinding/common/keybindingsRegistry.js"
  )) as {
    KeybindingsRegistry: {
      getDefaultKeybindings: () => {
        command: string | null
        keybinding: { chords: Chord[] } | null
      }[]
    }
  }
  const { KeyCodeUtils } = (await import(
    // @ts-expect-error no type declarations
    "monaco-editor/base/common/keyCodes.js"
  )) as { KeyCodeUtils: { fromString: (name: string) => number } }
  const textOf = (chord: Chord) =>
    `${chord.ctrlKey ? "Ctrl+" : ""}${chord.metaKey ? "Meta+" : ""}${chord.altKey ? "Alt+" : ""}${chord.shiftKey ? "Shift+" : ""}${chord.keyCode}`
  const taken = new Map<string, string | null>()
  for (const {
    command,
    keybinding,
  } of KeybindingsRegistry.getDefaultKeybindings())
    if (keybinding) taken.set(textOf(keybinding.chords[0]), command)
  // If few could be read, Monaco's internals changed and nothing is being compared.
  expect(taken.size).toBeGreaterThan(100)
  const chordsOf = (press: KeyPress): Chord[] => {
    const keyCode = KeyCodeUtils.fromString(
      NAMES[press.key] ?? press.key.toUpperCase(),
    )
    expect(keyCode, `Keys Monaco does not know: ${press.key}`).toBeGreaterThan(
      0,
    )
    const controls = press.mod
      ? [
          { ctrlKey: true, metaKey: false },
          { ctrlKey: false, metaKey: true },
        ]
      : [{ ctrlKey: Boolean(press.ctrl), metaKey: Boolean(press.meta) }]
    const shifts =
      press.shift === "any" ? [false, true] : [Boolean(press.shift)]
    return controls.flatMap((control) =>
      shifts.map((shiftKey) => ({
        ...control,
        shiftKey,
        altKey: Boolean(press.alt),
        keyCode,
      })),
    )
  }
  const overlaps = (id: KeyId) =>
    pressesOf(id, os)
      .flatMap(chordsOf)
      .flatMap((chord) => taken.get(textOf(chord)) ?? [])
  // Is the comparison working? A key decided not to be received in the editor does actually
  // overlap.
  expect(overlaps("pane.next")).not.toEqual([])
  expect(overlaps("app.shortcuts")).not.toEqual([])
  // Whether Monaco's own keys copied into the table match the real bindings.
  expect(overlaps("editor.tabFocus")).toEqual([
    "editor.action.toggleTabFocusMode",
  ])
  // The editor is in the detail pane and the tool pane. Keys that reach even with focus there are
  // the window-wide and detail pane keys.
  const received = (Object.keys(KEYS) as KeyId[]).filter(
    (id) =>
      (KEYS[id].place === "app" || KEYS[id].place === "pane") &&
      !KEYS[id].except.includes("editor"),
  )
  expect(received.length).toBeGreaterThan(8)
  for (const id of received) expect(overlaps(id), `${os} ${id}`).toEqual([])
}
