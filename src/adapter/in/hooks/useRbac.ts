import { useMemo } from "react"
import { heldRefusals, type Send } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { useUsedBy } from "@/adapter/in/hooks/useUsedBy"
import { isSecretKind } from "@/domain/manifest"
import {
  aggregatedInto,
  bindingsOf,
  permissionsOf,
  podsWithSecret,
  type RbacKind,
  type RbacRead,
  type RbacSubject,
  rbacOf,
  roleOfObject,
  secretAccess,
  subjectLabel,
} from "@/domain/rbac"
import { cappedNote, namespacesNote, unreadNote } from "@/domain/read-note"
import {
  CLUSTER_ROLE_BINDING_KIND,
  CLUSTER_ROLE_KIND,
  isSameKind,
  type ResourceKind,
  ROLE_BINDING_KIND,
  ROLE_KIND,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const KINDS: Record<RbacKind, ResourceKind> = {
  Role: ROLE_KIND,
  ClusterRole: CLUSTER_ROLE_KIND,
  RoleBinding: ROLE_BINDING_KIND,
  ClusterRoleBinding: CLUSTER_ROLE_BINDING_KIND,
}
const ROLE_FIELDS = [
  "kind",
  "metadata/name",
  "metadata/namespace",
  "metadata/labels",
  "rules",
  "aggregationRule",
]
const BINDING_FIELDS = [
  "kind",
  "metadata/name",
  "metadata/namespace",
  "roleRef",
  "subjects",
]

// Which kind to read in which scope.
interface Wanted {
  kind: RbacKind
  // null means all namespaces, or a cluster-wide kind.
  namespace: string | null
  // Namespace to read instead when the all-namespaces read is refused.
  fallback?: string | null
}

const ALL: readonly RbacKind[] = [
  "Role",
  "ClusterRole",
  "RoleBinding",
  "ClusterRoleBinding",
]
// Scope for collecting all of a subject's permissions.
export const everywhere = (fallback: string | null): Wanted[] =>
  ALL.map((kind) => ({
    kind,
    namespace: null,
    fallback: KINDS[kind].namespaced ? fallback : null,
  }))
const inside = (namespace: string | null, kinds = ALL): Wanted[] =>
  kinds.map((kind) => ({
    kind,
    namespace: KINDS[kind].namespaced ? namespace : null,
  }))

// What could not be read and where the scope falls short. reason is passed through brief before
// being made into text.
interface Gap {
  what: string
  reason?: string
  // Cut off at the limit, or the namespace read instead.
  capped?: boolean
  only?: string
}

export const gapNotes = (
  gaps: readonly Gap[],
  brief: DetailContext["brief"],
): string[] =>
  gaps.map(({ what, reason, capped, only }) =>
    capped
      ? cappedNote(what)
      : only
        ? namespacesNote(what, [only])
        : unreadNote(what, brief(reason ?? "")),
  )

export async function readRbac(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  send: Send,
  wanted: readonly Wanted[],
) {
  const readOne = async ({
    kind,
    namespace,
    fallback,
  }: Wanted): Promise<{ read: RbacRead; gaps: Gap[] }> => {
    const resource = KINDS[kind]
    const within = resource.namespaced ? namespace : null
    const outcome = await send(`rbac ${resource.plural} ${within ?? "*"}`, () =>
      api.readObjects(connectionId, resource, {
        namespace: within ?? undefined,
        fields:
          kind === "Role" || kind === "ClusterRole"
            ? ROLE_FIELDS
            : BINDING_FIELDS,
      }),
    )
    if (outcome.kind === "read") {
      const { rows, truncated } = outcome.table
      return {
        read: {
          kind,
          namespace: within,
          objects: rows.map(({ object }) => object),
          partial: truncated,
        },
        gaps: truncated ? [{ what: resource.label, capped: true }] : [],
      }
    }
    const refused: Gap = {
      what: resource.namespaced
        ? `${resource.label} in ${within === null ? "all namespaces" : `namespace ${within}`}`
        : resource.label,
      reason: outcome.error,
    }
    if (outcome.code === 403 && within === null && fallback) {
      const narrow = await readOne({ kind, namespace: fallback })
      return {
        read: narrow.read,
        gaps: [
          refused,
          ...(narrow.gaps.length > 0
            ? narrow.gaps
            : [{ what: resource.label, only: fallback }]),
        ],
      }
    }
    return {
      read: { kind, namespace: within, objects: [], partial: true },
      gaps: [refused],
    }
  }
  const results = await settleLimited(wanted.map((one) => () => readOne(one)))
  const done = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  )
  return {
    kind: "read" as const,
    readAt: Date.now(),
    rbac: rbacOf(done.map(({ read }) => read)),
    gaps: done.flatMap(({ gaps }) => gaps),
  }
}

