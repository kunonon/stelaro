import { expect, it } from "vitest"
import { certificateOf, issuanceStages } from "@/domain/certificate-issuance"
import type { Listed } from "@/domain/read-note"

const listed = (...items: unknown[]): Listed => ({
  items,
  error: "",
  truncated: false,
})

const certificate = (status: Record<string, unknown> = {}) =>
  certificateOf({
    metadata: { uid: "cert" },
    spec: { issuerRef: { name: "le", kind: "ClusterIssuer" } },
    status: {
      revision: 1,
      conditions: [{ type: "Issuing", status: "True" }],
      ...status,
    },
  })

const child = (
  name: string,
  owner: string,
  status: unknown,
  extra: Record<string, unknown> = {},
) => ({
  metadata: {
    name,
    uid: name,
    creationTimestamp: "2026-12-01T00:00:00Z",
    ownerReferences: [{ uid: owner, controller: true }],
    ...extra,
  },
  status,
})
const request = (name: string, revision: number, status: unknown = {}) =>
  child(name, "cert", status, {
    annotations: { "cert-manager.io/certificate-revision": String(revision) },
  })

const stages = (over: Partial<Parameters<typeof issuanceStages>[0]> = {}) =>
  issuanceStages({
    certificate: certificate(),
    namespace: "shop",
    fresh: true,
    issuer: { type: "acme", reason: "" },
    requests: listed(request("web-2", 2)),
    orders: listed(),
    challenges: listed(),
    ...over,
  })
const summary = (chain: ReturnType<typeof issuanceStages>) =>
  chain.stages.map(({ id, state, text }) => [id, state, text])

it("does not show the previous run's request and Order when a new run has none yet", () => {
  const chain = stages({
    requests: listed(request("web-1", 1)),
    orders: listed(child("old-order", "web-1", { state: "valid" })),
  })
  expect(summary(chain)).toEqual([
    ["request", "waiting", "The CertificateRequest has not been created yet"],
    ["order", "unreached", ""],
    ["challenge", "unreached", ""],
  ])
  expect(chain.stuck).toBe("request")
})

it("does not say not created from a list older than the Certificate mark or cut off at the limit", () => {
  expect(stages({ requests: listed(), fresh: false }).stages[0].text).toBe(
    "Not read since the Certificate changed",
  )
  const capped = stages({
    requests: { items: [], error: "", truncated: true },
  }).stages[0]
  expect(capped.state).toBe("unknown")
  expect(capped.text).toContain("Only the first 5,000")
})

it("with two requests of the same run, takes the newer as current, without mixing other Certificates'", () => {
  const later = request("later", 2)
  later.metadata.creationTimestamp = "2026-12-02T00:00:00Z"
  const other = child("other", "another-cert", {})
  const chain = stages({
    requests: listed(request("earlier", 2), later, other),
  })
  expect(chain.stages[0].items.map(({ label }) => label)).toEqual([
    "CertificateRequest/later",
  ])
})

it("follows ACME stages by owner uid and takes the deepest stage as the one stopped", () => {
  const chain = stages({
    orders: listed(child("order", "web-2", { state: "pending" })),
    challenges: listed(
      {
        ...child("challenge", "order", {
          state: "pending",
          reason: "Waiting for DNS",
          presented: false,
        }),
        spec: { type: "DNS-01", dnsName: "example.com" },
      },
      child("stray", "another-order", { state: "invalid" }),
    ),
  })
  expect(chain.stuck).toBe("challenge")
  expect(chain.stages[2].items).toMatchObject([
    {
      text: "DNS-01 for example.com: pending",
      reasons: ["Waiting for DNS", "Not presented yet"],
      state: "waiting",
      target: { group: "acme.cert-manager.io", kind: "Challenge" },
    },
  ])
})

it("an Order that failed without reason shows the Challenge reason, and expired is not called a failure", () => {
  const chain = stages({
    orders: listed(child("order", "web-2", { state: "invalid" })),
    challenges: listed(
      child("challenge", "order", { state: "invalid", reason: "403" }),
    ),
  })
  expect(chain.stages[1].items[0]).toMatchObject({
    state: "failed",
    reasons: ["403"],
  })
  const expired = stages({
    orders: listed(child("order", "web-2", { state: "expired" })),
  }).stages[1]
  expect([expired.state, expired.items[0].text]).toEqual([
    "unknown",
    "State: expired",
  ])
})

