import { cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  type DetailContext,
  useDetailSections,
} from "@/adapter/in/hooks/useDetailSections"
import { NODE_KIND, POD_KIND } from "@/domain/resource"

afterEach(cleanup)

it.each([
  ["resources", { kind: POD_KIND, namespace: "shop", name: "web" }],
  ["lease", { kind: NODE_KIND, namespace: null, name: "node-1" }],
] as const)(
  "%s section reasons are shortened if already in the connection row, keeping refresh",
  async (id, target) => {
    const fail = async () => {
      throw "the server has asked for the client to provide credentials"
    }
    const context = {
      api: { podResourceUsage: fail, getResource: fail },
      refusals: new Map(),
      connectionId: "c1",
      target,
      object: null,
      kinds: [],
      kindList: { unread: false, error: "", failed: [] },
      live: true,
      reconnects: 0,
      created: [],
      isOpen: () => true,
      brief: (reason: string) => (reason ? "Sign in and reconnect." : reason),
    } as unknown as DetailContext
    const { result } = renderHook(() => useDetailSections(context))

    await waitFor(() =>
      expect(result.current[id]?.error).toBe("Sign in and reconnect."),
    )
    expect(result.current[id]?.refresh).toBeTypeOf("function")
  },
)
