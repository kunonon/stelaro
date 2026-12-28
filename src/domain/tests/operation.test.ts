import { expect, it } from "vitest"
import {
  actionText,
  batchResult,
  batchState,
  changeUncertain,
  clustersOf,
  formatDuration,
  isChange,
  keptNotes,
  type LogRow,
  logRows,
  MAX_BATCHED,
  MAX_CHANGES,
  MAX_FAILED_READS,
  MAX_FORWARDED,
  MAX_MCP_READS,
  MAX_OPERATIONS,
  mergeOperations,
  type Operation,
  operationResult,
  operationState,
  operationsMarkdown,
  type RequestInfo,
  readableTarget,
  runningCount,
  shelfOf,
} from "@/domain/operation"

function operation(id: number, extra: Partial<Operation> = {}): Operation {
  return {
    id,
    kind: "api",
    context: "dev",
    action: "GET",
    target: `https://k3s:6443/api/v1/pods?limit=${id}`,
    startedAt: 0,
    durationMs: 10,
    status: 200,
    bytes: 100,
    error: null,
    cancelled: false,
    expected: null,
    warnings: [],
    stream: false,
    connectionId: "c1",
    purpose: null,
    request: null,
    batch: null,
    auditId: null,
    answeredAt: null,
    unsent: false,
    ...extra,
  }
}

it("decides the state from the failure reason, status code and whether it finished", () => {
  const running = { durationMs: null, status: null }
  expect(operationState(operation(1))).toBe("ok")
  expect(operationState(operation(1, running))).toBe("running")
  expect(operationState(operation(1, { status: 403 }))).toBe("failed")
  expect(operationState(operation(1, { error: "connection refused" }))).toBe(
    "failed",
  )
  expect(
    operationState(
      operation(1, { ...running, error: "cancelled", cancelled: true }),
    ),
  ).toBe("cancelled")
  // Rust records the time taken even for canceled requests.
  expect(
    operationState(
      operation(1, { status: null, error: "cancelled", cancelled: true }),
    ),
  ).toBe("cancelled")
  // Whether it was canceled is decided by the cancelled field, not by the error text.
  expect(
    operationState(operation(1, { status: null, error: "cancelled" })),
  ).toBe("failed")
  // A timeout is a failure, not a cancellation.
  expect(
    operationState(
      operation(1, {
        status: null,
        error: "no response from the cluster within 30 seconds",
      }),
    ),
  ).toBe("failed")
  // A request dropped by timeout while reading the body is a failure even with status 200, and the
  // result column shows the reason.
  const cut = operation(1, { error: "closed before the end of the response" })
  expect(operationState(cut)).toBe("failed")
  expect(operationResult(cut)).toBe("closed before the end of the response")
  // A request canceled while reading the body is a cancellation.
  const dropped = { ...cut, cancelled: true }
  expect(operationState(dropped)).toBe("cancelled")
  expect(operationResult(dropped)).toBe("closed before the end of the response")

  // A 404 the caller expected is not a failure, and the reason is added to the result column.
  const gone = operation(1, { status: 404, expected: "already gone" })
  expect(operationState(gone)).toBe("ok")
  expect(operationResult(gone)).toBe("404 already gone")
  expect(operationResult(operation(1, { status: 404 }))).toBe("404")

  expect(operationResult(operation(1))).toBe("200")
  // Warnings add a count and are not failures.
  const warned = operation(1, { warnings: ["a", "b"] })
  expect(operationState(warned)).toBe("ok")
  expect(operationResult(warned)).toBe("200, 2 warnings")
  // Check-only requests are made distinguishable from real saves.
  expect(
    operationResult(operation(1, { purpose: "dryRun", warnings: ["a"] })),
  ).toBe("200 dry run, 1 warning")
  const denied = operation(1, { purpose: "dryRun", status: 422 })
  expect(operationState(denied)).toBe("failed")
  expect(operationResult(denied)).toBe("422 dry run")
  expect(operationResult(operation(1, running))).toBe("running")
  expect(operationResult(operation(1, { durationMs: null }))).toBe(
    "200, receiving",
  )
  expect(
    operationResult(operation(1, { durationMs: null, stream: true })),
  ).toBe("200, streaming")
  expect(
    operationResult(operation(1, { kind: "file", status: null, bytes: null })),
  ).toBe("ok")
  expect(operationResult(operation(1, { status: null, bytes: null }))).toBe(
    "ok",
  )
})

