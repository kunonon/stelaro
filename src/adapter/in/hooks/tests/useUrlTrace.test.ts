import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it } from "vitest"
import { sliceKind, traceCluster } from "@/adapter/in/hooks/tests/trace-cluster"
import { useUrlTrace } from "@/adapter/in/hooks/useUrlTrace"
import type { ClusterApi } from "@/port/cluster-api"

const KIND_LIST = { unread: false, error: "", failed: [] }

// An api that can return the Ingress list responses in a chosen order.
function heldApi() {
  const { api } = traceCluster([])
  const { readObjects } = api
  const release: (() => void)[] = []
  const held: Pick<
    ClusterApi,
    "readObject" | "readObjects" | "readCertificate"
  > = {
    ...api,
    readObjects: async (id, kind, options) => {
      if (kind.kind === "Ingress")
        await new Promise<void>((resolve) => release.push(resolve))
      return readObjects(id, kind, options)
    },
    readCertificate: async () => {
      throw new Error("not used")
    },
  }
  return { api: held, release }
}

const render = (
  url: string,
  api: ReturnType<typeof heldApi>["api"],
  unread = false,
) =>
  renderHook(
    ({ unread }: { unread: boolean }) =>
      useUrlTrace(api, "c", {
        url,
        kinds: [sliceKind],
        kindList: { ...KIND_LIST, unread },
        namespaces: [],
        active: true,
        brief: (reason) => reason,
      }),
    { initialProps: { unread } },
  )

it("does not show a late result for the previous URL under the new URL after pressing twice in a row", async () => {
  const { api, release } = heldApi()
  const { result } = render("", api)
  const ask = (url: string) => {
    act(() => result.current.onTextChange(url))
    act(() => result.current.onTrace())
  }
  ask("http://first.example")
  ask("http://second.example")
  await waitFor(() => expect(release).toHaveLength(2))
  await act(async () => release[1]())
  await waitFor(() => expect(result.current.result).not.toBeNull())
  await act(async () => release[0]())
  expect(result.current.result?.url).toBe("http://second.example")
  expect(result.current.result?.entries[0].stages[0].text).toContain(
    "second.example",
  )
})

it("waits to read until the kind list has finished loading", async () => {
  const { api, release } = heldApi()
  const { result, rerender } = render("http://shop.example", api, true)
  expect(result.current.loading).toBe(true)
  expect(release).toHaveLength(0)
  rerender({ unread: false })
  await waitFor(() => expect(release).toHaveLength(1))
})

it("does not leave credentials or query in the input even for a scheme that cannot be traced", () => {
  const { api } = heldApi()
  const { result } = render("", api)
  act(() =>
    result.current.onTextChange("postgres://user:s3cret@db:5432/x?k=s3cret"),
  )
  act(() => result.current.onTrace())
  expect(result.current.problem).toContain("Only http and https")
  expect(result.current.text).toBe("postgres://db:5432/x")
})

it("rejects an @ after the port as a possible end of credentials, and reads %40 as an @ in the path", async () => {
  const { api, release } = heldApi()
  const { result } = render("", api)
  act(() => result.current.onTextChange("http://admin:12/ab@shop"))
  act(() => result.current.onTrace())
  expect(result.current.problem).toContain("%40")
  expect(result.current.result).toBeNull()
  expect(release).toHaveLength(0)
  act(() => result.current.onTextChange("http://web:80/%40vite"))
  act(() => result.current.onTrace())
  await waitFor(() => expect(release).toHaveLength(1))
  await act(async () => release[0]())
  expect(result.current.result?.entries[0].stages[0].text).toContain(
    "path /@vite",
  )
})
