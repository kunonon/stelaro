import { useMemo } from "react"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  APPLICATION_FIELDS,
  argoCdManagers,
  CHECKING_MANAGERS,
  cluesOf,
  FLUX_FIELDS,
  FLUX_HELM_RELEASE,
  FLUX_KUSTOMIZATION,
  helmManager,
  helmReleaseManager,
  kustomizationManager,
  type ManagedBy,
  type Manager,
  type ManagerClues,
  managedByLines,
  managedBySummary,
  OWNER_FIELDS,
  ownersOf,
  type Subject,
  subjectOf,
} from "@/domain/managed-by"
import { uidOf } from "@/domain/overview"
import {
  APPLICATION_KIND,
  isSameKind,
  type KindFailure,
  kindKey,
  type LinkedText,
  type RelatedRef,
  type ResourceKind,
  type ResourceTable,
  resourceRefOf,
} from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

// Upper limit on the levels of owners followed.
const MAX_OWNERS = 5

// State of the list of kinds in the cluster. When a kind is not found, distinguishes not installed
// from not read.
export interface KindListState {
  // Whether the list has never been read.
  unread: boolean
  // Reason the list could not be read. Empty while re-reading.
  error: string
  // Groups whose kinds could not be read.
  failed: readonly KindFailure[]
}

// Reason the kinds of the group could not be read. null if read (if not found, it is not
// installed).
export function kindReadError(
  { unread, error, failed }: KindListState,
  group: string,
): string | null {
  if (unread) return error || "the list of kinds is not read yet"
  return (
    failed.find(({ groupVersion }) => groupVersion.split("/")[0] === group)
      ?.reason ?? null
  )
}

export interface ManagedBySection {
  // Whether the targets have been read. Until then, holds the owner known from the opened resource
  // alone.
  checking: boolean
  value: ManagedBy
  // Lines shown in the overview.
  lines: LinkedText[]
  // The one line shown in the YAML tab. null if there is nothing to show.
  summary: LinkedText | null
  refresh: () => void
}

// Text about what may revert the change, attached to the question confirming a change.
export const managerNotes = (managedBy: ManagedBySection | null): string[] =>
  !managedBy
    ? []
    : managedBy.checking
      ? [CHECKING_MANAGERS]
      : managedBy.summary
        ? [managedBy.summary.map(({ text }) => text).join("")]
        : []

