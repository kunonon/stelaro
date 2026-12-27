import type { KeyExcept, KeyId, KeyPlace } from "@/domain/keys"

// Operation names shown in the key list. A Record, so that forgetting one after adding a key to the
// table fails the type check.
// Operations that are in the menu have the same name as in the menu.
export const KEY_NAMES: Record<KeyId, string> = {
  "app.quit": "Quit",
  "app.closeWindow": "Close Window",
  "app.newTab": "New Tab",
  "app.closeTab": "Close Tab",
  "app.nextTab": "Show Next Tab",
  "app.previousTab": "Show Previous Tab",
  "app.moveTabLeft": "Move Tab Left",
  "app.moveTabRight": "Move Tab Right",
  "app.back": "Back",
  "app.forward": "Forward",
  "app.goTo": "Go To…",
  "app.zoomIn": "Zoom In",
  "app.zoomOut": "Zoom Out",
  "app.zoomReset": "Actual Size",
  "app.shortcuts": "Keyboard Shortcuts",
  "tab.close": "Close the tab",
  "list.search": "Search",
  "row.open": "Open details",
  "row.logs": "Open Logs",
  "row.events": "Open Events",
  "row.yaml": "Open YAML",
  "row.terminal": "Open Terminal",
  "row.ports": "Open Ports",
  "row.nextAttention": "Next row that needs attention",
  "row.previousAttention": "Previous row that needs attention",
  "row.select": "Select or clear the row",
  "row.extendUp": "Extend the selection up",
  "row.extendDown": "Extend the selection down",
  "row.clearSelection": "Clear the selection",
  "pane.previous": "Previous in the list",
  "pane.next": "Next in the list",
  "logs.find": "Find in the logs",
  "logs.extendUp": "Extend the line selection up",
  "logs.extendDown": "Extend the line selection down",
  "logs.context": "Show the lines around the current line, or go back",
  "editor.tabFocus": "Switch Tab between indenting and moving focus",
  "terminal.leave": "Move focus out of the terminal",
  "terminal.copy": "Copy",
  "terminal.paste": "Paste",
  "map.zoomIn": "Zoom the map in",
  "map.zoomOut": "Zoom the map out",
  "map.zoomReset": "Show the map at 100%",
  "map.fit": "Fit to screen",
  "map.pan": "Hold and drag to move the map",
}

// Headings for the places that handle keys, listed in this order
export const PLACE_NAMES: Record<KeyPlace, string> = {
  app: "Anywhere",
  tab: "On a tab",
  list: "In a list",
  row: "On a row",
  pane: "In the details pane",
  logs: "In Logs",
  editor: "In the YAML editor",
  terminal: "In a terminal",
  map: "On the Cluster Map",
}

// Names of places that do not handle keys. Those the user does not think of as places (key repeat,
// open menus) are not shown.
const EXCEPT_NAMES: Partial<Record<KeyExcept, string>> = {
  editor: "in the YAML editor",
  terminal: "in a terminal",
  field: "in a text field",
  dialog: "in a pane",
  map: "on the Cluster Map",
}

// Description of the places that do not handle the key. Empty if none.
export function exceptText(except: readonly KeyExcept[]): string {
  const names = except.flatMap((place) => EXCEPT_NAMES[place] ?? [])
  if (names.length === 0) return ""
  const last = names[names.length - 1]
  const rest = names.slice(0, -1)
  return `Except ${rest.length > 0 ? `${rest.join(", ")} or ` : ""}${last}`
}
