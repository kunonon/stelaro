import { describe, expect, it } from "vitest"
import { checkResult, type SentChange } from "@/domain/check-result"

const time = (seconds: number) =>
  `2026-12-23T00:00:${String(seconds).padStart(2, "0")}Z`
const SENT_AT = Date.parse(time(20))

const object = (
  version: string,
  data: Record<string, unknown>,
  // The second stelaro wrote. null means there is no stelaro record.
  wrote: number | null,
  { uid = "u1", managers = [] as unknown[] } = {},
) => ({
  kind: "ConfigMap",
  metadata: {
    name: "a",
    uid,
    resourceVersion: version,
    creationTimestamp: time(1),
    managedFields: [
      ...managers,
      { manager: "kubectl", operation: "Apply", time: time(1) },
      ...(wrote === null
        ? []
        : [{ manager: "stelaro", operation: "Update", time: time(wrote) }]),
    ],
  },
  data,
})

describe("save", () => {
  const before = object("7", { a: "1", b: "1" }, 10)
  const sent = (data: Record<string, unknown>): SentChange => ({
    mode: "update",
    before,
    manifest: object("7", data, null),
    returned: null,
    at: SENT_AT,
  })
  const change = sent({ a: "2", b: "1" })
  const removal = sent({ a: "1" })
  // There is no stelaro record before saving.
  const first = (data: Record<string, unknown>): SentChange => ({
    ...sent(data),
    before: object("7", { a: "1", b: "1" }, null),
  })

  it.each([
    ["is gone", change, null, "unknown", "no longer exists"],
    [
      "is a different object",
      change,
      object("9", { a: "2", b: "1" }, 20, { uid: "u2" }),
      "unknown",
      "created again",
    ],
    ["same version", change, before, "notApplied", "still has the version"],
    [
      "write time advanced and all matches",
      change,
      object("9", { a: "2", b: "9" }, 20),
      "applied",
      "1 field that you changed has the value",
    ],
    [
      "write time advanced but differs",
      change,
      object("9", { a: "3", b: "1" }, 20),
      "unknown",
      "differ from what you sent: data.a",
    ],
    [
      "version advanced but same time, and differs",
      change,
      object("9", { a: "1", b: "2" }, 10),
      "notApplied",
      "will be rejected because the version has changed",
    ],
    [
      "same time but all matches",
      change,
      object("9", { a: "2", b: "1" }, 10),
      "unknown",
      "Something else may have made",
    ],
    [
      "the write records have been consolidated",
      change,
      object("9", { a: "1", b: "1" }, null, {
        managers: [{ manager: "ancient-changes", operation: "Update" }],
      }),
      "unknown",
      "no longer keeps the record",
    ],
    // When another writer rewrites everything, the stelaro record disappears too (confirmed on the
    // development cluster).
    [
      "the stelaro record existed before saving and is gone now",
      change,
      object("9", { a: "1", b: "1" }, null),
      "unknown",
      "applied and then undone",
    ],
    [
      "first save, and another writer wrote after sending",
      first({ a: "2", b: "1" }),
      object("9", { a: "1", b: "1" }, null, {
        managers: [{ manager: "argocd", operation: "Update", time: time(25) }],
      }),
      "unknown",
      "Last writers: argocd",
    ],
    [
      "the field added by the first save is missing",
      first({ a: "1", b: "1", c: "1" }),
      object("9", { a: "1", b: "1" }, null),
      "unknown",
      "applied and then undone",
    ],
    [
      "on a first save, only status advanced",
      first({ a: "2", b: "1" }),
      object("9", { a: "1", b: "1" }, null, {
        managers: [
          {
            manager: "controller",
            operation: "Update",
            subresource: "status",
            time: time(25),
          },
        ],
      }),
      "notApplied",
      "will be rejected",
    ],
    // A save that only removed fields does not advance stelaro's time even when completed
    // (confirmed on the development cluster).
    [
      "a removal-only save, and it is gone",
      removal,
      object("9", { a: "1" }, 10),
      "applied",
      "you removed is gone",
    ],
    [
      "a removal-only save, and another writer restored it",
      removal,
      object("9", { a: "1", b: "1" }, 10),
      "unknown",
      "are present: data.b",
    ],
    [
      "a removal-only save, and same version",
      removal,
      before,
      "notApplied",
      "version",
    ],
  ] as const)("%s", (_, sent, now, answer, basis) => {
    const result = checkResult(sent, now)
    expect(result.answer).toBe(answer)
    expect(result.basis).toContain(basis)
  })

  it("an old record written with another apiVersion is not regarded as the record of the sent save", () => {
    const old = {
      manager: "stelaro",
      operation: "Update",
      apiVersion: "x/v1beta1",
      time: time(10),
    }
    const now = object("9", { a: "1", b: "1" }, null, {
      managers: [
        old,
        { manager: "argocd", operation: "Update", time: time(25) },
      ],
    })
    const previous = object("7", { a: "1", b: "1" }, null, { managers: [old] })
    expect(checkResult({ ...change, before: previous }, now).answer).toBe(
      "unknown",
    )
  })

  it("values the API server rewrote are compared as the shape returned by the check, or as quantities", () => {
    const now = object("9", { a: "1", b: "1" }, 20)
    const written = sent({ a: "1000m", b: "2" })
    // If nothing was returned, compare as quantities.
    expect(
      checkResult(
        { ...written, before: object("7", { a: "9" }, 10) },
        {
          ...now,
          data: { a: "1", b: "2" },
        },
      ).answer,
    ).toBe("applied")
    expect(
      checkResult(
        {
          ...written,
          before: object("7", { a: "9" }, 10),
          returned: object("7", { a: "1", b: "1" }, null),
        },
        now,
      ).answer,
    ).toBe("applied")
  })

  it("Secret stringData is compared as data, and values are not written as the basis", () => {
    const secret = (version: string, more: object, wrote: number) => ({
      ...object(version, {}, wrote),
      kind: "Secret",
      ...more,
    })
    const change: SentChange = {
      mode: "update",
      before: secret("7", { data: { p: "b2xk" } }, 10),
      manifest: secret(
        "7",
        { data: { p: "b2xk" }, stringData: { p: "new" } },
        10,
      ),
      returned: null,
      at: SENT_AT,
    }
    expect(
      checkResult(change, secret("8", { data: { p: "bmV3" } }, 20)).answer,
    ).toBe("applied")
    const { answer, basis } = checkResult(
      change,
      secret("8", { data: { p: "b3RoZXI=" } }, 20),
    )
    expect(answer).toBe("unknown")
    expect(basis).toContain("data.p")
    expect(basis).not.toMatch(/b3RoZXI|bmV3|new\b/)
  })
})

