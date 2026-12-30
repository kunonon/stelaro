import { describe, expect, it } from "vitest"
import type { ChangeOutcome } from "@/domain/change"
import {
  canSkipCheck,
  type ReviewInput,
  reasonText,
  reviewManifest,
} from "@/domain/manifest-review"

// An unspecified version is the same as the current version.
const review = (
  current: Record<string, unknown>,
  changes: Partial<ReviewInput>,
) =>
  reviewManifest({
    current,
    sent: current,
    returned: changes.sent ?? current,
    secret: false,
    ...changes,
  })

const DEPLOYMENT = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name: "web",
    resourceVersion: "7",
    generation: 3,
    managedFields: [{ manager: "x" }],
  },
  spec: { replicas: 3, template: { spec: { cpu: "1", policy: "Always" } } },
  status: { observedGeneration: 3, readyReplicas: 3 },
}
const spec = (changes: Record<string, unknown>) => ({
  ...DEPLOYMENT,
  spec: { ...DEPLOYMENT.spec, ...changes },
})

it("changed fields are the difference between the current and returned versions, ignoring the version number and managedFields", () => {
  const returned = {
    ...spec({ replicas: 5 }),
    metadata: { name: "web", resourceVersion: "8", generation: 4 },
  }
  const result = review(DEPLOYMENT, { sent: spec({ replicas: 5 }), returned })
  expect(result.changes.map(({ label }) => label)).toEqual(["spec.replicas"])
  expect(result.serverChanges).toEqual([])
  expect(result.before).not.toContain("resourceVersion")
  expect(result.before).not.toContain("managedFields")
  expect(result.after).toContain("replicas: 5")
})

it("counts an indentation-only change inside a ConfigMap value as one change and keeps it in the diff body", () => {
  const map = (text: string) => ({
    kind: "ConfigMap",
    data: { "a.yaml": text },
  })
  const result = review(map("a:\n  b: 1\n"), { sent: map("a:\n    b: 1\n") })
  expect(result.changes.map(({ label }) => label)).toEqual(["data[a.yaml]"])
  expect(result.before).not.toBe(result.after)
})

it("reordering keys alone gives the same diff bodies and no changes", () => {
  const result = review(
    { a: 1, b: { c: 1, d: 2 } },
    { sent: { b: { d: 2, c: 1 }, a: 1 } },
  )
  expect(result.changes).toEqual([])
  expect(result.before).toBe(result.after)
})

describe("Changed by the API server", () => {
  it("lists values that differ from those sent, were added or were removed", () => {
    const { serverChanges } = review(DEPLOYMENT, {
      sent: spec({ extra: "x" }),
      returned: spec({ replicas: 5, limit: 10, note: "" }),
    })
    expect(serverChanges).toEqual([
      { label: "spec.replicas", text: "sent 3, returned 5" },
      { label: "spec.extra", text: "your change is not kept" },
      { label: "spec.limit", text: "added 10" },
      { label: "spec.note", text: 'added ""' },
    ])
    expect(
      review(spec({ old: "a" }), {
        sent: spec({ old: "b" }),
        returned: DEPLOYMENT,
      }).serverChanges,
    ).toEqual([{ label: "spec.old", text: "removed (sent b)" }])
  })

  it("reports that a status-only edit changes 0 fields and will not persist", () => {
    const result = review(DEPLOYMENT, {
      sent: {
        ...DEPLOYMENT,
        status: { observedGeneration: 99, readyReplicas: 3 },
      },
      returned: DEPLOYMENT,
    })
    expect(result.changes).toEqual([])
    expect(result.serverChanges).toEqual([
      { label: "status.observedGeneration", text: "your change is not kept" },
    ])
  })

  it("does not say an edit of quantity notation alone will not persist, and shows the sent and returned values", () => {
    const cpu = (value: string) => spec({ template: { spec: { cpu: value } } })
    const { serverChanges, changes } = review(cpu("1"), {
      sent: cpu("1000m"),
      returned: cpu("1"),
    })
    expect(serverChanges).toEqual([
      { label: "spec.template.spec.cpu", text: "sent 1000m, returned 1" },
    ])
    expect(changes).toEqual([])
  })

  it("writes only counts for blocks, truncates long values, and makes lookalike values distinguishable", () => {
    const long = "x".repeat(200)
    const { serverChanges } = review(
      { list: [{ name: "app" }] },
      {
        sent: { list: [{ name: "app" }], a: 5, b: long },
        returned: {
          list: [{ name: "app" }, { name: "proxy", image: "p", args: [] }],
          a: "5",
          b: `${long}y`,
          c: [1, 2],
          d: long,
        },
      },
    )
    expect(serverChanges).toEqual([
      { label: "list[proxy]", text: "added a mapping of 3 fields" },
      { label: "a", text: 'sent 5, returned "5"' },
      {
        label: "b",
        text: expect.stringMatching(
          /^sent "x+… \(200 characters\), returned "x+… \(201 characters\)$/,
        ),
      },
      { label: "c", text: "added a list of 2 items" },
      { label: "d", text: `added ${"x".repeat(80)}…` },
    ])
  })

  it("writes that the order differs when only the order of name-matched elements changed", () => {
    const items = [{ name: "a" }, { name: "b" }]
    const { serverChanges } = review(
      {},
      { sent: { env: items }, returned: { env: [items[1], items[0]] } },
    )
    expect(serverChanges).toEqual([
      { label: "env", text: "returned in a different order" },
    ])
  })
})

