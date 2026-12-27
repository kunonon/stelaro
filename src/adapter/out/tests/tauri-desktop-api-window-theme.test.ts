import { expect, it, vi } from "vitest"
import { TauriDesktopApi } from "@/adapter/out/tauri-desktop-api"

const setTheme = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ setTheme }),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
  revealItemInDir: vi.fn(),
}))

it("sets the window color scheme on the current window. null defers to the OS", async () => {
  const desktop = new TauriDesktopApi()

  await desktop.setWindowTheme("dark")
  await desktop.setWindowTheme(null)

  expect(setTheme.mock.calls).toEqual([["dark"], [null]])
})
