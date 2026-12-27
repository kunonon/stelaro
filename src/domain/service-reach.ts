import {
  type ClusterMapModel,
  type MapSubject,
  NO_SELECTOR,
} from "@/domain/cluster-map"
import {
  type AccessState,
  accessBetween,
  allowances,
  allowsNothing,
  type Direction,
  type Evaluation,
  evaluate,
  judge,
  noPorts,
  type PolicyContext,
  type PolicyPod,
  type PortRef,
  type Side,
  selecting,
  sideAt,
} from "@/domain/network-policy"
import {
  podPortFor,
  type ServicePort,
  selectsLabels,
} from "@/domain/service-ports"

// Whether the peer is reachable on the ports of Services selecting the chosen thing. Translates
// Service ports to the destination Pod ports and checks that NetworkPolicy allows them.

export interface ServiceReachLine {
  // "web:80 → 8080: blocked"
  text: string
  state: AccessState
  // The warning when a policy allows only the Service number. Empty if none.
  warning: string
}

export interface ServiceReach {
  // Results per peer workload key. Only peers involving policies that restrict ports.
  lines: Map<string, ServiceReachLine[]>
  // Deduplicated warnings. Each starts with the Service name so it is clear which one is meant.
  warnings: string[]
  // Selectorless Services whose destination is unknown.
  unsure: string[]
}

// Whether the policies selecting the Pod in that direction have any rule restricting ports.
const limitsPorts = (
  direction: Direction,
  pods: PolicyPod[],
  context: PolicyContext,
) =>
  pods.some((pod) =>
    selecting(direction, pod, context).some((policy) =>
      policy[direction]?.some((rule) => rule.ports !== null),
    ),
  )

// Whether there is a side whose matching rules for the peer restrict allowed ports. If the whole
// peer is just blocked, it is not about ports.
const portMatters = ({ egress, ingress }: Evaluation) =>
  [egress, ingress].some(
    ({ sure, possible }) =>
      sure !== "all" &&
      (!noPorts(sure) || possible.some(({ ports }) => ports !== "all")),
  )

// Whether that side certainly allows the Service number and neither allows nor leaves undecided the
// destination.
const allowsOnlyServicePort = (side: Side, port: PortRef, target: PortRef) =>
  side.sure !== "all" &&
  !noPorts(sideAt(side, port).sure) &&
  allowsNothing(sideAt(side, target))

// Worst first.
const ORDER: AccessState[] = [
  "blocked",
  "unknown",
  "partial",
  "allowed",
  "open",
]

// Inputs that decide serviceReach's result and are not in accessInputs. If both are the same, so is
// the result.
export function serviceInputs(
  model: ClusterMapModel,
  { workload, namespace, services }: MapSubject,
): string {
  return JSON.stringify([
    workload?.key,
    services.map(({ name, headless, selector, servicePorts }) => [
      name,
      headless,
      selector,
      servicePorts,
    ]),
    withoutSelector(model, namespace),
  ])
}

const withoutSelector = (model: ClusterMapModel, namespace: string) =>
  (model.namespaces.find(({ name }) => name === namespace)?.loose ?? [])
    .filter(({ kind, note }) => kind === "Service" && note === NO_SELECTOR)
    .map(({ name }) => name)

// ponytail: checks rules on both sides for every peer Pod × target Pod. Skips peers without
// port-restricting policies. ipBlock rules make it check Pods per IP, so if it gets heavy, move it
// to a Web Worker together with accessMap.
export function serviceReach(
  model: ClusterMapModel,
  subject: MapSubject,
): ServiceReach {
  const { policy } = model
  const lines: ServiceReach["lines"] = new Map()
  const warnings = new Set<string>()
  if (policy === null || subject.workload === null)
    return { lines, warnings: [], unsure: [] }
  const inbound = limitsPorts("ingress", subject.live, policy)
  // Headless Services do no number translation; peers connect directly to Pod ports.
  const services = subject.services
    .filter((service) => !service.headless)
    .map((service) => ({
      ...service,
      targets: subject.live.filter((pod) =>
        selectsLabels(service.selector, pod.labels),
      ),
    }))
  for (const { workloads } of model.namespaces) {
    for (const peer of workloads) {
      if (!inbound && !limitsPorts("egress", peer.live, policy)) continue
      // Changing Service ports leaves both sides' rules the same, so check each pair only once.
      const evaluations = new Map<PolicyPod, Map<PolicyPod, Evaluation>>()
      const evaluateOnce = (from: PolicyPod, to: PolicyPod) => {
        const known = evaluations.get(from) ?? new Map<PolicyPod, Evaluation>()
        evaluations.set(from, known)
        const evaluation = known.get(to) ?? evaluate(from, to, policy)
        known.set(to, evaluation)
        return evaluation
      }
      const found = services.flatMap(({ name, servicePorts, targets }) =>
        servicePorts.flatMap((port) => {
          const line = portLine(
            name,
            port,
            peer.live,
            targets,
            policy,
            evaluateOnce,
          )
          return line ? [line] : []
        }),
      )
      if (found.length === 0) continue
      for (const { warning } of found) if (warning) warnings.add(warning)
      lines.set(
        peer.key,
        found.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)),
      )
    }
  }
  return {
    lines,
    warnings: [...warnings],
    unsure: inbound ? withoutSelector(model, subject.namespace) : [],
  }
}

function portLine<T extends PolicyPod>(
  service: string,
  port: ServicePort,
  peers: T[],
  targets: T[],
  policy: PolicyContext,
  evaluateOnce: (from: PolicyPod, to: PolicyPod) => Evaluation,
): ServiceReachLine | null {
  const { protocol } = port
  let matters = false
  const numbers = new Set<string>()
  const wrong = new Map<number, Set<string>>()
  const access = accessBetween(peers, targets, policy, (from, to) => {
    const evaluation = evaluateOnce(from, to)
    matters ||= portMatters(evaluation)
    const number = podPortFor(port, to.ports)
    numbers.add(String(number ?? port.targetPort))
    if (number === null) {
      return {
        state: "unknown",
        reason: "pod port not known",
        ports: null,
      }
    }
    const target = { protocol, port: number }
    if (number !== port.port && !evaluation.hostNetwork) {
      const sides = [
        ["egress", from, to],
        ["ingress", to, from],
      ] as const
      for (const [direction, self, peer] of sides) {
        if (!allowsOnlyServicePort(evaluation[direction], port, target))
          continue
        const names = wrong.get(number) ?? new Set()
        wrong.set(number, names)
        // List only policies that write the Service number.
        for (const { policy: name, ports, why } of allowances(
          direction,
          self,
          peer,
          to,
          policy,
        )) {
          const side = { policies: [], sure: ports, possible: [] }
          if (why === null && !allowsNothing(sideAt(side, port)))
            names.add(name)
        }
      }
    }
    return judge(evaluation, target)
  })
  if (access === null || !matters) return null
  const from = `${service}:${port.port}${protocol === "TCP" ? "" : `/${protocol}`}`
  const result =
    access.state === "unknown"
      ? `cannot tell, ${access.reasons.join("; ")}`
      : access.state === "partial"
        ? "allowed for some pods only"
        : access.state === "blocked"
          ? "blocked"
          : "allowed"
  return {
    text: `${from} → ${[...numbers].join(", ")}: ${result}`,
    state: access.state,
    warning: [...wrong]
      .map(
        ([number, names]) =>
          `${from}: The policy allows the Service port ${port.port}, not the pod port ${number} (${[...names].join(", ")})`,
      )
      .join("; "),
  }
}
