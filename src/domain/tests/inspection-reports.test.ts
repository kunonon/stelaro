import { expect, it } from "vitest"
import {
  policyReports,
  vulnerabilityLines,
  vulnerabilitySelector,
} from "@/domain/inspection-reports"

const targets = [
  { kind: "Deployment", name: "web", uid: "d" },
  { kind: "ReplicaSet", name: "web-abc", uid: "r" },
]

const report = (name: string, extra: Record<string, unknown>) => ({
  metadata: { name, uid: name, creationTimestamp: "2026-12-01T00:00:00Z" },
  ...extra,
})

it("does not use a report with the same name but a different scope uid, since it belongs to the previous object", () => {
  const { reports } = policyReports(
    [
      report("old", {
        scope: { kind: "Deployment", name: "web", uid: "gone" },
        results: [{ result: "fail" }],
      }),
      report("now", {
        scope: { kind: "Deployment", name: "web", uid: "d" },
      }),
      report("named", { scope: { kind: "ReplicaSet", name: "web-abc" } }),
    ],
    targets,
  )
  expect(reports.map(({ name, targets }) => [name, targets])).toEqual([
    ["now", ["Deployment/web"]],
    ["named", ["ReplicaSet/web-abc"]],
  ])
})

it("orders violations as fail, error, warn, and only counts pass and skip", () => {
  const { reports, findings } = policyReports(
    [
      report("r", {
        scope: { uid: "r" },
        results: [
          { result: "warn", policy: "w" },
          { result: "pass" },
          { result: "fail", policy: "low", severity: "low" },
          {
            result: "fail",
            policy: "high",
            severity: "high",
            timestamp: { seconds: 1_700_000_000 },
          },
          { result: "error", policy: "e" },
          { result: "skip" },
        ],
      }),
    ],
    targets,
  )
  expect(findings.map(({ policy }) => policy)).toEqual([
    "high",
    "low",
    "e",
    "w",
  ])
  expect(reports[0].counts).toEqual({
    fail: 2,
    error: 1,
    warn: 1,
    pass: 1,
    skip: 1,
  })
  expect(reports[0].updated).toBe("2023-11-14T22:13:20.000Z")
})

it("selects by the resources of results for reports without a scope", () => {
  const { reports, findings } = policyReports(
    [
      report("many", {
        results: [
          { result: "fail", resources: [{ uid: "other" }] },
          { result: "fail", resources: [{ uid: "d" }] },
        ],
      }),
      report("none", { results: [{ result: "fail" }] }),
    ],
    targets,
  )
  expect(reports.map(({ name }) => name)).toEqual(["many"])
  expect(findings.map(({ target }) => target)).toEqual(["Deployment/web"])
})

it("selects vulnerability reports by owner uid, with fixable ones first", () => {
  const scan = (name: string, uid: string) => ({
    metadata: {
      name,
      uid: name,
      labels: { "trivy-operator.container.name": "app" },
      ownerReferences: [{ uid, controller: true }],
    },
    report: {
      summary: { criticalCount: 1, highCount: 1 },
      vulnerabilities: [
        { vulnerabilityID: "no-fix", severity: "CRITICAL" },
        { vulnerabilityID: "fix", severity: "HIGH", fixedVersion: "2" },
      ],
    },
  })
  const lines = vulnerabilityLines(
    [scan("mine", "r"), scan("mine", "r"), scan("old", "gone")],
    targets,
  )
  expect(lines).toMatchObject([
    {
      target: "ReplicaSet/web-abc",
      container: "app",
      fixable: 1,
      counts: { critical: 1, high: 1, medium: 0 },
      vulnerabilities: [{ id: "fix" }, { id: "no-fix" }],
    },
  ])
})

it("looks up a name too long to be a label value by kind only", () => {
  expect(vulnerabilitySelector(targets[0])).toBe(
    "trivy-operator.resource.kind=Deployment,trivy-operator.resource.name=web",
  )
  expect(
    vulnerabilitySelector({ kind: "Pod", name: "x".repeat(64), uid: "u" }),
  ).toBe("trivy-operator.resource.kind=Pod")
})
