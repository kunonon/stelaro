import { expect, it } from "vitest"
import {
  asOfNote,
  cappedNote,
  namespacesNote,
  staleNote,
  unreadNote,
} from "@/domain/read-note"

it("builds the text for unreadable, stale, capped and read-at-time", () => {
  expect(unreadNote("HorizontalPodAutoscalers", "forbidden")).toBe(
    "Could not read HorizontalPodAutoscalers: forbidden",
  )
  expect(staleNote("connection refused", "14:03:10")).toBe(
    "Showing what was read at 14:03:10. Could not refresh: connection refused",
  )
  expect(cappedNote("pods")).toBe(
    "Only the first 5,000 pods were read. Some pods are not shown.",
  )
  expect(cappedNote("events", 500)).toBe(
    "Only the first 500 events were read. Some events are not shown.",
  )
  expect(asOfNote("14:03:10")).toBe("As of 14:03:10")
})

it("lists up to three namespaces that were read and counts the rest", () => {
  expect(namespacesNote("pods", ["a"])).toBe(
    "Only pods in namespace a were read.",
  )
  expect(namespacesNote("pods", ["a", "b", "c"])).toBe(
    "Only pods in these namespaces were read: a, b, c.",
  )
  expect(namespacesNote("pods", ["a", "b", "c", "d", "e"])).toBe(
    "Only pods in these namespaces were read: a, b, c and 2 more.",
  )
})
