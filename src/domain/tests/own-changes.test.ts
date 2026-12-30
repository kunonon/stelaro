import { expect, it } from "vitest"
import { dividerText } from "@/domain/log"
import type { EventWindow } from "@/domain/log-events"
import type { LogSource } from "@/domain/log-sources"
import type { Operation, RequestInfo } from "@/domain/operation"
import { ownChangeLines, ownChangesOf } from "@/domain/own-changes"

const T = Date.UTC(2026, 11, 23, 5, 3, 12)

const request = (extra: Partial<RequestInfo> = {}): RequestInfo => ({
  verb: "update",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "shop",
  name: "web",
  subresource: null,
  ...extra,
})

const POD = { group: "", resource: "pods", name: "web-abc", verb: "delete" }

const operation = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId: "c1",
  purpose: "save",
  request: request(),
  batch: null,
  action: "PUT",
  target: "https://k3s:6443/x",
  startedAt: T + id * 1000,
  durationMs: 10,
  status: 200,
  auditId: null,
  answeredAt: T + id * 1000,
  bytes: 0,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
  ...extra,
})

it("shows only completed and uncertain ones, not rejected, checks, unsent or in-progress ones", () => {
  const noAnswer = { status: null, answeredAt: null, error: "timeout" }
  const found = ownChangesOf([
    operation(0),
    operation(1, { status: 409 }),
    operation(2, { status: 403 }),
    operation(3, { purpose: "dryRun" }),
    operation(4, { status: null, answeredAt: null, durationMs: null }),
    operation(5, { ...noAnswer, unsent: true }),
    operation(6, noAnswer),
    operation(7, { status: 504 }),
    operation(8, { purpose: "create" }),
    operation(9, { ...noAnswer, cancelled: true, error: "cancelled" }),
    operation(10, { purpose: null, action: "GET" }),
    operation(11, {
      purpose: "patch",
      request: request({ subresource: "scale" }),
    }),
  ])
  expect(found.map(({ id, uncertain, verb }) => [id, uncertain, verb])).toEqual(
    [
      [0, false, "Saved"],
      [6, true, "Saved"],
      [7, true, "Saved"],
      [9, true, "Saved"],
      [11, false, "Scaled"],
    ],
  )
})

it("uses the response time, or corrects by the offset from the previous response of the same connection when there is none", () => {
  const noAnswer = { status: null, answeredAt: null, error: "timeout" }
  // The local clock is 1 hour ahead.
  const ahead = T + 3_600_000
  const [first, unknown, fixed] = ownChangesOf([
    operation(0, { startedAt: ahead, answeredAt: T }),
    operation(1, { ...noAnswer, connectionId: "c2", startedAt: ahead }),
    operation(2, { ...noAnswer, startedAt: ahead + 5000 }),
  ])
  expect(first).toMatchObject({
    time: "2026-12-23T05:03:12.000000000Z",
    localClock: false,
  })
  // Offsets of other connections are not used.
  expect(unknown).toMatchObject({
    time: "2026-12-23T06:03:12.000000000Z",
    localClock: true,
  })
  expect(fixed).toMatchObject({
    time: "2026-12-23T05:03:17.000000000Z",
    localClock: false,
  })
})

const source = (pod: string): LogSource => ({
  group: "g",
  namespace: "shop",
  pod,
  uid: `${pod}-uid`,
  container: "app",
})

const lines = (
  operations: Operation[],
  {
    windowOf = () => ({ from: null, to: null }),
    sources = [source("web-abc")],
  }: {
    windowOf?: (source: LogSource) => EventWindow | null
    sources?: LogSource[]
  } = {},
) =>
  ownChangeLines(ownChangesOf(operations), {
    connectionId: "c1",
    subjects: [
      {
        group: "apps",
        resource: "deployments",
        label: "Deployment web",
        namespace: "shop",
        name: "web",
      },
    ],
    sources,
    windowOf,
    group: "g",
  }).map(({ divider }) => divider && dividerText(divider, "", "05:03:12 UTC"))

it("applies only to the target's changes and deletions of read Pods, not to similar names, other namespaces or other connections", () => {
  const saved = "── Saved Deployment web from this app at 05:03:12 UTC ──"
  expect(lines([operation(0)])).toEqual([saved])
  const remove = (extra: Partial<RequestInfo> = {}) =>
    operation(0, {
      purpose: "delete",
      request: request({ ...POD, ...extra }),
    })
  expect(lines([remove()])).toEqual([
    "── Deleted Pod web-abc from this app at 05:03:12 UTC ──",
  ])
  for (const other of [
    remove({ name: "web-abcd" }),
    remove({ namespace: "stage" }),
    { ...remove(), connectionId: "c2" },
    operation(0, { request: request({ name: "web-2" }) }),
    // A kind named Pod in another group.
    remove({ group: "metrics.k8s.io" }),
  ])
    expect(lines([other])).toEqual([])
  expect(
    lines([operation(0, { status: null, answeredAt: null, error: "timeout" })]),
  ).toEqual([
    "── Saved Deployment web from this app at 05:03:12 UTC by this computer's clock, result unknown ──",
  ])
})

it("does not show changes outside the range of logs read", () => {
  const all = [operation(0), operation(10), operation(20)]
  expect(
    lines(all, {
      windowOf: () => ({
        from: "2026-12-23T05:03:20.000000000Z",
        to: "2026-12-23T05:03:25.000000000Z",
      }),
    }),
  ).toHaveLength(1)
  // Nothing has been read yet.
  expect(lines(all, { windowOf: () => null })).toEqual([])
  expect(lines(all, { sources: [] })).toEqual([])
})
