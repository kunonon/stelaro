import { expect, it } from "vitest"
import {
  fullSearchNote,
  gapsNote,
  searchLimitNote,
} from "@/adapter/in/components/scope-notes"
import type { FullSearch } from "@/adapter/in/hooks/useFullSearch"

const act = { start: () => {}, stop: () => {} }
const search = (over: Partial<FullSearch>): FullSearch => ({
  state: "done",
  table: { columns: [], rows: [], truncated: false },
  read: 12_345,
  found: 14,
  reason: "",
  endedAt: new Date(2026, 11, 23, 14, 3).getTime(),
  ...over,
})
const textOf = (over: Partial<FullSearch>) =>
  fullSearchNote("Pods", search(over), act)

it("writes that everything was searched only when read to the end, with read time and count", () => {
  expect(textOf({ state: "reading", endedAt: null }).text).toBe(
    "Searching all Pods: 12,345 read, 14 found so far.",
  )
  expect(textOf({}).text).toBe(
    "Searched all 12,345 Pods at 14:03, 14 found. Not refreshed automatically. Use Refresh to go back to the live list.",
  )
  const stopped = textOf({ state: "stopped" })
  expect(stopped.text).toBe(
    "Stopped at 14:03 after reading 12,345 Pods, 14 found in the part that was read. Not refreshed automatically.",
  )
  expect(stopped.action?.label).toBe("Search all items")
  const failed = textOf({ state: "failed", reason: "timed out" })
  expect(failed).toMatchObject({ tone: "failed" })
  expect(failed.text).toContain("after 12,345 Pods: timed out. 14 found in")
  for (const note of [stopped, failed]) expect(note.text).not.toMatch(/all /)
  // When it exceeds the number that can be held, write that only part is shown
  expect(textOf({ found: 6_000 }).text).toContain(
    "6,000 found. Only the first 5,000 of them are shown.",
  )
})

it("lists unreadable namespaces with names and reasons", () => {
  expect(gapsNote("Pods", [])).toBeNull()
  expect(
    gapsNote("Pods", [
      { namespace: "b", reason: "forbidden" },
      { namespace: "c", reason: "timed out" },
    ])?.text,
  ).toBe(
    "Could not read Pods in b (forbidden), c (timed out). Rows from the other namespaces are shown.",
  )
})

it("when an all-kinds search is cut off, writes it per cut namespace and suggests only what fits the scope", () => {
  const inA = { kind: "Pods", namespace: "a" }
  expect(searchLimitNote([inA], ["a", "b"]).text).toBe(
    "Only the first items of these kinds were searched: Pods in a (first 5,000).",
  )
  expect(searchLimitNote([inA, { kind: "Jobs" }], ["a", "b"]).text).toBe(
    "Only the first items of these kinds were searched: Pods in a (first 5,000), Jobs (first 5,000). Search one namespace at a time to cover more.",
  )
  expect(searchLimitNote([{ kind: "Pods" }], ["a"]).text).not.toContain(
    "namespace",
  )
  expect(searchLimitNote([{ kind: "Pods" }], []).text).toContain(
    "Narrow the search with namespace=…",
  )
  // If there is an unfinished condition, suggest that first regardless of scope
  expect(searchLimitNote([{ kind: "Pods" }], ["a"], true).text).toContain(
    "(first 5,000). Press Enter or add a space to search the rest.",
  )
})
