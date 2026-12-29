import { useEffect, useMemo, useRef, useState } from "react"
import { buildClusterMap } from "@/domain/cluster-map"
import { errorMessage } from "@/domain/error-text"
import type { Forecast } from "@/domain/forecast"
import { record } from "@/domain/json"
import {
  isNetworkPolicy,
  type NamespacePods,
  type PolicyPreview,
  type PreviewReads,
  type PreviewRequest,
  policyNamespace,
  policyPreview,
  previewGaps,
} from "@/domain/policy-preview"
import { POD_KIND } from "@/domain/resource"
import { labelsOf } from "@/domain/service-ports"
import type { ClusterApi } from "@/port/cluster-api"

// Time to wait after the text is edited before recomputing.
const TYPING_MS = 300
// Length of continuous computation. After it, yields to the UI.
const SLICE_MS = 12

type Read =
  | { state: "reading" }
  | { state: "failed"; error: string }
  | { state: "read"; reads: PreviewReads; readAt: number }

const note = (id: string, text: string, details: string[] = []): Forecast => ({
  id: `policy:${id}`,
  group: "traffic",
  tone: "note",
  text,
  details,
})

// Changes in reachability if the NetworkPolicy being written is saved. Reads the all-namespaces map
// once, only when run is called. Edits after reading only redo the computation from the same
// values. items is null while run has not been called (so that "no change" is not shown without
// checking).
export function usePolicyPreview(
  api: Pick<ClusterApi, "clusterMap" | "readObjects">,
  connectionId: string,
  request: PreviewRequest,
  {
    blocked,
    clock,
    brief,
  }: {
    // Reason it cannot be checked now (no changes, errors in the text).
    blocked: string | null
    // Text of the read time.
    clock: (at: number) => string
    // Shortens the failure reason. A change recomputes, so do not pass a function recreated on
    // every render.
    brief: (reason: string) => string
  },
) {
  const { mode, manifest, original, defaultNamespace } = request
  const [read, setRead] = useState<Read | null>(null)
  // Number of times run was called. When it advances, the UI opens the forecast.
  const [runs, setRuns] = useState(0)
  const latest = useRef(0)
  useEffect(
    () => () => {
      latest.current += 1
    },
    [],
  )
  const [result, setResult] = useState<{
    read: Read
    manifest: unknown
    preview: PolicyPreview
  } | null>(null)

  const run = () => {
    latest.current += 1
    const number = latest.current
    const settle = (next: Read) => {
      if (number === latest.current) setRead(next)
    }
    const namespace = policyNamespace({ manifest, defaultNamespace })
    setRuns((count) => count + 1)
    setRead({ state: "reading" })
    api
      .clusterMap(connectionId)
      .then(async (data) => {
        const podsRead = !previewGaps(data).some(({ kind }) => kind === "Pod")
        settle({
          state: "read",
          reads: {
            data,
            model: buildClusterMap(data),
            // Even if all Pods cannot be read, the selected count can be computed if the Pods of
            // the policy's namespace are readable.
            pods: podsRead ? null : await podsIn(api, connectionId, namespace),
          },
          readAt: Date.now(),
        })
      })
      .catch((cause) => settle({ state: "failed", error: errorMessage(cause) }))
  }

  // Saved. These values were from when the previous policy was in effect, so discards what was read
  // and closes the section.
  const clear = () => {
    latest.current += 1
    setRead(null)
    setResult(null)
  }

  // Computation. If replaced by another text or a re-read, discarded midway.
  const computed = useRef<Read | null>(null)
  useEffect(() => {
    if (read?.state !== "read" || blocked !== null) return
    const { data, model, pods } = read.reads
    const steps = policyPreview(
      {
        data: {
          ...data,
          failed: data.failed.map((failure) => ({
            ...failure,
            reason: brief(failure.reason),
          })),
        },
        model,
        pods:
          pods && "error" in pods
            ? { ...pods, error: brief(pods.error) }
            : pods,
      },
      { mode, manifest, original, defaultNamespace },
    )
    let timer = 0
    const work = () => {
      const until = performance.now() + SLICE_MS
      do {
        const { done, value } = steps.next()
        if (done) {
          setResult({ read, manifest, preview: value })
          return
        }
      } while (performance.now() < until)
      timer = window.setTimeout(work, 0)
    }
    timer = window.setTimeout(work, computed.current === read ? TYPING_MS : 0)
    computed.current = read
    return () => window.clearTimeout(timer)
  }, [read, manifest, original, mode, defaultNamespace, blocked, brief])

  const current =
    read !== null && result?.read === read && result.manifest === manifest
      ? result.preview
      : null
  const items = useMemo((): Forecast[] | null => {
    if (read === null || !isNetworkPolicy(manifest ?? original)) return null
    if (read.state === "reading")
      return [
        {
          ...note("reading", "Reading the pods and policies of the cluster…"),
          reading: true,
        },
      ]
    if (read.state === "failed")
      return [
        note("failed", "Reachability is not available", [brief(read.error)]),
      ]
    if (current === null)
      return [note("computing", "Updating the reachability preview…")]
    if (!current.compared)
      return [...current.items, note("scope", `Read at ${clock(read.readAt)}.`)]
    return [
      ...current.items,
      note(
        "scope",
        `Based on what was read at ${clock(read.readAt)} across all namespaces.`,
        [
          "Derived from manifests, not from observed traffic. It holds only if the network plugin of the cluster enforces NetworkPolicy.",
        ],
      ),
    ]
  }, [read, manifest, original, current, clock, brief])

  // Result produced from the current read. Stays as the previous result even while recomputing
  // after text edits.
  const settled = result?.read === read ? result.preview : null
  const statusOf = () => {
    if (read === null) return ""
    if (read.state === "failed" || settled?.compared === false)
      return "Reachability is not available"
    // That it is reading is announced by the forecast row (Loading).
    return settled ? "Reachability preview is ready" : ""
  }

  return {
    items,
    runs,
    clear,
    // Announcement that the result is out. Not announced on every text edit.
    status: statusOf(),
    // Item of the YAML ⋯. Not shown for text of other kinds.
    menu: isNetworkPolicy(manifest ?? original)
      ? [
          {
            id: "reachability",
            label: "Preview reachability",
            disabled:
              blocked ??
              (read?.state === "reading" ? "Reading the cluster…" : null),
            select: run,
          },
        ]
      : [],
  }
}

async function podsIn(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  namespace: string,
): Promise<NamespacePods> {
  try {
    const outcome = await api.readObjects(connectionId, POD_KIND, {
      namespace,
      fields: ["metadata/labels", "status/phase"],
    })
    if (outcome.kind === "refused") return { namespace, error: outcome.error }
    if (outcome.table.truncated)
      return { namespace, error: `Not all pods in ${namespace} were read` }
    return {
      namespace,
      labels: outcome.table.rows.flatMap(({ object }) => {
        const { metadata, status } = record(object)
        const { phase } = record(status)
        return phase === "Succeeded" || phase === "Failed"
          ? []
          : [labelsOf(record(metadata).labels)]
      }),
    }
  } catch (cause) {
    return { namespace, error: errorMessage(cause) }
  }
}
