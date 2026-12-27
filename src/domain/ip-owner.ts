import { list, record, text } from "@/domain/json"
import {
  NODE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
} from "@/domain/resource"

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/

// If it is an IP address, turns it into a comparable form (IPv6 in short lowercase form). Otherwise
// null.
export function normalIp(written: string): string | null {
  if (IPV4.test(written)) return written
  if (!written.includes(":") || !/^[0-9a-f:.]+$/i.test(written)) return null
  try {
    return new URL(`http://[${written}]`).hostname.slice(1, -1)
  } catch {
    return null
  }
}

// Kinds searched for the owner of an IP, and the fields read to confirm a match.
export const IP_FIELDS = {
  pod: ["spec/hostNetwork", "status/phase", "status/podIP", "status/podIPs/ip"],
  service: [
    "spec/clusterIP",
    "spec/clusterIPs",
    "spec/externalIPs",
    "status/loadBalancer/ingress/ip",
  ],
  node: ["status/addresses"],
} as const

// An owner that was found. matched is the name of the matching field (Pod IP, Cluster IP and so
// on).
export interface IpOwner {
  kind: ResourceKind
  namespace: string | null
  name: string
  matched: string[]
  // A finished Pod. The IP stays in status but is no longer in use.
  finished: boolean
}

function addressesOf(kind: ResourceKind, object: unknown): [string, unknown][] {
  const { spec, status } = record(object)
  const { hostNetwork, clusterIP, clusterIPs, externalIPs } = record(spec)
  const { podIP, podIPs, loadBalancer, addresses } = record(status)
  switch (kind.kind) {
    case POD_KIND.kind: {
      // A hostNetwork Pod uses the Node IP as is.
      const name = hostNetwork === true ? "Host network" : "Pod IP"
      return [podIP, ...list(podIPs).map((entry) => record(entry).ip)].map(
        (address) => [name, address],
      )
    }
    case NODE_KIND.kind:
      return list(addresses).map((entry) => {
        const { type, address } = record(entry)
        return [text(type) || "Address", address]
      })
    default:
      return [
        ...[clusterIP, ...list(clusterIPs)].map(
          (address): [string, unknown] => ["Cluster IP", address],
        ),
        ...list(externalIPs).map((address): [string, unknown] => [
          "External IP",
          address,
        ]),
        ...list(record(loadBalancer).ingress).map(
          (entry): [string, unknown] => ["Load balancer IP", record(entry).ip],
        ),
      ]
  }
}

// Of the rows read, those with a field that exactly matches ip (in the normalIp form).
export function ownersOf(
  ip: string,
  kind: ResourceKind,
  rows: readonly ResourceRow[],
): IpOwner[] {
  return rows.flatMap((row) => {
    const matched = [
      ...new Set(
        addressesOf(kind, row.object)
          .filter(([, address]) => normalIp(text(address)) === ip)
          .map(([name]) => name),
      ),
    ]
    const phase = text(record(record(row.object).status).phase)
    return matched.length === 0
      ? []
      : [
          {
            kind,
            namespace: row.namespace,
            name: row.name,
            matched,
            finished: phase === "Succeeded" || phase === "Failed",
          },
        ]
  })
}
