import { expect, it, vi } from "vitest"
import { TauriDesktopApi } from "@/adapter/out/tauri-desktop-api"

// Records the called commands in order. The Channel is held so that onmessage can be called later.
const calls = vi.hoisted(() => [] as unknown[][])
const channels = vi.hoisted(() => [] as { onmessage: (value: null) => void }[])
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    calls.push(args === undefined ? [command] : [command, args])
    if (command === "watch_quit_requests") return 7
    if (command === "desktop_os") return "linux"
    return undefined
  }),
  Channel: class {
    onmessage: (value: null) => void = () => {}
    constructor() {
      channels.push(this)
    }
  },
}))
const clipboard = vi.hoisted(() => ({
  readText: vi.fn().mockResolvedValue("copied"),
  writeText: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => clipboard)
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
  revealItemInDir: vi.fn(),
}))

it("when a close request arrives, acknowledges receipt before notifying, and unsubscribes when stopped", async () => {
  const desktop = new TauriDesktopApi()
  const order: string[] = []
  const stop = await desktop.watchQuitRequests(() => {
    order.push(`request after ${calls.map((call) => call[0]).join(",")}`)
  })

  channels[0].onmessage(null)
  stop()
  await desktop.finishQuit()

  expect(order).toEqual([
    "request after watch_quit_requests,acknowledge_quit_request",
  ])
  expect(calls).toEqual([
    ["watch_quit_requests", { onEvent: channels[0] }],
    ["acknowledge_quit_request"],
    ["unwatch_quit_requests", { watchId: 7 }],
    ["finish_quit"],
  ])
})

it("reads the OS with a Rust command and reads and writes the clipboard with the plugin", async () => {
  const desktop = new TauriDesktopApi()

  expect(await desktop.os()).toBe("linux")
  expect(await desktop.readClipboardText()).toBe("copied")
  await desktop.writeClipboardText("hello")

  expect(calls).toContainEqual(["desktop_os"])
  expect(clipboard.writeText).toHaveBeenCalledWith("hello")
})
