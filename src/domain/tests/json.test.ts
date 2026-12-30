import { describe, expect, it } from "vitest"
import { isRecord, list, record, text, texts } from "@/domain/json"

describe("JSON reading helpers", () => {
  it("isRecord excludes arrays and null", () => {
    expect(isRecord({})).toBe(true)
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
  })

  it("record and list turn values of the wrong shape into empty ones", () => {
    expect(record("a")).toEqual({})
    expect(record({ a: 1 })).toEqual({ a: 1 })
    expect(list({})).toEqual([])
    expect(list([1])).toEqual([1])
  })

  it("text passes only strings, and texts excludes empty strings", () => {
    expect(text(1)).toBe("")
    expect(text("a")).toBe("a")
    expect(texts(["a", "", 1, "b"])).toEqual(["a", "b"])
    expect(texts("a")).toEqual([])
  })
})
