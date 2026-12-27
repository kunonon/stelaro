import { expect, it, vi } from "vitest"
import { TauriDesktopApi } from "@/adapter/out/tauri-desktop-api"

// Records the called commands in order and keeps the subscription Channel.
const calls = vi.hoisted(() => [] as unknown[][])
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    calls.push(args === undefined ? [command] : [command, args])
    if (command === "watch_window_placement") return 7
    return undefined
  }),
  Channel: class {
    onmessage: (value: unknown) => void = () => {}
  },
}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn(),
  writeText: vi.fn(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
  revealItemInDir: vi.fn(),
}))

const WINDOW = { x: 1, y: 2, width: 1280, height: 800, maximized: false }

it("applies window position and size with a Rust command, subscribes by Channel and stops by ID", async () => {
  const desktop = new TauriDesktopApi()
  const received: unknown[] = []

  await desktop.restoreWindow(WINDOW)
  await desktop.restoreWindow(null)
  const unwatch = await desktop.watchWindowPlacement((value) =>
    received.push(value),
  )
  const [, args] = calls[2] as [
    string,
    { onChange: { onmessage: (value: unknown) => void } },
  ]
  args.onChange.onmessage(WINDOW)
  unwatch()

  expect(calls.map(([command]) => command)).toEqual([
    "restore_window",
    "restore_window",
    "watch_window_placement",
    "unwatch_window_placement",
  ])
  expect(calls[0]).toEqual(["restore_window", { placement: WINDOW }])
  expect(calls[1]).toEqual(["restore_window", { placement: null }])
  expect(calls[3]).toEqual(["unwatch_window_placement", { watchId: 7 }])
  expect(received).toEqual([WINDOW])
})
