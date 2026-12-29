import type { ApplicationNode } from "@/domain/argo-cd"
import {
  accessMap,
  type ClusterMapModel,
  type EdgeDirection,
  type KeptRows,
  type MapSubject,
  type WorkloadNode,
} from "@/domain/cluster-map"
import { allowsByName, openToAny } from "@/domain/network-policy"
import { plural } from "@/domain/plural"

// The rows when keeping only the item selected on the map and related parties, and sentences about
// the parties not kept.
export interface Related {
  rows: KeptRows
  notes: string[]
}

// The selected workload and the parties a NetworkPolicy allows by limiting peers. Chosen from the
// same reachability as the map arrows. Parties that get through by rules that do not limit peers,
// or for lack of policy, are not kept and are reported in one line. For undecidable parties the
// number is reported. Null when reachability cannot be produced (policies not fully read).
export function relatedToWorkload(
  model: ClusterMapModel,
  subject: MapSubject,
): Related | null {
  const { policy } = model
  const access = accessMap(model, subject)
  if (policy === null || access === null || !subject.workload) return null
  const own = subject.workload.key
  const others = model.namespaces
    .flatMap((namespace) => namespace.workloads)
    .filter((workload) => workload.key !== own)
  const found = (workload: WorkloadNode, direction: EdgeDirection) =>
    access.get(workload.key)?.[direction] ?? null
  // Of the parties arrows are drawn to (same condition as accessEdges), those a rule allows by
  // limiting peers.
  const named = (workload: WorkloadNode) =>
    (["out", "in"] as const).some((direction) => {
      const pair = found(workload, direction)
      const drawn =
        pair?.state === "allowed" ||
        (pair?.state === "partial" && pair.byPolicy)
      return (
        drawn &&
        (direction === "out"
          ? allowsByName(subject.live, workload.live, policy)
          : allowsByName(workload.live, subject.live, policy))
      )
    })
  const kept = new Set([own, ...others.filter(named).map(({ key }) => key)])
  const rest = others.filter(({ key }) => !kept.has(key))

  const anyPeer = (direction: "egress" | "ingress") =>
    subject.live
      .map((pod) => openToAny(direction, pod, policy))
      .find((ports) => ports !== null)
  const reach = (direction: EdgeDirection) => {
    const count = rest.filter((workload) =>
      ["open", "allowed", "partial"].includes(
        found(workload, direction)?.state ?? "",
      ),
    ).length
    return count > 0 ? ` (${count} hidden)` : ""
  }
  const inbound = anyPeer("ingress")
  const outbound = anyPeer("egress")
  const unsure = rest.filter((workload) =>
    (["out", "in"] as const).some((direction) => {
      const pair = found(workload, direction)
      return (
        pair?.state === "unknown" ||
        // Parties mixing Pods that get through and Pods that do not are counted too, so that it is
        // clear they were hidden.
        (pair?.state === "partial" && !pair.byPolicy) ||
        (pair?.maybe.length ?? 0) > 0
      )
    }),
  ).length
  return {
    rows: { workloads: kept, loose: new Set(), applications: new Set() },
    notes: [
      ...(subject.live.length === 0
        ? ["No running Pods, so what it can reach is not known."]
        : []),
      ...(inbound === undefined || inbound === null
        ? []
        : [
            `Any workload can reach this${inbound}, unless its own egress policies block it${reach("in")}.`,
          ]),
      ...(outbound === undefined || outbound === null
        ? []
        : [
            `This can reach any workload${outbound}, unless the ingress policies there block it${reach("out")}.`,
          ]),
      ...(unsure > 0
        ? [
            `Cannot tell for ${plural(unsure, "workload")} (hidden). Show all to see why.`,
          ]
        : []),
      ...(model.scope === null ? [] : ["Other namespaces are not loaded."]),
    ],
  }
}

// What an Argo CD Application manages, and parent and child Applications.
export function relatedToApplication(
  model: ClusterMapModel,
  application: ApplicationNode,
): Related {
  const managed = ({ argo }: { argo: { app: string }[] }) =>
    argo.some(({ app }) => app === application.key)
  const all = model.namespaces
  return {
    rows: {
      workloads: new Set(
        all
          .flatMap(({ workloads }) => workloads)
          .filter(
            (workload) =>
              managed(workload) ||
              // It may manage only Ingresses and Routes.
              workload.services.some(
                (service) =>
                  managed(service) ||
                  service.ingresses.some(managed) ||
                  service.routes.some(managed),
              ),
          )
          .map(({ key }) => key),
      ),
      loose: new Set(
        all
          .flatMap(({ loose }) => loose)
          .filter(managed)
          .map(({ key }) => key),
      ),
      applications: new Set([
        application.key,
        ...application.children,
        ...(application.parent ? [application.parent] : []),
      ]),
    },
    notes:
      model.scope === null
        ? []
        : ["What it manages in other namespaces is not loaded."],
  }
}
