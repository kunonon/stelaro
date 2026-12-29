import { useMemo, useState } from "react"
import {
  heldRefusals,
  listOf,
  type Send,
  sendAlways,
} from "@/adapter/in/hooks/held-refusals"
import { type Progress, settleLimited } from "@/adapter/in/hooks/read-scoped"
import { useConnectedTabs } from "@/adapter/in/hooks/useConnectedTabs"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import {
  type FreshnessLine,
  podFreshness,
  podsFreshness,
} from "@/domain/config-freshness"
import { environmentOf } from "@/domain/environment"
import { list, record, text } from "@/domain/json"
import { type LastWrite, lastWriteOf } from "@/domain/managed-fields"
import { podQueryOf, uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import { podReason } from "@/domain/pod-trouble"
import { pullCoverage } from "@/domain/pull-registries"
import { cappedNote } from "@/domain/read-note"
import {
  accountPulls,
  CHECK_FIELDS,
  type Check,
  claimTemplatesOf,
  isEphemeralClaim,
  isFinished,
  isGeneratedClaim,
  isPullFailing,
  keysText,
  lacksPulls,
  POD_REFERENCE_FIELDS,
  podSpecOf,
  REFERENCE_KINDS,
  type ReferenceKind,
  type ReferenceRow,
  type ReferenceStatus,
  type ReferenceUse,
  referenceContainersOf,
  referenceKey,
  referenceRows,
  referenceStatus,
  referencesOf,
  referenceTarget,
  whereLines,
} from "@/domain/references"
import {
  isSameKind,
  POD_KIND,
  type RelatedRef,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

export type Checks = Record<string, Check & { detail?: string }>
type Named = Pick<ReferenceUse, "kind" | "name">

// One row of the References table.
export interface ReferenceLine {
  key: string
  label: string
  // What to open. null while checking another target, so that objects in another cluster are not
  // opened.
  target: RelatedRef | null
  // Text added below the name.
  note: string
  keys: string
  where: string[]
  status: ReferenceStatus
  lastWrite: LastWrite | null
  freshness: FreshnessLine[]
}

const UNCHECKED: Check = { state: "unchecked" }

// The long 403 text is not put in the table, but shown once below it (detail).
function checkOf<T>(
  outcome: ReadOutcome<T>,
  found: (value: T) => Check,
): Check & { detail?: string } {
  if (outcome.kind === "read") return found(outcome)
  if (outcome.code === 404) return { state: "missing" }
  return outcome.code === 403
    ? { state: "unknown", reason: "forbidden", detail: outcome.error }
    : { state: "unknown", reason: outcome.error }
}

const isNotSecret = <T extends Named>(
  reference: T,
): reference is T & { kind: Exclude<ReferenceKind, "Secret"> } =>
  reference.kind !== "Secret"

// Returns the results keyed by the target's kind and name. Failures are reasons per target, so the
// whole does not fail.
async function checkEach<T extends Named>(
  references: readonly T[],
  check: (reference: T) => Promise<Check>,
  onProgress?: (progress: Progress) => void,
): Promise<Checks> {
  const results = await settleLimited(
    references.map((reference) => () => check(reference)),
    undefined,
    undefined,
    onProgress,
  )
  return Object.fromEntries(
    results.map((result, at) => [
      referenceKey(references[at]),
      result.status === "fulfilled"
        ? result.value
        : { state: "unknown", reason: String(result.reason) },
    ]),
  )
}

// Reads the references other than Secrets one at a time. Only readSecrets reads Secrets.
export async function readOthers(
  api: Pick<ClusterApi, "readObject">,
  send: Send,
  connectionId: string,
  namespace: string,
  references: readonly Named[],
): Promise<Checks> {
  const read = (
    kind: Exclude<ReferenceKind, "Secret">,
    name: string,
  ): Promise<ReadOutcome<{ object: unknown }>> => {
    const resource = REFERENCE_KINDS[kind]
    const scope = resource.namespaced ? namespace : null
    return send(`reference ${kind} ${scope} ${name}`, () =>
      api.readObject(
        connectionId,
        { kind: resource, namespace: scope, name },
        CHECK_FIELDS[kind],
      ),
    )
  }
  return checkEach(
    references.filter(isNotSecret),
    async ({ kind, name }): Promise<Check> => {
      const check = checkOf(await read(kind, name), ({ object }) => ({
        state: "found",
        object,
      }))
      if (kind !== "PersistentVolumeClaim" || check.state !== "found")
        return check
      const { status, spec } = record(check.object)
      const storageClass = text(record(spec).storageClassName)
      if (record(status).phase !== "Pending" || !storageClass) return check
      // With a StorageClass that waits for the first Pod, Pending is not a fault. If it cannot be
      // read, shows only Pending.
      const found = await read("StorageClass", storageClass)
      return {
        ...check,
        waitsForPod:
          found.kind === "read" &&
          record(found.object).volumeBindingMode === "WaitForFirstConsumer",
      }
    },
  )
}

export const readSecrets = (
  api: Pick<ClusterApi, "readSecret">,
  connectionId: string,
  namespace: string,
  references: readonly Named[],
  onProgress?: (progress: Progress) => void,
): Promise<Checks> =>
  checkEach(
    references.filter(({ kind }) => kind === "Secret"),
    async ({ name }) =>
      checkOf(
        await sendAlways("", () =>
          api.readSecret(connectionId, namespace, name),
        ),
        ({ object, registries }) => ({ state: "found", object, registries }),
      ),
    onProgress,
  )

// Checks only whether the Secret exists and has the keys used. Does not receive the names of other
// keys either.
const checkSecrets = (
  api: Pick<ClusterApi, "checkSecret">,
  send: Send,
  connectionId: string,
  namespace: string,
  rows: readonly ReferenceRow[],
): Promise<Checks> =>
  checkEach(
    rows.filter(({ kind }) => kind === "Secret"),
    async ({ name, uses }) => {
      const keys = [
        ...new Set(uses.flatMap(({ key }) => (key === null ? [] : [key]))),
      ]
      return checkOf(
        await send(`reference Secret ${namespace} ${name}`, () =>
          api.checkSecret(connectionId, namespace, name, keys),
        ),
        ({ missing }) => ({
          state: "found",
          object: {
            data: Object.fromEntries(
              keys
                .filter((key) => !missing.includes(key))
                .map((key) => [key, null]),
            ),
          },
        }),
      )
    },
  )

// Checks reference rows one at a time, including Secrets. For Secrets, receives only whether the
// keys used are present.
export const checkRows = async (
  api: Pick<ClusterApi, "readObject" | "checkSecret">,
  send: Send,
  connectionId: string,
  namespace: string,
  rows: readonly ReferenceRow[],
): Promise<Checks> => ({
  ...(await readOthers(api, send, connectionId, namespace, rows)),
  ...(await checkSecrets(api, send, connectionId, namespace, rows)),
})

// Checks right now what one Pod definition (the object's template) references, including Secrets.
// It is for a screen the user clicked to open, so it also rechecks targets refused with 403 before
// (permissions can differ by name). Looks on the assumption that a Pod is about to be created.
// Lists missing and undeterminable items first.
export async function checkReferences(
  api: Pick<ClusterApi, "readObject" | "checkSecret">,
  connectionId: string,
  namespace: string,
  object: unknown,
): Promise<Pick<ReferenceLine, "key" | "keys" | "where" | "status">[]> {
  // PVCs created together with the Pod are naturally not there yet.
  const uses = referencesOf(object).filter(
    (use) => !isGeneratedClaim(object, use),
  )
  const spec = podSpecOf(object)
  const several = spec !== null && referenceContainersOf(spec).length > 1
  const others = await readOthers(
    api,
    sendAlways,
    connectionId,
    namespace,
    referenceRows(uses),
  )
  // For pull Secrets that cannot be checked because permissions are unknown, the ServiceAccount row
  // shows the reason.
  const { rows } = rowsWith(uses, false, others, [])
  const checks = {
    ...others,
    ...(await checkSecrets(api, sendAlways, connectionId, namespace, rows)),
  }
  const rank = ({ status }: { status: ReferenceStatus }) =>
    status.problem
      ? 0
      : status.found
        ? 3
        : status.text.startsWith("Can't")
          ? 2
          : 1
  return rows
    .map((row) => ({
      key: referenceKey(row),
      keys: keysText(row.uses),
      where: whereLines(row.uses, several),
      status: referenceStatus(row, checks[referenceKey(row)] ?? UNCHECKED, {
        // Even without the pull Secret, pulling may work.
        pullFailing: false,
        finished: false,
      }),
    }))
    .sort((a, b) => rank(a) - rank(b))
}

const read = <T extends object>(value: T) => ({
  kind: "read" as const,
  readAt: Date.now(),
  ...value,
})

// Existence of what Pods and workloads reference, and where environment variables come from. null
// for kinds without a Pod definition. Results for the current namespace of the current cluster
// (own) and for another target chosen with "Check in" (elsewhere) are held separately, not mixed.
// Environment variable values, stale-value marks and the summary while closed are built from own
// only. Secrets are read only when "Check Secrets" is clicked. Not read on Refresh either.
export function useReferences(
  {
    api,
    connectionId,
    target,
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  }: DetailContext,
  workload: WorkloadSections | null,
) {
  const namespace = target.namespace ?? ""
  const isPod = isSameKind(target.kind, POD_KIND)
  const uses = useMemo(() => referencesOf(object), [object])
  // References checked on the other target. PVCs created together with the Pod are naturally not
  // there yet, so they are not included.
  const placeUses = useMemo(
    () => uses.filter((use) => !isGeneratedClaim(object, use)),
    [object, uses],
  )
  const uid = uidOf(object)
  const spec = useMemo(() => podSpecOf(object), [object])
  const containers = spec ? referenceContainersOf(spec) : []
  const countOf = (field: "env" | "envFrom") =>
    containers.reduce((count, { spec }) => count + list(spec[field]).length, 0)
  const variables = countOf("env")
  const sources = countOf("envFrom")
  // Re-reading the object does not recheck if the references are the same.
  const names = [...new Set(uses.map(referenceKey))].join(" ")
  const query = useMemo(() => podQueryOf(object), [object])

  // While a reason section is shown, the cause is often missing references, so it is opened from
  // the start.
  const troubled = isPod ? podReason(object) !== null : !!workload?.trouble
  // Open state is remembered per kind, so it is not looked at for targets without an Environment
  // section.
  const open =
    uses.length > 0 &&
    (isOpen("references", troubled) ||
      (variables + sources > 0 && isOpen("environment")))

  const tabs = useConnectedTabs()
  const [place, setPlace] = useState<{ tabId: string | null; name: string }>({
    tabId: null,
    name: namespace,
  })
  const ownTab = tabs.find((tab) => tab.connectionId === connectionId)
  const chosenTab =
    place.tabId === null ? ownTab : tabs.find(({ id }) => id === place.tabId)
  // null if the chosen tab is closed. Does not make it look as if another target was selected; asks
  // to choose again.
  const chosenConnection =
    place.tabId === null ? connectionId : (chosenTab?.connectionId ?? null)
  const chosenNamespace = place.name.trim()
  const elsewhere =
    chosenConnection !== connectionId || chosenNamespace !== namespace
  const ready = chosenConnection !== null && chosenNamespace !== ""

  const own = useRead(
    open
      ? async () => {
          const send = heldRefusals(refusals, reconnects)
          const pods =
            query?.basis === "selector"
              ? await send(listOf(POD_KIND, namespace), () =>
                  api.readObjects(connectionId, POD_KIND, {
                    namespace: query.namespace,
                    labelSelector: query.labels,
                    fields: POD_REFERENCE_FIELDS,
                  }),
                )
              : null
          const table = pods?.kind === "read" ? pods.table : null
          const podUses = (table?.rows ?? []).flatMap((row) =>
            podOnlyUses(object, row.object, referencesOf(row.object)),
          )
          return read({
            checks: await readOthers(
              api,
              send,
              connectionId,
              namespace,
              referenceRows(uses, podUses),
            ),
            pods: table,
            podsError: pods?.kind === "refused" ? pods.error : "",
          })
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, names]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const elsewhereKey = JSON.stringify([
    chosenConnection,
    chosenNamespace,
    uid,
    names,
  ])
  const readable = open && elsewhere && ready
  const other = useRead(
    readable
      ? async () =>
          read({
            checks: await readOthers(
              api,
              sendAlways,
              chosenConnection,
              chosenNamespace,
              referenceRows(placeUses),
            ),
          })
      : null,
    { key: elsewhereKey, every: "press", active: live },
  )

  // Currently running Pods under it. Definitions are those read when opened, statuses those re-read
  // every 10 seconds. With many Pods, extracting references and comparing starts is heavy, so it is
  // computed only when the source values change.
  const readPods = useMemo(
    () => podsWithUses(own.value?.pods ?? null),
    [own.value],
  )
  const memberPods = workload?.pods?.pods ?? null
  const members = useMemo(
    () => membersOf(readPods, memberPods),
    [readPods, memberPods],
  )
  const ownRows = useMemo(
    () =>
      rowsWith(
        uses,
        isPod,
        own.value?.checks,
        distinctUses(
          (members?.owned ?? []).flatMap((pod) =>
            podOnlyUses(object, pod.object, pod.uses),
          ),
        ),
      ),
    [uses, isPod, own.value, members, object],
  )
  const otherRows = useMemo(
    () => rowsWith(placeUses, isPod, other.value?.checks, []),
    [placeUses, isPod, other.value],
  )

  const ownSecrets = useRead(
    open
      ? async (onProgress) =>
          read({
            checks: await readSecrets(
              api,
              connectionId,
              namespace,
              ownRows.rows,
              onProgress,
            ),
          })
      : null,
    {
      key: JSON.stringify([connectionId, uid]),
      every: "press",
      active: live,
    },
  )
  const otherSecrets = useRead(
    readable
      ? async (onProgress) =>
          read({
            checks: await readSecrets(
              api,
              chosenConnection,
              chosenNamespace,
              otherRows.rows,
              onProgress,
            ),
          })
      : null,
    {
      key: JSON.stringify([chosenConnection, chosenNamespace, uid]),
      every: "press",
      active: live,
    },
  )

  const freshness = useMemo(
    () =>
      new Map(
        ownRows.rows.map((row) => {
          const value = row.kind === "Secret" ? ownSecrets.value : own.value
          const check = value?.checks[referenceKey(row)]
          return [
            referenceKey(row),
            freshnessOf(row, check, isPod ? object : null, members),
          ]
        }),
      ),
    [ownRows, own.value, ownSecrets.value, isPod, object, members],
  )
  const pullFailing = useMemo(
    () =>
      isPod
        ? isPullFailing(object)
        : (memberPods ?? []).some(({ row }) => isPullFailing(row.object)),
    [isPod, object, memberPods],
  )
  if (!spec) return null

  const lookup =
    (
      others: { value: { checks: Checks } | null; loading: boolean },
      secrets: { value: { checks: Checks } | null; loading: boolean },
    ) =>
    (reference: Named): Check => {
      const source = reference.kind === "Secret" ? secrets : others
      const check = source.value?.checks[referenceKey(reference)]
      if (!check) return source.loading ? { state: "checking" } : UNCHECKED
      return check.state === "unknown"
        ? { ...check, reason: brief(check.reason) }
        : check
    }
  const ownCheck = lookup(own, ownSecrets)
  const shownCheck = elsewhere ? lookup(other, otherSecrets) : ownCheck

  const finished = isFinished(object)
  const ownStatus = (row: ReferenceRow) =>
    referenceStatus(row, ownCheck(row), { pullFailing, finished })
  // On another target, looks on the assumption it is about to run. That the current Pod has
  // finished, or that the pull succeeded, does not apply.
  const otherStatus = (row: ReferenceRow) =>
    referenceStatus(row, shownCheck(row), {
      pullFailing: true,
      finished: false,
    })
  const shownRows = elsewhere ? otherRows : ownRows
  const coverage = pullCoverage(object, shownRows.rows, shownCheck)
  const missing = ownRows.rows.filter((row) => ownStatus(row).problem).length
  const lines = shownRows.rows
    .map((row): ReferenceLine => {
      const check = shownCheck(row)
      const status = elsewhere ? otherStatus(row) : ownStatus(row)
      const covers = coverage.notes.get(referenceKey(row))
      return {
        key: referenceKey(row),
        label: referenceKey(row),
        // Objects found to be missing cannot be opened.
        target:
          elsewhere || check.state === "missing"
            ? null
            : referenceTarget(row, namespace || null),
        note: row.podsOnly ? "in Pods, not in the current template" : "",
        keys: keysText(row.uses),
        where: whereLines(row.uses, containers.length > 1),
        status: covers
          ? { ...status, notes: [...status.notes, covers] }
          : status,
        lastWrite:
          !elsewhere &&
          check.state === "found" &&
          (row.kind === "ConfigMap" || row.kind === "Secret")
            ? lastWriteOf(check.object)
            : null,
        freshness: elsewhere ? [] : (freshness.get(referenceKey(row)) ?? []),
      }
    })
    // Gathers to the top in order: missing, possibly stale, undeterminable.
    .sort((a, b) => rankOf(b) - rankOf(a))

  const shown = elsewhere ? other : own
  const shownSecrets = elsewhere ? otherSecrets : ownSecrets
  const secretCount = lines.filter(({ key }) =>
    key.startsWith("Secret/"),
  ).length
  const details = [
    ...new Set(
      shownRows.rows.flatMap((row) => {
        const { detail } = shownCheck(row) as { detail?: string }
        return detail ? [`${referenceKey(row)}: ${brief(detail)}`] : []
      }),
    ),
  ]
  const unverified = ownRows.rows.some(
    (row) => row.kind === "Secret" && ownCheck(row).state === "unchecked",
  )
  const podsError = own.value?.podsError ?? ""

  return {
    references: {
      lines,
      initiallyOpen: troubled,
      summary: `${ownRows.rows.length}${
        own.value === null
          ? ", not checked"
          : unverified
            ? ", Secrets not checked"
            : ""
      }`,
      // Makes clear, above the other target's table too, that it is the current place's value.
      problem:
        missing > 0
          ? `${missing} missing${elsewhere ? " here" : ""}${unverified ? ", Secrets not checked" : ""}`
          : "",
      // Time checked. Secrets are read separately on click, so their time is shown separately too.
      readAt: shown.readAt,
      secretsReadAt: shownSecrets.readAt,
      finishedNote:
        finished && !elsewhere
          ? `This ${target.kind.kind} has finished. Missing references no longer affect it.`
          : "",
      notes: [
        shownRows.pullNote,
        ...coverage.summary,
        ...(elsewhere
          ? []
          : [
              podsError &&
                `Could not read the pods to compare: ${brief(podsError)}`,
              own.value?.pods?.truncated ? cappedNote("Pods") : "",
              members && members.newer > 0
                ? `Not compared: ${plural(members.newer, "pod")} created after these references were read. Refresh to compare.`
                : "",
              // A CronJob reads the current values when the next Job starts.
              !isPod && query === null && target.kind.kind !== "CronJob"
                ? "Running pods of this kind are not compared."
                : "",
            ]),
        ...details,
      ].filter((note) => note !== ""),
      place: {
        tabs,
        tabId: chosenTab?.id ?? null,
        namespace: place.name,
        elsewhere,
        missing: elsewhere
          ? lines.filter(({ status }) => status.problem).length
          : 0,
        ready,
        checking: other.loading,
        checked: other.value !== null,
        onTab: (tabId: string) => setPlace((now) => ({ ...now, tabId })),
        onNamespace: (name: string) => setPlace((now) => ({ ...now, name })),
        onCheck: other.refresh,
      },
      secrets: {
        count: secretCount,
        checking: shownSecrets.loading,
        progress: shownSecrets.progress,
        onCheck: shownSecrets.refresh,
      },
    },
    environment:
      variables + sources > 0
        ? {
            containers: environmentOf(object, ownCheck),
            summary: [
              ...(variables > 0 ? [plural(variables, "variable")] : []),
              ...(sources > 0 ? [plural(sources, "source")] : []),
            ].join(", "),
            readAt: own.readAt,
            secrets: {
              count: ownRows.rows.filter(
                ({ kind, uses }) =>
                  kind === "Secret" &&
                  uses.some(({ delivery }) => delivery === "env"),
              ).length,
              checking: ownSecrets.loading,
              progress: ownSecrets.progress,
              onCheck: ownSecrets.refresh,
            },
          }
        : null,
    // Secrets are not re-read. The other target is re-read if it was ever checked.
    refresh: () => {
      refusals.clear()
      own.refresh()
      if (other.value) other.refresh()
    },
  }
}

const rankOf = ({ status, freshness }: ReferenceLine) =>
  status.problem
    ? 3
    : freshness.some(({ stale }) => stale)
      ? 2
      : status.text.startsWith("Can't tell") ||
          freshness.some(({ unsure }) => unsure)
        ? 1
        : 0

// Adds the pull setting copied from the ServiceAccount and makes rows. Ones of unknown origin are
// not added.
function rowsWith(
  uses: readonly ReferenceUse[],
  isPod: boolean,
  checks: Checks | undefined,
  podUses: readonly ReferenceUse[],
) {
  const account = uses.find(({ kind }) => kind === "ServiceAccount")
  const check = account && checks?.[referenceKey(account)]
  const pulls =
    !isPod && check?.state === "found" ? accountPulls(uses, check.object) : []
  const unsure = !isPod && lacksPulls(uses) && check?.state !== "found"
  return {
    rows: referenceRows(
      [...uses, ...pulls],
      podUses.filter(({ delivery }) => !(unsure && delivery === "pull")),
    ),
    pullNote:
      unsure && account && check?.state === "unknown"
        ? `Could not check the image pull secrets of ServiceAccount/${account.name}: ${check.reason}`
        : "",
  }
}

// Pods made from the same template all have the same references. Combined into one, so that row
// text is not built once per Pod.
const distinctUses = (uses: readonly ReferenceUse[]) => [
  ...new Map(
    uses.map((use) => [
      `${referenceKey(use)} ${use.where} ${use.key} ${use.delivery} ${use.container?.name} ${use.optional}`,
      use,
    ]),
  ).values(),
]

// Comparison of the start of containers using one reference with its last write. pod is passed only
// when viewing the Pod itself.
function freshnessOf(
  row: ReferenceRow,
  check: Check | undefined,
  pod: unknown,
  members: ReturnType<typeof membersOf>,
): FreshnessLine[] {
  if (
    check?.state !== "found" ||
    (row.kind !== "ConfigMap" && row.kind !== "Secret")
  )
    return []
  if (pod) return podFreshness(row.uses, pod, check.object)
  if (!members) return []
  const key = referenceKey(row)
  const byPod = new Map(
    [...members.owned, ...members.unowned].map(({ object, byReference }) => [
      object as unknown,
      byReference.get(key) ?? [],
    ]),
  )
  const usesOf = (pod: unknown) => byPod.get(pod) ?? []
  const objects = (pods: readonly { object: unknown }[]) =>
    pods.map(({ object }) => object)
  const owned = objects(members.owned)
  return podsFreshness(
    row,
    // Mid-rollout, how a Pod uses it may differ from the current template.
    [...row.uses, ...owned.flatMap(usesOf)],
    { owned, unowned: objects(members.unowned) },
    check.object,
    usesOf,
  )
}

// Among a Pod's references, those comparable with the workload's template. PVCs whose names are
// decided per Pod and PriorityClass, for which the API server fills in a default, are naturally
// absent from the template and excluded.
function podOnlyUses(
  workload: unknown,
  pod: unknown,
  uses: readonly ReferenceUse[],
): ReferenceUse[] {
  const name = text(record(record(pod).metadata).name)
  const claims = claimTemplatesOf(workload).map(
    (template) => `${template.name}-${name}`,
  )
  return uses.filter(
    (use) =>
      !isEphemeralClaim(use) &&
      use.kind !== "PriorityClass" &&
      !(use.kind === "PersistentVolumeClaim" && claims.includes(use.name)),
  )
}

// Pods that were read and their references. References can also be looked up by target name.
function podsWithUses(table: ResourceTable | null) {
  return (
    table &&
    new Map(
      table.rows.map(({ key, object }) => {
        const uses = referencesOf(object)
        const byReference = new Map<string, ReferenceUse[]>()
        for (const use of uses) {
          const same = byReference.get(referenceKey(use))
          if (same) same.push(use)
          else byReference.set(referenceKey(use), [use])
        }
        return [key, { object, uses, byReference }]
      }),
    )
  )
}

// Matches the read Pods with the current list by uid. newer are those that appeared after reading.
// null if either has not been read yet.
function membersOf(
  known: ReturnType<typeof podsWithUses>,
  pods:
    | readonly {
        row: { key: string; object?: unknown }
        owned: boolean
        terminating: boolean
        finished: boolean
      }[]
    | null,
) {
  if (!known || !pods) return null
  const running = pods.filter((pod) => !pod.terminating && !pod.finished)
  const joined = (owned: boolean) =>
    running.flatMap((pod) => {
      const read = known.get(pod.row.key)
      if (!read || pod.owned !== owned) return []
      const object = record(read.object)
      const status = record(pod.row.object).status ?? object.status
      return [{ ...read, object: { ...object, status } }]
    })
  return {
    owned: joined(true),
    unowned: joined(false),
    newer: running.filter(({ row }) => !known.has(row.key)).length,
  }
}

export type ReferenceSections = NonNullable<ReturnType<typeof useReferences>>
