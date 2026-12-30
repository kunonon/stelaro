import { useMemo, useState } from "react"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { readUsers } from "@/adapter/in/hooks/read-users"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { claimStage } from "@/domain/claim-expansion"
import { type FreshnessLine, podsFreshness } from "@/domain/config-freshness"
import { record } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import { cappedNote, unreadNote } from "@/domain/read-note"
import {
  checkedNote,
  needsRestart,
  noUsersNote,
  type ReferenceUser,
  USED_KINDS,
  type UsedTarget,
  uncheckedNotes,
  usersOf,
} from "@/domain/reference-users"
import { keysText, TEMPLATE_KINDS, whereText } from "@/domain/references"
import { POD_KIND, type RelatedRef, type ResourceKind } from "@/domain/resource"

const STATEFUL_SETS = "StatefulSets"

// One row of the Used by table.
export interface UsedByLine {
  key: string
  label: string
  target: RelatedRef
  note: string
  where: string
  keys: string
  effect: string
  freshness: FreshnessLine[]
}

// A workload that reads the changed value if restarted.
export interface RestartCandidate {
  kind: ResourceKind
  name: string
  uid: string
  // Whether there is a container that started before the last write.
  stale: boolean
}

const targetOf = ({
  kind,
  name,
}: DetailContext["target"]): UsedTarget | null => {
  const used =
    kind.group === "" && USED_KINDS.find((used) => used === kind.kind)
  return used ? { kind: used, name } : null
}

// What is using a ConfigMap, Secret, PVC or ServiceAccount. null for other kinds.
// There is no API that follows references backwards, so the lists in the same namespace are read
// only once when opened.
export function useUsedBy({
  api,
  connectionId,
  target: resource,
  object,
  live,
  tab,
  visible,
  reconnects,
  refusals,
  isOpen,
  brief,
}: DetailContext) {
  const target = useMemo(() => targetOf(resource), [resource])
  const namespace = resource.namespace ?? ""
  const isSecret = target?.kind === "Secret"
  // The Secret's Access tab also uses the same Pod list. It reads even with Used by closed.
  // Once opened, the read condition is not reverted, so that moving between tabs does not re-read
  // each time.
  const accessLive = isSecret && visible && tab === "access"
  const [accessShown, setAccessShown] = useState(false)
  if (accessLive && !accessShown) setAccessShown(true)
  // Re-read when it is recreated and the uid changes. Access reads without waiting for the body, so
  // the first arrival of the body is not treated as a change.
  const uid = uidOf(object)
  const [firstUid, setFirstUid] = useState(uid)
  if (uid && !firstUid) setFirstUid(uid)
  // For a PVC, the Storage section receives the Pods using it and the StatefulSet templates from
  // here.
  // The reason for the state and the resize stage depend on whether Pods exist, so re-read when the
  // state advances (except when the body first arrives).
  const isClaim = target?.kind === "PersistentVolumeClaim"
  const stage = isClaim && object !== null ? claimStage(object) : ""
  const [seen, setSeen] = useState({ stage, turns: 0 })
  if (seen.stage !== stage)
    setSeen({ stage, turns: seen.turns + (seen.stage ? 1 : 0) })
  const { value, loading, readAt, refresh } = useRead(
    target &&
      (isOpen("used-by", true) ||
        accessShown ||
        (isClaim && isOpen("storage", true)))
      ? async () => {
          return {
            kind: "read" as const,
            ...(await readUsers(
              api,
              heldRefusals(refusals, reconnects),
              connectionId,
              namespace,
              { secret: isSecret },
            )),
          }
        }
      : null,
    {
      key: JSON.stringify([
        connectionId,
        uid === firstUid ? "" : uid,
        namespace,
      ]),
      every: "open",
      // The Secret body is not needed for the Access answer. Show it even without permission to
      // read the body.
      active: (live && object !== null) || accessLive,
      reloads: reconnects + seen.turns,
    },
  )
  const users = useMemo(
    () => (value && target ? usersOf(target, value.lists) : null),
    [value, target],
  )
  const hasValues = target?.kind === "ConfigMap" || isSecret
  // The startup comparison is heavy with many Pods, so it is not computed on every render.
  const lines = useMemo(() => {
    if (!target || !users) return null
    const lineOf = (user: ReferenceUser, at: number): UsedByLine => {
      const { owner, read, uses, note, effect, pods } = user
      return {
        key: `${owner.uid}/${at}`,
        label: `${owner.kind}/${owner.name}${
          read ? "" : ` (${pods.length} ${pods.length === 1 ? "Pod" : "Pods"})`
        }`,
        target: {
          group: owner.group,
          kind: owner.kind,
          namespace,
          name: owner.name,
        },
        note,
        where: whereText(uses),
        keys: keysText(uses),
        effect,
        freshness: hasValues
          ? podsFreshness(target, uses, { owned: pods }, object)
          : [],
      }
    }
    return users.map(lineOf)
  }, [users, target, namespace, hasValues, object])
  // The same workload may split into two rows by how it uses it.
  const restartable = useMemo(() => {
    const found = new Map<string, RestartCandidate>()
    for (const [at, user] of (users ?? []).entries()) {
      const kind = TEMPLATE_KINDS.find(({ kind }) => kind === user.owner.kind)
      if (!kind || !needsRestart(user)) continue
      const { uid, name } = user.owner
      const stale = lines?.[at].freshness.some(({ stale }) => stale) ?? false
      found.set(uid, {
        kind,
        name,
        uid,
        stale: stale || found.get(uid)?.stale === true,
      })
    }
    return [...found.values()]
  }, [users, lines])
  if (!target) return null

  const failed = (value?.failed ?? []).map((entry) => ({
    ...entry,
    reason: brief(entry.reason),
  }))
  const detail = failed.find((entry) => entry.detail !== "")?.detail
  const capped = value?.capped ?? []
  // The sentence saying it could not be read or was cut off at the limit. Empty if everything was
  // read.
  const gapOf = (what: string) => {
    const entry = failed.find((entry) => entry.what === what)
    if (entry)
      return unreadNote(what, entry.detail ? brief(entry.detail) : entry.reason)
    return capped.includes(what) ? cappedNote(what) : ""
  }
  const partial = failed.length > 0 || capped.length > 0
  // When there is not a single item, the empty sentence states the range examined.
  const checked =
    value && (partial || lines?.length)
      ? checkedNote(
          value.checked,
          TEMPLATE_KINDS.map(({ label }) => label),
        )
      : ""
  return {
    lines,
    restartable,
    // The Pods read. null until read.
    pods: value?.lists.pods ?? null,
    podsNote: gapOf(POD_KIND.label),
    // The workloads read. null until read.
    workloads: value?.lists.workloads ?? null,
    statefulSetsNote: gapOf(STATEFUL_SETS),
    // The number of users, not table rows.
    count: new Set(users?.map(({ owner }) => owner.uid)).size,
    loading,
    readAt,
    hasValues,
    immutable: hasValues && record(object).immutable === true,
    empty: noUsersNote(target, partial),
    notes: [
      ...(checked ? [checked] : []),
      ...capped.map((what) => cappedNote(what)),
      ...uncheckedNotes(target, failed),
      ...(detail ? [brief(detail)] : []),
    ],
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

export type UsedBySection = NonNullable<ReturnType<typeof useUsedBy>>
