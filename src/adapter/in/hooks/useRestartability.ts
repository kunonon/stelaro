import { useRef } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { type Progress, settleLimited } from "@/adapter/in/hooks/read-scoped"
import { useRead } from "@/adapter/in/hooks/useRead"
import { checkRows } from "@/adapter/in/hooks/useReferences"
import { errorMessage } from "@/domain/error-text"
import { record } from "@/domain/json"
import {
  type Check,
  pullSecretsOf,
  REFERENCE_KINDS,
  type ReferenceKind,
  type ReferenceRow,
  referenceKey,
  TEMPLATE_KINDS,
} from "@/domain/references"
import {
  LIST_LIMIT,
  NAMESPACE_KIND,
  NODE_KIND,
  type ResourceKind,
  type ResourceRow,
} from "@/domain/resource"
import {
  RESTART_FIELDS,
  type RestartFacts,
  type RestartFindings,
  type RestartTarget,
  requiredRows,
  restartFindings,
  restartTargets,
} from "@/domain/restartability"
import type { ClusterApi } from "@/port/cluster-api"

type Api = Pick<ClusterApi, "readObjects" | "readObject" | "checkSecret">

// Number of ConfigMaps and Secrets read one by one to check keys.
export const KEY_CHECK_LIMIT = 300

const CAPPED = `only the first ${LIST_LIMIT.toLocaleString("en-US")} were read`

// The list read. If truncated, absence cannot be concluded.
type Listing = { rows: ResourceRow[]; truncated: boolean } | { unread: string }

const inPlace = (namespace: string | null, reference: string) =>
  `${namespace ?? ""} ${reference}`

export interface Restartability extends RestartFindings {
  scope: string | null
  checked: number
  // Kinds of check targets that could not all be read, and why.
  gaps: string[]
  // What could not be verified, common to all workloads.
  unchecked: string[]
  // Full text of the reasons refused for lack of permission. Other sentences only say forbidden.
  refusals: string[]
}

