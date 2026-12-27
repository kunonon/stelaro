import { expect, test } from "vitest"
import {
  isCtrlOnly,
  isCtrlShift,
  KEYS,
  type KeyId,
  type KeyOs,
  type KeyPress,
  keyLetter,
  matchesKey,
  pressesOf,
} from "@/domain/keys"

const stroke = {
  key: "x",
  code: "KeyX",
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
}

test("returns a Latin letter key in lowercase regardless of case", () => {
  expect(keyLetter({ key: "X", code: "KeyX" })).toBe("x")
  expect(keyLetter({ key: "x", code: "KeyX" })).toBe("x")
})

test("looks at the key character on layouts where key and position differ, such as AZERTY", () => {
  // The key labeled A on AZERTY is at the position of Q on QWERTY.
  expect(keyLetter({ key: "a", code: "KeyQ" })).toBe("a")
})

test("looks at the physical position on non-Latin layouts", () => {
  expect(keyLetter({ key: "Ч", code: "KeyX" })).toBe("x")
  expect(keyLetter({ key: "с", code: "KeyC" })).toBe("c")
})

test("returns null when not a letter key or while the input method is using it", () => {
  expect(keyLetter({ key: "Tab", code: "Tab" })).toBeNull()
  expect(keyLetter({ key: "Process", code: "KeyX" })).toBeNull()
  expect(keyLetter({ key: "1", code: "Digit1" })).toBeNull()
})

test("modifier combinations do not match when Alt and Meta are pressed", () => {
  expect(isCtrlShift(stroke)).toBe(true)
  expect(isCtrlShift({ ...stroke, altKey: true })).toBe(false)
  expect(isCtrlShift({ ...stroke, metaKey: true })).toBe(false)
  expect(isCtrlOnly(stroke)).toBe(false)
  expect(isCtrlOnly({ ...stroke, shiftKey: false })).toBe(true)
})

const plain = { ...stroke, ctrlKey: false, shiftKey: false }

test("the keys that open a row are Enter and Space without modifiers", () => {
  expect(matchesKey("row.open", { ...plain, key: "Enter" })).toBe(true)
  expect(
    matchesKey("row.open", { ...plain, key: "Enter", ctrlKey: true }),
  ).toBe(true)
  expect(matchesKey("row.open", { ...plain, key: " " })).toBe(true)
  for (const modifier of ["ctrlKey", "shiftKey", "altKey", "metaKey"])
    expect(
      matchesKey("row.open", { ...plain, key: " ", [modifier]: true }),
    ).toBe(false)
  expect(matchesKey("row.open", { ...plain, key: "l", code: "KeyL" })).toBe(
    false,
  )
})

test("tells letter keys apart only by Shift, even with Caps Lock or a non-Latin layout", () => {
  const n = { ...plain, key: "n", code: "KeyN" }
  expect(matchesKey("row.nextAttention", n)).toBe(true)
  expect(matchesKey("row.nextAttention", { ...n, key: "N" })).toBe(true)
  expect(matchesKey("row.nextAttention", { ...n, key: "т" })).toBe(true)
  expect(matchesKey("row.nextAttention", { ...n, metaKey: true })).toBe(false)
  const shifted = { ...n, key: "N", shiftKey: true }
  expect(matchesKey("row.nextAttention", shifted)).toBe(false)
  expect(matchesKey("row.previousAttention", shifted)).toBe(true)
})

test("accepts Ctrl or ⌘ keys either way, but not together with Alt", () => {
  const plus = { ...plain, key: "+", code: "Equal", shiftKey: true }
  expect(matchesKey("map.zoomIn", { ...plus, ctrlKey: true })).toBe(true)
  expect(matchesKey("map.zoomIn", { ...plus, metaKey: true })).toBe(true)
  expect(matchesKey("map.zoomIn", plus)).toBe(false)
  expect(
    matchesKey("map.zoomIn", { ...plus, ctrlKey: true, altKey: true }),
  ).toBe(false)
})

test("accepts only the key for the current OS for OS-specific keys, and none until the OS has been read", () => {
  const find = { ...plain, key: "f", code: "KeyF" }
  const ctrl = { ...find, ctrlKey: true }
  const command = { ...find, metaKey: true }
  expect(matchesKey("logs.find", command, "macos")).toBe(true)
  expect(matchesKey("logs.find", ctrl, "macos")).toBe(false)
  expect(matchesKey("logs.find", ctrl, "linux")).toBe(true)
  expect(matchesKey("logs.find", command, "windows")).toBe(false)
  expect(matchesKey("logs.find", ctrl)).toBe(false)
})

const IDS = Object.keys(KEYS) as KeyId[]
const OSES: KeyOs[] = ["macos", "linux", "windows"]

// Turns a keystroke into a string split by modifier keys. Those accepting either Ctrl or ⌘, or
// ignoring Shift, list both. A fixed key is enough for those that accept any modifier (Enter), so
// only the form without modifiers is listed.
function variants({ key, ctrl, meta, mod, alt, shift }: KeyPress): string[] {
  const controls = mod ? ["Ctrl+", "Meta+"] : [ctrl ? "Ctrl+" : ""]
  const shifts = shift === "any" ? ["", "Shift+"] : [shift ? "Shift+" : ""]
  return controls.flatMap((control) =>
    shifts.map(
      (shifted) =>
        `${control}${meta ? "Meta+" : ""}${alt ? "Alt+" : ""}${shifted}${key}`,
    ),
  )
}

test("has no duplicate keystrokes in the same place", () => {
  for (const os of OSES) {
    const seen = new Map<string, KeyId>()
    for (const id of IDS)
      for (const text of pressesOf(id, os).flatMap(variants)) {
        const at = `${KEYS[id].place}: ${text}`
        expect(seen.get(at), `${os} ${at} (${id})`).toBeUndefined()
        seen.set(at, id)
      }
  }
})

test("states that window-wide keys that overlap keys elsewhere are not accepted there", () => {
  for (const os of OSES)
    for (const app of IDS.filter((id) => KEYS[id].place === "app")) {
      const own = new Set(pressesOf(app, os).flatMap(variants))
      for (const other of IDS) {
        const { place } = KEYS[other]
        if (place === "app") continue
        if (
          !pressesOf(other, os)
            .flatMap(variants)
            .some((t) => own.has(t))
        )
          continue
        expect(KEYS[app].except, `${os} ${app} and ${other}`).toContain(place)
      }
    }
})

test("⌘[ and Shift+⌘[, which switches tabs, are different keys", () => {
  const bracket = { ...plain, key: "[", code: "BracketLeft", metaKey: true }
  expect(matchesKey("app.back", bracket, "macos")).toBe(true)
  expect(matchesKey("app.previousTab", bracket, "macos")).toBe(false)
  const shifted = { ...bracket, shiftKey: true }
  expect(matchesKey("app.back", shifted, "macos")).toBe(false)
  expect(matchesKey("app.previousTab", shifted, "macos")).toBe(true)
})

test("also accepts Ctrl+Tab to switch tabs with Shift, where WebKitGTK reports key as Unidentified", () => {
  const tab = { ...plain, key: "Tab", code: "Tab", ctrlKey: true }
  expect(matchesKey("app.nextTab", tab, "linux")).toBe(true)
  expect(matchesKey("app.previousTab", tab, "linux")).toBe(false)
  const shifted = { ...tab, key: "Unidentified", shiftKey: true }
  expect(matchesKey("app.nextTab", shifted, "linux")).toBe(false)
  expect(matchesKey("app.previousTab", shifted, "linux")).toBe(true)
})
