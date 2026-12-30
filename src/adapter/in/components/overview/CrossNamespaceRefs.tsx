import { Fragment } from "react"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { GatewayRef } from "@/domain/gateway-api"

// When a reference is not permitted, lists the targets in other namespaces that spec points to
export function CrossNamespaceRefs({
  refs,
  openRelated,
}: {
  refs: readonly GatewayRef[]
  openRelated: OpenRelated
}) {
  if (refs.length === 0) return null
  return (
    <p className="mt-1.5 wrap-anywhere text-muted-foreground">
      References to other namespaces (each needs a ReferenceGrant there):{" "}
      {refs.map((ref, at) => (
        <Fragment key={`${ref.group}/${ref.kind}/${ref.namespace}/${ref.name}`}>
          {at > 0 && ", "}
          {ref.kind}{" "}
          <RelatedLink target={ref} openRelated={openRelated}>
            {`${ref.namespace}/${ref.name}`}
          </RelatedLink>
        </Fragment>
      ))}
    </p>
  )
}
