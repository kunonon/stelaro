import { useId, useMemo, useState } from "react"
import { ForecastList } from "@/adapter/in/components/ForecastList"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import type {
  ClusterMapModel,
  EdgeDirection,
  PodNode,
  WorkloadNode,
} from "@/domain/cluster-map"
import type { CreateStart } from "@/domain/create-start"
import type { PortRef } from "@/domain/network-policy"
import {
  type DraftEnd,
  draftPolicies,
  draftPorts,
  type PolicyDraft,
} from "@/domain/policy-draft"

const OTHER = "other"
const PROTOCOLS = ["TCP", "UDP", "SCTP"]
const keyOf = ({ protocol, port }: PortRef) => `${protocol} ${port}`

// A draft of a policy that lets only one port through to a blocked peer. Choosing the port shows
// which side is missing it and the traffic that changes when it is added.
// The body opens in the add pane, and it is the user who creates it.
export function DraftPolicy({
  model,
  direction,
  workload,
  live,
  other,
  peer,
  onDraft,
}: {
  model: ClusterMapModel
  // Direction as seen from the selected workload. With out, the selected one is the sender.
  direction: EdgeDirection
  workload: WorkloadNode
  // The running Pods of the selection
  live: PodNode[]
  other: WorkloadNode
  // The peer's name and direction. Buttons with the same text are listed, so it is added to the
  // accessible name.
  peer: string
  onDraft: (start: CreateStart) => void
}) {
  const id = useId()
  const [from, to] = useMemo((): [DraftEnd, DraftEnd] => {
    const own = { workload, live }
    const far = { workload: other, live: other.live }
    return direction === "out" ? [own, far] : [far, own]
  }, [direction, workload, live, other])
  const declared = useMemo(() => draftPorts(to.live), [to.live])
  const [chosen, setChosen] = useState("")
  const [protocol, setProtocol] = useState("TCP")
  const [typed, setTyped] = useState("")
  // If a refresh changes the declarations and the chosen port disappears, go back to the first
  const choice =
    chosen === OTHER || declared.some((port) => keyOf(port) === chosen)
      ? chosen
      : declared[0]
        ? keyOf(declared[0])
        : OTHER
  const number = /^\d+$/.test(typed.trim()) ? Number(typed) : 0
  const valid = number >= 1 && number <= 65535
  const invalid = typed !== "" && !valid
  const listed = declared.find((port) => keyOf(port) === choice)
  const port: PortRef | null =
    listed ?? (valid ? { protocol, port: number } : null)
  const at = port && keyOf(port)
  const plan = useMemo(() => {
    if (at === null) return null
    const [used, digits] = at.split(" ")
    return draftPolicies(model, from, to, {
      protocol: used,
      port: Number(digits),
    })
  }, [model, from, to, at])
  const error = plan && "error" in plan ? plan.error : ""
  const both = plan !== null && "drafts" in plan && plan.drafts.length > 1
  const open = ({ manifest, side, namespace }: PolicyDraft) => {
    const names = `${from.workload.namespace}/${from.workload.name} to ${to.workload.namespace}/${to.workload.name}`
    onDraft({
      manifest,
      removed: [],
      notes: [
        `This policy allows ${at} from ${names} on the ${side} side, in namespace ${namespace}.`,
        ...(both
          ? [
              `The ${side === "egress" ? "ingress" : "egress"} side also blocks it. Open that draft from the map too.`,
            ]
          : []),
      ],
    })
  }
  return (
    <div className="mb-1 ml-2 flex flex-col gap-2 border-l pl-2 text-xs wrap-anywhere">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-port`}>Port to allow</label>
        <NativeSelect
          id={`${id}-port`}
          size="sm"
          value={choice}
          onChange={(event) => setChosen(event.target.value)}
        >
          {declared.map((entry) => (
            <NativeSelectOption key={keyOf(entry)} value={keyOf(entry)}>
              {`${keyOf(entry)}${entry.name ? ` (${entry.name})` : ""}`}
            </NativeSelectOption>
          ))}
          <NativeSelectOption value={OTHER}>Other port…</NativeSelectOption>
        </NativeSelect>
        {choice === OTHER && (
          <div className="flex gap-1">
            <NativeSelect
              aria-label="Protocol"
              size="sm"
              value={protocol}
              onChange={(event) => setProtocol(event.target.value)}
            >
              {PROTOCOLS.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Input
              aria-label="Port number"
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? `${id}-hint` : undefined}
              inputMode="numeric"
              placeholder="1-65535"
              className="h-7 min-w-0 text-xs md:text-xs"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        )}
        {choice === OTHER && invalid && (
          <p id={`${id}-hint`} className="text-destructive">
            Port number must be a number from 1 to 65535
          </p>
        )}
        <p className="text-muted-foreground">
          Use the port the container listens on, not the Service port.
        </p>
      </div>
      {/* The container is always drawn so that text arriving later is announced */}
      <p role="status" className={error ? undefined : "sr-only"}>
        {error}
      </p>
      {plan && "drafts" in plan && (
        <>
          <ul className="flex flex-col gap-1">
            {plan.drafts.map((draft) => (
              <li key={draft.side} className="flex flex-col items-start gap-1">
                <p>
                  {draft.side === "egress"
                    ? `Egress from ${from.workload.name} needs a rule in ${draft.namespace}.`
                    : `Ingress to ${to.workload.name} needs a rule in ${draft.namespace}.`}
                </p>
                <PanelButton
                  variant="outline"
                  size="xs"
                  aria-label={`Open ${draft.side} draft: ${peer}`}
                  onClick={() => open(draft)}
                >
                  Open {draft.side} draft
                </PanelButton>
              </li>
            ))}
          </ul>
          {both && <p>Both are needed for the traffic to pass.</p>}
          <ForecastList items={plan.effects} label="Effects of the draft" />
          {plan.dns.length > 0 && (
            <div>
              <p>
                DNS from {from.workload.name}{" "}
                {both ? "with both drafts" : "with this draft"}
              </p>
              {plan.dns.map((line) => (
                <p key={line} className="pl-3 text-muted-foreground">
                  {line}
                </p>
              ))}
            </div>
          )}
          <p className="text-muted-foreground">
            Nothing is created until you choose Create.
          </p>
        </>
      )}
    </div>
  )
}
