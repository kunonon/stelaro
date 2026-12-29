import { expect, it } from "vitest"
import { applyListChanges, insertRows } from "@/domain/list-changes"
import { listNow, liveTable } from "@/domain/live-cells"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

const T = Date.parse("2026-12-01T12:00:00Z")
const created = (secondsAgo: number) => ({
  metadata: {
    creationTimestamp: new Date(T - secondsAgo * 1000).toISOString(),
  },
})
const table = (cells: string[], object?: unknown): ResourceTable => ({
  columns: ["Name", "Restarts", "Last Seen", "Duration", "Age"],
  wideColumns: ["First Seen"],
  rows: [
    { key: "1", name: "x", namespace: "a", cells, wideCells: ["2m"], object },
  ],
  truncated: false,
})
const cellsAt = (read: ResourceTable, passed: number) =>
  liveTable(read, T, T + passed).rows[0].cells

it("rows created at the same time get the same Age even if read at different times, counting from a read later than the clock if any", () => {
  const read = table(["x", "2 (35s ago)", "", "", "60s"], created(60))
  // The clock is stopped at T, and 5 seconds later the second row arrived by watch.
  const later = applyListChanges(
    read,
    { rows: [{ ...read.rows[0], key: "2", name: "y" }], removed: [] },
    T + 5_000,
  )
  const now = listNow(later, T, T)
  expect(now).toBe(T + 5_000)
  const { rows } = liveTable(later, T, now)
  expect(rows.map(({ cells }) => cells[4])).toEqual(["65s", "65s"])
  expect(rows[0].cells[1]).toBe("2 (40s ago)")
  // If nothing advances, the passed table is returned as is.
  expect(liveTable(read, T, T)).toBe(read)
  expect(liveTable(read, null, T + 90_000)).toBe(read)
})

it("calculates Age from the creation time, adds to the read text for other elapsed times, and does not advance stopped durations", () => {
  // 3d8h was actually created 3 days, 8 hours and 50 minutes ago. Just adding to the text delays
  // when it becomes 3d9h.
  const read = table(
    ["x", "3 (5m ago)", "30s", "10s", "3d8h"],
    created(3 * 86400 + 8 * 3600 + 50 * 60),
  )
  expect(cellsAt(read, 15 * 60_000)).toEqual([
    "x",
    "3 (20m ago)",
    "15m",
    "10s",
    "3d9h",
  ])
  expect(liveTable(read, T, T + 15 * 60_000).rows[0].wideCells).toEqual(["17m"])
})

it("advances a Job Duration until completionTime is set, and also advances columns a CRD defines as dates", () => {
  const job = (status: string | null, completions: string): ResourceTable => ({
    columns: [
      "Name",
      ...(status === null ? [] : ["Status"]),
      "Completions",
      "Duration",
      "Backup",
    ],
    elapsedColumns: ["Backup"],
    rows: [
      {
        key: "1",
        name: "x",
        namespace: "a",
        cells: [
          "x",
          ...(status === null ? [] : [status]),
          completions,
          "5s",
          "1m",
        ],
      },
    ],
    truncated: false,
  })
  const shown = (read: ResourceTable) => cellsAt(read, 60_000).slice(-2)
  expect(shown(job("Running", "0/1"))).toEqual(["65s", "2m"])
  expect(shown(job("Complete", "1/1"))).toEqual(["5s", "2m"])
  // The API server returns the length of a failed Job as up to now too.
  expect(shown(job("Failed", "0/1"))[0]).toBe("65s")
  expect(shown(job(null, "0/1 of 3"))[0]).toBe("65s")
  expect(shown(job(null, "3/3"))[0]).toBe("5s")
})

it("adds elapsed time to the read text when the local clock is off or there is no creation time", () => {
  const cells = ["x", "0", "<unknown>", "", "5m"]
  // Calculating from the creation time exceeds 1 hour.
  expect(cellsAt(table(cells, created(4000)), 60_000)[4]).toBe("6m")
  expect(cellsAt(table(cells), 60_000)[4]).toBe("6m")
  expect(cellsAt(table(cells), 60_000)[2]).toBe("<unknown>")
})

it("counts rows received by watch from when they arrived", () => {
  const read = table(["x", "0", "", "", "5m"])
  const later = applyListChanges(
    read,
    {
      rows: [{ ...read.rows[0], cells: ["x", "0", "", "", "10m"] }],
      removed: [],
    },
    T + 300_000,
  )
  expect(cellsAt(later, 305_000)[4]).toBe("10m")
  expect(cellsAt(later, 420_000)[4]).toBe("12m")
})

it("inserts added rows at the position in the order the API returns (namespace/name), without moving current rows", () => {
  const row = (namespace: string | null, name: string): ResourceRow => ({
    key: `${namespace}/${name}`,
    name,
    namespace,
    cells: [],
  })
  const names = insertRows(
    [row("a", "1"), row("a", "3"), row("c", "1")],
    [row("d", "1"), row("a-b", "9"), row("a", "2")],
  ).map(({ key }) => key)
  // In etcd key order, a-b/ comes before a/.
  expect(names).toEqual(["a-b/9", "a/1", "a/2", "a/3", "c/1", "d/1"])
})
