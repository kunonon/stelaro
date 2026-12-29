import { expect, it } from "vitest"
import {
  mergeTables,
  READ_CONCURRENCY,
  readScoped,
  settleLimited,
} from "@/adapter/in/hooks/read-scoped"
import { RefusedError } from "@/domain/refused"
import type { ResourceTable } from "@/domain/resource"

const tableOf = (namespace: string, truncated = false): ResourceTable => ({
  columns: ["Namespace", "Name"],
  rows: [
    {
      key: `${namespace}-uid`,
      name: "web",
      namespace,
      cells: [namespace, "web"],
    },
  ],
  truncated,
})

it("runs at most the limit concurrently and returns results in order", async () => {
  let running = 0
  let most = 0
  const results = await settleLimited(
    Array.from({ length: 20 }, (_, at) => async () => {
      running += 1
      most = Math.max(most, running)
      await Promise.resolve()
      running -= 1
      if (at === 3) throw "no"
      return at
    }),
  )
  expect(most).toBe(READ_CONCURRENCY)
  expect(results[3]).toEqual({ status: "rejected", reason: "no" })
  expect(results[19]).toEqual({ status: "fulfilled", value: 19 })
})

it("for all or one reads one URL; for two or more reads per namespace and merges into one table", async () => {
  const asked: (string | undefined)[] = []
  const read = async (namespace: string | undefined) => {
    asked.push(namespace)
    return tableOf(namespace ?? "all", namespace === "b")
  }
  await readScoped([], read, new Map())
  await readScoped(["a"], read, new Map())
  expect(asked).toEqual([undefined, "a"])

  const { table, gaps, cappedIn } = await readScoped(
    ["a", "b"],
    read,
    new Map(),
  )
  expect(table.rows.map((row) => row.namespace)).toEqual(["a", "b"])
  expect(table.truncated).toBe(true)
  expect(cappedIn).toEqual(["b"])
  expect(gaps).toEqual([])
})

it("returns what was read with reasons for the unread, and does not request rejected namespaces again", async () => {
  const asked: (string | undefined)[] = []
  const refused = new Map<string, string>()
  const read = async (namespace: string | undefined) => {
    asked.push(namespace)
    if (namespace === "b") throw new RefusedError(403, "b is forbidden")
    if (namespace === "c") throw new RefusedError(null, "timed out")
    return tableOf(namespace ?? "")
  }
  const expected = [
    { namespace: "b", reason: "b is forbidden" },
    { namespace: "c", reason: "timed out" },
  ]
  expect((await readScoped(["a", "b", "c"], read, refused)).gaps).toEqual(
    expected,
  )
  asked.length = 0
  // Remembered reasons are returned in the same form without requesting. Timed-out ones are read
  // again.
  expect((await readScoped(["a", "b", "c"], read, refused)).gaps).toEqual(
    expected,
  )
  expect(asked).toEqual(["a", "c"])
})

it("when none can be read, rejects preferring a rejection reason", async () => {
  const read = async (namespace: string | undefined) => {
    throw namespace === "a"
      ? "timed out"
      : new RefusedError(403, `${namespace} is forbidden`)
  }
  const refused = new Map<string, string>()
  await expect(readScoped(["a", "b"], read, refused)).rejects.toMatchObject({
    code: 403,
    reason: "b is forbidden",
  })
  // If all are remembered, rejects with the rejection reason without requesting
  await expect(
    readScoped(
      ["b", "c"],
      () => Promise.reject("does not request"),
      new Map([
        ["b", "b is forbidden"],
        ["c", "c is forbidden"],
      ]),
    ),
  ).rejects.toMatchObject({ code: 403, reason: "b is forbidden" })
})

it("aligns tables with differing columns to the first and keeps keys of rows without uid distinct", () => {
  const first: ResourceTable = {
    columns: ["Namespace", "Name", "Phase"],
    rows: [{ key: "0", name: "x", namespace: "a", cells: ["a", "x", "Ready"] }],
    truncated: false,
  }
  const second: ResourceTable = {
    columns: ["Namespace", "Phase", "Name", "New"],
    rows: [
      { key: "0", name: "y", namespace: "b", cells: ["b", "Failed", "y", "z"] },
    ],
    truncated: false,
  }
  const merged = mergeTables([
    ["a", first],
    ["b", second],
  ])
  expect(merged.columns).toEqual(first.columns)
  expect(merged.rows.map((row) => row.cells)).toEqual([
    ["a", "x", "Ready"],
    ["b", "y", "Failed"],
  ])
  expect(merged.rows.map((row) => row.key)).toEqual(["a/0", "b/0"])
})

it("settleLimited passes the done count, including failures, before starting and after each one", async () => {
  const seen: string[] = []
  await settleLimited(
    [async () => 1, () => Promise.reject(new Error("no")), async () => 3],
    undefined,
    1,
    ({ done, total }) => seen.push(`${done}/${total}`),
  )
  expect(seen).toEqual(["0/3", "1/3", "2/3", "3/3"])
})
