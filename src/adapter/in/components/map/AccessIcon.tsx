import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BanIcon,
  HelpIcon,
  WarningIcon,
} from "@/adapter/in/ui/icons"
import type { EdgeDirection } from "@/domain/cluster-map"
import type { Access } from "@/domain/network-policy"

// The reachability mark. The same shape and color on map rows and in the right panel: a direction
// arrow if reachable (color is direction), a warning if only some Pods get through, a question mark
// if undeterminable, a prohibition sign if blocked.
export function AccessIcon({
  direction,
  access,
}: {
  direction: EdgeDirection
  access: Pick<Access, "state">
}) {
  const Icon =
    access.state === "blocked"
      ? BanIcon
      : access.state === "unknown"
        ? HelpIcon
        : access.state === "partial"
          ? WarningIcon
          : direction === "out"
            ? ArrowRightIcon
            : ArrowLeftIcon
  return (
    // The dimmed open arrow does not reach 3:1 on the background of a hovered button, so it is not
    // dimmed while hovered
    <Icon
      aria-hidden="true"
      data-state={access.state}
      data-direction={direction}
      className="size-3 shrink-0 data-[state=allowed]:data-[direction=in]:text-flow-in data-[state=allowed]:data-[direction=out]:text-flow-out data-[state=blocked]:text-destructive/80 data-[state=open]:text-muted-foreground/60 group-hover/button:data-[state=open]:text-muted-foreground data-[state=partial]:text-warning data-[state=unknown]:text-warning"
    />
  )
}