it("arriving records replace those with the same ID and are kept oldest first up to the limit", () => {
  const first = mergeOperations([], [operation(2, { durationMs: null })])
  const merged = mergeOperations(first, [operation(1), operation(2)])
  expect(merged.map(({ id, durationMs }) => [id, durationMs])).toEqual([
    [1, 10],
    [2, 10],
  ])
  // Records not rewritten stay the same object. The UI uses this to avoid redrawing rows.
  const kept = operation(3)
  const next = mergeOperations([kept, operation(4)], [operation(4)])
  expect(next[0]).toBe(kept)

  const many = Array.from({ length: MAX_OPERATIONS + 5 }, (_, at) =>
    operation(at),
  )
  const capped = mergeOperations([], many)
  expect(capped).toHaveLength(MAX_OPERATIONS)
  expect(capped[0].id).toBe(5)
})

// Checked with the same input as the test in Rust's operations.rs
// (change_and_read_requests_have_separate_buckets_that_each_drop_the_oldest).
it("keeps change requests on a shelf separate from read requests, dropping the oldest from each", () => {
  let id = 0
  const next = (extra: Partial<Operation>) => operation(id++, extra)
  let merged = mergeOperations(
    [],
    [
      next({ action: "DELETE", target: "/first" }),
      next({ kind: "file", action: "write", target: "/file" }),
      next({ kind: "command", action: "run", target: "aws" }),
      ...Array.from({ length: MAX_OPERATIONS }, (_, at) =>
        next({ target: `/${at}` }),
      ),
    ],
  )
  // Even with more than 1000 read requests, change requests are not pushed out. Files and commands
  // are dropped from the read shelf.
  expect(merged).toHaveLength(MAX_OPERATIONS + 1)
  expect(merged[0].target).toBe("/first")
  expect(merged[1].target).toBe("/0")

  merged = mergeOperations(
    merged,
    Array.from({ length: MAX_CHANGES }, (_, at) =>
      next({
        action: at % 2 === 0 ? "PATCH" : "POST",
        target: `/change/${at}`,
      }),
    ),
  )
  // When change requests exceed 200, only the oldest change requests are dropped.
  expect(merged).toHaveLength(MAX_OPERATIONS + MAX_CHANGES)
  expect(merged[0].target).toBe("/0")
  expect(merged.filter((entry) => entry.action !== "GET")).toHaveLength(
    MAX_CHANGES,
  )
})

// Checked with the same table as the shelf test in Rust's operations.rs.
it("puts exec and attach requests on the same shelf as change requests even though they are GET", () => {
  const server = "https://k3s:6443/api/v1/namespaces/shop"
  const table: [string, boolean][] = [
    [`${server}/pods/web/exec?command=sh&stdin=true`, true],
    [`${server}/pods/web/attach?container=app&tty=true`, true],
    [`${server}/pods/web/exec`, true],
    [`${server}/pods/web/log?follow=true`, false],
    [`${server}/pods/web/portforward?ports=80`, false],
    [`${server}/pods/exec`, false],
    [`${server}/pods/web`, false],
    [`${server}/pods?labelSelector=exec`, false],
  ]
  for (const [target, change] of table) {
    expect(shelfOf(operation(1, { target })), target).toBe(
      change ? "change" : "other",
    )
    // Files and commands are not included even with the same path shape.
    expect(shelfOf(operation(1, { kind: "file", target })), target).toBe(
      "other",
    )
  }
})

it("puts folder listings on the read shelf even though they are exec, not counting them as changes", () => {
  const target =
    "https://k3s:6443/api/v1/namespaces/shop/pods/web/exec?command=ls"
  expect(shelfOf(operation(1, { target, purpose: "browse" }))).toBe("other")
  expect(shelfOf(operation(1, { target }))).toBe("change")
})

// Same rule as the test in Rust's operations.rs
// (sending_201_check_only_requests_through_a_buffered_client_keeps_change_records).
it("change records do not disappear however many checks that change nothing are sent", () => {
  const changes = Array.from({ length: MAX_CHANGES }, (_, at) =>
    operation(at, { action: "DELETE", purpose: "delete" }),
  )
  const checks = Array.from({ length: MAX_CHANGES + 1 }, (_, at) =>
    operation(MAX_CHANGES + at, {
      action: "POST",
      purpose: at % 2 === 0 ? "dryRun" : "review",
    }),
  )
  const merged = mergeOperations(changes, checks)
  expect(merged).toHaveLength(changes.length + checks.length)
  expect(merged[0]).toBe(changes[0])
})

