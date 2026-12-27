import { expect, it } from "vitest"
import {
  clusterIn,
  clusterKeyOf,
  emptyCluster,
  NAMESPACES_LIMIT,
  type SavedCluster,
  tidyCluster,
  withCluster,
  withReadNamespaces,
} from "@/domain/saved-cluster"

const KEY = { context: "dev", server: "https://a" }
const MARKED: SavedCluster = {
  ...emptyCluster(KEY),
  mark: { name: "Dev", color: "teal" },
}

it("the key is built only from the context and API server, so the same name with another API server is separate", () => {
  const key = clusterKeyOf({ id: "c1", ...KEY, namespace: "a" })
  expect(key).toEqual(KEY)
  expect(clusterIn([MARKED], key)).toBe(MARKED)
  const other = { ...KEY, server: "https://b" }
  expect(clusterIn([MARKED], other)).toEqual(emptyCluster(other))
})

it("withCluster adds a missing cluster, replaces an existing one, and removes it once all values are empty", () => {
  const other = emptyCluster({ context: "prod", server: "https://p" })
  const list = [{ ...other, namespaces: ["a"] }]

  const added = withCluster(list, KEY, (current) => ({
    ...current,
    namespaces: ["x"],
  }))
  expect(added).toEqual([list[0], { ...emptyCluster(KEY), namespaces: ["x"] }])
  const changed = withCluster(added, KEY, (current) => ({
    ...current,
    mark: MARKED.mark,
  }))
  expect(changed).toEqual([list[0], { ...MARKED, namespaces: ["x"] }])
  expect(withCluster(changed, KEY, () => emptyCluster(KEY))).toEqual(list)
})

it("withCluster returns the same array if values do not change", () => {
  const list = [MARKED]
  expect(withCluster(list, KEY, (current) => current)).toBe(list)
  const none: SavedCluster[] = []
  expect(withCluster(none, KEY, (current) => current)).toBe(none)
  expect(withCluster(none, KEY, (current) => ({ ...current }))).toBe(none)
})

it("tidyCluster drops duplicates and old namespaces over the limit, returning the same value if nothing is dropped", () => {
  expect(tidyCluster(MARKED)).toBe(MARKED)
  const forward = {
    namespace: "a",
    target: { kind: "/Service", name: "web" },
    port: 80,
    localPort: null,
  }
  const known = { kind: "/Pod", namespace: "a", name: "web" }
  const pod = { namespace: "a", name: "debug", uid: "u1" }
  const names = Array.from(
    { length: NAMESPACES_LIMIT + 3 },
    (_, at) => `n${at}`,
  )
  const tidied = tidyCluster({
    ...MARKED,
    namespaces: ["n1", ...names],
    // A different local port means a different entry.
    forwards: [forward, { ...forward }, { ...forward, localPort: 8080 }],
    known: [known, { ...known }, { ...known, kind: "/Service" }],
    temporaryPods: [pod, { ...pod, name: "renamed" }],
  })
  // Ordered newest first, so keep the head and drop the tail.
  expect(tidied.namespaces).toHaveLength(NAMESPACES_LIMIT)
  expect(tidied.namespaces.slice(0, 3)).toEqual(["n1", "n0", "n2"])
  expect(tidied.forwards).toEqual([forward, { ...forward, localPort: 8080 }])
  expect(tidied.known).toEqual([known, { ...known, kind: "/Service" }])
  expect(tidied.temporaryPods).toEqual([pod])
})

it("adds a read namespace to the front, without rewriting if already first", () => {
  const cluster = { ...emptyCluster(KEY), namespaces: ["a", "b"] }
  expect(withReadNamespaces(cluster, ["b", "a"])).toBe(cluster)
  expect(withReadNamespaces(cluster, ["c"]).namespaces).toEqual(["c", "a", "b"])
})
