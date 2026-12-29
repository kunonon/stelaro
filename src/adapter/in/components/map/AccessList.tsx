import { useRef, useState } from "react"
import { AccessIcon } from "@/adapter/in/components/map/AccessIcon"
import { BlockedReason } from "@/adapter/in/components/map/BlockedReason"
import { DraftPolicy } from "@/adapter/in/components/map/DraftPolicy"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import type { OpenResource } from "@/adapter/in/components/map/MapLink"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"
import type { MapTrace } from "@/adapter/in/components/map-trace"
import {
  mapPanelHeading,
  useFocusPanelOnRemoval,
} from "@/adapter/in/components/overview/focus-panel"
import { Button } from "@/adapter/in/ui/button"
import { WarningIcon } from "@/adapter/in/ui/icons"
import type {
  ClusterMapModel,
  EdgeDirection,
  MapSelection,
  PodNode,
  WorkloadNode,
} from "@/domain/cluster-map"
import type { CreateStart } from "@/domain/create-start"
import {
  type Access,
  accessLabel,
  maybeLabel,
  type PolicyContext,
} from "@/domain/network-policy"
import type { ServiceReachLine } from "@/domain/service-reach"

// Number of peers listed at first. Press to list the rest.
const MAX_LISTED = 40
// Number of Service port lines listed per peer
const MAX_PORTS = 3

export interface AccessEntry {
  workload: WorkloadNode
  // The workload containing the selection (traffic with other Pods of the same workload)
  self: boolean
  access: Access
  // Whether it is reachable on Service ports. Only for peers involved in policies that limit ports.
  ports?: ServiceReachLine[]
}

interface PeerProps {
  direction: EdgeDirection
  // The running Pods of the selection
  live: PodNode[]
  policy: PolicyContext
  // The selected workload and the operation that opens a draft. null when a namespace is selected,
  // since there is no single sending or receiving side.
  draft: {
    model: ClusterMapModel
    workload: WorkloadNode
    onDraft: (start: CreateStart) => void
  } | null
  onSelect: (selection: MapSelection) => void
  onTrace: (trace: MapTrace | null) => void
  onOpen: OpenResource
}

