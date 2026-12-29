import { expect, it } from "vitest"
import {
  DEBUG_CONTAINERS_COLUMN,
  debugContainersOf,
  debugContainersText,
} from "@/domain/debug-containers"
import { DERIVED_COLUMNS, derivedColumns } from "@/domain/last-exit"
import { overviewOf } from "@/domain/overview"
import { POD_KIND } from "@/domain/resource"
import { filterTable, parseQuery } from "@/domain/search-query"

const pod = (...states: (object | null)[]) => ({
  spec: {
    ephemeralContainers: states.map((_, at) => ({ name: `debugger-${at}` })),
  },
  status: {
    ephemeralContainerStatuses: states.flatMap((state, at) =>
      state ? [{ name: `debugger-${at}`, state }] : [],
    ),
  },
})
const running = { running: { startedAt: "2026-12-23T00:00:00Z" } }
const ended = { terminated: { exitCode: 0 } }

it("states the remaining count and whether any are running. Without status, does not decide", () => {
  const written = (...states: (object | null)[]) =>
    debugContainersText(debugContainersOf(pod(...states)))
  expect(written()).toBe("")
  expect(written(running, ended)).toBe("2 (1 running)")
  expect(written(ended)).toBe("1 (none running)")
  expect(written(null)).toBe("1 (state unknown)")
  expect(written(running, null, ended)).toBe("3 (1 running, 1 unknown)")
  expect(debugContainersText(debugContainersOf({}))).toBe("")
})

it("becomes a search field, and running matches only Pods with running ones", () => {
  expect(DERIVED_COLUMNS).toContain(DEBUG_CONTAINERS_COLUMN)
  const rows = [pod(running, ended), pod(ended), pod()].map((object, at) => ({
    key: `u${at}`,
    name: `pod-${at}`,
    namespace: "shop",
    cells: [`pod-${at}`],
    object,
  }))
  const table = { columns: ["Name"], rows, truncated: false }
  const columns = ["Name", ...derivedColumns(POD_KIND).map(({ name }) => name)]
  const hits = (text: string) =>
    filterTable(table, POD_KIND, parseQuery(text, columns)).rows.map(
      ({ name }) => name,
    )
  expect(hits("debugcontainers:running")).toEqual(["pod-0"])
  expect(hits("debugcontainers:ended")).toEqual(["pod-0", "pod-1"])
})

it("the containers in detail have the target container name", () => {
  const { containers } = overviewOf(
    {
      apiVersion: "v1",
      kind: "Pod",
      spec: {
        containers: [{ name: "app" }],
        ephemeralContainers: [
          { name: "debugger-0", targetContainerName: "app" },
        ],
      },
    },
    String,
  )
  expect(containers.map(({ target }) => target)).toEqual([undefined, "app"])
})