// Same rule as the test in Rust's operations.rs
// (failed_reads_stay_in_their_own_bucket_however_many_reads_follow).
it("failed reads stay on a separate shelf and do not disappear however many reads follow", () => {
  let id = 0
  const failed = Array.from({ length: MAX_FAILED_READS + 1 }, () =>
    operation(id++, { status: 403 }),
  )
  // Expected failures do not go into the failed-read shelf.
  const expected = operation(id++, { status: 404, expected: "already gone" })
  const reads = Array.from({ length: MAX_OPERATIONS }, () => operation(id++))
  const merged = mergeOperations([], [...failed, expected, ...reads])
  expect(merged).toHaveLength(MAX_FAILED_READS + MAX_OPERATIONS)
  expect(merged[0]).toBe(failed[1])
  expect(merged).not.toContain(expected)
})

// Checked with the same input as the test in Rust's operations.rs
// (late_failure_of_an_old_read_is_dropped_as_the_oldest_when_the_bucket_is_full).
it("an old read that fails late is removed as the oldest when the shelf is full", () => {
  const slow = operation(0, { status: null, durationMs: null })
  const failed = Array.from({ length: MAX_FAILED_READS }, (_, at) =>
    operation(at + 1, { status: 500 }),
  )
  const before = mergeOperations([slow], failed)
  expect(before).toHaveLength(MAX_FAILED_READS + 1)
  const after = mergeOperations(before, [{ ...slow, status: 500 }])
  expect(after).toEqual(failed)
})

it("does not include in the running count requests that only end when stopped", () => {
  expect(
    runningCount([
      operation(1),
      operation(2, { durationMs: null }),
      operation(3, { durationMs: null, status: null }),
      operation(4, { durationMs: null, stream: true }),
    ]),
  ).toBe(2)
})

it("makes URLs and times readable", () => {
  expect(
    readableTarget("https://k3s:6443/api/v1/pods?labelSelector=app%3Dweb"),
  ).toBe("https://k3s:6443/api/v1/pods?labelSelector=app=web")
  // Broken notation is shown as is.
  expect(readableTarget("/api/v1/pods?x=%E0%A4%A")).toBe(
    "/api/v1/pods?x=%E0%A4%A",
  )
  expect(formatDuration(42)).toBe("42 ms")
  expect(formatDuration(1530)).toBe("1.5 s")
  expect(formatDuration(null)).toBe("")
})

const DELETE: Partial<Operation> = { action: "DELETE", purpose: "delete" }
const NO_ANSWER: Partial<Operation> = {
  status: null,
  error: "no response from the cluster within 60 seconds",
}

it("adds that it may have been done only to changes whose completion is unknown", () => {
  const uncertain = [
    { ...DELETE, ...NO_ANSWER },
    { ...DELETE, status: null, error: "cancelled", cancelled: true },
    { ...DELETE, status: 504 },
    { ...DELETE, status: 408 },
  ]
  for (const extra of uncertain) {
    expect(changeUncertain(operation(1, extra))).toBe(true)
    expect(operationResult(operation(1, extra))).toMatch(
      /^May have been applied: /,
    )
  }
  // If Rust's timeout sentence says the same thing, it is not repeated.
  const error =
    "no response; the change may have been applied anyway, so check the resource"
  expect(
    operationResult(operation(1, { ...DELETE, status: null, error })),
  ).toBe(error)
  for (const extra of [
    DELETE,
    { ...DELETE, status: 409 },
    // Failed before sending.
    { ...DELETE, ...NO_ANSWER, unsent: true },
    // Accepted, then cut off while reading the body.
    { ...DELETE, error: "closed before the end of the response" },
    NO_ANSWER,
    { action: "POST", purpose: "dryRun" as const, ...NO_ANSWER },
    { target: "https://k3s/api/v1/namespaces/a/pods/b/exec", ...NO_ANSWER },
  ])
    expect(changeUncertain(operation(1, extra))).toBe(false)
})

