import type { ReactNode } from "react"
import { OpenLink } from "@/adapter/in/components/OpenLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { RelatedRef } from "@/domain/resource"

// A value that points to another resource. Made a link that replaces the view with its details when
// pressed; targets that cannot be opened remain plain text.
export function RelatedLink({
  target,
  openRelated,
  label = `Open ${target.kind}/${target.name}`,
  children,
}: {
  target: RelatedRef
  openRelated?: OpenRelated
  // Accessible name. When the value also shows the namespace, pass it so that targets with the same
  // name can be told apart.
  label?: string
  children: ReactNode
}) {
  const open = openRelated?.(target)
  if (!open) return children
  return (
    // The value may be only a name (Node and so on), so write what pressing opens in the accessible
    // name.
    <OpenLink label={label} open={open}>
      {children}
    </OpenLink>
  )
}
