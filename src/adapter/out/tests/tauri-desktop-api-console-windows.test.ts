import { expect, it, vi } from "vitest"
import { TauriDesktopApi } from "@/adapter/out/tauri-desktop-api"

// Records the called commands in order.
const calls = vi.hoisted(() => [] as unknown[][])
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    calls.push(args === undefined ? [command] : [command, args])
    if (command === "can_hide_console_windows") return true
    return undefined
  }),
  Channel: class {},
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

it("asks whether console windows can be hidden and passes whether to hide to the Rust command", async () => {
  const desktop = new TauriDesktopApi()

  await expect(desktop.canHideConsoleWindows()).resolves.toBe(true)
  await desktop.setHideConsoleWindows(true)
  await desktop.setHideConsoleWindows(false)

  expect(calls).toEqual([
    ["can_hide_console_windows"],
    ["set_hide_console_windows", { hide: true }],
    ["set_hide_console_windows", { hide: false }],
  ])
})
