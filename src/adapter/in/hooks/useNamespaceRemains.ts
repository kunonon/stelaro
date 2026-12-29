import { useState } from "react"
import {
  heldRefusals,
  listOf,
  type Send,
  sendAlways,
} from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { record } from "@/domain/json"
import { isSecretKind } from "@/domain/manifest"
import {
  REMAINS_FIELDS,
  type RemainingKind,
  type RemainingObject,
  remainingContent,
  remainingObjects,
} from "@/domain/namespace-remains"
import { uidOf } from "@/domain/overview"
import {
  isSameKind,
  kindKey,
  NAMESPACE_KIND,
  type ResourceKind,
} from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

type Found = RemainingKind & { kind: ResourceKind }

interface KindObjects {
  objects: RemainingObject[]
  // Reason it could not be read. Empty if read.
  error: string
  truncated: boolean
  // Time read. null if unreadable.
  readAt: number | null
}

// "What is still here" of a Namespace being deleted. Reads only the kinds the Conditions listed.
// Finalizers come off without changing counts, so re-reads every 60 seconds regardless of counts
// (refused kinds are not re-read). Secrets are not read, even if counted, until "Include Secrets"
// is clicked.
export function useNamespaceRemains({
  api,
  connectionId,
  target,
  object,
  kinds,
  kindList,
  live,
  reconnects,
  refusals,
  isOpen,
  brief,
}: DetailContext) {
  const shown =
    isSameKind(target.kind, NAMESPACE_KIND) &&
    !!record(record(object).metadata).deletionTimestamp
  const content = shown ? remainingContent(object) : null
  const found = (content?.kinds ?? []).map((entry) => ({
    ...entry,
    kind: kinds.find(
      (kind) => kind.group === entry.group && kind.plural === entry.resource,
    ),
  }))
  const known = found.filter((entry): entry is Found => !!entry.kind)
  const listed = known.filter(({ kind }) => !isSecretKind(kind))
  const secret = known.find(({ kind }) => isSecretKind(kind))
  const open = shown && isOpen("remains", true)
  const slot = `${connectionId}/${uidOf(object)}/${reconnects}`
  // Number of times the kinds listed by the Conditions have grown. Reads the added kinds too while
  // keeping the shown results.
  const names = listed.map(({ kind }) => kindKey(kind)).sort()
  const [asked, setAsked] = useState({ names, grown: 0 })
  if (names.join() !== asked.names.join())
    setAsked({
      names,
      grown:
        asked.grown +
        (names.every((name) => asked.names.includes(name)) ? 0 : 1),
    })
  // Number of times the Secret result was discarded by a Refresh while off screen.
  const [drops, setDrops] = useState(0)

  const readKind = async (
    { kind }: Found,
    send: Send,
  ): Promise<KindObjects> => {
    const outcome = await send(listOf(kind, target.name), () =>
      api.readObjects(connectionId, kind, {
        namespace: target.name,
        fields: REMAINS_FIELDS,
      }),
    )
    return outcome.kind === "read"
      ? {
          objects: remainingObjects(outcome.table),
          error: "",
          truncated: outcome.table.truncated,
          readAt: outcome.readAt,
        }
      : { objects: [], error: outcome.error, truncated: false, readAt: null }
  }

  const read = useRead(
    open && listed.length > 0
      ? async (): Promise<
          ReadOutcome<{ results: Map<string, KindObjects> }>
        > => {
          const send = heldRefusals(refusals, reconnects)
          const results = new Map<string, KindObjects>()
          for (const entry of listed)
            results.set(
              `${entry.resource}.${entry.group}`,
              await readKind(entry, send),
            )
          return { kind: "read", readAt: Date.now(), results }
        }
      : null,
    {
      key: slot,
      every: "60s",
      active: live,
      reloads: reconnects + asked.grown,
    },
  )
  // Secrets only when clicked. When the count changes, returns to before the click.
  const secrets = useRead(
    open && secret
      ? async (): Promise<ReadOutcome<{ result: KindObjects }>> => {
          // It is a read on click, so remembered refusals are not used.
          const result = await readKind(secret, sendAlways)
          return { kind: "read", readAt: Date.now(), result }
        }
      : null,
    { key: `${slot}/${secret?.count}/${drops}`, every: "press", active: live },
  )
  if (!shown) return null

  const results = found.map((entry) => {
    const id = `${entry.resource}.${entry.group}`
    const secretKind = !!entry.kind && isSecretKind(entry.kind)
    return {
      ...entry,
      id,
      secret: secretKind,
      result: secretKind
        ? (secrets.value?.result ?? null)
        : (read.value?.results.get(id) ?? null),
    }
  })
  const times = results.flatMap(({ result }) => result?.readAt ?? [])
  return {
    namespace: target.name,
    // Nothing has been reported yet.
    reported: content !== null,
    messages: content?.messages ?? [],
    kinds: results.map(({ result, ...entry }) => ({
      ...entry,
      result: result && { ...result, error: brief(result.error) },
    })),
    reading: (read.loading && !read.value) || secrets.loading,
    // The oldest time among the shown results.
    readAt: times.length > 0 ? Math.min(...times) : null,
    // Button that reads Secrets. Not shown while reading or after a successful read (when refused,
    // it can be clicked again).
    includeSecrets:
      secret &&
      !secrets.loading &&
      (!secrets.value || secrets.value.result.error)
        ? secrets.refresh
        : null,
    kindsUnread: kindList.unread,
    // The reason, if the list of kinds has not been read.
    kindsError: kindList.unread ? brief(kindList.error) : "",
    refresh: () => {
      refusals.clear()
      read.refresh()
      // When requested while shown, also re-reads the Secrets already read. If not shown, returns
      // to before the click.
      if (!open || !live) setDrops((count) => count + 1)
      else if (secrets.value) secrets.refresh()
    },
  }
}

export type NamespaceRemainsValue = NonNullable<
  ReturnType<typeof useNamespaceRemains>
>
