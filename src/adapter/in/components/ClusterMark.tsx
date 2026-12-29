import { useContext } from "react"
import {
  ClusterMarkContext,
  MARK_FILLS,
  type Mark,
} from "@/adapter/in/components/cluster-mark"

// Tag of the connection mark. Always shows the name, without relying on color alone.
export function ClusterMark({
  mark: { name, color },
  writable = false,
  className = "",
}: {
  mark: Mark
  // The writable state is also shown as text inside the same tag.
  writable?: boolean
  className?: string
}) {
  const text = writable ? `${name}, writable` : name
  return (
    <span
      // It is truncated in narrow places, so make the full text readable on hover.
      title={text}
      className={`truncate rounded-sm px-1.5 text-xs leading-5 font-medium text-mark-foreground ${MARK_FILLS[color]} ${className}`}
    >
      {text}
    </span>
  )
}

// Mark of this tab's connection. Placed next to save and create buttons. Shows nothing if there is
// no mark.
export function TabClusterMark() {
  const mark = useContext(ClusterMarkContext)
  return mark && <ClusterMark mark={mark} className="max-w-32" />
}
