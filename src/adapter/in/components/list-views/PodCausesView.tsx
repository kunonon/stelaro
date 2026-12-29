import { useId, useState } from "react"
import { Button } from "@/adapter/in/ui/button"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import type { PodCauseGroup } from "@/domain/pod-cause"
import type { ResourceRow } from "@/domain/resource"

// Maximum number of Pods listed under one cause. To see all of them, use the list table.
const SHOWN_PODS = 100

const counted = (count: number, one: string) =>
  `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`

// A view that groups Pods that have not started by cause. Causes are listed collapsed so that they
// can be compared by count alone.
export function PodCausesView({
  groups,
  onOpen,
}: {
  groups: readonly PodCauseGroup[]
  onOpen: (row: ResourceRow) => void
}) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const id = useId()
  const stuck = groups.reduce((total, { rows }) => total + rows.length, 0)

  if (stuck === 0)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        No Pod is waiting to start
      </p>
    )
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4 text-sm">
      <p className="mb-2 text-muted-foreground">
        {counted(stuck, "stuck Pod")}, {counted(groups.length, "cause")}
      </p>
      <ul aria-label="Causes" className="space-y-2">
        {groups.map(({ cause, rows }, at) => {
          const open = opened.has(cause)
          return (
            <li key={cause}>
              <div className="flex items-start gap-3">
                <span
                  id={`${id}-${at}`}
                  className="w-10 shrink-0 text-right font-medium tabular-nums"
                >
                  {rows.length.toLocaleString("en-US")}{" "}
                  <span className="sr-only">
                    {rows.length === 1 ? "Pod" : "Pods"}
                  </span>
                </span>
                <Disclosure
                  aria-describedby={`${id}-${at}`}
                  open={open}
                  onOpenChange={(next) => {
                    const changed = new Set(opened)
                    if (next) changed.add(cause)
                    else changed.delete(cause)
                    setOpened(changed)
                  }}
                  className="wrap-anywhere"
                >
                  {cause}
                </Disclosure>
              </div>
              {open && (
                <ul className="ml-13 mt-1">
                  {rows.slice(0, SHOWN_PODS).map((row) => (
                    <li key={row.key}>
                      <Button
                        variant="link"
                        size="xs"
                        className="h-auto whitespace-normal text-left wrap-anywhere"
                        onClick={() => onOpen(row)}
                      >
                        {row.namespace
                          ? `${row.namespace}/${row.name}`
                          : row.name}
                      </Button>
                    </li>
                  ))}
                  {rows.length > SHOWN_PODS && (
                    <li className="px-2 text-muted-foreground">
                      {counted(rows.length - SHOWN_PODS, "more Pod")} not listed
                    </li>
                  )}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
