import { expect, it, vi } from "vitest"
import { createWaitStore } from "@/adapter/in/hooks/wait-store"
import { createWatchStore, watchWarning } from "@/adapter/in/hooks/watch-store"
import type { ClusterWatchEvent } from "@/domain/failure-watch"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const DEV = { id: "1", name: "dev" }
const read = (...bad: string[]): ClusterWatchEvent => ({
  kind: "read",
  map: data({
    pods: bad.map((name) =>
      mapPod("shop", name, { status: "CrashLoopBackOff", ready: "0/1" }),
    ),
  }),
})

async function watching() {
  const notified: [string, string][] = []
  const waits = createWaitStore({
    notify: async (title, body) => {
      notified.push([title, body])
    },
  })
  const runs: ((event: ClusterWatchEvent) => void)[] = []
  const stop = vi.fn()
  const store = createWatchStore(
    {
      watchCluster: async (_connectionId, _namespace, onEvent) => {
        runs.push(onEvent)
        return stop
      },
    },
    waits,
    { knownOf: () => new Set(), observe: () => {} },
  )
  store.start(DEV, null)
  await Promise.resolve()
  return {
    waits,
    store,
    runs,
    stop,
    notified,
    of: () => store.watches().get("1"),
  }
}

it("combines new failures into one notification per read and counts them", async () => {
  const { waits, runs, notified, of } = await watching()
  expect(of()).toMatchObject({ lastRead: null, stopped: null })
  runs[0](read("old"))
  expect(notified).toEqual([])
  runs[0](read("old", "a", "b"))
  runs[0](read("old", "a", "b"))
  expect(notified).toEqual([
    ["2 new failures in dev", "Pod shop/a, Pod shop/b"],
  ])
  expect(waits.items().map(({ unseen }) => unseen)).toEqual([2])
  waits.see("1")
  expect(waits.items().map(({ unseen }) => unseen)).toEqual([0])
})

it("reports once when stopped, and on resume also reports failures that increased while stopped", async () => {
  const { store, runs, notified, of } = await watching()
  runs[0](read())
  runs[0]({ kind: "stopped", error: "token=abc", signIn: false })
  // Discard what arrives late after stopping.
  runs[0](read("late"))
  expect(notified).toEqual([["Stopped watching dev", "It could not be read"]])
  expect(of()?.stopped).toMatchObject({ error: "token=abc" })
  expect(watchWarning(of())).toBe("watching stopped")

  store.resume("1")
  store.resume("1")
  expect(runs).toHaveLength(2)
  runs[1](read("web"))
  expect(notified[1]).toEqual(["1 new failure in dev", "Pod shop/web"])
})

it("reports on the heading after 3 failed reads, restores it on success, and also stops the implementation when the watch is stopped", async () => {
  const { store, runs, stop, of } = await watching()
  for (const expected of [
    undefined,
    undefined,
    "watching, but it cannot be read",
  ]) {
    runs[0]({ kind: "failed", error: "timeout" })
    expect(watchWarning(of())).toBe(expected)
  }
  runs[0](read())
  expect(watchWarning(of())).toBeUndefined()
  store.stop("1")
  expect(stop).toHaveBeenCalledTimes(1)
  expect(of()).toBeUndefined()
})
