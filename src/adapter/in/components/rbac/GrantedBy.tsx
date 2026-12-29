import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import {
  bindingLabel,
  bindingTarget,
  type RbacBinding,
  roleTarget,
} from "@/domain/rbac"

// The Binding and Role that grant the permission
export function GrantedBy({
  binding,
  via,
  openRelated,
}: {
  binding: RbacBinding
  // The group name, when received as a group rather than by name
  via?: string
  openRelated: OpenRelated
}) {
  return (
    <div className="min-w-64">
      <RelatedLink target={bindingTarget(binding)} openRelated={openRelated}>
        {bindingLabel(binding)}
      </RelatedLink>
      <div>
        <RelatedLink target={roleTarget(binding)} openRelated={openRelated}>
          {bindingLabel(binding.role)}
        </RelatedLink>
      </div>
      {via && <div className="text-muted-foreground">via {via}</div>}
    </div>
  )
}
