import { useMemo, useRef, useState } from "react"
import {
  type ConnectedCluster,
  useConnectedTabs,
} from "@/adapter/in/hooks/useConnectedTabs"
import type { ReadNow } from "@/adapter/in/hooks/useResourceDetail"
import {
  type ComparedPair,
  comparableSides,
  comparedPair,
  type SecretKey,
} from "@/domain/compare-manifests"
import {
  type ElsewhereProblem,
  placeLabel,
  problemOfCause,
  problemText,
  signInText,
  versionedKind,
} from "@/domain/elsewhere"
import { errorText } from "@/domain/error-text"
import { toYaml } from "@/domain/manifest"
import { apiVersionOf, type ResourceRef } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Names of the two compared places.
interface Names {
  own: string
  other: string
}

export interface ComparisonView {
  tabs: readonly ConnectedCluster[]
  tabId: string | null
  onTab: (tabId: string) => void
  // null for kinds without namespaces.
  namespace: string | null
  onNamespace: (namespace: string) => void
  name: string
  onName: (name: string) => void
  // Reason it cannot be compared. null if it can.
  blocked: string | null
  comparing: boolean
  onCompare: () => void
  // Text of the reason the other side could not be read.
  problem: string
  // Text saying this resource could not be re-read. The comparison uses the last contents read.
  stale: string
  // Comparison result. null if not compared yet.
  result: {
    names: Names
    before: string
    after: string
    // Names of the removed fields.
    removed: string[]
    // Result per Secret key. null if not a Secret.
    keys: SecretKey[] | null
  } | null
  // Whether the fields the cluster added are shown too.
  all: boolean
  onAll: (all: boolean) => void
  // Whether there are unsaved edits. Only the contents in the cluster are compared.
  unsaved: boolean
  onClose: () => void
}

interface Compared {
  // What was compared against (tab, namespace, name). Not shown once another is chosen.
  key: string
  names: Names
  pair: ComparedPair | null
  problem: string
  stale: string
}

// Compares the open resource with a resource of the same kind in another tab or namespace. Reads
// only when Compare is clicked. Secret values are compared per key and masked where the read result
// is received, and are not kept in state.
export function useManifestComparison(
  api: Pick<ClusterApi, "getResource" | "listApiResources">,
  {
    connectionId,
    target,
    object,
    refresh,
    unsaved,
  }: {
    connectionId: string
    target: ResourceRef
    // The last object read.
    object: unknown
    refresh: ReadNow
    unsaved: boolean
  },
) {
  const tabs = useConnectedTabs()
  const own = tabs.find((tab) => tab.connectionId === connectionId)
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<{
    tabId: string | null
    namespace: string | null
    name: string
  }>({ tabId: null, namespace: target.namespace, name: target.name })
  const [all, setAll] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [compared, setCompared] = useState<Compared | null>(null)
  // The last read started. Once another is chosen or it is closed, results that arrive are
  // discarded.
  const run = useRef(0)

  const chosen = tabs.find(({ id }) => id === place.tabId)
  const namespace = place.namespace?.trim() ?? null
  const name = place.name.trim()
  const other: ResourceRef = { kind: target.kind, namespace, name }
  const key = JSON.stringify([
    chosen?.id,
    chosen?.connectionId,
    namespace,
    name,
  ])
  const blocked = !chosen
    ? "Select a connected tab first"
    : namespace === ""
      ? "Enter a namespace first"
      : name === ""
        ? "Enter a name first"
        : chosen.id === own?.id &&
            namespace === target.namespace &&
            name === target.name
          ? "This is the same resource"
          : null

  const forget = () => {
    run.current += 1
    setComparing(false)
    setCompared(null)
  }
  const choose = (change: Partial<typeof place>) => {
    forget()
    setPlace({ ...place, ...change })
  }
  const compare = async () => {
    if (blocked || !chosen) return
    run.current += 1
    const number = run.current
    setComparing(true)
    setCompared(null)
    const sameTab = chosen.id === own?.id
    const label = ({ namespace, name }: ResourceRef, cluster: string) =>
      [
        name,
        ...(namespace === null ? [] : [`in ${namespace}`]),
        ...(sameTab ? [] : [`on ${cluster}`]),
      ].join(" ")
    const names = {
      own: label(target, own?.name ?? ""),
      other: label(other, chosen.name),
    }
    let stale = ""
    const [here, there] = await Promise.all([
      refresh().catch((cause) => {
        stale = `Could not read the latest version of this resource, so the last one that was read is compared: ${errorText(cause)}`
        return object
      }),
      readOther(api, chosen, other),
    ])
    if (number !== run.current) return
    setComparing(false)
    setCompared({
      key,
      names,
      pair:
        "text" in there ? null : comparedPair(target.kind, here, there.object),
      problem: "text" in there ? there.text : "",
      stale,
    })
  }

  // If the tab is closed, the previous result does not stay on screen.
  const current = compared?.key === key ? compared : null
  const result = useMemo(() => {
    if (!current?.pair) return null
    const { own, other, keys } = current.pair
    const { before, after, removed } = comparableSides(own, other, all)
    return {
      names: current.names,
      before: toYaml(before, { sortKeys: true }),
      after: toYaml(after, { sortKeys: true }),
      removed,
      keys,
    }
  }, [current, all])

  const view: ComparisonView | null = open
    ? {
        tabs,
        tabId: chosen?.id ?? null,
        onTab: (tabId) => choose({ tabId }),
        namespace: place.namespace,
        onNamespace: (namespace) => choose({ namespace }),
        name: place.name,
        onName: (name) => choose({ name }),
        blocked,
        comparing,
        onCompare: () => void compare(),
        problem: current?.problem ?? "",
        stale: current?.stale ?? "",
        result,
        all,
        onAll: setAll,
        unsaved,
        onClose: () => {
          forget()
          setOpen(false)
        },
      }
    : null
  return {
    menu: [
      {
        id: "compare",
        label: "Compare with…",
        disabled: null,
        select: () => {
          // If there is only one other tab that could be the target, selects it from the start. If
          // none, compares with another place in the same cluster.
          const others = tabs.filter(({ id }) => id !== own?.id)
          setPlace({
            tabId:
              others.length === 1
                ? others[0].id
                : others.length === 0
                  ? (own?.id ?? null)
                  : null,
            namespace: target.namespace,
            name: target.name,
          })
          setAll(false)
          setOpen(true)
        },
      },
    ],
    view,
  }
}

async function readOther(
  api: Pick<ClusterApi, "getResource" | "listApiResources">,
  { connectionId, name: cluster, signIn }: ConnectedCluster,
  target: ResourceRef,
): Promise<{ object: unknown } | { text: string }> {
  if (signIn) return { text: signInText(cluster) }
  try {
    return { object: await api.getResource(connectionId, target) }
  } catch (cause) {
    const problem = await explained(api, connectionId, target, cause)
    return { text: problemText(problem, placeLabel(target), cluster) }
  }
}

// A 404 for a missing kind or version arrives as a failure without a code. To tell it apart from a
// communication failure, reads the list of kinds of that version just once.
async function explained(
  api: Pick<ClusterApi, "listApiResources">,
  connectionId: string,
  { kind }: ResourceRef,
  cause: unknown,
): Promise<ElsewhereProblem> {
  const problem = problemOfCause(cause)
  if (problem.kind !== "failed") return problem
  try {
    const served = await api.listApiResources(connectionId, apiVersionOf(kind))
    return served?.some(({ name }) => name === kind.plural)
      ? problem
      : { kind: "unserved", what: versionedKind(kind) }
  } catch {
    return problem
  }
}
