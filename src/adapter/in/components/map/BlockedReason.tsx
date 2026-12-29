import { useMemo } from "react"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import {
  MapLink,
  type OpenResource,
  PolicyLink,
} from "@/adapter/in/components/map/MapLink"
import type { PodNode } from "@/domain/cluster-map"
import type { PolicyContext } from "@/domain/network-policy"
import {
  type ConditionLine,
  type Explanation,
  explainBlocked,
  type PeerLines,
  type RuleLines,
  type SideLines,
} from "@/domain/policy-explain"

const SIDES = {
  egress: { name: "Egress", title: "Egress from", rules: "egress" },
  ingress: { name: "Ingress", title: "Ingress to", rules: "ingress" },
}

// Items within a list. Their order does not change and they have no names, so the content is the
// key.
const keyOf = (item: unknown) => JSON.stringify(item)

// The explanation of a blocked peer. Shows which condition of which rule did not match, next to the
// actual values.
// Which rule was the right one cannot be determined, so it neither reorders nor guesses.
export function BlockedReason({
  from,
  to,
  policy,
  peer,
  onOpen,
}: {
  from: PodNode[]
  to: PodNode[]
  // The peer's name and direction (ops/tool (inbound))
  peer: string
  policy: PolicyContext
  onOpen: OpenResource
}) {
  const found = useMemo(
    () => explainBlocked(from, to, policy),
    [from, to, policy],
  )
  return (
    <div className="mb-1 ml-2 flex flex-col gap-1 border-l pl-2 text-xs wrap-anywhere">
      <LimitedList
        items={found}
        limit={3}
        noun="reason"
        of={peer}
        className="flex flex-col gap-3"
        render={(entry) => (
          <li key={keyOf(entry)} className="flex flex-col gap-1.5">
            <Reason entry={entry} onOpen={onOpen} />
          </li>
        )}
      />
    </div>
  )
}

function Reason({
  entry,
  onOpen,
}: {
  entry: Explanation
  onOpen: OpenResource
}) {
  return (
    <>
      <p className="text-muted-foreground">
        Example: {entry.from} to {entry.to}
      </p>
      {entry.sides.map((side) => (
        <div key={side.direction} className="flex flex-col gap-1">
          <p>
            <span className="text-muted-foreground">
              {SIDES[side.direction].title} {side.pod}
            </span>
            <span className="block font-medium">{side.result}</span>
          </p>
          {side.policies.map(({ name, rules }) => (
            <PolicyRules
              key={name}
              name={name}
              rules={rules}
              direction={side.direction}
              example={`${entry.from} to ${entry.to}`}
              onOpen={onOpen}
            />
          ))}
        </div>
      ))}
      {entry.noShared && (
        <div>
          <p className="font-medium">No port is allowed on both sides</p>
          {entry.sides.flatMap(({ direction, allows }) =>
            allows.map(({ policy, ports }) => (
              <p key={keyOf([direction, policy, ports])}>
                {SIDES[direction].name} {ports} (
                <PolicyLink policy={policy} onOpen={onOpen} />)
              </p>
            )),
          )}
        </div>
      )}
    </>
  )
}

function PolicyRules({
  name,
  rules,
  direction,
  example,
  onOpen,
}: {
  name: string
  rules: RuleLines[]
  direction: SideLines["direction"]
  // The example Pod pair. The same policy can be listed once per reason.
  example: string
  onOpen: OpenResource
}) {
  return (
    <div className="flex flex-col gap-1">
      <p>
        <PolicyLink policy={name} onOpen={onOpen} />
      </p>
      {rules.length === 0 ? (
        <p>
          This policy has no {SIDES[direction].rules} rules, so it allows
          nothing.
        </p>
      ) : (
        <LimitedList
          items={rules}
          limit={5}
          noun="rule"
          of={`${name}, ${SIDES[direction].rules}, ${example}`}
          className="flex flex-col gap-1.5 pl-2"
          render={({ rule, peers, ports }) => (
            <li key={rule}>
              <p className="text-muted-foreground">Rule {rule}</p>
              {ports.map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
              {peers.length > 1 && (
                <p className="text-muted-foreground">
                  Any one of these peers would match
                </p>
              )}
              {peers.map((peer) => (
                <PeerConditions
                  key={keyOf(peer)}
                  peer={peer}
                  marked={peers.length > 1}
                  onOpen={onOpen}
                />
              ))}
            </li>
          )}
        />
      )}
    </div>
  )
}

function PeerConditions({
  peer: { both, conditions },
  marked,
  onOpen,
}: {
  peer: PeerLines
  // Two or more specs are listed. A line on the left marks where each spec begins and ends.
  marked: boolean
  onOpen: OpenResource
}) {
  return (
    <div
      data-marked={marked}
      className="data-[marked=true]:mt-1 data-[marked=true]:border-l data-[marked=true]:pl-2"
    >
      {both && (
        <p className="text-muted-foreground">
          Both selectors in this peer must match
        </p>
      )}
      {conditions.map((condition) => (
        <div key={keyOf(condition)}>
          <p>{condition.want}</p>
          <p
            className="pl-2 text-muted-foreground data-[holds=false]:text-foreground"
            data-holds={condition.holds}
          >
            {condition.holds ? (
              "matches"
            ) : (
              <Actual condition={condition} onOpen={onOpen} />
            )}
          </p>
        </div>
      ))}
    </div>
  )
}

// The text of the actual value. When it failed on Namespace labels, the details can be opened from
// the Namespace name in the text.
function Actual({
  condition: { actual, namespace },
  onOpen,
}: {
  condition: ConditionLine
  onOpen: OpenResource
}) {
  const label = `namespace ${namespace}`
  const at = namespace === "" ? -1 : actual.indexOf(label)
  if (at < 0) return actual
  return (
    <>
      {actual.slice(0, at)}
      <MapLink kind="Namespace" namespace="" name={namespace} onOpen={onOpen}>
        {label}
      </MapLink>
      {actual.slice(at + label.length)}
    </>
  )
}
