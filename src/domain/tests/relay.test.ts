import { expect, it } from "vitest"
import { list, record } from "@/domain/json"
import {
  RELAY_IMAGE,
  relayGoneAt,
  relayManifest,
  relayProblem,
} from "@/domain/relay"

const request = {
  host: "db.internal",
  port: 5432,
  namespace: "shop",
  image: RELAY_IMAGE,
  hours: 1,
}
const podSpec = (manifest: Record<string, unknown>) =>
  record(record(record(manifest.spec).template).spec)
const command = (host: string) =>
  record(
    list(podSpec(relayManifest({ ...request, host }, "abcde")).containers)[0],
  ).command

it("sets a deadline, removal time and marker, and listens on a port unusable from outside the Pod", () => {
  const manifest = relayManifest(request, "abcde")
  expect(manifest).toMatchObject({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: "db-internal-relay-abcde",
      namespace: "shop",
      labels: { "stelaro.kunonon.github.io/temporary": "relay" },
    },
    spec: { activeDeadlineSeconds: 3600, ttlSecondsAfterFinished: 60 },
  })
  expect(podSpec(manifest).automountServiceAccountToken).toBe(false)
  expect(command("db.internal")).toEqual([
    "socat",
    "TCP-LISTEN:10000,bind=127.0.0.1,fork,reuseaddr",
    "TCP:db.internal:5432,connect-timeout=10",
  ])
  expect(command("fd00::5")).toContain("TCP6:[fd00::5]:5432,connect-timeout=10")
})

it("even a long host fits within 63 characters including the Pod name", () => {
  const { metadata } = relayManifest(
    { ...request, host: `${"a".repeat(60)}.example` },
    "abcde",
  )
  expect(String(record(metadata).name).length).toBeLessThanOrEqual(57)
})

it("rejects a host that would become another socat option, and missing values", () => {
  expect(relayProblem(request)).toBe("")
  expect(relayProblem({ ...request, host: "10.0.0.5" })).toBe("")
  for (const host of ["", "a,exec=sh", "a:1", "a!b", "a b", "-a", "http://a"])
    expect(relayProblem({ ...request, host })).toContain("host name")
  expect(relayProblem({ ...request, port: null })).toContain("port")
  expect(relayProblem({ ...request, namespace: "" })).toContain("namespace")
  expect(relayProblem({ ...request, image: "" })).toContain("image")
})

it("disappears one minute after the deadline", () => {
  expect(relayGoneAt(0, 1)).toBe(3_660_000)
})
