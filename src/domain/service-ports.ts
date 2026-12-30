import { isRecord, list, record, text } from "@/domain/json"

// Rules for reading Service ports and selectors. Detail endpoints, Ingress routes and the map use
// the same ones.

export interface ServicePort {
  // Empty if unnamed (may be omitted when the Service has only one port).
  name: string
  port: number
  // A number or the name of a container port.
  targetPort: number | string
  protocol: string
  nodePort: number | null
}

// A port declared by a container. Empty name if unnamed.
export interface PodPort {
  name: string
  port: number
  protocol: string
}

const protocolOf = (entry: Record<string, unknown>) =>
  text(entry.protocol) || "TCP"

// Reads spec.ports. An omitted targetPort is the same number as port.
export const servicePortsOf = (spec: unknown): ServicePort[] =>
  list(record(spec).ports)
    .filter(isRecord)
    .flatMap((entry) => {
      const { port, targetPort, nodePort } = entry
      if (typeof port !== "number") return []
      return [
        {
          name: text(entry.name),
          port,
          targetPort:
            (typeof targetPort === "number" ||
              typeof targetPort === "string") &&
            targetPort
              ? targetPort
              : port,
          protocol: protocolOf(entry),
          nodePort: typeof nodePort === "number" && nodePort ? nodePort : null,
        },
      ]
    })

// The short form of published ports (80, 53/UDP).
export const servicePortsText = (ports: readonly ServicePort[]): string =>
  ports
    .map(
      ({ port, protocol }) =>
        `${port}${protocol !== "TCP" ? `/${protocol}` : ""}`,
    )
    .join(", ")

// The name used to refer to a Service port in text. The number if unnamed.
export const servicePortLabel = ({ name, port }: ServicePort): string =>
  name || String(port)

// Ports declared by the Pod's containers. Includes UDP and SCTP (declaredPorts for port forwarding
// is TCP only). Includes init containers with restartPolicy: Always (sidecars), not ordinary init
// containers that finish first.
export function podPortsOf(pod: unknown): PodPort[] {
  const { containers, initContainers } = record(record(pod).spec)
  return [
    ...list(containers),
    ...list(initContainers).filter(
      (container) => record(container).restartPolicy === "Always",
    ),
  ].flatMap((container) =>
    list(record(container).ports)
      .filter(isRecord)
      .flatMap((entry) =>
        typeof entry.containerPort === "number"
          ? [
              {
                name: text(entry.name),
                port: entry.containerPort,
                protocol: protocolOf(entry),
              },
            ]
          : [],
      ),
  )
}

// Which number on the Pod the Service port goes to. A numeric targetPort goes to that number even
// without a declaration. A named targetPort is looked up from a declaration matching both name and
// protocol; null if none.
export const podPortFor = (
  { targetPort, protocol }: Pick<ServicePort, "targetPort" | "protocol">,
  ports: readonly PodPort[],
): number | null =>
  typeof targetPort === "number"
    ? targetPort
    : (ports.find(
        (port) => port.name === targetPort && port.protocol === protocol,
      )?.port ?? null)

// Whether the Service selector matches the labels. An empty selector selects no Pods (the opposite
// of a label selector).
export const selectsLabels = (
  selector: Record<string, string>,
  labels: Record<string, string>,
): boolean =>
  Object.keys(selector).length > 0 &&
  Object.entries(selector).every(([key, value]) => labels[key] === value)

// Name and value pairs of labels or selectors.
export const labelsOf = (value: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(record(value)).map(([key, entry]) => [key, text(entry)]),
  )

// The Service selector written in the form passed to the API (app=web,tier=front).
export const selectorQuery = (selector: Record<string, string>): string =>
  Object.entries(selector)
    .map(([key, value]) => `${key}=${value}`)
    .join(",")

// Whether the Service has no ClusterIP and returns Pod IPs on name lookup.
export const isHeadless = (spec: unknown): boolean =>
  record(spec).clusterIP === "None"
