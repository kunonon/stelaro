import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import {
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import { rowStatus, rowTone } from "@/domain/row-tone"

afterEach(cleanup)

const COLUMNS = ["Name", "Ready", "Status"]

// Pod list. statuses is [Ready, Status] per name.
const tableOf = (
  statuses: Record<string, [string, string]>,
): ResourceTable => ({
  columns: COLUMNS,
  rows: Object.entries(statuses).map(([name, [ready, status]]) => ({
    key: `uid-${name}`,
    name,
    namespace: "default",
    cells: [name, ready, status],
  })),
  truncated: false,
})

function list(table: ResourceTable) {
  return (
    <ResourceList
      title="Pods"
      table={table}
      totalCount={null}
      loading={false}
      error=""
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      sort={null}
      onSortChange={() => {}}
      onRefresh={() => {}}
      onSelect={() => {}}
      namespaceOf={() => null}
      toneOf={(row) => rowTone(POD_KIND, table.columns, row)}
      statusOf={(row) => rowStatus(POD_KIND, table.columns, row)}
      onShowNamespace={() => {}}
      onSearchAll={() => {}}
      onClearSearch={() => {}}
      readOnly={false}
    />
  )
}

const rowOf = (name: string) => {
  const found = screen.getByText(name).closest("tr")
  if (!found) throw new Error(`${name} row is missing`)
  return found
}

it("color-codes Pod rows by Status severity, and flashes only rows whose Status changed on re-read, in the new color", () => {
  const view = render(
    list(
      tableOf({
        web: ["0/1", "ContainerCreating"],
        api: ["0/2", "Init:1/2"],
        old: ["1/1", "Terminating"],
        db: ["1/1", "Running"],
      }),
    ),
  )
  expect(rowOf("web").getAttribute("data-tone")).toBe("pending")
  expect(rowOf("api").getAttribute("data-tone")).toBe("starting")
  expect(rowOf("old").getAttribute("data-tone")).toBe("terminating")
  expect(rowOf("db").hasAttribute("data-tone")).toBe(false)
  // On first render, no row flashes.
  expect(document.querySelectorAll("tr[data-flash]")).toHaveLength(0)

  view.rerender(
    list(
      tableOf({
        web: ["1/1", "Running"],
        api: ["0/2", "Init:1/2"],
        old: ["1/1", "Terminating"],
        db: ["1/1", "Running"],
        // Newly appeared rows do not flash.
        cache: ["0/1", "Pending"],
      }),
    ),
  )
  // web became Running and lost its color (flashes green).
  expect(rowOf("web").hasAttribute("data-tone")).toBe(false)
  expect(rowOf("web").getAttribute("data-flash")).toBe("odd")
  for (const name of ["api", "old", "db", "cache"]) {
    expect(rowOf(name).hasAttribute("data-flash"), name).toBe(false)
  }
})

it("flashes a row whose color changed because Ready became complete, even with the same Status", () => {
  const view = render(list(tableOf({ web: ["0/1", "Running"] })))
  expect(rowOf("web").getAttribute("data-tone")).toBe("starting")
  view.rerender(list(tableOf({ web: ["1/1", "Running"] })))
  expect(rowOf("web").getAttribute("data-flash")).toBe("odd")
})

// List of a kind other than Pod. rows is the value of the column to the right of Name, per name.
function other(
  kind: ResourceKind,
  columns: string[],
  rows: Record<string, string[]>,
) {
  const table: ResourceTable = {
    columns: ["Name", ...columns],
    rows: Object.entries(rows).map(([name, cells]) => ({
      key: `uid-${name}`,
      name,
      namespace: "default",
      cells: [name, ...cells],
    })),
    truncated: false,
  }
  return (
    <ResourceList
      {...list(table).props}
      title={kind.label}
      toneOf={(row) => rowTone(kind, table.columns, row)}
      statusOf={(row) => rowStatus(kind, table.columns, row)}
    />
  )
}

const flashed = (name: string) => rowOf(name).hasAttribute("data-flash")

it("flashes a Deployment judged by numbers only when the color changes, and Ready-column kinds when the value changes", () => {
  const deployment = {
    ...POD_KIND,
    group: "apps",
    kind: "Deployment",
    plural: "deployments",
  }
  const columns = ["Ready", "Up-to-date"]
  const view = render(
    other(deployment, columns, { up: ["2/3", "3"], grown: ["3/3", "3"] }),
  )
  view.rerender(
    other(deployment, columns, { up: ["3/3", "3"], grown: ["4/4", "4"] }),
  )
  expect(flashed("up")).toBe(true)
  expect(flashed("grown")).toBe(false)
  view.unmount()

  const certificate = {
    ...POD_KIND,
    group: "cert-manager.io",
    kind: "Certificate",
    plural: "certificates",
  }
  const next = render(
    other(certificate, ["Ready"], { a: ["Unknown"], b: ["Unknown"] }),
  )
  next.rerender(other(certificate, ["Ready"], { a: ["False"], b: ["True"] }))
  expect(flashed("a")).toBe(true)
  expect(flashed("b")).toBe(true)
})
