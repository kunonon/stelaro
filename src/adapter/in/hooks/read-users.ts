import { listOf, type Send } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { UserLists } from "@/domain/reference-users"
import {
  POD_REFERENCE_FIELDS,
  REVISION_REFERENCE_FIELDS,
  TEMPLATE_KINDS,
  TEMPLATE_REFERENCE_FIELDS,
} from "@/domain/references"
import {
  CONTROLLER_REVISION_KIND,
  INGRESS_KIND,
  POD_KIND,
  type ResourceKind,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const NAMED = ["apiVersion", "kind", "metadata/name", "metadata/uid"]

export interface UsersRead {
  readAt: number
  lists: UserLists
  // Previous revisions of StatefulSets and DaemonSets. Read only when asked.
  revisions: readonly unknown[]
  // Kinds that could not be read, and why. detail is the full rejection reason.
  failed: { what: string; reason: string; detail: string }[]
  // Kinds read
  checked: string[]
  // Kinds cut off at the limit
  capped: string[]
}

// There is no API to follow references backwards, so reads the lists of kinds in one namespace that
// could be users.
// With secret, also reads kinds that reference only Secrets.
export async function readUsers(
  api: Pick<ClusterApi, "readObjects">,
  send: Send,
  connectionId: string,
  namespace: string,
  { secret, revisions = false }: { secret: boolean; revisions?: boolean },
): Promise<UsersRead> {
  const wanted: { kind: ResourceKind; fields: readonly string[] }[] = [
    { kind: POD_KIND, fields: POD_REFERENCE_FIELDS },
    ...TEMPLATE_KINDS.map((kind) => ({
      kind,
      fields: TEMPLATE_REFERENCE_FIELDS,
    })),
    ...(secret
      ? [
          {
            kind: SERVICE_ACCOUNT_KIND,
            fields: [...NAMED, "imagePullSecrets"],
          },
          { kind: INGRESS_KIND, fields: [...NAMED, "spec/tls"] },
        ]
      : []),
    ...(revisions
      ? [{ kind: CONTROLLER_REVISION_KIND, fields: REVISION_REFERENCE_FIELDS }]
      : []),
  ]
  const results = await settleLimited(
    wanted.map(({ kind, fields }) => async () => ({
      kind,
      read: await send(listOf(kind, namespace), () =>
        api.readObjects(connectionId, kind, { namespace, fields }),
      ),
    })),
  )
  const settled = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  )
  const tableOf = (wanted: ResourceKind) => {
    const read = settled.find(({ kind }) => kind === wanted)?.read
    return read?.kind === "read" ? read.table : null
  }
  const objectsOf = (kind: ResourceKind) =>
    tableOf(kind)?.rows.map(({ object }) => object) ?? []
  return {
    readAt: Date.now(),
    lists: {
      pods: objectsOf(POD_KIND),
      workloads: TEMPLATE_KINDS.flatMap(objectsOf),
      serviceAccounts: tableOf(SERVICE_ACCOUNT_KIND)
        ? objectsOf(SERVICE_ACCOUNT_KIND)
        : null,
      ingresses: objectsOf(INGRESS_KIND),
    },
    revisions: objectsOf(CONTROLLER_REVISION_KIND),
    failed: settled.flatMap(({ kind, read }) =>
      read.kind === "refused"
        ? [
            {
              what: kind.label,
              reason: read.code === 403 ? "forbidden" : read.error,
              detail: read.code === 403 ? read.error : "",
            },
          ]
        : [],
    ),
    checked: wanted
      .filter(({ kind }) => tableOf(kind) !== null)
      .map(({ kind }) => kind.label),
    capped: wanted
      .filter(({ kind }) => tableOf(kind)?.truncated)
      .map(({ kind }) => kind.label),
  }
}
