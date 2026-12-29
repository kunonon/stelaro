import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useNamedPicker } from "@/adapter/in/hooks/tests/named-picker"
import type { ClusterConnection } from "@/domain/cluster"
import type { ConnectOutcome } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const CONNECTION: ClusterConnection = {
  id: "c1",
  context: "prod",
  server: "https://prod.example.com",
}

it("when the tab closes mid-connect and disconnect fails, reports context and reason without unhandled rejection", async () => {
  const reported: [string, unknown][] = []
  const failure = new Error("ipc down")
  let finish: (connection: ClusterConnection) => void = () => {}
  const api = {
    listContexts: async () => ({
      contexts: [
        {
          name: "prod",
          server: "https://prod.example.com",
          current: true,
          command: null,
        },
      ],
      missing: null,
      skipped: [],
    }),
    listRestoredContexts: () => Promise.reject(new Error("unused")),
    connect: () =>
      new Promise<ConnectOutcome>((resolve) => {
        finish = (connection) => resolve({ kind: "connected", connection })
      }),
    listFolderContexts: async (): Promise<never> => {
      throw new Error("does not read the folder")
    },
    listAwsProfiles: async () => ["dev", "ops"],
    waitUntilReachable: async () => ({ kind: "reached" as const }),
    disconnect: () => Promise.reject(failure),
  }
  const desktop = {
    pickKubeconfigFolder: async (): Promise<string | null> => null,
    pickKubeconfigFile: async (): Promise<string | null> => null,
  }
  const { result, unmount } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      (context, cause) => reported.push([context, cause]),
      { enqueue: () => {} },
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => void result.current.connect())
  unmount()
  await act(async () => finish(CONNECTION))

  await vi.waitFor(() => expect(reported).toEqual([["prod", failure]]))
})
