import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { errorMessage } from "@/domain/error-text"
import { IP_FIELDS, type IpOwner, ownersOf } from "@/domain/ip-owner"
import { namespacesNote } from "@/domain/read-note"
import {
  LIST_LIMIT,
  NODE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
  SERVICE_KIND,
} from "@/domain/resource"
import { fieldSelector } from "@/domain/search-query"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

export interface IpSearch {
  // What is using that IP now
  owners: IpOwner[]
  // Finished Pods. The IP only remains in the record and is not in use now.
  finished: IpOwner[]
  // Names of the kinds checked (Pod, Service, Node). only is the namespaces when only some could be
  // read.
  checked: { kind: string; only: readonly string[] }[]
  // The range texts of kinds only partly checked
  partly: string[]
  // Kinds that could not be checked, and why
  unchecked: { what: string; reason: string }[]
}

export interface KindRead {
  kind: ResourceKind
  rows: ResourceRow[]
  // Namespaces read instead because all namespaces were rejected
  only: string[]
  truncated: boolean
  failures: { what: string; reason: string }[]
}

// Reads the list across all namespaces. If rejected, reads the fallback namespaces instead.
export async function readKind(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  kind: ResourceKind,
  fields: readonly string[],
  // Namespaces to read when all namespaces are rejected
  fallback: readonly string[],
  selector?: string,
): Promise<KindRead> {
  const list = (namespace?: string) =>
    api
      .readObjects(connectionId, kind, {
        namespace,
        fieldSelector: selector,
        fields,
      })
      // A failure before sending. Does not discard other kinds' results.
      .catch((cause) => ({
        kind: "refused" as const,
        code: null,
        error: errorMessage(cause),
      }))
  const whole = await list()
  if (whole.kind === "read")
    return {
      kind,
      rows: whole.table.rows,
      only: [],
      truncated: whole.table.truncated,
      failures: [],
    }
  if (whole.code !== 403 || !kind.namespaced || fallback.length === 0)
    return {
      kind,
      rows: [],
      only: [],
      truncated: false,
      failures: [{ what: kind.label, reason: whole.error }],
    }
  const results = await settleLimited(fallback.map((name) => () => list(name)))
  const parts = results.flatMap((result, at) =>
    result.status === "fulfilled"
      ? [{ name: fallback[at], outcome: result.value }]
      : [],
  )
  return {
    kind,
    rows: parts.flatMap(({ outcome }) =>
      outcome.kind === "read" ? outcome.table.rows : [],
    ),
    only: parts.flatMap(({ name, outcome }) =>
      outcome.kind === "read" ? [name] : [],
    ),
    truncated: parts.some(
      ({ outcome }) => outcome.kind === "read" && outcome.table.truncated,
    ),
    failures: parts.flatMap(({ name, outcome }) =>
      outcome.kind === "read"
        ? []
        : [{ what: `${kind.label} in ${name}`, reason: outcome.error }],
    ),
  }
}

// Finds the Pods, Services and Nodes holding that IP now, by exact match.
// For Pods the API server filters by podIP. Service external IPs and Node addresses cannot be
// filtered, so lists are read and compared.
// If reading all namespaces is rejected, reads namespaces instead.
export async function readIpOwner(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  ip: string,
  namespaces: readonly string[],
): Promise<Extract<ReadOutcome<IpSearch>, { kind: "read" }>> {
  const read = (
    kind: ResourceKind,
    fields: readonly string[],
    selector?: string,
    fallback = namespaces,
  ) => readKind(api, connectionId, kind, fields, fallback, selector)
  const reads = await Promise.all([
    read(POD_KIND, IP_FIELDS.pod, fieldSelector("status.podIP", ip)),
    read(SERVICE_KIND, IP_FIELDS.service),
    read(NODE_KIND, IP_FIELDS.node),
  ])
  const matches = (found: readonly KindRead[]) =>
    found.flatMap(({ kind, rows }) => ownersOf(ip, kind, rows))
  // The podIP condition does not match a second IP (Pods with both IPv4 and IPv6). Only when
  // nothing else is found, read all Pods to check.
  // If only some namespaces could be read, check within them.
  const [{ failures, only }] = reads
  if (
    !matches(reads).some(({ finished }) => !finished) &&
    (failures.length === 0 || only.length > 0)
  ) {
    const second = await read(
      POD_KIND,
      IP_FIELDS.pod,
      undefined,
      only.length > 0 ? only : namespaces,
    )
    // Even if cut off at the limit or unreadable, keep finished Pods found by podIP
    const rows = new Map(
      [...reads[0].rows, ...second.rows].map((row) => [
        `${row.namespace}/${row.name}`,
        row,
      ]),
    )
    reads[0] = {
      ...second,
      rows: [...rows.values()],
      failures: [
        ...failures,
        ...second.failures.map(({ what, reason }) => ({
          what: `${what} by their second IP`,
          reason,
        })),
      ],
    }
  }
  const all = matches(reads)
  return {
    kind: "read",
    readAt: Date.now(),
    // hostNetwork Pods using the Node IP can be many, so they are listed last
    owners: all
      .filter(({ finished }) => !finished)
      .sort((a, b) => Number(onHost(a)) - Number(onHost(b))),
    finished: all.filter(({ finished }) => finished),
    checked: reads.flatMap(({ kind, only, failures }) =>
      failures.length === 0 || only.length > 0
        ? [{ kind: kind.kind, only }]
        : [],
    ),
    partly: reads.flatMap(({ kind, only, truncated }) => [
      ...(only.length > 0 ? [namespacesNote(kind.label, only)] : []),
      ...(truncated
        ? [
            `Only the first ${LIST_LIMIT.toLocaleString("en-US")} ${kind.label} were checked.`,
          ]
        : []),
    ]),
    unchecked: reads.flatMap(({ failures }) => failures),
  }
}

const onHost = ({ matched }: IpOwner) => matched.includes("Host network")
