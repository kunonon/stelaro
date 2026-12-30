// Builds the body of a Role and Binding to hand to an administrator from missing permissions. The
// app neither applies nor sends it.
import type { AccessQuestion } from "@/domain/access"
import { toYaml } from "@/domain/manifest"
import { RBAC_GROUP, type RbacSubject } from "@/domain/rbac"

// The name of the Role and Binding to create. Different subjects and contents get different names.
// With the same name, applying a later request would overwrite and erase permissions granted by an
// earlier one. The administrator may change it to fit their conventions.
function requestName(needs: readonly Need[], subject: RbacSubject | null) {
  // A marker only for telling them apart (FNV-1a).
  let hash = 0x811c9dc5
  for (const letter of JSON.stringify([subject, rulesFor(needs)]))
    hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 0x01000193) >>> 0
  return `access-request-${hash.toString(36)}`
}

type Need = AccessQuestion

// Verbs whose names a rule cannot restrict. Creation of a subresource can be restricted because
// there is a target name.
const NAMELESS = ["list", "watch", "create", "deletecollection"]

interface RequestRule {
  apiGroups: string[]
  resources: string[]
  // Not added to rules that do not restrict names.
  resourceNames?: string[]
  verbs: string[]
}

// Resources needing the same verbs and names are combined into one rule per group. Operations
// rejected for a specific name allow only that name (never ask for more than needed).
function rulesFor(needs: readonly Need[]): RequestRule[] {
  const names = new Map<string, Set<string>>()
  for (const { group, resource, subresource, verb, name } of needs) {
    const key = JSON.stringify([
      group,
      subresource ? `${resource}/${subresource}` : resource,
      verb,
    ])
    // An empty name means any name.
    const scope = subresource || !NAMELESS.includes(verb) ? (name ?? "") : ""
    names.set(key, (names.get(key) ?? new Set()).add(scope))
  }
  const verbs = new Map<string, Set<string>>()
  for (const [key, found] of names) {
    const [group, resource, verb] = JSON.parse(key) as string[]
    const target = JSON.stringify([
      group,
      resource,
      found.has("") ? [] : [...found].sort(),
    ])
    verbs.set(target, (verbs.get(target) ?? new Set()).add(verb))
  }
  const rules = new Map<string, RequestRule>()
  for (const [key, found] of verbs) {
    const [group, resource, resourceNames] = JSON.parse(key) as [
      string,
      string,
      string[],
    ]
    const wanted = [...found].sort()
    const same = JSON.stringify([group, resourceNames, wanted])
    const rule = rules.get(same)
    if (rule) rule.resources.push(resource)
    else
      rules.set(same, {
        apiGroups: [group],
        resources: [resource],
        ...(resourceNames.length > 0 && { resourceNames }),
        verbs: wanted,
      })
  }
  return [...rules.values()]
}

// Creates a Role and RoleBinding per namespace, and a ClusterRole and ClusterRoleBinding for
// cluster-wide requests. If subject is null, leaves the name empty with a note to fill it in.
export function roleRequest(
  needs: readonly Need[],
  subject: RbacSubject | null,
  // The API server URL, so the recipient can check which cluster the request is for.
  server?: string,
): string {
  const namespaces = [...new Set(needs.map(({ namespace }) => namespace))].sort(
    (a, b) => (a ?? "").localeCompare(b ?? ""),
  )
  const documents = namespaces.flatMap((namespace) => {
    const [role, binding] =
      namespace === null
        ? ["ClusterRole", "ClusterRoleBinding"]
        : ["Role", "RoleBinding"]
    const wanted = needs.filter((need) => need.namespace === namespace)
    const name = requestName(wanted, subject)
    const head = (kind: string) => ({
      apiVersion: `${RBAC_GROUP}/v1`,
      kind,
      metadata: { name, ...(namespace !== null && { namespace }) },
    })
    return [
      {
        ...head(role),
        rules: rulesFor(wanted),
      },
      {
        ...head(binding),
        roleRef: { apiGroup: RBAC_GROUP, kind: role, name },
        subjects: [
          subject?.kind === "ServiceAccount"
            ? {
                kind: subject.kind,
                name: subject.name,
                namespace: subject.namespace,
              }
            : {
                apiGroup: RBAC_GROUP,
                kind: subject?.kind ?? "User",
                name: subject?.name ?? "",
              },
        ],
      },
    ]
  })
  // For things whose names change, such as Pods, so the administrator can decide whether to
  // broaden.
  const limited = rulesFor(needs).some(({ resourceNames }) => resourceNames)
  return [
    ...(server ? [`# Cluster: ${server}\n`] : []),
    ...(subject
      ? []
      : ["# Enter the user name in subjects before you send this.\n"]),
    ...(limited
      ? [
          "# resourceNames limits a rule to the names that were refused. Remove it to allow every name.\n",
        ]
      : []),
    documents.map((document) => toYaml(document)).join("---\n"),
  ].join("")
}
