import { useEffect, useMemo, useState } from "react"
import {
  type ListRead,
  objectReader,
  readListed,
} from "@/adapter/in/hooks/object-reader"
import { readVolumes } from "@/adapter/in/hooks/storage-reads"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import { DISRUPTION_BUDGET } from "@/domain/applied"
import { changeQuestion } from "@/domain/change-question"
import {
  DRAIN_NODE_FIELDS,
  type DrainGroup,
  type DrainPlan,
  drainPlan,
  inGroup,
  sentPods,
} from "@/domain/drain-plan"
import { errorText } from "@/domain/error-text"
import { EVICTION_BUDGET_FIELDS } from "@/domain/eviction"
import { isCordoned } from "@/domain/node-fit"
import { NODE_POD_FIELDS, onNode, terminatingFacts } from "@/domain/node-pods"
import { uidOf } from "@/domain/overview"
import { listedNote } from "@/domain/read-note"
import {
  isSameKind,
  NODE_KIND,
  POD_KIND,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"

export interface NodePodRow {
  row: ResourceRow
  facts: string[]
}

// Groups that lose something and require consent before starting
export type DrainConsent = Extract<DrainGroup, "emptyDir" | "unmanaged">
const CONSENTS: readonly DrainConsent[] = ["emptyDir", "unmanaged"]

export interface DrainWork extends DetailWorkFrame {
  question: string
  // The table for looking up Pod columns (Status and so on). null until read.
  table: ResourceTable | null
  plan: DrainPlan | null
  rowsOf: (group: DrainGroup) => NodePodRow[]
  readAt: number | null
  loading: boolean
  error: string
  cordoned: boolean
  // The groups requiring consent, their Pod counts and whether consented. Groups losing nothing are
  // not included.
  consents: { group: DrainConsent; count: number; agreed: boolean }[]
  onConsent: (group: DrainConsent, agreed: boolean) => void
  // The writable deadline. null if none.
  until: number | null
  // Why it cannot start. null if it can.
  blocked: string | null
  readOnly: boolean
  onOpenPod: (row: ResourceRow) => void
  onReadAgain: () => void
  onCancel: () => void
  onConfirm: () => void
}

// The work screen combining the check before draining a Node (Drain check) and the operation to
// start draining.
// Read only on open and when Check again is pressed. The tab (useNodeDrain) holds progress after
// starting.
// Also opened from the list row menu, so it returns values even before the object is read.
export function useDrainWork(context: DetailWorkContext): DrainWork | null {
  const {
    connectionId,
    connectionName,
    target,
    active,
    readOnly,
    refusals,
    brief,
    nodeDrain,
    openRelated,
    closeWork,
  } = context
  const isNode = isSameKind(target.kind, NODE_KIND)
  const isOpen = isNode && context.open === "drain"
  const [opening, setOpening] = useState({ isOpen, round: 0 })
  if (opening.isOpen !== isOpen)
    setOpening({ isOpen, round: opening.round + (isOpen ? 1 : 0) })
  // Pods consented to. If re-checking finds more Pods not consented to, that group's consent is
  // withdrawn.
  const [agreed, setAgreed] = useState<
    Record<DrainConsent, ReadonlySet<string>>
  >({ emptyDir: new Set(), unmanaged: new Set() })
  // biome-ignore lint/correctness/useExhaustiveDependencies: take consent again on every open
  useEffect(
    () => setAgreed({ emptyDir: new Set(), unmanaged: new Set() }),
    [opening.round],
  )
  const reader = objectReader(context)
  const read = useRead(
    isOpen
      ? async () => {
          const [node, pods, budgets, volumes, nodes] = await Promise.all([
            reader.one(target, DRAIN_NODE_FIELDS),
            reader.many(POD_KIND, {
              fieldSelector: onNode(target.name),
              fields: NODE_POD_FIELDS,
            }),
            readListed(context, reader, DISRUPTION_BUDGET, {
              fields: EVICTION_BUDGET_FIELDS,
            }),
            readVolumes(reader),
            reader.many(NODE_KIND, { fields: DRAIN_NODE_FIELDS }),
          ])
          return {
            kind: "read" as const,
            readAt: Date.now(),
            node,
            pods,
            budgets,
            volumes,
            nodes,
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, target.name, opening.round]),
      every: "open",
      active,
    },
  )
  const { value } = read
  const { copies } = nodeDrain
  const plan = useMemo(() => {
    if (!value) return null
    const short = (list: ListRead): ListRead => ({
      ...list,
      error: brief(list.error),
    })
    return drainPlan(
      target.name,
      {
        pods: value.pods,
        budgets: short(value.budgets),
        volumes: short(value.volumes),
        nodes: short(value.nodes),
      },
      copies,
    )
  }, [value, target.name, copies, brief])
  const rows = useMemo(
    () =>
      new Map(
        (value?.pods.table?.rows ?? []).map((row) => [uidOf(row.object), row]),
      ),
    [value],
  )
  if (!isNode) return null

  const node = value?.node.state === "found" ? value.node.object : null
  const error = !value
    ? errorText(read.error)
    : value.node.state === "missing"
      ? "This node no longer exists"
      : value.node.state === "unknown"
        ? `Could not read this node: ${brief(value.node.reason)}`
        : plan === null
          ? listedNote("the pods on this node", {
              ...value.pods,
              error: brief(value.pods.error),
            })
          : ""
  const consents = CONSENTS.flatMap((group) => {
    // Pods not sent are not deleted, so no consent is asked
    const pods = (plan ? inGroup(plan, group) : []).filter(
      ({ problem }) => problem === undefined,
    )
    return pods.length === 0
      ? []
      : [
          {
            group,
            count: pods.length,
            agreed: pods.every(({ uid }) => agreed[group].has(uid)),
          },
        ]
  })
  // While re-checking, do not let it start with the previous plan
  const blocked = read.loading
    ? "Checking this node"
    : error || !plan || !node
      ? "This node could not be checked"
      : (nodeDrain.busy ??
        (plan.evict.length === 0
          ? "There is nothing to evict. Use Cordon to keep new pods away"
          : sentPods(plan).length === 0
            ? "None of the pods can be evicted. Use Cordon to keep new pods away"
            : consents.some(({ agreed }) => !agreed)
              ? "Confirm what is lost first"
              : null))
  return {
    title: `Drain ${target.name}`,
    // Consent can be given again by reopening, so do not ask before leaving
    dirty: false,
    discard: () => {},
    question: changeQuestion({
      action: "Drain",
      kind: "node",
      name: target.name,
      namespace: null,
      connection: connectionName,
    }),
    table: value?.pods.table ?? null,
    plan,
    rowsOf: (group) =>
      (plan ? inGroup(plan, group) : []).flatMap(({ uid, facts, object }) => {
        const row = rows.get(uid)
        return row
          ? [
              {
                row,
                facts: [
                  ...facts,
                  ...terminatingFacts(object, value?.readAt ?? 0),
                ],
              },
            ]
          : []
      }),
    readAt: read.readAt,
    loading: read.loading,
    error,
    cordoned: isCordoned(node),
    consents,
    onConsent: (group, agree) =>
      setAgreed((now) => ({
        ...now,
        [group]: new Set(
          agree && plan ? inGroup(plan, group).map(({ uid }) => uid) : [],
        ),
      })),
    until: nodeDrain.until,
    blocked,
    readOnly,
    onOpenPod: ({ namespace, name }) =>
      openRelated({ group: "", kind: "Pod", namespace, name })?.(),
    onReadAgain: () => {
      refusals.clear()
      read.refresh()
    },
    onCancel: closeWork,
    onConfirm: () => {
      if (blocked || !plan || !node) return
      if (nodeDrain.start({ name: target.name, uid: uidOf(node) }, plan))
        closeWork()
    },
  }
}
