import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import {
  type Progress,
  READ_CONCURRENCY,
  settleLimited,
} from "@/adapter/in/hooks/read-scoped"
import { type Checks, checkRows } from "@/adapter/in/hooks/useReferences"
import { compareLive, type LiveDifference } from "@/domain/compare-live"
import { errorText } from "@/domain/error-text"
import { isSecretKind, type ManifestProblem } from "@/domain/manifest"
import {
  documentLabel,
  hasError,
  type ManifestDocument,
  splitManifest,
} from "@/domain/manifest-documents"
import { writtenReferences } from "@/domain/manifest-references"
import {
  lackingKeys,
  type ReferenceRow,
  referenceKey,
  referenceRows,
} from "@/domain/references"
import { isMissing } from "@/domain/refused"
import {
  apiGroupOf,
  apiVersionOf,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"
import type { ApiResourceInfo, ClusterApi } from "@/port/cluster-api"

export interface ReferenceCheck {
  key: string
  // "Secret app"
  label: string
  status: "found" | "missing" | "unknown"
  // Missing keys, presence in the same body, or why it could not be checked. Empty if none.
  note: string
}

export interface ComparedDocument {
  key: string
  label: string
  line: number
  // The namespace read. Empty for kinds without namespace and documents not read.
  namespace: string
  state: "same" | "different" | "missing" | "unread"
  // The reason for unread
  reason: string
  differences: LiveDifference[]
  onlyLive: string[]
  references: ReferenceCheck[]
  // The live object. Only when it is in the cluster.
  target: ResourceRef | null
}

export interface ManifestComparisonView {
  problems: ManifestProblem[]
  count: number
  // Number of documents read during a comparison. null if not comparing.
  comparing: Progress | null
  // Whether the last comparison was canceled
  cancelled: boolean
  // Why it cannot compare. null if it can.
  blocked: string | null
  result: {
    readAt: number
    // Whether the body changed after comparing
    stale: boolean
    documents: ComparedDocument[]
    empty: number
  } | null
  compare: () => void
  cancel: () => void
}

type Found = Pick<
  ComparedDocument,
  "state" | "reason" | "differences" | "onlyLive" | "target"
>

const unread = (reason: string): Found => ({
  state: "unread",
  reason,
  differences: [],
  onlyLive: [],
  target: null,
})

// Compares each document of the body with the live object in the cluster. Reads only when pressed
// and does not change the cluster.
export function useCompareManifests(
  api: Pick<
    ClusterApi,
    "listApiResources" | "readObject" | "getResource" | "checkSecret"
  >,
  connectionId: string,
  text: string,
  {
    kinds,
    defaultNamespace,
  }: { kinds: readonly ResourceKind[]; defaultNamespace: string },
): ManifestComparisonView {
  const split = useCallback(
    (text: string) =>
      splitManifest(text, {
        defaultNamespace,
        contextSetsNamespace: true,
        // Nothing is being created, so do not point out an unwritten namespace
        namespaced: () => false,
      }),
    [defaultNamespace],
  )
  // Splitting the whole of a large body is heavy, so show typed characters first
  const settled = useDeferredValue(text)
  const last = useMemo(() => split(settled), [split, settled])
  const { documents } = last
  const problems = useMemo(
    () =>
      documents.flatMap(({ problems }) =>
        // Safety findings are not shown on the comparison screen
        problems.filter(({ severity }) => severity === "error"),
      ),
    [documents],
  )
  const [comparing, setComparing] = useState<Progress | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const [result, setResult] = useState<
    | (Omit<NonNullable<ManifestComparisonView["result"]>, "stale"> & {
        text: string
      })
    | null
  >(null)
  // A number advanced on every press. Results arriving after the pane closed are not used.
  const round = useRef(0)
  useEffect(
    () => () => {
      round.current += 1
    },
    [],
  )

  const blocked =
    documents.length === 0 ? "Paste manifests or choose files first" : null

  const compare = async () => {
    if (comparing) return
    // If the split has not caught up with the current body, split here
    const { documents, empty } = settled === text ? last : split(text)
    if (documents.length === 0) return
    round.current += 1
    const current = round.current
    const stopped = () => current !== round.current
    setComparing({ done: 0, total: documents.length })
    setCancelled(false)
    const readable = documents.filter((document) => !hasError(document))
    const kindOf = await kindFinder(api, connectionId, kinds, readable, stopped)
    if (stopped()) return
    const [found, checks] = await Promise.all([
      settleLimited(
        documents.map(
          (document) => () =>
            hasError(document)
              ? Promise.resolve(
                  unread(
                    document.problems.find(
                      ({ severity }) => severity === "error",
                    )?.message ?? "",
                  ),
                )
              : readLive(
                  api,
                  connectionId,
                  document,
                  kindOf(document),
                  defaultNamespace,
                ),
        ),
        stopped,
        READ_CONCURRENCY,
        // What arrives after cancellation does not bring progress back
        (progress) => !stopped() && setComparing(progress),
      ),
      checkAll(api, connectionId, readable, defaultNamespace, stopped),
    ])
    if (stopped()) return
    setComparing(null)
    setResult({
      readAt: Date.now(),
      text,
      empty,
      documents: documents.map((document, at) => {
        const { key, line, value, namespace } = document
        const kind = kindOf(document)
        const answer = found[at]
        return {
          key,
          label: documentLabel(document),
          line,
          namespace:
            !("error" in kind) && kind.namespaced
              ? namespace || defaultNamespace
              : "",
          ...(answer.status === "fulfilled"
            ? answer.value
            : unread(errorText(answer.reason))),
          references: hasError(document)
            ? []
            : writtenReferences(value).map((row) =>
                referenceCheck(
                  row,
                  checks.get(namespace || defaultNamespace) ?? {},
                  documents.some(
                    (other) =>
                      other.kind === row.kind &&
                      other.name === row.name &&
                      (other.namespace || defaultNamespace) ===
                        (namespace || defaultNamespace),
                  ),
                ),
              ),
        }
      }),
    })
  }

  return {
    problems,
    count: documents.length,
    comparing,
    cancelled,
    blocked,
    result: result && {
      readAt: result.readAt,
      documents: result.documents,
      empty: result.empty,
      stale: result.text !== text,
    },
    compare: () => void compare(),
    // Does not send what is not yet sent and does not use what arrives. The previous result stays.
    cancel: () => {
      if (!comparing) return
      round.current += 1
      setComparing(null)
      setCancelled(true)
    },
  }
}

type FoundKind = ResourceKind | { error: string }

// Finds the kind for the body's apiVersion as is. kinds has only preferred versions, so for a
// missing version, reads that version's kind list once.
async function kindFinder(
  api: Pick<ClusterApi, "listApiResources">,
  connectionId: string,
  kinds: readonly ResourceKind[],
  documents: readonly ManifestDocument[],
  stopped: () => boolean,
): Promise<(document: ManifestDocument) => FoundKind> {
  const listed = ({ apiVersion, kind }: ManifestDocument) =>
    kinds.find(
      (known) => known.kind === kind && apiVersionOf(known) === apiVersion,
    )
  const versions = [
    ...new Set(
      documents
        .filter((document) => !listed(document))
        .map(({ apiVersion }) => apiVersion),
    ),
  ]
  const results = await settleLimited(
    versions.map(
      (version) => () => api.listApiResources(connectionId, version),
    ),
    stopped,
  )
  const answers = new Map<string, ApiResourceInfo[] | null | { error: string }>(
    results.map((result, at) => [
      versions[at],
      result.status === "fulfilled"
        ? result.value
        : { error: errorText(result.reason) },
    ]),
  )
  return (document) => {
    const { apiVersion, kind } = document
    const known = listed(document)
    if (known) return known
    const answer = answers.get(apiVersion) ?? null
    if (answer && "error" in answer)
      return {
        error: `Could not read the kinds in ${apiVersion}: ${answer.error}`,
      }
    const found = answer?.find((info) => info.kind === kind)
    return found
      ? {
          group: apiGroupOf(apiVersion),
          version: apiVersion.slice(apiVersion.indexOf("/") + 1),
          plural: found.name,
          kind,
          namespaced: found.namespaced,
          label: kind,
        }
      : { error: `The cluster does not have the kind ${kind} in ${apiVersion}` }
  }
}

// Reads one live object and compares. For a Secret, first checks only existence so that absence is
// not recorded as a failure, and reads values only when it exists. Values are only compared, not
// put into the result.
async function readLive(
  api: Pick<ClusterApi, "readObject" | "getResource">,
  connectionId: string,
  { value, name, namespace }: ManifestDocument,
  kind: FoundKind,
  defaultNamespace: string,
): Promise<Found> {
  if ("error" in kind) return unread(kind.error)
  const target: ResourceRef = {
    kind,
    namespace: kind.namespaced ? namespace || defaultNamespace : null,
    name,
  }
  const secret = isSecretKind(kind)
  const missing: Found = { ...unread(""), state: "missing" }
  const read = await api.readObject(
    connectionId,
    target,
    secret ? ["metadata/uid"] : undefined,
  )
  if (read.kind === "refused")
    return read.code === 404 ? missing : unread(errorText(read.error))
  let live = read.object
  if (secret)
    try {
      live = await api.getResource(connectionId, target)
    } catch (cause) {
      return isMissing(cause) ? missing : unread(errorText(cause))
    }
  const compared = compareLive(value, live, secret)
  return {
    ...compared,
    state: compared.differences.length === 0 ? "same" : "different",
    reason: "",
    target,
  }
}

// Groups references by namespace and checks each target only once
async function checkAll(
  api: Pick<ClusterApi, "readObject" | "checkSecret">,
  connectionId: string,
  documents: readonly ManifestDocument[],
  defaultNamespace: string,
  stopped: () => boolean,
): Promise<ReadonlyMap<string, Checks>> {
  const places = new Map<string, ReferenceRow[]>()
  for (const { value, namespace } of documents) {
    const rows = writtenReferences(value)
    const place = namespace || defaultNamespace
    if (rows.length > 0)
      places.set(place, [...(places.get(place) ?? []), ...rows])
  }
  const checks = new Map<string, Checks>()
  for (const [place, rows] of places) {
    if (stopped()) break
    checks.set(
      place,
      await checkRows(
        api,
        sendAlways,
        connectionId,
        place,
        referenceRows(rows.flatMap(({ uses }) => uses)),
      ),
    )
  }
  return checks
}

function referenceCheck(
  row: ReferenceRow,
  checks: Checks,
  inFile: boolean,
): ReferenceCheck {
  const key = referenceKey(row)
  const check = checks[key]
  const named = { key, label: `${row.kind} ${row.name}` }
  if (check?.state === "missing")
    return {
      ...named,
      status: "missing",
      note: inFile ? "It is in this file." : "",
    }
  if (check?.state === "found") {
    const lacking = [
      ...new Set(lackingKeys(row, check.object).map(({ key }) => key)),
    ]
    return {
      ...named,
      status: "found",
      note:
        lacking.length > 0
          ? `Without the key ${lacking.map((name) => `"${name}"`).join(", ")}`
          : "",
    }
  }
  return {
    ...named,
    status: "unknown",
    note:
      check?.state === "unknown" ? errorText(check.detail ?? check.reason) : "",
  }
}