const idsOf = (rows: LogRow[]) =>
  rows.map((row) =>
    row.kind === "batch"
      ? row.batchId
      : `${row.inside ? ">" : ""}${row.operation.id}`,
  )
const ALL = { filter: "all", cluster: null, open: new Set<string>() } as const

it("filters by Changes, Failed and cluster, with Failed including failed reads, files and commands", () => {
  const operations = [
    operation(1),
    operation(2, { status: 403 }),
    operation(3, DELETE),
    operation(4, { ...DELETE, status: 409 }),
    operation(5, {
      kind: "file",
      connectionId: null,
      context: null,
      error: "x",
    }),
    // Commands run before connecting have no connection ID.
    operation(6, { kind: "command", connectionId: null, status: null }),
    operation(7, { connectionId: "c2" }),
    operation(8, {
      purpose: "shell",
      target: "https://k3s/api/v1/namespaces/a/pods/b/exec",
    }),
    operation(9, { action: "POST", purpose: "review" }),
    operation(10, { connectionId: null, context: "broken", error: "refused" }),
  ]
  expect(idsOf(logRows(operations, ALL))).toHaveLength(10)
  expect(idsOf(logRows(operations, { ...ALL, filter: "changes" }))).toEqual([
    "8",
    "4",
    "3",
  ])
  expect(idsOf(logRows(operations, { ...ALL, filter: "failed" }))).toEqual([
    "10",
    "5",
    "4",
    "2",
  ])
  // Separated even when two connections have the same context.
  expect(clustersOf(operations)).toEqual([
    { connectionId: "c1", context: "dev" },
    { connectionId: "c2", context: "dev" },
    { connectionId: null, context: "broken" },
  ])
  const cluster = { connectionId: "c2", context: "dev" }
  expect(idsOf(logRows(operations, { ...ALL, cluster }))).toEqual(["7", "6"])
})

const inBatch = (id: number, index: number, extra: Partial<Operation> = {}) =>
  operation(id, {
    ...DELETE,
    batch: { id: "b1", label: "Delete pods", index },
    ...extra,
  })

it("puts bulk requests on one row, lists the inner requests when expanded, and keeps only matching contents when filtering", () => {
  const operations = [
    operation(1),
    inBatch(2, 1),
    inBatch(3, 2, { status: 409 }),
    operation(4),
    inBatch(5, 3, { status: null, durationMs: null }),
  ]
  const closed = logRows(operations, ALL)
  expect(idsOf(closed)).toEqual(["b1", "4", "1"])
  const [batch] = closed
  if (batch.kind !== "batch") throw new Error("the group comes first")
  expect(batchState(batch)).toBe("failed")
  expect(batchResult(batch)).toBe("3 requests, 1 failed, 1 running")

  const open = new Set(["b1"])
  expect(idsOf(logRows(operations, { ...ALL, open }))).toEqual([
    "b1",
    ">5",
    ">3",
    ">2",
    "4",
    "1",
  ])
  const failed = logRows(operations, { ...ALL, open, filter: "failed" })
  expect(idsOf(failed)).toEqual(["b1", ">3"])
  // The number is of the whole, with the number shown written separately.
  expect(failed[0].kind === "batch" && batchResult(failed[0])).toBe(
    "3 requests, 1 failed, 1 running, 1 shown",
  )
  // If nothing matches, the heading is not shown either.
  expect(logRows([inBatch(1, 1)], { ...ALL, open, filter: "failed" })).toEqual(
    [],
  )
})

// Checked with the same input as the test in Rust's operations.rs
// (bulk_requests_are_numbered_kept_in_their_own_bucket_and_do_not_drop_failures_first).
it("the batch shelf does not push out the change shelf, and drops old successful ones before failed ones", () => {
  let merged = mergeOperations([], [operation(0, DELETE)])
  for (let at = 0; at <= MAX_BATCHED; at++)
    merged = mergeOperations(merged, [
      inBatch(at + 1, at + 1, at === 0 ? { status: 403 } : {}),
    ])
  expect(merged).toHaveLength(MAX_BATCHED + 1)
  expect(merged.slice(0, 3).map(({ id }) => id)).toEqual([0, 1, 3])
  const [row] = logRows(merged, ALL)
  expect(row.kind === "batch" && batchResult(row)).toBe(
    "500 of 501 requests kept, 1 failed",
  )
  expect(keptNotes(merged, "changes")).toEqual([
    "Only the latest 500 grouped requests are kept. Older ones may be missing.",
  ])
})