async function readRestartability(
  api: Api,
  connectionId: string,
  scope: string | null,
  brief: (reason: string) => string,
  // Whether stopped midway. If stopped, what has not been sent yet is not sent.
  stopped: () => boolean,
  // Number done of the targets whose keys are checked.
  onProgress: (progress: Progress) => void,
): Promise<Restartability> {
  // Keeps only one per kind. Per-name requests produce a run of sentences that differ only in the
  // name.
  const refusals = new Map<string, string>()
  const reasonOf = (kind: string, error: string, code: number | null) => {
    if (code !== 403) return brief(error)
    if (!refusals.has(kind)) refusals.set(kind, brief(error))
    return "forbidden"
  }
  const list = async (
    kind: ResourceKind,
    fields: readonly string[],
  ): Promise<Listing> => {
    const outcome = await sendAlways("", () =>
      api.readObjects(connectionId, kind, {
        namespace: kind.namespaced ? (scope ?? undefined) : undefined,
        fields,
      }),
    )
    return outcome.kind === "read"
      ? outcome.table
      : { unread: reasonOf(kind.kind, outcome.error, outcome.code) }
  }
  // Failures have become Listing reasons, so no rejection occurs.
  const lists = async <Key extends string>(
    wanted: readonly {
      key: Key
      kind: ResourceKind
      fields: readonly string[]
    }[],
  ) => {
    const results = await settleLimited(
      wanted.map(
        ({ kind, fields }) =>
          () =>
            list(kind, fields),
      ),
      stopped,
    )
    return new Map(
      results.map((result, at): [Key, Listing] => [
        wanted[at].key,
        result.status === "fulfilled"
          ? result.value
          : { unread: errorMessage(result.reason) },
      ]),
    )
  }

  const workloads = await lists(
    TEMPLATE_KINDS.map((kind) => ({
      key: kind.label,
      kind,
      fields: RESTART_FIELDS,
    })),
  )
  const targets = restartTargets(
    [...workloads.values()].flatMap((listing) =>
      "rows" in listing ? listing.rows.map(({ object }) => object) : [],
    ),
  )
  const gaps = [...workloads].flatMap(([label, listing]) =>
    "unread" in listing
      ? [`${label} (${listing.unread})`]
      : listing.truncated
        ? [`${label} (${CAPPED})`]
        : [],
  )

  // Existence is decided from the metadata of per-kind lists only. Only for ServiceAccount, the
  // pull settings are read too.
  const kindOf = (name: ReferenceKind) => ({
    key: name,
    kind: REFERENCE_KINDS[name],
    fields:
      name === "ServiceAccount"
        ? ["metadata/name", "imagePullSecrets"]
        : ["metadata/name"],
  })
  const used = new Set(
    targets.flatMap(({ uses }) => uses.map(({ kind }) => kind)),
  )
  const others = [...used].filter((name) => name !== "Secret").map(kindOf)
  const found = await lists<ReferenceKind | "Node" | "Namespace">([
    ...others,
    ...(targets.some(({ nodeSelector }) => Object.keys(nodeSelector).length > 0)
      ? [{ key: "Node", kind: NODE_KIND, fields: ["metadata/labels"] } as const]
      : []),
    // With a scope of one namespace, reads only that one item (list permission is often missing).
    ...(scope === null && targets.length > 0
      ? [
          {
            key: "Namespace",
            kind: NAMESPACE_KIND,
            fields: ["metadata/labels"],
          } as const,
        ]
      : []),
  ])
  const accounts = found.get("ServiceAccount")
  if (
    used.has("Secret") ||
    (accounts &&
      "rows" in accounts &&
      accounts.rows.some(({ object }) => pullSecretsOf(object).length > 0))
  )
    for (const [key, listing] of await lists([kindOf("Secret")]))
      found.set(key, listing)

  const checks = new Map<string, Check>()
  const names = new Map<ReferenceKind, Map<string, unknown>>()
  for (const [name, listing] of found)
    if (name !== "Node" && name !== "Namespace" && "rows" in listing)
      names.set(
        name,
        new Map(
          listing.rows.map(({ namespace, name, object }) => [
            inPlace(namespace, name),
            object,
          ]),
        ),
      )
  const checkOf = (
    namespace: string,
    { kind, name }: Pick<ReferenceRow, "kind" | "name">,
  ): Check => {
    const listing = found.get(kind)
    if (!listing) return { state: "unchecked" }
    if ("unread" in listing) return { state: "unknown", reason: listing.unread }
    const place = inPlace(
      REFERENCE_KINDS[kind].namespaced ? namespace : null,
      name,
    )
    const objects = names.get(kind)
    if (objects?.has(place))
      return { state: "found", object: objects.get(place) }
    return listing.truncated
      ? { state: "unknown", reason: CAPPED }
      : { state: "missing" }
  }
  // The same target is checked only once, with the used keys combined.
  const keyed = new Map<string, { namespace: string; row: ReferenceRow }>()
  for (const target of targets) {
    const { namespace } = target
    for (const row of rowsOf(target, checkOf)) {
      const place = inPlace(namespace, referenceKey(row))
      const check = checkOf(namespace, row)
      checks.set(place, check)
      const uses = row.uses.filter(({ key }) => key !== null)
      if (check.state !== "found" || uses.length === 0) continue
      const known = keyed.get(place)
      if (known) known.row.uses.push(...uses)
      else keyed.set(place, { namespace, row: { ...row, uses } })
    }
  }
  const asked = [...keyed]
  const results = await settleLimited(
    asked.slice(0, KEY_CHECK_LIMIT).map(
      ([, { namespace, row }]) =>
        () =>
          checkRows(api, sendAlways, connectionId, namespace, [row]),
    ),
    stopped,
    undefined,
    onProgress,
  )
  for (const [at, [place, { row }]] of asked.entries()) {
    const result = results[at]
    const check: (Check & { detail?: string }) | undefined =
      result?.status === "fulfilled"
        ? result.value[referenceKey(row)]
        : undefined
    checks.set(
      place,
      check === undefined
        ? {
            state: "unknown",
            reason: `its keys were not checked, because at most ${KEY_CHECK_LIMIT} are read at once`,
          }
        : check.state === "unknown"
          ? {
              ...check,
              reason:
                check.detail === undefined
                  ? brief(check.reason)
                  : reasonOf(row.kind, check.detail, 403),
            }
          : check,
    )
  }

  const nodes = found.get("Node") ?? { rows: [], truncated: false }
  const labels =
    targets.length > 0
      ? await namespaceLabels(
          api,
          connectionId,
          scope,
          found.get("Namespace"),
          reasonOf,
        )
      : null
  const unlabeled = labels !== null && "unread" in labels
  return {
    scope,
    checked: targets.length,
    gaps,
    unchecked: unlabeled ? [`Pod Security (${labels.unread})`] : [],
    refusals: [...new Set(refusals.values())],
    ...restartFindings(targets, {
      check: (namespace, reference) =>
        checks.get(inPlace(namespace, reference)),
      nodes:
        "unread" in nodes
          ? { unread: nodes.unread }
          : nodes.truncated
            ? { unread: CAPPED }
            : (nodes.rows.map(({ object }) =>
                record(record(object).metadata),
              ) as {
                labels: unknown
              }[]),
      labels: unlabeled ? null : labels,
    }),
  }
}

