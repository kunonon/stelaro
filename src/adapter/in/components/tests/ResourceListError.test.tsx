import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ResourceList } from "@/adapter/in/components/ResourceList"
import type { ResourceTable } from "@/domain/resource"

afterEach(cleanup)

const TABLE: ResourceTable = {
  columns: ["Name", "Status"],
  rows: [],
  truncated: false,
}

function renderList(
  table: ResourceTable | null,
  error: string,
  more: Partial<Parameters<typeof ResourceList>[0]> = {},
) {
  render(
    <ResourceList
      title="Jobs"
      table={table}
      totalCount={null}
      loading={false}
      error={error}
      rowDensity="standard"
      onRowDensityChange={() => {}}
      savedColumns={undefined}
      onColumnsChange={() => {}}
      sort={null}
      onSortChange={() => {}}
      onRefresh={() => {}}
      onSelect={() => {}}
      namespaceOf={() => null}
      toneOf={() => null}
      statusOf={() => null}
      onShowNamespace={() => {}}
      onSearchAll={() => {}}
      onClearSearch={() => {}}
      readOnly={false}
      {...more}
    />,
  )
}

it("shows a failure while the table is displayed with a prefix that makes clear the table is old", () => {
  renderList(TABLE, "connection refused")

  expect(screen.getByRole("alert").textContent).toBe(
    "Could not refresh Jobs: connection refused",
  )
})

it("shows only the reason for a failure when there is no table", () => {
  renderList(null, "jobs is forbidden")

  expect(screen.getByRole("alert").textContent).toBe("Jobs is forbidden")
})

it("shows a notice about an added column only while that column is selected", () => {
  const more = {
    extraColumns: [
      {
        name: "CPU",
        cell: () => null,
        text: () => "",
        sortValue: () => null,
        unavailable: true,
      },
    ],
    notes: [
      {
        id: "usage",
        tone: "muted" as const,
        text: "Usage is unavailable",
        columns: ["CPU"],
      },
    ],
  }
  const note = () => screen.queryByText("Usage is unavailable")
  renderList(TABLE, "", more)
  expect(note()).toBeTruthy()
  cleanup()
  renderList(TABLE, "", { ...more, savedColumns: ["Name"] })
  expect(note()).toBeNull()
})
