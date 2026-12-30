import type { ReactNode } from "react"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"

// One row of a result in the right panel. Pressing it shows its target on the map. Something that
// no longer exists (no onShow) is non-pressable text.
export function ResultRow({
  kind,
  namespace,
  name,
  onShow,
  children,
}: {
  kind: string
  namespace: string
  name: string
  onShow?: () => void
  children?: ReactNode
}) {
  const label = (
    <span className="min-w-0 text-left wrap-anywhere">
      {kind} {name}{" "}
      <span className="text-muted-foreground group-hover/button:text-foreground">
        in {namespace}
      </span>
    </span>
  )
  return (
    <li className="flex flex-col gap-0.5 text-xs">
      {onShow ? (
        <PanelButton
          variant="ghost"
          size="xs"
          className="h-auto min-h-6 w-full justify-start px-1 py-0.5 font-normal whitespace-normal"
          title={`Show ${kind} ${name} on the map`}
          onClick={onShow}
        >
          {label}
        </PanelButton>
      ) : (
        <p className="flex min-h-6 items-center px-1 py-0.5">{label}</p>
      )}
      <div className="flex flex-col gap-0.5 pl-1 wrap-anywhere">{children}</div>
    </li>
  )
}
