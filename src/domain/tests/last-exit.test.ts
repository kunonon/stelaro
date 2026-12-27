import { expect, it } from "vitest"
import { derivedColumns, lastExitOf } from "@/domain/last-exit"
import { POD_KIND } from "@/domain/resource"
import { filterTable, parseQuery } from "@/domain/search-query"

const ended = (name: string, terminated: unknown) => ({
  name,
  lastState: { terminated },
})

it("returns the one that ended most recently, including init containers", () => {
  const old = { reason: "Error", finishedAt: "2026-01-01T00:00:00Z" }
  const recent = { reason: "OOMKilled", finishedAt: "2026-01-02T00:00:00Z" }
  const found = (init: unknown, main: unknown) =>
    lastExitOf({
      status: {
        initContainerStatuses: [ended("init", init)],
        containerStatuses: [ended("app", main), { name: "idle" }],
      },
    })
  expect(found(old, recent)).toMatchObject({
    container: "app",
    reason: "OOMKilled",
  })
  expect(found(recent, old)).toMatchObject({
    container: "init",
    reason: "OOMKilled",
  })
  // One with a time is chosen over one without.
  expect(found({ reason: "Error" }, old)?.container).toBe("app")
  expect(found(old, { reason: "Error" })?.container).toBe("init")
})

it("writes the exit code without a reason, is empty without a time, and is null without a previous run", () => {
  expect(
    lastExitOf({
      status: { containerStatuses: [ended("app", { exitCode: 137 })] },
    }),
  ).toEqual({
    container: "app",
    reason: "Exit code 137",
    exitCode: 137,
    finishedAt: "",
  })
  expect(
    lastExitOf({ status: { containerStatuses: [{ name: "app" }] } }),
  ).toBeNull()
  expect(lastExitOf(undefined)).toBeNull()
})

it("lastexit: matches by reason alone or by the column sentence, and text without a field does not match", () => {
  const table = {
    columns: ["Name"],
    rows: [
      {
        key: "uid-web",
        name: "web",
        namespace: "shop",
        cells: ["web"],
        object: {
          status: {
            containerStatuses: [ended("sidecar", { reason: "OOMKilled" })],
          },
        },
      },
    ],
    truncated: false,
  }
  const columns = [
    ...table.columns,
    ...derivedColumns(POD_KIND).map(({ name }) => name),
  ]
  const hits = (text: string) =>
    filterTable(table, POD_KIND, parseQuery(text, columns)).rows.length
  expect(hits("lastexit:oomkilled")).toBe(1)
  expect(hits('lastexit:"OOMKilled (sidecar)"')).toBe(1)
  expect(hits("lastexit:Error")).toBe(0)
  expect(hits("oomkilled")).toBe(0)
  expect(hits("sidecar")).toBe(0)
})

it("with current, reads how the current run ended for containers that stay ended, and not for successful init containers", () => {
  const before = {
    reason: "Error",
    exitCode: 1,
    finishedAt: "2026-01-01T00:00:00Z",
  }
  const now = {
    reason: "Error",
    exitCode: 7,
    finishedAt: "2026-01-02T00:00:00Z",
  }
  const pod = {
    status: {
      initContainerStatuses: [
        {
          name: "init",
          state: {
            terminated: {
              reason: "Completed",
              exitCode: 0,
              finishedAt: "2026-01-03T00:00:00Z",
            },
          },
        },
      ],
      containerStatuses: [
        { ...ended("app", before), state: { terminated: now } },
      ],
    },
  }
  expect(lastExitOf(pod, { current: true })).toMatchObject({
    container: "app",
    exitCode: 7,
  })
  // The Last exit column and search read only the previous run.
  expect(lastExitOf(pod)).toMatchObject({ container: "app", exitCode: 1 })
})