it("after issuance, no Challenge is normal and no stage is highlighted", () => {
  const chain = stages({
    certificate: certificate({
      revision: 2,
      conditions: [{ type: "Ready", status: "True" }],
    }),
    requests: listed(
      request("web-2", 2, {
        conditions: [{ type: "Ready", status: "True" }],
      }),
    ),
    orders: listed(child("order", "web-2", { state: "valid" })),
  })
  expect(chain.stuck).toBeNull()
  expect(chain.stages[2]).toMatchObject({
    state: "done",
    notes: ["Challenges are removed after the Order becomes valid."],
  })
})

it("non-ACME issuers show no Order and Challenge stages, and unreadable stages show as undecidable", () => {
  expect(
    stages({ issuer: { type: "other", reason: "" } }).stages.map(
      ({ id }) => id,
    ),
  ).toEqual(["request"])
  expect(
    stages({ issuer: { type: "unknown", reason: "forbidden" } }).stages[1].text,
  ).toBe("Can't tell whether the issuer uses ACME: forbidden")
  expect(
    stages({ orders: { items: null, error: "no list", truncated: false } })
      .stages[1],
  ).toMatchObject({
    state: "unknown",
    text: "Could not read Orders: no list",
  })
})

const FAILED = {
  conditions: [{ type: "Ready", status: "False", reason: "Failed" }],
}
const DONE = { conditions: [{ type: "Ready", status: "True" }] }

it("when renewal fails, shows the stopped stage even while Ready, not for a finished run's request", () => {
  // When cert-manager fails, it sets Issuing to False and keeps Ready True while the previous
  // certificate is valid.
  const renewing = certificate({
    conditions: [
      { type: "Ready", status: "True" },
      { type: "Issuing", status: "False", reason: "Failed" },
    ],
  })
  const failed = {
    certificate: renewing,
    requests: listed(request("web-2", 2, FAILED), request("web-1", 1, DONE)),
    orders: listed(child("order", "web-2", { state: "invalid" })),
    challenges: listed(child("challenge", "order", { state: "invalid" })),
  }
  expect(stages(failed).stuck).toBe("challenge")
  expect(
    stages({ ...failed, issuer: { type: "other", reason: "" } }).stuck,
  ).toBe("request")
  expect(
    stages({ certificate: renewing, requests: listed(request("web-1", 1)) })
      .stuck,
  ).toBeNull()
})

it("if an earlier stage is unreadable, later ones are undecidable and no stage is called stopped", () => {
  const denied: Listed = { items: null, error: "denied", truncated: false }
  const chain = stages({ requests: denied })
  expect(summary(chain)).toEqual([
    ["request", "unknown", "Could not read CertificateRequests: denied"],
    [
      "order",
      "unknown",
      "Depends on the CertificateRequest, which could not be determined",
    ],
    [
      "challenge",
      "unknown",
      "Depends on the Order, which could not be determined",
    ],
  ])
  expect(chain.stuck).toBeNull()
  // If the request itself is readable and waiting, the request stage is where it is stopped.
  const orders = stages({ orders: denied })
  expect(orders.stages.map(({ state }) => state)).toEqual([
    "waiting",
    "unknown",
    "unknown",
  ])
  expect(orders.stuck).toBe("request")
})

it("an Order without reason shows only the failed Challenge's reason, without duplication", () => {
  const failed = { state: "invalid", reason: "NXDOMAIN", presented: false }
  const chain = stages({
    orders: listed(child("order", "web-2", { state: "invalid" })),
    challenges: listed(
      child("a", "order", {
        state: "valid",
        reason: "Successfully authorized domain",
      }),
      child("b", "order", failed),
      child("c", "order", failed),
    ),
  })
  expect(chain.stages[1].items[0].reasons).toEqual(["NXDOMAIN"])
})

it("requests older than status.revision are not current, and a cut-off list is noted", () => {
  const issued = certificate({ revision: 9, ...DONE })
  const requests = (truncated: boolean, revision: number): Listed => ({
    ...listed(request("web", revision, DONE)),
    truncated,
  })
  const stage = (truncated: boolean, revision: number) =>
    stages({ certificate: issued, requests: requests(truncated, revision) })
      .stages[0]
  expect(stage(true, 3)).toMatchObject({ state: "unknown", items: [] })
  expect(stage(true, 3).text).toContain("Only the first 5,000")
  expect(stage(false, 3)).toMatchObject({
    state: "unknown",
    text: "No CertificateRequest for the current revision was found in this namespace",
  })
  expect(stage(true, 9)).toMatchObject({
    state: "done",
    notes: [expect.stringContaining("Only the first 5,000")],
  })
})