// Checks the same rule as the test in Rust's operations.rs
// (mcp_reads_do_not_reduce_change_records_or_failed_read_records).
it("MCP reads go on a separate shelf and push out neither changes nor failed reads", () => {
  const failed = operation(1, { status: 403 })
  let merged = mergeOperations([], [operation(0, DELETE), failed])
  for (let at = 2; at <= MAX_MCP_READS + 2; at++)
    merged = mergeOperations(merged, [
      operation(at, { purpose: "mcp", status: 403 }),
    ])
  expect(merged).toHaveLength(MAX_MCP_READS + 2)
  expect(merged.slice(0, 3).map(({ id }) => id)).toEqual([0, 1, 3])
  expect(actionText(merged[2])).toBe("MCP read")
  expect(isChange(merged[2])).toBe(false)
})

// Checks the same rule as the test in Rust's operations.rs
// (forward_requests_do_not_reduce_other_buckets_and_numbering_does_not_restart_at_1).
it("forward requests go on a separate shelf and push out neither changes nor batched changes, dropping the oldest even if failed", () => {
  const forwarded = (id: number, index: number, status = 101) =>
    operation(id, {
      purpose: "portForward",
      batch: { id: "forward-3", label: "Port forward 127.0.0.1:8080", index },
      status,
    })
  let merged = mergeOperations(
    [],
    [operation(0, DELETE), inBatch(1, 1), operation(2)],
  )
  for (let at = 1; at <= MAX_FORWARDED + 1; at++)
    merged = mergeOperations(merged, [
      forwarded(at + 2, at, at < 4 ? 403 : 101),
    ])
  expect(merged).toHaveLength(MAX_FORWARDED + 3)
  expect(merged.slice(0, 4).map(({ id }) => id)).toEqual([0, 1, 2, 4])
  const [row] = logRows(merged, ALL)
  // Written so that it is clear this is the number of API requests, not HTTP requests.
  expect(row.kind === "batch" && [row.label, batchResult(row)]).toEqual([
    "Port forward 127.0.0.1:8080",
    "500 of 501 API requests kept, 2 failed",
  ])
  // Not a change.
  expect(idsOf(logRows(merged, { ...ALL, filter: "changes" }))).toEqual([
    "b1",
    "0",
  ])
  // In the expanded rows, portforward and Pod reads are told apart by method and target.
  expect(actionText(forwarded(9, 1))).toBe("GET")
  expect(keptNotes(merged, "all")).toEqual([
    "Only the latest 500 port forward requests are kept. Older ones may be missing.",
  ])
})

it("copies the visible rows as an oldest-first table, naming targets, masking secrets and prefixing a note when at the limit", () => {
  const request: RequestInfo = {
    verb: "delete",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "shop",
    name: "web-0",
    subresource: null,
  }
  const operations = [
    operation(1, { ...DELETE, purpose: "kill", request }),
    operation(2, {
      kind: "command",
      action: "run",
      target: "login --token abc",
      status: null,
      error: "a|b",
    }),
    inBatch(3, 1, { request }),
    inBatch(4, 2, { request: { ...request, name: "web-1" } }),
  ]
  const text = operationsMarkdown(
    logRows(operations, { ...ALL, open: new Set(["b1"]) }),
    {
      notes: keptNotes(
        Array.from({ length: MAX_CHANGES }, (_, at) => operation(at, DELETE)),
        "all",
      ),
      time: (at) => `t${at}`,
      clusterOf: ({ context }) => context ?? "",
    },
  )
  expect(text.split("\n")).toEqual([
    "- Only the latest 200 changes are kept. Older ones may be missing.",
    "",
    "| Time | Cluster | Action | Target | Result |",
    "| --- | --- | --- | --- | --- |",
    "| t0 | dev | Kill | pods shop/web-0 | 200 |",
    "| t0 | dev | run | login --token \\<hidden> | a\\|b |",
    "| t0 | dev | Delete pods |  | 2 requests |",
    "| t0 | dev | Delete | pods shop/web-0 | 200 |",
    "| t0 | dev | Delete | pods shop/web-1 | 200 |",
  ])
  expect(actionText(operation(1))).toBe("GET")
})
