import { useEffect, useRef, useState } from "react"
import {
  heldRefusals,
  listOf,
  type Send,
} from "@/adapter/in/hooks/held-refusals"
import { type Progress, settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  type KindListState,
  kindReadError,
} from "@/adapter/in/hooks/useManagedBy"
import { useCollected } from "@/adapter/in/hooks/useRead"
import { errorMessage } from "@/domain/error-text"
import { ownersOf } from "@/domain/managed-by"
import { uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import { cappedNote } from "@/domain/read-note"
import {
  isSameKind,
  isSkippedGroup,
  kindKey,
  NAMESPACE_KIND,
  NODE_KIND,
  type RelatedRef,
  type ResourceKind,
  type ResourceRef,
  resourceRefOf,
  searchableKinds,
} from "@/domain/resource"
import {
  type Owned,
  ownerUidsOf,
  type Readiness,
  readinessOf,
  STATUS_FIELDS,
  TREE_LIMIT,
  treeBelow,
} from "@/domain/resource-tree"

// Upper limit on reading child statuses one at a time.
const STATUS_LIMIT = 100
// Upper limit on parent levels followed. Stops even if owner references form a loop.
const MAX_PARENTS = 5

export interface RelatedRow {
  ref: RelatedRef
  // The top parent is 1.
  level: number
  // The row of the open resource itself.
  current: boolean
  // null for rows whose status was not read or could not be read.
  readiness: Readiness | null
  // Reason the status could not be read. Empty for rows not read.
  problem: string
  // An owner of the starting object that does not go into the chain followed upward.
  aside?: boolean
}

export interface RelatedTree {
  rows: RelatedRow[]
  // What could not be read. custom means not all of the list of kinds could be read and only
  // built-in kinds were searched.
  unchecked: {
    what: string
    reason: string
    scope: "kind" | "group" | "custom"
  }[]
  // Text saying not everything could be read.
  notes: string[]
}

// Number of kinds searched, or children whose status has been read.
export interface RelatedProgress extends Progress {
  step: "kinds" | "status"
}

interface Reader {
  kinds: readonly ResourceKind[]
  kindList: KindListState
  send: Send
  list: (
    kind: ResourceKind,
    namespace: string | undefined,
  ) => ReturnType<DetailContext["api"]["readObjects"]>
  one: (
    ref: ResourceRef,
    fields: readonly string[],
  ) => ReturnType<DetailContext["api"]["readObject"]>
}

const refText = ({ kind, namespace, name }: ResourceRef) =>
  `${kindKey(kind)} ${namespace ?? ""} ${name}`

// Reads the parents and children of the open resource. Once stopped becomes true, what has not been
// sent is not sent.
async function loadRelated(
  target: ResourceRef,
  object: unknown,
  { kinds, kindList, send, list, one }: Reader,
  stopped: () => boolean,
  onProgress: (progress: RelatedProgress) => void,
): Promise<RelatedTree> {
  const unchecked: RelatedTree["unchecked"] = searchedFailures(kindList).map(
    ({ groupVersion, reason }) => ({
      what: groupVersion,
      reason,
      scope: "group",
    }),
  )
  if (kindList.unread)
    unchecked.push({
      what: "Custom resources and other kinds not built into the app",
      reason: kindList.error,
      scope: "custom",
    })
  const notes: string[] = []
  const uid = uidOf(object)

  // Parents. All owners of the starting object are shown, and above them follows the managing owner
  // (the first if none).
  const direct = (from: unknown) => {
    const { controller, references } = ownersOf(from)
    return controller ? [controller, ...references] : references
  }
  const status = (ref: RelatedRef, value: unknown) =>
    readinessOf(ref.group, ref.kind, value)
  const parent = async (
    owner: RelatedRef,
  ): Promise<{ row: Omit<RelatedRow, "level">; object: unknown }> => {
    const row = {
      ref: owner,
      current: false,
      readiness: null,
      problem: "",
    }
    const stop = (problem: string) => ({
      row: { ...row, problem },
      object: null,
    })
    const ref = resourceRefOf(kinds, owner)
    if (!ref)
      return stop(
        kindReadError(kindList, owner.group) ??
          `The cluster does not list the kind ${owner.kind}`,
      )
    const read = await send(`get ${refText(ref)}`, () =>
      one(ref, [...STATUS_FIELDS, "metadata/ownerReferences"]),
    )
    if (read.kind === "refused")
      return stop(read.code === 404 ? "Not found" : read.error)
    // Something recreated under the same name after disappearing is not the owner.
    if (uidOf(read.object) !== owner.uid)
      return stop(`A different ${owner.kind} with this name now exists`)
    const shown = { ...owner, namespace: ref.namespace }
    return {
      row: { ...row, ref: shown, readiness: status(owner, read.object) },
      // The upper owner's namespace is decided from this owner's location.
      object: read.object,
    }
  }
  const [main, ...others] = direct(object)
  const chain: Omit<RelatedRow, "level">[] = []
  const seen = new Set([uid])
  let next = main
  while (next && !stopped()) {
    if (chain.length === MAX_PARENTS) {
      notes.push(`Only ${MAX_PARENTS} parents are followed.`)
      break
    }
    if (seen.has(next.uid ?? "")) break
    seen.add(next.uid ?? "")
    const found = await parent(next)
    chain.unshift(found.row)
    // ownersOf takes the namespace from the referencing side's metadata, so the object read for the
    // owner needs a namespace. It is not among the requested fields, so the child's location is
    // carried over.
    const [above] = found.object
      ? direct({
          metadata: {
            ...(found.object as { metadata?: object }).metadata,
            namespace: next.namespace ?? undefined,
          },
        })
      : []
    next = above
  }
  const extra: Omit<RelatedRow, "level">[] = []
  for (const owner of others) {
    if (stopped()) break
    // Those also above the managing owner are already listed.
    if (seen.has(owner.uid ?? "")) continue
    seen.add(owner.uid ?? "")
    extra.push({ ...(await parent(owner)).row, aside: true })
  }

  // Children. Children of a namespaced owner are only in the same namespace; children of a
  // cluster-scoped owner are in all namespaces.
  const namespace = target.namespace ?? undefined
  const searched = searchableKinds(kinds).filter(
    (kind) => namespace === undefined || kind.namespaced,
  )
  const results = await settleLimited(
    searched.map(
      (kind) => () =>
        send(listOf(kind, namespace ?? ""), () => list(kind, namespace)),
    ),
    stopped,
    undefined,
    (progress) => onProgress({ ...progress, step: "kinds" }),
  )
  const owned: Owned[] = []
  results.forEach((result, at) => {
    const kind = searched[at]
    const read = result.status === "fulfilled" ? result.value : null
    if (!read || read.kind === "refused") {
      const reason = read
        ? read.error
        : errorMessage((result as PromiseRejectedResult).reason)
      unchecked.push({ what: kind.label, reason, scope: "kind" })
      return
    }
    if (read.table.truncated) notes.push(cappedNote(`${kind.kind} resources`))
    for (const row of read.table.rows) {
      const owners = ownerUidsOf(row.object)
      // Even if owner references form a loop, what was listed as a parent is not duplicated as a
      // child.
      if (owners.length === 0 || seen.has(uidOf(row.object))) continue
      owned.push({
        owners,
        ref: {
          group: kind.group,
          kind: kind.kind,
          namespace: row.namespace,
          name: row.name,
          uid: uidOf(row.object),
        },
      })
    }
  })
  const { entries, omitted } = treeBelow(uid, owned)
  if (omitted)
    notes.push(`Only the first ${plural(TREE_LIMIT, "resource")} are shown.`)
  if (entries.length > STATUS_LIMIT)
    notes.push(`Status was read for the first ${STATUS_LIMIT} resources.`)

  // Reads only the children found.
  const statuses = await settleLimited(
    entries.slice(0, STATUS_LIMIT).map(({ ref }) => async () => {
      const found = resourceRefOf(kinds, ref)
      if (!found) return { readiness: null, problem: "" }
      const read = await send(`get ${refText(found)}`, () =>
        one(found, STATUS_FIELDS),
      )
      if (read.kind === "refused")
        return {
          readiness: null,
          problem: read.code === 404 ? "No longer exists" : read.error,
        }
      return uidOf(read.object) === ref.uid
        ? { readiness: status(ref, read.object), problem: "" }
        : { readiness: null, problem: "Recreated since it was listed" }
    }),
    stopped,
    undefined,
    (progress) => onProgress({ ...progress, step: "status" }),
  )

  const depth = chain.length + 1
  const current: Omit<RelatedRow, "level"> = {
    ref: {
      group: target.kind.group,
      kind: target.kind.kind,
      namespace: target.namespace,
      name: target.name,
      uid,
    },
    current: true,
    readiness: readinessOf(target.kind.group, target.kind.kind, object),
    problem: "",
  }
  return {
    rows: [
      // Placed after the chain, they would look like its children.
      ...extra.map((row) => ({ ...row, level: 1 })),
      ...chain.map((row, at) => ({ ...row, level: at + 1 })),
      { ...current, level: depth },
      ...entries.map(({ ref, depth: below }, at) => {
        const result = statuses[at]
        return {
          ref,
          level: depth + below,
          current: false,
          ...(result?.status === "fulfilled"
            ? result.value
            : {
                readiness: null,
                problem: result ? errorMessage(result.reason) : "",
              }),
        }
      }),
    ],
    unchecked,
    notes,
  }
}

// Groups whose kinds could not be read, which would have been searched if read.
const searchedFailures = ({ failed }: KindListState) =>
  failed.filter(({ groupVersion }) => !isSkippedGroup(groupVersion))

interface Held {
  key: string
  value: RelatedTree | null
  error: string
}

// Tree of the Related tab. Read only once when the tab is opened, and not re-read when switching
// back and forth (re-read on Refresh or reconnect). If the tab is left mid-read, the rest is not
// sent and it is re-read on return. null for kinds it does not apply to (Node and Namespace).
export function useRelated({
  api,
  connectionId,
  target,
  object,
  kinds,
  kindList,
  tab,
  visible,
  reconnects,
  refusals,
  brief,
}: DetailContext) {
  const uid = uidOf(object)
  const eligible =
    uid !== "" &&
    !isSameKind(target.kind, NODE_KIND) &&
    !isSameKind(target.kind, NAMESPACE_KIND)
  const key = `${connectionId}/${uid}/${reconnects}`
  const [asks, setAsks] = useState(0)
  const { join, release } = useCollected()
  const [held, setHeld] = useState<Held>({ key: "", value: null, error: "" })
  // The round that finished reading. The same round is not re-read.
  const done = useRef("")
  // Reads after waiting for the list of kinds.
  const wanted =
    eligible &&
    tab === "related" &&
    visible &&
    (!kindList.unread || kindList.error !== "")
  // When the searchable kinds change (when the list of kinds, or groups that could not be read, are
  // read later), re-reads.
  const missing = kindList.unread
    ? "all"
    : searchedFailures(kindList)
        .map(({ groupVersion }) => groupVersion)
        .join(",")
  const mark = `${key} ${asks} ${missing}`
  const [reading, setReading] = useState(false)
  const [progress, setProgress] = useState<RelatedProgress | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: reads only when the reason to read (wanted and mark) changes
  useEffect(() => {
    if (!wanted || done.current === mark) {
      release()
      return
    }
    let stopped = false
    setReading(true)
    setProgress(null)
    const finish = (change: Omit<Held, "key">) => {
      if (stopped) return
      done.current = mark
      setReading(false)
      release()
      setHeld({ key, ...change })
    }
    const send = heldRefusals(refusals, reconnects)
    loadRelated(
      target,
      object,
      {
        kinds,
        kindList,
        send,
        list: (kind, namespace) =>
          api.readObjects(connectionId, kind, {
            namespace,
            fields: ["metadata/uid", "metadata/ownerReferences"],
          }),
        one: (ref, fields) => api.readObject(connectionId, ref, fields),
      },
      () => stopped,
      (next) => {
        if (!stopped) setProgress(next)
      },
    ).then(
      (value) => finish({ value, error: "" }),
      (cause) => finish({ value: null, error: errorMessage(cause) }),
    )
    return () => {
      stopped = true
      setReading(false)
    }
  }, [wanted, mark])

  if (!eligible) return null
  const value = held.key === key ? held.value : null
  return {
    value: value && {
      ...value,
      rows: value.rows.map((row) => ({ ...row, problem: brief(row.problem) })),
      unchecked: value.unchecked.map((entry) => ({
        ...entry,
        reason: brief(entry.reason),
      })),
    },
    error: held.key === key ? brief(held.error) : "",
    loading: reading || (wanted && held.key !== key),
    progress: reading ? progress : null,
    refresh: () => {
      refusals.clear()
      join()
      setAsks((count) => count + 1)
    },
  }
}