// The list of reachability peers. With collapsed, only the count is shown, folded, and Show opens
// it.
export function AccessList({
  title,
  entries,
  collapsed = false,
  ...peer
}: PeerProps & {
  title: string
  entries: AccessEntry[]
  collapsed?: boolean
}) {
  const [open, setOpen] = useState(!collapsed)
  if (entries.length === 0) return null
  return (
    <div className="flex flex-col gap-0.5 pt-1">
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted-foreground">
          {title} ({entries.length})
        </p>
        {collapsed && (
          <PanelButton
            variant="ghost"
            size="xs"
            className="ml-auto h-5 px-1.5 text-muted-foreground"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} ${title.toLowerCase()} (${boundOf(peer.direction)})`}
            onClick={() => setOpen(!open)}
          >
            {open ? "Hide" : "Show"}
          </PanelButton>
        )}
      </div>
      {open && (
        <LimitedList
          items={entries}
          limit={MAX_LISTED}
          of={`${title.toLowerCase()} (${boundOf(peer.direction)})`}
          render={(entry) => (
            <AccessPeer key={entry.workload.key} entry={entry} {...peer} />
          )}
        />
      )}
    </div>
  )
}

const boundOf = (direction: EdgeDirection) =>
  direction === "out" ? "outbound" : "inbound"

// Shows one peer in 2 lines (mark and name; namespace and port or reason). Reasons for the
// remaining Pods and undeterminable ports continue on lines below. If there is a blocked pair, Why
// is placed on the right.
// Names do not wrap mid-word; if they do not fit they are truncated, with the whole in title and
// the accessible name.
function AccessPeer({
  entry: { workload, self, access, ports = [] },
  direction,
  live,
  policy,
  draft,
  onSelect,
  onTrace,
  onOpen,
}: PeerProps & { entry: AccessEntry }) {
  const [explained, setExplained] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const row = useRef<HTMLLIElement>(null)
  // When the peer disappears from the list on a refresh, the row and its explanation are removed
  useFocusPanelOnRemoval(row, mapPanelHeading)
  // Hovering or focusing emphasizes the one arrow to this peer among the map's arrows in this
  // direction
  const trace = () =>
    onTrace({
      namespace: workload.namespace,
      key: workload.key,
      direction,
    })
  const leave = () => onTrace(null)
  const name = `${workload.namespace}/${workload.name}${self ? " (its other pods)" : ""}`
  const peer = `${name} (${boundOf(direction)})`
  const reasons = access.reasons.join("; ")
  const partial = access.state === "partial"
  const detail = [
    access.state !== "blocked" ? access.ports.join("; ") : "",
    partial ? "" : reasons,
  ].filter((part) => part !== "")
  // Texts that get long. Wrapped on separate lines so that the allowed ports text is not pushed out
  // and truncated.
  // The reason when only some Pods get through is that of the remaining Pods (the blocked or
  // undeterminable side).
  const below = [
    partial ? `Other pods: ${reasons}` : "",
    maybeLabel(access),
  ].filter((part) => part !== "")
  return (
    <li ref={row}>
      <div className="flex items-start gap-1">
        <Button
          variant="ghost"
          size="xs"
          className="h-auto min-w-0 flex-1 items-start gap-1.5 px-1 py-1 text-left font-normal"
          aria-label={[name, ...detail, ...below].join(", ")}
          title={`${name}: ${accessLabel(access)}`}
          onClick={() => onSelect({ type: "workload", key: workload.key })}
          onPointerEnter={trace}
          onPointerLeave={leave}
          onFocus={trace}
          onBlur={leave}
        >
          <span className="flex h-4 shrink-0 items-center">
            <AccessIcon direction={direction} access={access} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">
              {workload.name}
              {self && (
                <span className="text-muted-foreground"> (its other pods)</span>
              )}
            </span>
            <span className="flex min-w-0 text-muted-foreground">
              <span className="max-w-[60%] shrink-0 truncate">
                {workload.namespace}
              </span>
              {detail.map((part) => (
                <span key={part} className="min-w-0 truncate">
                  {/* Space the separator with margins. Spaces at the ends of truncated spans
                      disappear when drawn. */}
                  <span aria-hidden="true" className="px-1">
                    ·
                  </span>
                  <span>{part}</span>
                </span>
              ))}
            </span>
            {below.map((part) => (
              <span
                key={part}
                className="whitespace-normal text-muted-foreground"
              >
                {part}
              </span>
            ))}
          </span>
        </Button>
        {access.hasBlocked && (
          <PanelButton
            variant="ghost"
            size="xs"
            className="mt-0.5 px-1.5 text-muted-foreground"
            aria-expanded={explained}
            aria-label={`${explained ? "Hide" : "Why"}: ${peer}`}
            onClick={() => setExplained(!explained)}
          >
            {explained ? "Hide" : "Why"}
          </PanelButton>
        )}
      </div>
      {ports.length > 0 && (
        <LimitedList
          items={ports}
          limit={MAX_PORTS}
          noun="port"
          of={peer}
          className="pl-5.5 text-xs"
          render={({ text, warning }) => (
            <li
              key={text}
              title={warning || undefined}
              className="flex gap-1 wrap-anywhere"
            >
              {warning && (
                <WarningIcon className="mt-0.5 size-3 shrink-0 text-warning" />
              )}
              <span>
                {text}
                {warning && (
                  <span className="sr-only">, warning: {warning}</span>
                )}
              </span>
            </li>
          )}
        />
      )}
      {explained && access.hasBlocked && (
        <>
          {draft && (
            <PanelButton
              variant="outline"
              size="xs"
              className="my-1 ml-2"
              aria-expanded={drafting}
              aria-label={`Draft a policy: ${peer}`}
              onClick={() => setDrafting(!drafting)}
            >
              Draft a policy
            </PanelButton>
          )}
          {draft && drafting && (
            <DraftPolicy
              model={draft.model}
              direction={direction}
              workload={draft.workload}
              live={live}
              other={workload}
              peer={peer}
              onDraft={draft.onDraft}
            />
          )}
          <BlockedReason
            from={direction === "out" ? live : workload.live}
            to={direction === "out" ? workload.live : live}
            policy={policy}
            peer={peer}
            onOpen={onOpen}
          />
        </>
      )}
    </li>
  )
}