describe("creation", () => {
  const manifest = {
    kind: "ConfigMap",
    metadata: { name: "a" },
    data: { a: "1" },
  }
  const sent: SentChange = {
    mode: "create",
    before: null,
    manifest,
    returned: null,
    at: SENT_AT,
  }
  it.each([
    ["it does not exist", null, "notApplied"],
    [
      "stelaro created it and the values match",
      object("1", { a: "1", b: "x" }, 1),
      "applied",
    ],
    [
      "stelaro created it but the values differ",
      object("1", { a: "2" }, 1),
      "unknown",
    ],
    ["someone else created it", object("1", { a: "1" }, null), "unknown"],
    ["stelaro wrote it later", object("1", { a: "1" }, 15), "unknown"],
  ] as const)("%s", (_, now, answer) => {
    expect(checkResult(sent, now).answer).toBe(answer)
  })
  it("with no record at all, says there is no record to check, not that there is no stelaro record", () => {
    const { managedFields: _, ...metadata } = object("1", {}, 1).metadata
    const bare = checkResult(sent, { ...object("1", {}, 1), metadata })
    const other = checkResult(sent, object("1", { a: "1" }, null))
    expect(bare.answer).toBe("unknown")
    expect(bare.basis).not.toBe(other.basis)
    expect(bare.basis).toContain("no record of who")
  })
  it("an object created long before pressing is not regarded as the result of the sent request", () => {
    expect(
      checkResult(
        { ...sent, at: SENT_AT + 10 * 60_000 },
        object("1", { a: "1" }, 1),
      ).answer,
    ).toBe("unknown")
  })
})
