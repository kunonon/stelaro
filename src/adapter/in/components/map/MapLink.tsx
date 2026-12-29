import type { ReactNode } from "react"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"
import { refOf } from "@/domain/cluster-map"
import type { ResourceRef } from "@/domain/resource"

export type OpenResource = (target: ResourceRef) => void

// A name in the text of the map's right panel that points to another resource. Press to open its
// details.
export function MapLink({
  kind,
  namespace,
  name,
  onOpen,
  children = name,
}: {
  kind:
    | "NetworkPolicy"
    | "Namespace"
    | "HTTPRoute"
    | "GRPCRoute"
    | "HorizontalPodAutoscaler"
  namespace: string
  name: string
  onOpen: OpenResource
  children?: ReactNode
}) {
  const target = refOf(kind, namespace, name)
  if (!target) return children
  return (
    <PanelButton
      variant="link"
      size="text"
      className="inline text-xs"
      aria-label={`Open ${kind} ${namespace && `${namespace}/`}${name}`}
      onClick={() => onOpen(target)}
    >
      {children}
    </PanelButton>
  )
}

// The policy name returned by the evaluation (namespace/name)
export function PolicyLink({
  policy,
  onOpen,
}: {
  policy: string
  onOpen: OpenResource
}) {
  const at = policy.indexOf("/")
  return (
    <MapLink
      kind="NetworkPolicy"
      namespace={policy.slice(0, at)}
      name={policy.slice(at + 1)}
      onOpen={onOpen}
    >
      {policy}
    </MapLink>
  )
}
