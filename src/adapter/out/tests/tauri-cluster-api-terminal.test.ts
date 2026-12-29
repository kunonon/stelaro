import { expect, it, vi } from "vitest"
import { TauriClusterApi } from "@/adapter/out/tauri-cluster-api"
import type { TerminalEvent } from "@/port/cluster-api"

const { invoke, FakeChannel } = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue(7),
  FakeChannel: class {
    onmessage: (message: unknown) => void = () => {}
  },
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: FakeChannel }))

it("terminal output arriving as bytes becomes output notices, and other notices are passed as is", async () => {
  const events: TerminalEvent[] = []
  await new TauriClusterApi().openTerminal(
    "c-1",
    {
      namespace: "app",
      pod: "web",
      container: "main",
      mode: { kind: "shell" },
      cols: 80,
      rows: 24,
    },
    (event) => events.push(event),
  )
  const channel = invoke.mock.calls[0][1].onEvent as InstanceType<
    typeof FakeChannel
  >

  channel.onmessage(new Uint8Array([0, 104, 255]).buffer)
  channel.onmessage({ kind: "end", error: null })

  expect(events).toEqual([
    { kind: "output", data: new Uint8Array([0, 104, 255]) },
    { kind: "end", error: null },
  ])
})