it("shows the diff with the body to be sent and no API server changes when showing without checking", () => {
  const result = review(DEPLOYMENT, {
    sent: spec({ replicas: 5 }),
    returned: null,
  })
  expect(result.changes.map(({ label }) => label)).toEqual(["spec.replicas"])
  expect(result.after).toContain("replicas: 5")
  expect(result.serverChanges).toEqual([])
})

describe("Secret", () => {
  const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration"
  const secret = (
    data: Record<string, unknown>,
    applied = "old-config",
    extra: Record<string, unknown> = {},
  ) => ({
    kind: "Secret",
    metadata: { name: "db", annotations: { [LAST_APPLIED]: applied } },
    data,
    ...extra,
  })
  const NOTE = "Values in stringData are stored in data (base64)."

  it("shows stringData as a change to data, without saying it will not persist, and notes that it moves", () => {
    const current = secret({ user: "YWRtaW4=" })
    const result = review(current, {
      // The UTF-8 base64 of the Japanese password below is 44OR44K5.
      sent: { ...current, stringData: { password: "パス" } },
      returned: secret({ user: "YWRtaW4=", password: "44OR44K5" }),
      secret: true,
    })
    expect(result.notes).toEqual([NOTE])
    expect(result.serverChanges).toEqual([])
    expect(result.changes.map(({ label }) => label)).toEqual(["data.password"])
    expect(result.after).toContain("password: <hidden, new value>")
  })

  it("puts no value into any string, exposing only whether it changed", () => {
    const current = secret({ a: "c2VjcmV0LTE=", b: "c2VjcmV0LTI=" })
    const sent = secret(
      { a: "c2VjcmV0LTM=", b: "c2VjcmV0LTI=" },
      "new-config",
      { stringData: { c: "plain-text" } },
    )
    const returned = secret(
      { a: "c2VjcmV0LTQ=", b: "c2VjcmV0LTI=", c: "cGxhaW4tdGV4dA==" },
      "old-config",
    )
    const result = review(current, { sent, returned, secret: true })
    const text = JSON.stringify(result)
    for (const value of [
      "c2Vjc",
      "old-config",
      "new-config",
      "plain-text",
      "cGxhaW4",
    ])
      expect(text).not.toContain(value)
    expect(result.before).toContain("a: <hidden, current value>")
    expect(result.after).toContain("a: <hidden, new value>")
    expect(result.before).toContain("b: <hidden>")
    expect(result.after).toContain("b: <hidden>")
    expect(result.serverChanges).toEqual([
      {
        label: `metadata.annotations[${LAST_APPLIED}]`,
        text: "your change is not kept",
      },
      {
        label: "data.a",
        text: "sent <hidden, sent value>, returned <hidden, new value>",
      },
    ])
  })

  it("shows no values even for a malformed body where data is not a map", () => {
    const result = review(secret({ a: "eA==" }), {
      sent: secret("c2VjcmV0" as unknown as Record<string, unknown>),
      returned: null,
      secret: true,
    })
    expect(JSON.stringify(result)).not.toContain("c2VjcmV0")
  })
})

it("proceeds without checking only for failures where the check itself may not have run", () => {
  const rejected = (code: number): ChangeOutcome => ({
    kind: "rejected",
    code,
    error: "",
    conflict: code === 409,
    replaced: false,
    changed: false,
    causes: [],
  })
  const skippable = [400, 401, 403, 404, 408, 409, 422, 429, 500, 503].filter(
    (code) => canSkipCheck(rejected(code)),
  )
  expect(skippable).toEqual([400, 408, 429, 500, 503])
  expect(canSkipCheck({ kind: "unanswered", error: "" })).toBe(true)
  expect(canSkipCheck({ kind: "done", object: {}, warnings: [] })).toBe(false)
})

describe("the sentence for the rejection reason", () => {
  const causes = [
    { field: "spec.a", message: "Required value" },
    { field: "spec.a.b", message: "Required value: must be set" },
  ]

  it("points to the list below when it only lists the per-field reasons", () => {
    expect(
      reasonText(
        'Deployment.apps "web" is invalid: [spec.a: Required value, spec.a.b: Required value: must be set]',
        causes,
      ),
    ).toBe('Deployment.apps "web" is invalid. See 2 problems below.')
    expect(
      reasonText(
        'Service "web" is invalid: spec.a: Required value',
        causes.slice(0, 1),
      ),
    ).toBe('Service "web" is invalid. See 1 problem below.')
  })

  it("keeps the full text when it says something else or there are no per-field reasons", () => {
    for (const reason of [
      'Admission webhook "policy" denied the request: spec.a: Required value',
      'Service "web" is invalid: spec.a: Required value, ask the platform team',
    ])
      expect(reasonText(reason, causes)).toBe(reason)
    expect(reasonText('Service "web" is invalid: ', [])).toBe(
      'Service "web" is invalid: ',
    )
  })
})
