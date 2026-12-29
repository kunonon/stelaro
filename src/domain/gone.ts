import { cellText } from "@/domain/columns"
import type { GoneRow } from "@/domain/list-diff"
import type { OverviewField } from "@/domain/overview"
import type { ResourceTable } from "@/domain/resource"

interface Ended {
  exitCode?: number
  reason?: string
}

// The reason a container finished. Read from the fields put on list rows (POD_LIST_FIELDS).
function exitFields(object: unknown): OverviewField[] {
  const { status } = (object ?? {}) as {
    status?: {
      containerStatuses?: {
        name?: string
        state?: { terminated?: Ended }
        lastState?: { terminated?: Ended }
      }[]
    }
  }
  return (status?.containerStatuses ?? []).flatMap(
    ({ name, state, lastState }) =>
      [
        { ended: state?.terminated, label: "Exit code" },
        {
          ended: lastState?.terminated,
          label: "Exit code of the previous run",
        },
      ].flatMap(({ ended, label }) =>
        ended?.exitCode === undefined
          ? []
          : [
              {
                label: `${label} (${name ?? "container"})`,
                value: ended.reason
                  ? `${ended.exitCode} (${ended.reason})`
                  : String(ended.exitCode),
              },
            ],
      ),
  )
}

// What is known about a resource that is gone. clock is the time display. The exit code is shown
// only when it was read (a Pod deleted normally often disappears with the contents from while it
// was running).
export function goneFields(
  { row, after, by }: GoneRow,
  table: Pick<ResourceTable, "columns" | "wideColumns">,
  clock: (at: number) => string,
): OverviewField[] {
  const names = [...table.columns, ...(table.wideColumns ?? [])]
  return [
    { label: "Gone", value: `between ${clock(after)} and ${clock(by)}` },
    ...names
      .filter((name) => name !== "Name" && name !== "Namespace")
      .map((name) => ({
        label: name,
        value: cellText({ ...table, rows: [], truncated: false }, row, name),
      }))
      .filter(({ value }) => value !== "" && value !== "<none>"),
    ...exitFields(row.object),
  ]
}
