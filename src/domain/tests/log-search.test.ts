import { expect, it } from "vitest"
import { matchLogLine } from "@/domain/log-search"
import { parseQuery } from "@/domain/search-query"

// Null if it does not match. If it does, the array of texts to highlight.
const marked = (query: string, body: string) =>
  matchLogLine(parseQuery(query, "log"), body)?.map(([start, end]) =>
    body.slice(start, end),
  ) ?? null

it("highlights every occurrence case-insensitively", () => {
  expect(marked("err", "Error: no ERROR, err")).toEqual(["Err", "ERR", "err"])
  expect(marked("timeout", "ok")).toBeNull()
})

it("pasted JSON conditions work as written, with or without a space after the colon", () => {
  const info = '{"level":"info","msg":"health check"}'
  const spaced = '{"level": "info", "msg": "health check"}'
  const error = '{"level":"error","msg":"refused by info desk"}'
  expect(marked('-"level":"info"', info)).toBeNull()
  expect(marked('-"level": "info"', spaced)).toBeNull()
  expect(marked('-"level":"info"', error)).toEqual([])
  expect(marked('"level":"error" OR timeout', error)).toEqual([
    '"level":"error"',
  ])
  expect(marked('msg="a b"', 'level=info msg="a b"')).toEqual(['msg="a b"'])
  // Quotes surrounding the whole are removed, so it also matches an unquoted error.
  expect(marked('"error"', "error: x")).toEqual(["error"])
})

it("OR highlights only the matching side, AND highlights every word, and NOT words are not highlighted", () => {
  expect(marked("(timeout OR refused) -healthz", "GET / refused")).toEqual([
    "refused",
  ])
  expect(marked("(timeout OR refused) -healthz", "/healthz timeout")).toBeNull()
  // Ordered from the front.
  expect(marked("b a", "a b")).toEqual(["a", "b"])
  expect(marked("a c", "a b")).toBeNull()
})

it("with only NOT, the ranges of matching lines are empty", () => {
  expect(marked("-healthz", "GET /")).toEqual([])
  expect(marked("-healthz", "GET /healthz")).toBeNull()
})

it("merges overlapping and adjacent ranges into one", () => {
  expect(marked("connect nection", "connection")).toEqual(["connection"])
  expect(marked("ab cd", "abcd")).toEqual(["abcd"])
  expect(marked("connection nect", "connection")).toEqual(["connection"])
})

it("highlight positions do not shift after characters whose length changes when lowercased", () => {
  expect(marked("error", "\u0130\u0130 error")).toEqual(["error"])
  expect(marked("\u0130zmir", "to \u0130zmir")).toEqual(["\u0130zmir"])
})