// References to check, including the pull settings copied from the ServiceAccount.
function rowsOf(
  target: RestartTarget,
  checkOf: (
    namespace: string,
    row: Pick<ReferenceRow, "kind" | "name">,
  ) => Check,
) {
  const use = target.uses.find(({ kind }) => kind === "ServiceAccount")
  const account = use && checkOf(target.namespace, use)
  return requiredRows(
    target,
    account?.state === "found" ? account.object : null,
  )
}

async function namespaceLabels(
  api: Api,
  connectionId: string,
  scope: string | null,
  listing: Listing | undefined,
  reasonOf: (kind: string, error: string, code: number | null) => string,
): Promise<NonNullable<RestartFacts["labels"]> | { unread: string }> {
  const labelsOf = (object: unknown) => record(record(object).metadata).labels
  if (scope !== null) {
    const outcome = await sendAlways("", () =>
      api.readObject(
        connectionId,
        { kind: NAMESPACE_KIND, namespace: null, name: scope },
        ["metadata/labels"],
      ),
    )
    if (outcome.kind === "refused")
      return { unread: reasonOf("Namespace", outcome.error, outcome.code) }
    const labels = labelsOf(outcome.object)
    return () => ({ labels })
  }
  if (!listing || "unread" in listing)
    return { unread: listing?.unread ?? CAPPED }
  const byName = new Map(
    listing.rows.map(({ name, object }) => [name, labelsOf(object)]),
  )
  return (namespace) =>
    byName.has(namespace)
      ? { labels: byName.get(namespace) }
      : { unread: listing.truncated ? CAPPED : "the namespace was not found" }
}

// Check of whether existing workloads' Pods could start if recreated. Each press reads the map's
// current scope once.
export function useRestartability(
  api: Api,
  connectionId: string,
  {
    scope,
    active,
    brief,
  }: {
    scope: string | null
    active: boolean
    brief: (reason: string) => string
  },
) {
  // Stops the current reading.
  const stop = useRef(() => {})
  const { value, readAt, loading, error, progress, refresh } = useRead(
    async (onProgress) => {
      // When restarted with a changed scope, the rest of the previous run is not sent.
      stop.current()
      let stopped = false
      const stopping = new Promise<null>((resolve) => {
        stop.current = () => {
          stopped = true
          resolve(null)
        }
      })
      // When stopped, finishes without waiting for responses to sent requests.
      const result = await Promise.race([
        readRestartability(
          api,
          connectionId,
          scope,
          brief,
          () => stopped,
          onProgress,
        ),
        stopping,
      ])
      return { kind: "read" as const, readAt: Date.now(), result }
    },
    { key: JSON.stringify([connectionId, scope]), every: "press", active },
  )
  return {
    result: value?.result ?? null,
    readAt,
    loading,
    progress,
    // Stopped midway, with no result.
    stopped: value !== null && value.result === null,
    stop: () => stop.current(),
    error: brief(error),
    run: refresh,
  }
}
