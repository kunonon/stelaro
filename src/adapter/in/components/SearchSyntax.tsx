import { Fragment } from "react"
import { Button } from "@/adapter/in/ui/button"
import { HelpIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// The ? button that opens the search syntax cheat sheet. In rows, left is the notation (any of them
// if several) and right is the meaning. children is a note below the table.
export function SearchSyntax({
  rows,
  children,
}: {
  rows: readonly (readonly [writes: readonly string[], means: string])[]
  children?: React.ReactNode
}) {
  return (
    <Popover
      label="Search syntax"
      align="end"
      className="w-80"
      trigger={
        <Tooltip content="Search syntax">
          <Button variant="ghost" size="icon-sm" aria-label="Search syntax">
            <HelpIcon />
          </Button>
        </Tooltip>
      }
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {rows.map(([writes, means]) => (
          <Fragment key={means}>
            <dt>
              {writes.map((write, at) => (
                <Fragment key={write}>
                  {at > 0 && ", "}
                  <code className="font-mono">{write}</code>
                </Fragment>
              ))}
            </dt>
            <dd className="text-muted-foreground">{means}</dd>
          </Fragment>
        ))}
      </dl>
      {children}
      <p className="text-xs text-muted-foreground">
        AND, OR and NOT must be uppercase.
      </p>
    </Popover>
  )
}
