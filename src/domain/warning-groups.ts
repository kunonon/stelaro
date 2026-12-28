import { list, record, text } from "@/domain/json"
import { controllerOf, topOwner } from "@/domain/owners"
import { apiGroupOf, NODE_KIND, type ResourceTable } from "@/domain/resource"
import { eventTimeOf, parseTime } from "@/domain/workload-events"

// Groups Warning events by reason and object kind (the Events list's "Warnings by reason").

interface Tally {
  // Number of occurrences.
  count: number
  // Last occurrence (UNIX milliseconds). null if unknown.
  last: number | null
}

export interface WarningObject extends Tally {
  group: string
  kind: string
  namespace: string | null
  name: string
  // Object uid. Empty if the event lacks it. Also empty for Node: events the kubelet emits about
  // Nodes carry no real uid (the Node name up to Kubernetes 1.34, empty from 1.35), and combining
  // them with other events having the real uid would count one Node as different things.
  uid: string
}

export interface WarningMessage extends Tally {
  message: string
  objects: WarningObject[]
}

export interface WarningGroup extends Tally {
  key: string
  reason: string
  group: string
  kind: string
  // Number of objects.
  objects: number
  // Different text for the same reason may have another cause, so split.
  messages: WarningMessage[]
}

const isNode = (involved: Record<string, unknown>): boolean =>
  apiGroupOf(text(involved.apiVersion)) === NODE_KIND.group &&
  text(involved.kind) === NODE_KIND.kind

// As kubectl does, grouped events use series.count, the old form uses count, or 1 if neither.
function occurrences(event: Record<string, unknown>): number {
  const found = record(event.series).count ?? event.count
  return typeof found === "number" && found > 0 ? found : 1
}

const later = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b)

const newestFirst = <T extends Tally>(entries: Iterable<T>): T[] =>
  [...entries].sort((a, b) => (b.last ?? 0) - (a.last ?? 0))

function add(into: Tally, from: Tally) {
  into.count += from.count
  into.last = later(into.last, from.last)
}

export function warningGroups(table: ResourceTable): WarningGroup[] {
  const groups = new Map<
    string,
    WarningGroup & {
      targets: Set<string>
      byMessage: Map<
        string,
        WarningMessage & { byObject: Map<string, WarningObject> }
      >
    }
  >()
  for (const row of table.rows) {
    const event = record(row.object)
    const involved = record(event.involvedObject)
    const object: WarningObject = {
      group: apiGroupOf(text(involved.apiVersion)),
      kind: text(involved.kind),
      namespace: text(involved.namespace) || null,
      name: text(involved.name),
      uid: isNode(involved) ? "" : text(involved.uid),
      count: occurrences(event),
      last: parseTime(eventTimeOf(event)),
    }
    const reason = text(event.reason)
    const message = text(event.message).trim()
    const key = `${reason}/${object.group}/${object.kind}`
    const target = `${object.namespace ?? ""}/${object.name}/${object.uid}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        reason,
        group: object.group,
        kind: object.kind,
        objects: 0,
        count: 0,
        last: null,
        messages: [],
        targets: new Set(),
        byMessage: new Map(),
      }
      groups.set(key, group)
    }
    add(group, object)
    group.targets.add(target)
    let found = group.byMessage.get(message)
    if (!found) {
      found = {
        message,
        objects: [],
        count: 0,
        last: null,
        byObject: new Map(),
      }
      group.byMessage.set(message, found)
    }
    add(found, object)
    const same = found.byObject.get(target)
    if (same) add(same, object)
    else found.byObject.set(target, { ...object })
  }
  return newestFirst(groups.values()).map(
    ({ targets, byMessage, ...group }) => ({
      ...group,
      objects: targets.size,
      messages: newestFirst(byMessage.values()).map(
        ({ byObject, ...message }) => ({
          ...message,
          objects: newestFirst(byObject.values()),
        }),
      ),
    }),
  )
}

// An object whose owners can be traced (a core Pod with a uid).
export const isTraceablePod = ({ group, kind, uid }: WarningObject): boolean =>
  group === "" && kind === "Pod" && uid !== ""

// Builds a table from remaining Pods' uids to the top owner's name ("deployment/web"). pods is the
// Pod list, parents the ReplicaSet and Job lists. All rows have metadata. Vanished Pods and
// ownerless Pods are excluded. Not guessed from name prefixes.
export function workloadNames(
  pods: ResourceTable,
  parents: readonly ResourceTable[],
): Map<string, string> {
  const byUid = new Map(
    parents
      .flatMap(({ rows }) => rows)
      .map((row) => [
        text(record(record(row.object).metadata).uid),
        row.object,
      ]),
  )
  return new Map(
    pods.rows.flatMap((row) => {
      const owner = controllerOf(row.object)
      // A static Pod's owner is a Node, not a workload.
      if (!owner || owner.kind === "Node") return []
      const top = topOwner(owner, ({ uid }) => controllerOf(byUid.get(uid)))
      return [
        [
          text(record(record(row.object).metadata).uid),
          `${top.kind.toLowerCase()}/${top.name}`,
        ] as const,
      ]
    }),
  )
}

// Whether among Pod owners there is a kind to read to trace further up.
export const hasOwnerKind = (pods: ResourceTable, kind: string): boolean =>
  pods.rows.some((row) =>
    list(record(record(row.object).metadata).ownerReferences).some(
      (owner) => record(owner).kind === kind,
    ),
  )