// What may revert changes. Read only once, while the overview, YAML or Revisions tab is shown, or
// when a header action asks about a change. Revisions is also used by the rollback screen opened
// from the tab, so it reads even while hidden under a work screen. With neither clues nor an owner,
// returns null without sending a single request.
export function useManagedBy({
  api,
  connectionId,
  object,
  kinds,
  kindList,
  live,
  yamlLive,
  tab,
  active,
  visible,
  asked,
  reconnects,
  refusals,
  brief,
}: DetailContext): ManagedBySection | null {
  const start = useMemo(() => {
    const { controller, references } = ownersOf(object)
    // If there is an owner controller, the resource's own marks are not used (a Deployment's
    // annotations are copied to the ReplicaSet).
    const clues = controller ? null : cluesOf(object)
    return { subject: subjectOf(object), controller, references, clues }
  }, [object])
  const { controller, references, clues } = start
  const kindsKey = useMemo(() => kinds.map(kindKey).join(), [kinds])
  // Does not read while waiting for the list result. Once it is known that it could not be read,
  // proceeds and adds the reason.
  const waiting = kindList.unread && !kindList.error

  // One failure does not discard the other results, and a refused target is not resent until
  // Refresh or a reconnect.
  const send = heldRefusals(refusals, reconnects)

  const reader: Reader = {
    kinds,
    kindError: (group) => kindReadError(kindList, group),
    one: (kind, namespace, name, fields) =>
      send(`get ${kindKey(kind)} ${namespace} ${name}`, () =>
        api.readObject(connectionId, { kind, namespace, name }, fields),
      ),
    many: (kind, namespace, fieldSelector, fields) =>
      send(`list ${kindKey(kind)} ${namespace} ${fieldSelector}`, () =>
        api.readObjects(connectionId, kind, {
          ...(namespace !== null && { namespace }),
          fieldSelector,
          fields,
        }),
      ),
  }
  const find = async (): Promise<ReadOutcome<{ managedBy: ManagedBy }>> => ({
    kind: "read",
    readAt: Date.now(),
    managedBy: await findManagers(start, reader),
  })

  const wanted = controller !== null || clues !== null
  const { value, refresh } = useRead(wanted && !waiting ? find : null, {
    // When the list of kinds changes, checks again for targets that were not found.
    key: JSON.stringify([
      connectionId,
      uidOf(object),
      start,
      kindList,
      kindsKey,
    ]),
    every: "open",
    active:
      live || yamlLive || (visible && asked) || (tab === "revisions" && active),
    reloads: reconnects,
  })

  if (!wanted && references.length === 0) return null
  const found = value?.managedBy ?? {
    owners: controller ? [controller] : [],
    references,
    managers: [],
    unknown: [],
  }
  const managedBy = {
    ...found,
    unknown: found.unknown.map(({ what, reason }) => ({
      what,
      reason: brief(reason),
    })),
  }
  return {
    checking: wanted && value === null,
    value: managedBy,
    lines: managedByLines(managedBy),
    summary: managedBySummary(managedBy),
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

interface Reader {
  kinds: readonly ResourceKind[]
  kindError: (group: string) => string | null
  one: (
    kind: ResourceKind,
    namespace: string | null,
    name: string,
    fields: readonly string[],
  ) => Promise<ReadOutcome<{ object: unknown }>>
  many: (
    kind: ResourceKind,
    namespace: string | null,
    fieldSelector: string,
    fields: readonly string[],
  ) => Promise<ReadOutcome<{ table: ResourceTable }>>
}

interface Start {
  subject: Subject
  controller: RelatedRef | null
  references: RelatedRef[]
  clues: ManagerClues | null
}

// Follows owners upward and determines the manager from the clues on the top resource. Targets that
// could not be read go into unknown, and the other results are shown.
async function findManagers(start: Start, reader: Reader): Promise<ManagedBy> {
  const owners: RelatedRef[] = []
  const unknown: ManagedBy["unknown"] = []
  let { subject, clues, controller: next } = start
  while (next !== null) {
    const owner: RelatedRef = next
    const stop = (reason: string) => {
      unknown.push({
        what: `Could not check what manages ${owner.kind} ${owner.name}`,
        reason,
      })
      clues = null
    }
    if (owners.length === MAX_OWNERS) {
      stop(`only ${MAX_OWNERS} owners are followed`)
      break
    }
    owners.push(owner)
    const ref = resourceRefOf(reader.kinds, owner)
    if (ref === null) {
      stop(
        reader.kindError(owner.group) ??
          `the cluster does not list the kind ${owner.kind}`,
      )
      break
    }
    const read = await reader.one(
      ref.kind,
      ref.namespace,
      ref.name,
      OWNER_FIELDS,
    )
    if (read.kind === "refused") {
      stop(read.error)
      break
    }
    // Something recreated under the same name after disappearing is not the owner.
    if (uidOf(read.object) !== owner.uid) {
      stop(`a different ${owner.kind} with this name now exists`)
      break
    }
    subject = subjectOf(read.object)
    next = ownersOf(read.object).controller
    clues = next === null ? cluesOf(read.object) : null
  }

  // One Flux object. If it does not exist (404), takes it that only the label remains.
  const flux = async (
    type: { group: string; kind: string },
    clue: { namespace: string; name: string },
  ): Promise<unknown> => {
    const fail = (reason: string) => {
      unknown.push({
        what: `Could not check Flux ${type.kind} ${clue.namespace}/${clue.name}`,
        reason,
      })
      return null
    }
    const ref = resourceRefOf(reader.kinds, { ...type, ...clue })
    if (ref === null) {
      const reason = reader.kindError(type.group)
      return reason === null ? null : fail(reason)
    }
    const read = await reader.one(
      ref.kind,
      ref.namespace,
      ref.name,
      FLUX_FIELDS,
    )
    if (read.kind === "read") return read.object
    return read.code === 404 ? null : fail(read.error)
  }
  const argoCd = async (
    clue: NonNullable<ManagerClues["argoCd"]>,
  ): Promise<unknown[]> => {
    const fail = (reason: string) => {
      unknown.push({ what: "Could not check Argo CD applications", reason })
      return []
    }
    const kind = reader.kinds.find((found) =>
      isSameKind(found, APPLICATION_KIND),
    )
    if (!kind) {
      const reason = reader.kindError(APPLICATION_KIND.group)
      return reason === null ? [] : fail(reason)
    }
    // The annotation does not record the namespace of Argo CD itself, so looks in all namespaces,
    // filtered by name.
    const read = await reader.many(
      kind,
      clue.namespace,
      `metadata.name=${clue.name}`,
      APPLICATION_FIELDS,
    )
    return read.kind === "read"
      ? read.table.rows.map((row) => row.object)
      : fail(read.error)
  }

  const managers: Manager[] = []
  if (clues !== null) {
    const { argoCd: app, fluxKustomization, fluxHelmRelease, helm } = clues
    const [applications, kustomization, release] = await Promise.all([
      app && argoCd(app),
      fluxKustomization && flux(FLUX_KUSTOMIZATION, fluxKustomization),
      fluxHelmRelease && flux(FLUX_HELM_RELEASE, fluxHelmRelease),
    ])
    if (app) managers.push(...argoCdManagers(app, subject, applications ?? []))
    if (fluxKustomization)
      managers.push(
        kustomizationManager(fluxKustomization, subject, kustomization),
      )
    const helmRelease =
      fluxHelmRelease &&
      helmReleaseManager(fluxHelmRelease, helm, subject, release)
    if (helmRelease) managers.push(helmRelease)
    // When a HelmRelease is found, the same release is not listed twice.
    if (helm && !helmRelease?.confirmed) managers.push(helmManager(helm))
  }
  return { owners, references: start.references, managers, unknown }
}