// Reads RBAC only once, when shown. Does not read while wanted is null. Refresh also clears
// remembered refusals, so that it can be read after permission is granted.
function useRbacRead(
  { api, connectionId, reconnects, refusals, brief }: DetailContext,
  wanted: Wanted[] | null,
  { key, active }: { key: string; active: boolean },
) {
  const { value, loading, readAt, refresh } = useRead(
    wanted
      ? () =>
          readRbac(
            api,
            connectionId,
            heldRefusals(refusals, reconnects),
            wanted,
          )
      : null,
    {
      key: JSON.stringify([connectionId, key]),
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  return {
    rbac: value?.rbac ?? null,
    // With even one, the answer is incomplete.
    gaps: gapNotes(value?.gaps ?? [], brief),
    loading,
    readAt,
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

const isRole = ({ target: { kind } }: DetailContext) =>
  isSameKind(kind, ROLE_KIND) || isSameKind(kind, CLUSTER_ROLE_KIND)

// Permission values of a single subject.
function usePermissionsOf(
  context: DetailContext,
  subject: RbacSubject | null,
  active: boolean,
) {
  const { target, kinds } = context
  const { rbac, ...read } = useRbacRead(
    context,
    subject && everywhere(target.namespace),
    { key: subject ? subjectLabel(subject) : "", active },
  )
  const permissions = useMemo(
    () => (rbac && subject ? permissionsOf(rbac, subject, kinds) : null),
    [rbac, subject, kinds],
  )
  return subject && { ...read, subject, permissions }
}

// Permissions tab of a ServiceAccount.
export function usePermissions(context: DetailContext) {
  const { target, tab, visible } = context
  const subject = useMemo(
    () =>
      isSameKind(target.kind, SERVICE_ACCOUNT_KIND) && target.namespace
        ? {
            kind: "ServiceAccount" as const,
            namespace: target.namespace,
            name: target.name,
          }
        : null,
    [target],
  )
  return usePermissionsOf(context, subject, visible && tab === "permissions")
}

export type PermissionsValue = NonNullable<ReturnType<typeof usePermissions>>

// Work screen "Permissions of Group devs". Shows permissions of subjects that are not
// ServiceAccounts (Users and Groups).
export function usePermissionsWork(context: DetailContext) {
  const { permissionsOf: subject, active, openRelated } = context
  const value = usePermissionsOf(context, subject, active && subject !== null)
  return (
    value && {
      ...value,
      openRelated,
      title: `Permissions of ${subjectLabel(value.subject)}`,
      dirty: false,
      discard: () => {},
    }
  )
}

// Bindings referencing a Role or ClusterRole, and aggregation targets.
export function useBoundTo(context: DetailContext) {
  const { target, object, live, isOpen } = context
  const role = useMemo(
    () => (object === null ? null : roleOfObject(object)),
    [object],
  )
  const shown = isRole(context)
  const isCluster = isSameKind(target.kind, CLUSTER_ROLE_KIND)
  // An aggregation target can be determined only when there are labels.
  const labelled = role !== null && Object.keys(role.labels).length > 0
  const { rbac, ...read } = useRbacRead(
    context,
    shown && isOpen("bound-to", true)
      ? inside(
          // A ClusterRole is referenced by RoleBindings of any namespace.
          target.namespace,
          isCluster
            ? [
                "RoleBinding",
                "ClusterRoleBinding",
                ...(labelled ? (["ClusterRole"] as const) : []),
              ]
            : ["RoleBinding"],
        )
      : null,
    { key: "bound-to", active: live && role !== null },
  )
  const found = useMemo(
    () =>
      rbac &&
      role && {
        bindings: bindingsOf(rbac, role),
        aggregated: isCluster ? aggregatedInto(rbac, role) : [],
        // Whether there are Bindings that could not be read or were cut off at the limit.
        partial: rbac.reads.some(
          ({ kind, partial }) =>
            partial &&
            (kind === "RoleBinding" || kind === "ClusterRoleBinding"),
        ),
      },
    [rbac, role, isCluster],
  )
  return shown ? { ...read, found } : null
}

export type BoundToValue = NonNullable<ReturnType<typeof useBoundTo>>

// Access tab of a Secret. Pods use the list Used by read. Secret values are not read.
export function useSecretAccess(
  context: DetailContext,
  usedBy: ReturnType<typeof useUsedBy>,
) {
  const { target, tab, visible } = context
  const isSecret = isSecretKind(target.kind)
  const { rbac, ...read } = useRbacRead(
    context,
    isSecret ? inside(target.namespace) : null,
    { key: "access", active: visible && tab === "access" },
  )
  const podList = isSecret ? (usedBy?.pods ?? null) : null
  const pods = useMemo(
    () => podList && podsWithSecret(podList, target.name),
    [podList, target.name],
  )
  const access = useMemo(
    () =>
      rbac &&
      secretAccess(
        rbac,
        target.namespace ?? "",
        target.name,
        (pods ?? []).flatMap(({ name, readable }) => (readable ? [name] : [])),
      ),
    [rbac, pods, target],
  )
  return isSecret
    ? {
        ...read,
        access,
        namespace: target.namespace ?? "",
        pods,
        podsNote: usedBy?.podsNote ?? "",
        podsLoading: usedBy?.loading ?? false,
      }
    : null
}

export type SecretAccessValue = NonNullable<ReturnType<typeof useSecretAccess>>
