import { useMemo } from "react"
import { heldRefusals, type Send } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { record, text } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import { type Controller, controllerOf, isControlledBy } from "@/domain/owners"
import { plural } from "@/domain/plural"
import {
  CONTROLLER_REVISION_KIND,
  isSameKind,
  POD_KIND,
  REPLICA_SET_KIND,
  REPLICATION_CONTROLLER_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
} from "@/domain/resource"
import { type TemplateDiff, templateDiffOf } from "@/domain/template-diff"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

const HASH = "controller-revision-hash"
const REVISION_FIELDS = ["metadata/ownerReferences", "data/spec/template"]

// Owners whose spec.template becomes a Pod as is.
const TEMPLATE_KINDS: ResourceKind[] = [
  REPLICA_SET_KIND,
  REPLICATION_CONTROLLER_KIND,
  ...RESOURCE_KINDS.filter(
    ({ group, kind }) => group === "batch" && kind === "Job",
  ),
]

type Template = ReadOutcome<{ template: unknown }>

const refuse = (error: string): Template => ({
  kind: "refused",
  code: null,
  error,
  retryable: false,
})

// Function that reads the template that created the Pod. null for owners with no determinable
// comparison target (Node, CRD and so on). StatefulSet and DaemonSet are compared not with the
// current template but with the revision (ControllerRevision) the Pod's label points to.
function readerOf(
  api: Pick<ClusterApi, "readObject" | "readObjects">,
  connectionId: string,
  send: Send,
  namespace: string,
  pod: unknown,
  { group, kind, name, uid }: Controller,
): (() => Promise<Template>) | null {
  const own = TEMPLATE_KINDS.find(
    (entry) => entry.group === group && entry.kind === kind,
  )
  if (own)
    return async () => {
      const outcome = await send(`get ${kind} ${namespace} ${name}`, () =>
        api.readObject(connectionId, { kind: own, namespace, name }, [
          "metadata/uid",
          "spec/template",
        ]),
      )
      if (outcome.kind === "refused") return outcome
      return uidOf(outcome.object) === uid
        ? {
            kind: "read",
            readAt: outcome.readAt,
            template: record(record(outcome.object).spec).template,
          }
        : refuse(`${kind} ${name} was deleted and created again`)
    }
  if (group !== "apps" || (kind !== "StatefulSet" && kind !== "DaemonSet"))
    return null
  const hash = text(record(record(record(pod).metadata).labels)[HASH])
  if (!hash)
    return async () => refuse(`the pod does not have the label ${HASH}`)
  return async () => {
    // A StatefulSet Pod's label is the revision name; a DaemonSet Pod's label is the value of the
    // same label as the revision.
    const outcome =
      kind === "StatefulSet"
        ? await send(`get ControllerRevision ${namespace} ${hash}`, () =>
            api.readObject(
              connectionId,
              { kind: CONTROLLER_REVISION_KIND, namespace, name: hash },
              REVISION_FIELDS,
            ),
          )
        : await send(`list ControllerRevision ${namespace} ${hash}`, () =>
            api.readObjects(connectionId, CONTROLLER_REVISION_KIND, {
              namespace,
              labelSelector: `${HASH}=${hash}`,
              fields: REVISION_FIELDS,
            }),
          )
    if (outcome.kind === "refused") return outcome
    const revision = (
      "table" in outcome
        ? outcome.table.rows.map(({ object }) => object)
        : [outcome.object]
    ).find((object) => isControlledBy(object, uid))
    return revision
      ? {
          kind: "read",
          readAt: outcome.readAt,
          template: record(record(record(revision).data).spec).template,
        }
      : refuse(`revision ${hash} of ${kind} ${name} no longer exists`)
  }
}

export interface TemplateDiffSection {
  owner: string
  // Whether compared with the owner's current template rather than a revision. Templates of
  // ReplicaSets and the like can be rewritten after the Pod is created.
  current: boolean
  // null until reading finishes and when unreadable.
  diff: TemplateDiff | null
  summary: string
  error: string
  readAt: number | null
  refresh: () => void
}

// Difference between a Pod and the template that created it. Read once when the section is opened.
// account is the Pod's ServiceAccount.
export function useTemplateDiff(
  {
    api,
    connectionId,
    target: { kind, namespace },
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  }: DetailContext,
  account: unknown,
): TemplateDiffSection | null {
  const owner = isSameKind(kind, POD_KIND) ? controllerOf(object) : null
  const reader =
    owner && namespace
      ? readerOf(
          api,
          connectionId,
          heldRefusals(refusals, reconnects),
          namespace,
          object,
          owner,
        )
      : null
  const { value, error, readAt, refresh } = useRead(
    reader && isOpen("template-diff") ? reader : null,
    {
      key: JSON.stringify([connectionId, uidOf(object), owner?.uid]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const ownerKind = owner?.kind ?? ""
  const diff = useMemo(
    () =>
      value ? templateDiffOf(object, value.template, ownerKind, account) : null,
    [object, value, ownerKind, account],
  )
  if (!owner || !reader) return null
  return {
    owner: `${owner.kind} ${owner.name}`,
    current: !["StatefulSet", "DaemonSet"].includes(owner.kind),
    diff,
    summary: diff
      ? diff.changes.length === 0
        ? "no differences"
        : plural(diff.changes.length, "difference")
      : "not compared",
    error: brief(error),
    readAt,
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}
