// Computes RBAC rules by subject, by operation and by Role. Decisions match the API server's RBAC
// authorization. RBAC only adds up permissions; there are no denials. Other authorizers (webhook,
// Node and so on) are not considered.
import { isRecord, list, record, text } from "@/domain/json"
import { matchesSelector } from "@/domain/network-policy"
import type { ReferenceUse } from "@/domain/references"
import { isFinished, referencesOf } from "@/domain/references"
import type { RelatedRef, ResourceKind } from "@/domain/resource"

export const RBAC_GROUP = "rbac.authorization.k8s.io"

export type RbacKind =
  | "Role"
  | "ClusterRole"
  | "RoleBinding"
  | "ClusterRoleBinding"

export type RbacSubject =
  | { kind: "User" | "Group"; name: string }
  | { kind: "ServiceAccount"; namespace: string; name: string }

export interface RbacRule {
  verbs: string[]
  apiGroups: string[]
  resources: string[]
  // Empty means any name matches.
  resourceNames: string[]
  nonResourceURLs: string[]
}

// A rule on resources. The answer to a query for one's own rules (SelfSubjectRulesReview) has the
// same shape.
export type ResourceRule = Omit<RbacRule, "nonResourceURLs">

export interface RbacRole {
  kind: "Role" | "ClusterRole"
  namespace: string | null
  name: string
  labels: Record<string, string>
  rules: RbacRule[]
  // Selectors that choose the source ClusterRoles when aggregating. Empty if not aggregating.
  selectors: unknown[]
}

export interface RbacBinding {
  kind: "RoleBinding" | "ClusterRoleBinding"
  // null applies to the whole cluster.
  namespace: string | null
  name: string
  role: { kind: "Role" | "ClusterRole"; name: string }
  subjects: RbacSubject[]
}

// The result of reading one kind.
export interface RbacRead {
  kind: RbacKind
  // The range that was read. null means everything.
  namespace: string | null
  objects: readonly unknown[]
  // Whether the read was rejected or cut off at the limit.
  partial: boolean
}

export interface Rbac {
  roles: RbacRole[]
  bindings: RbacBinding[]
  reads: readonly RbacRead[]
}

export interface RbacGrant {
  binding: RbacBinding
  // Which subject in the Binding this is received as (direct naming, or a group it belongs to).
  subject: RbacSubject
  rule: RbacRule
}

export interface RbacRequest {
  verb: string
  group: string
  resource: string
  subresource?: string
  // Absent for creation and for lists not narrowed by name.
  name?: string
}

// The core apiGroups is an empty string, so empty values are kept too.
const strings = (value: unknown) =>
  list(value).filter((entry): entry is string => typeof entry === "string")

const ruleOf = (value: unknown): RbacRule => {
  const rule = record(value)
  return {
    verbs: strings(rule.verbs),
    apiGroups: strings(rule.apiGroups),
    resources: strings(rule.resources),
    resourceNames: strings(rule.resourceNames),
    nonResourceURLs: strings(rule.nonResourceURLs),
  }
}

export const rulesOf = (object: unknown): RbacRule[] =>
  list(record(object).rules).map(ruleOf)

const ACCOUNT_USER = /^system:serviceaccount:([^:]+):([^:]+)$/

// A ServiceAccount written as a user name is treated as a ServiceAccount (the API server considers
// them the same subject).
export function subjectOf(
  value: unknown,
  bindingNamespace: string | null,
): RbacSubject | null {
  const subject = record(value)
  const name = text(subject.name)
  if (!name) return null
  switch (subject.kind) {
    case "Group":
      return { kind: "Group", name }
    case "User": {
      const [, namespace, account] = ACCOUNT_USER.exec(name) ?? []
      return account
        ? { kind: "ServiceAccount", namespace, name: account }
        : { kind: "User", name }
    }
    case "ServiceAccount": {
      // A subject with no namespace applies to the ServiceAccount in the Binding's namespace.
      const namespace = text(subject.namespace) || bindingNamespace
      return namespace ? { kind: "ServiceAccount", namespace, name } : null
    }
  }
  return null
}

export function bindingOf(object: unknown): RbacBinding {
  const { kind, metadata, roleRef, subjects } = record(object)
  const cluster = kind === "ClusterRoleBinding"
  const namespace = cluster ? null : text(record(metadata).namespace)
  return {
    kind: cluster ? "ClusterRoleBinding" : "RoleBinding",
    namespace,
    name: text(record(metadata).name),
    role: {
      kind: record(roleRef).kind === "Role" ? "Role" : "ClusterRole",
      name: text(record(roleRef).name),
    },
    subjects: list(subjects).flatMap((subject) => {
      const found = subjectOf(subject, namespace)
      return found ? [found] : []
    }),
  }
}

export function roleOfObject(object: unknown): RbacRole {
  const { kind, metadata, aggregationRule } = record(object)
  const { name, namespace, labels } = record(metadata)
  return {
    kind: kind === "Role" ? "Role" : "ClusterRole",
    namespace: kind === "Role" ? text(namespace) : null,
    name: text(name),
    labels: record(labels) as Record<string, string>,
    rules: rulesOf(object),
    selectors: list(record(aggregationRule).clusterRoleSelectors),
  }
}

export function rbacOf(reads: readonly RbacRead[]): Rbac {
  const objects = (...kinds: RbacKind[]) =>
    reads
      .filter(({ kind }) => kinds.includes(kind))
      .flatMap(({ objects }) => objects)
  return {
    roles: objects("Role", "ClusterRole").map(roleOfObject),
    bindings: objects("RoleBinding", "ClusterRoleBinding").map(bindingOf),
    reads,
  }
}

const sameSubject = (a: RbacSubject, b: RbacSubject) =>
  a.kind === b.kind &&
  a.name === b.name &&
  (a.kind !== "ServiceAccount" ||
    b.kind !== "ServiceAccount" ||
    a.namespace === b.namespace)

// The subjects that apply when authenticated as this subject. The groups a User belongs to cannot
// be known from the API.
function identitiesOf(subject: RbacSubject): RbacSubject[] {
  if (subject.kind !== "ServiceAccount") return [subject]
  return [
    subject,
    ...[
      `system:serviceaccounts:${subject.namespace}`,
      "system:serviceaccounts",
      "system:authenticated",
    ].map((name) => ({ kind: "Group" as const, name })),
  ]
}

export type RoleState =
  | { state: "found"; role: RbacRole }
  // Not in the range that was read. The Binding allows nothing.
  | { state: "missing" }
  // Not read, so neither its existence nor its rules are known.
  | { state: "unread" }

export function roleOf(rbac: Rbac, binding: RbacBinding): RoleState {
  const namespace = binding.role.kind === "Role" ? binding.namespace : null
  const role = rbac.roles.find(
    (role) =>
      role.kind === binding.role.kind &&
      role.name === binding.role.name &&
      role.namespace === namespace,
  )
  if (role) return { state: "found", role }
  const whole = rbac.reads.some(
    (read) =>
      read.kind === binding.role.kind &&
      !read.partial &&
      (read.namespace === null || read.namespace === namespace),
  )
  return { state: whole ? "missing" : "unread" }
}

// Bindings that apply to the subject, ordered by direct naming, then narrower groups (built-in
// Bindings that apply to everyone go last).
function bindingsFor(rbac: Rbac, subject: RbacSubject) {
  const rest = new Set(rbac.bindings)
  return identitiesOf(subject).flatMap((identity) =>
    [...rest]
      .filter(({ subjects }) =>
        subjects.some((entry) => sameSubject(entry, identity)),
      )
      .map((binding) => {
        rest.delete(binding)
        return { binding, subject: identity }
      }),
  )
}

// URL rules have no effect in a RoleBinding.
const effectiveRules = (binding: RbacBinding, role: RbacRole) =>
  role.rules.filter(
    ({ resources }) => binding.namespace === null || resources.length > 0,
  )

export const grantsOf = (rbac: Rbac, subject: RbacSubject): RbacGrant[] =>
  bindingsFor(rbac, subject).flatMap(({ binding, subject }) => {
    const found = roleOf(rbac, binding)
    return found.state === "found"
      ? effectiveRules(binding, found.role).map((rule) => ({
          binding,
          subject,
          rule,
        }))
      : []
  })

const has = (values: readonly string[], value: string) =>
  values.includes("*") || values.includes(value)

// The spelling "pods/*" matches nothing in the API server.
const coversResource = (
  { resources }: ResourceRule,
  { resource, subresource }: RbacRequest,
) =>
  has(resources, subresource ? `${resource}/${subresource}` : resource) ||
  (subresource !== undefined && resources.includes(`*/${subresource}`))

// Whether a rule matches an operation, ignoring the name.
const covers = (rule: ResourceRule, request: RbacRequest) =>
  has(rule.verbs, request.verb) &&
  has(rule.apiGroups, request.group) &&
  coversResource(rule, request)

const coversName = ({ resourceNames }: ResourceRule, { name }: RbacRequest) =>
  resourceNames.length === 0 ||
  (name !== undefined && resourceNames.includes(name))

export const allows = (rule: ResourceRule, request: RbacRequest): boolean =>
  covers(rule, request) && coversName(rule, request)

// Whether it can be done for at least one name. Creation has no name, so rules that restrict names
// do not allow it.
export const allowsSome = (rule: ResourceRule, request: RbacRequest): boolean =>
  covers(rule, request) &&
  (rule.resourceNames.length === 0 ||
    request.verb !== "create" ||
    request.subresource !== undefined)

// Where a rule fails to match an operation, in descending order of effort to fix (a different
// resource means a rule that allows something else).
export type Mismatch = "resource" | "group" | "namespace" | "name" | "verb"
const DISTANCE: Record<Mismatch, number> = {
  resource: 5,
  group: 5,
  namespace: 3,
  name: 2,
  verb: 1,
}

export interface NearRule extends RbacGrant {
  // Empty means this rule allows it.
  mismatches: Mismatch[]
}

// The rules that apply to the subject and come closest to the operation. Returns one per Binding,
// closest first.
export function nearestRules(
  rbac: Rbac,
  subject: RbacSubject,
  request: RbacRequest & { namespace: string | null },
): NearRule[] {
  const distance = ({ mismatches }: NearRule) =>
    mismatches.reduce((sum, at) => sum + DISTANCE[at], 0)
  const best = new Map<RbacBinding, NearRule>()
  for (const grant of grantsOf(rbac, subject)) {
    const { rule, binding } = grant
    if (rule.resources.length === 0) continue
    const fits: Record<Mismatch, boolean> = {
      resource: coversResource(rule, request),
      group: has(rule.apiGroups, request.group),
      namespace:
        binding.namespace === null || binding.namespace === request.namespace,
      name: coversName(rule, request),
      verb: has(rule.verbs, request.verb),
    }
    const near: NearRule = {
      ...grant,
      mismatches: (Object.keys(DISTANCE) as Mismatch[]).filter(
        (at) => !fits[at],
      ),
    }
    // Built-in Bindings that apply to everyone show only rules for the same resource.
    if (grant.subject.kind === "Group" && !fits.resource) continue
    const known = best.get(binding)
    if (!known || distance(near) < distance(known)) best.set(binding, near)
  }
  return [...best.values()].sort((a, b) => distance(a) - distance(b))
}

// The form of a subject passed to an authorization query. whole says whether all of its groups are
// known (a User's groups cannot be known from the API, so a "not allowed" answer is not certain).
export function reviewSubject(subject: RbacSubject): {
  user: string
  groups: string[]
  whole: boolean
} {
  if (subject.kind === "ServiceAccount")
    return {
      user: `system:serviceaccount:${subject.namespace}:${subject.name}`,
      groups: identitiesOf(subject)
        .filter(({ kind }) => kind === "Group")
        .map(({ name }) => name),
      whole: true,
    }
  return subject.name === "system:anonymous"
    ? { user: subject.name, groups: ["system:unauthenticated"], whole: true }
    : { user: subject.name, groups: ["system:authenticated"], whole: false }
}

// Bindings that reference the Role.
export const bindingsOf = (
  { bindings }: Rbac,
  role: Pick<RbacRole, "kind" | "namespace" | "name">,
): RbacBinding[] =>
  bindings.filter(
    (binding) =>
      binding.role.kind === role.kind &&
      binding.role.name === role.name &&
      (role.kind === "ClusterRole" || binding.namespace === role.namespace),
  )

// Names of the aggregated ClusterRoles that include this ClusterRole's rules. An aggregation target
// can be aggregated further.
export function aggregatedInto(
  { roles }: Rbac,
  source: Pick<RbacRole, "name" | "labels">,
): string[] {
  const found = new Map<string, RbacRole>()
  const visit = ({ labels }: Pick<RbacRole, "labels">) => {
    for (const role of roles) {
      if (
        role.kind !== "ClusterRole" ||
        role.name === source.name ||
        found.has(role.name) ||
        !role.selectors.some((selector) => matchesSelector(selector, labels))
      )
        continue
      found.set(role.name, role)
      visit(role)
    }
  }
  visit(source)
  return [...found.keys()].sort()
}

// UI text.

export const subjectLabel = (subject: RbacSubject): string =>
  subject.kind === "ServiceAccount"
    ? `ServiceAccount ${subject.namespace}/${subject.name}`
    : `${subject.kind} ${subject.name}`

const ACCOUNTS_IN = "system:serviceaccounts:"
const GROUP_NOTES = new Map([
  ["system:authenticated", "every signed-in user and ServiceAccount"],
  ["system:unauthenticated", "anonymous requests"],
  ["system:serviceaccounts", "every ServiceAccount"],
])
// Who is in a built-in group. Empty for other groups (neither the number nor the members can be
// known from the API).
export function groupNote({ kind, name }: RbacSubject): string {
  if (kind !== "Group") return ""
  return name.startsWith(ACCOUNTS_IN)
    ? `ServiceAccounts in namespace ${name.slice(ACCOUNTS_IN.length)}`
    : (GROUP_NOTES.get(name) ?? "")
}

// "RoleBinding/edit". Also used for Roles.
export const bindingLabel = ({
  kind,
  name,
}: {
  kind: RbacKind
  name: string
}) => `${kind}/${name}`

// Where to open it in the detail pane.
export const bindingTarget = ({
  kind,
  namespace,
  name,
}: RbacBinding): RelatedRef => ({ group: RBAC_GROUP, kind, namespace, name })
export const roleTarget = ({ role, namespace }: RbacBinding): RelatedRef => ({
  group: RBAC_GROUP,
  kind: role.kind,
  namespace: role.kind === "Role" ? namespace : null,
  name: role.name,
})

export const scopeText = (namespace: string | null) =>
  namespace === null ? "Cluster-wide" : `Namespace ${namespace}`

// "deployments.apps/scale". The same spelling as kubectl describe role. For core, just the resource
// name.
export function resourceName(group: string, resource: string): string {
  if (group === "" || (group === "*" && resource === "*")) return resource
  const [name, ...sub] = resource.split("/")
  return [`${name}.${group}`, ...sub].join("/")
}

export const resourcesText = ({
  apiGroups,
  resources,
  nonResourceURLs,
}: RbacRule) =>
  [
    ...apiGroups.flatMap((group) =>
      resources.map((resource) => resourceName(group, resource)),
    ),
    ...nonResourceURLs,
  ].join(", ")

// Target names. URL rules have no names.
export const namesText = ({ resources, resourceNames }: RbacRule) =>
  resources.length === 0
    ? ""
    : resourceNames.length === 0
      ? "Any"
      : resourceNames.join(", ")

// The part written in a rule that allows nothing. The spelling "pods/*" matches nothing. A
// RoleBinding does not allow cluster-wide kinds. However, operations on the Namespace itself are
// treated as operations inside that namespace, and bind is checked against permissions in the
// namespace where the RoleBinding is created.
function idleText(
  { binding: { namespace }, rule }: RbacGrant,
  kinds: readonly ResourceKind[],
): string {
  const malformed = rule.resources.filter((name) => /^[^*]+\/\*$/.test(name))
  const cluster =
    namespace === null
      ? []
      : kinds
          .filter(
            ({ group, plural, namespaced }) =>
              !namespaced &&
              rule.resources.includes(plural) &&
              has(rule.apiGroups, group) &&
              !(group === "" && plural === "namespaces") &&
              !(plural === "clusterroles" && has(rule.verbs, "bind")),
          )
          .map(({ plural }) => plural)
  return [
    ...(malformed.length > 0
      ? [`Matches nothing: ${malformed.join(", ")}`]
      : []),
    ...(cluster.length > 0
      ? [`No effect in a namespace: ${cluster.join(", ")}`]
      : []),
  ].join(". ")
}

// A set of operations. cluster marks those that cannot be checked within a namespace (a RoleBinding
// does not allow them).
interface Operation {
  verbs: readonly string[]
  group: string
  resource: string
  cluster?: boolean
}

const CHANGES = ["create", "update", "patch"]
// Operations that can create Pods. A Job's template cannot be changed after creation.
const POD_CREATORS: readonly Operation[] = [
  { verbs: ["create"], group: "", resource: "pods" },
  { verbs: CHANGES, group: "", resource: "replicationcontrollers" },
  ...["deployments", "replicasets", "statefulsets", "daemonsets"].map(
    (resource) => ({ verbs: CHANGES, group: "apps", resource }),
  ),
  { verbs: ["create"], group: "batch", resource: "jobs" },
  { verbs: CHANGES, group: "batch", resource: "cronjobs" },
]
const SECRET_READS = ["get", "list", "watch"]

// High-impact permissions listed first.
const SENSITIVE: readonly { what: string; operations: readonly Operation[] }[] =
  [
    {
      what: "Read Secrets",
      operations: [{ verbs: SECRET_READS, group: "", resource: "secrets" }],
    },
    { what: "Create Pods", operations: POD_CREATORS },
    {
      what: "Escalate Roles",
      operations: [
        { verbs: ["escalate"], group: RBAC_GROUP, resource: "roles" },
        {
          verbs: ["escalate"],
          group: RBAC_GROUP,
          resource: "clusterroles",
          cluster: true,
        },
      ],
    },
    {
      what: "Bind Roles",
      operations: ["roles", "clusterroles"].map((resource) => ({
        verbs: ["bind"],
        group: RBAC_GROUP,
        resource,
      })),
    },
    {
      what: "Impersonate",
      operations: [
        ...["users", "groups"].map((resource) => ({
          verbs: ["impersonate"],
          group: "",
          resource,
          cluster: true,
        })),
        { verbs: ["impersonate"], group: "", resource: "serviceaccounts" },
      ],
    },
  ]

// Operations a rule allows. Resources with the same verbs are combined on one line ("create, patch:
// deployments.apps").
function operationLines(
  rule: RbacRule,
  operations: readonly Operation[],
  namespace: string | null,
): string[] {
  const byVerbs = new Map<string, string[]>()
  for (const { verbs, group, resource, cluster } of operations) {
    if (cluster && namespace !== null) continue
    const allowed = verbs.filter((verb) =>
      allowsSome(rule, { verb, group, resource }),
    )
    if (allowed.length === 0) continue
    const key = allowed.join(", ")
    byVerbs.set(key, [
      ...(byVerbs.get(key) ?? []),
      resourceName(group, resource),
    ])
  }
  return [...byVerbs].map(
    ([verbs, resources]) => `${verbs}: ${resources.join(", ")}`,
  )
}

export interface SensitiveLine extends RbacGrant {
  what: string
  operations: string[]
  names: string
}
export interface PermissionLine extends RbacGrant {
  resources: string
  verbs: string
  names: string
  note: string
}
export interface Permissions {
  sensitive: SensitiveLine[]
  // Cluster-wide first, then by namespace name.
  scopes: { namespace: string | null; lines: PermissionLine[] }[]
  // Bindings whose rules could not be added.
  unresolved: { binding: RbacBinding; note: string }[]
}

// One subject's permissions. kinds are the kinds that exist in the cluster.
export function permissionsOf(
  rbac: Rbac,
  subject: RbacSubject,
  kinds: readonly ResourceKind[],
): Permissions {
  const grants = grantsOf(rbac, subject)
  const namespaces = [
    ...new Set(grants.map(({ binding }) => binding.namespace)),
  ].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
  return {
    sensitive: SENSITIVE.flatMap(({ what, operations }) =>
      grants.flatMap((grant) => {
        const lines = operationLines(
          grant.rule,
          operations,
          grant.binding.namespace,
        )
        return lines.length > 0
          ? [
              {
                ...grant,
                what,
                operations: lines,
                names: namesText(grant.rule),
              },
            ]
          : []
      }),
    ),
    scopes: namespaces.map((namespace) => ({
      namespace,
      lines: grants
        .filter(({ binding }) => binding.namespace === namespace)
        .map((grant) => ({
          ...grant,
          resources: resourcesText(
            namespace === null
              ? grant.rule
              : { ...grant.rule, nonResourceURLs: [] },
          ),
          verbs: grant.rule.verbs.join(", "),
          names: namesText(grant.rule),
          note: idleText(grant, kinds),
        })),
    })),
    unresolved: unresolvedOf(rbac, subject),
  }
}

// Bindings that apply to the subject but whose referenced Role is missing or unreadable.
export const unresolvedOf = (
  rbac: Rbac,
  subject: RbacSubject,
): Permissions["unresolved"] =>
  bindingsFor(rbac, subject).flatMap(({ binding }) => {
    const { state } = roleOf(rbac, binding)
    return state === "found"
      ? []
      : [
          {
            binding,
            note:
              state === "missing"
                ? "Role not found. This binding grants nothing."
                : "The role could not be read, so its rules are missing here.",
          },
        ]
  })

export interface AccessLine {
  subject: RbacSubject
  binding: RbacBinding
  // Lines of allowed operations.
  how: string[]
}
export interface SecretAccess {
  read: AccessLine[]
  create: AccessLine[]
  exec: AccessLine[]
  // Bindings that should apply but whose referenced Role cannot be read, so what they allow is
  // unknown.
  unresolved: RbacBinding[]
}

const EXEC_BY_GET = "get only: works on Kubernetes before 1.35"

// Subjects that can reach the contents of one Secret. pods are the names of Pods that are given its
// values.
export function secretAccess(
  rbac: Rbac,
  namespace: string,
  secret: string,
  pods: readonly string[],
): SecretAccess {
  // Built-in subjects (names starting with system:) always appear, so they go last.
  const builtIn = ({ subject: { name } }: AccessLine) =>
    name.startsWith("system:")
  const bindings = rbac.bindings.filter(
    (binding) => binding.namespace === null || binding.namespace === namespace,
  )
  const linesOf = (howOf: (rules: readonly RbacRule[]) => string[]) =>
    bindings
      .flatMap((binding): AccessLine[] => {
        const found = roleOf(rbac, binding)
        if (found.state !== "found") return []
        const how = howOf(found.role.rules)
        return how.length > 0
          ? binding.subjects.map((subject) => ({ subject, binding, how }))
          : []
      })
      .sort(
        (a, b) =>
          Number(builtIn(a)) - Number(builtIn(b)) ||
          subjectLabel(a.subject).localeCompare(subjectLabel(b.subject)),
      )
  const execLines = (rules: readonly RbacRule[]) => {
    const podsFor = (verb: string) =>
      pods.filter((name) =>
        rules.some((rule) =>
          allows(rule, {
            verb,
            group: "",
            resource: "pods",
            subresource: "exec",
            name,
          }),
        ),
      )
    const created = podsFor("create")
    const got = podsFor("get").filter((name) => !created.includes(name))
    const lineOf = (how: string, names: readonly string[]) =>
      names.length === 0
        ? []
        : [
            names.length === pods.length
              ? how
              : `${how} (only ${names.join(", ")})`,
          ]
    return [...lineOf("create", created), ...lineOf(EXEC_BY_GET, got)]
  }
  return {
    read: linesOf((rules) => {
      const verbs = SECRET_READS.filter((verb) =>
        rules.some((rule) =>
          allows(rule, { verb, group: "", resource: "secrets", name: secret }),
        ),
      )
      return verbs.length > 0 ? [verbs.join(", ")] : []
    }),
    create: linesOf((rules) => [
      ...new Set(
        rules.flatMap((rule) =>
          operationLines(rule, POD_CREATORS, namespace).map((line) =>
            rule.resourceNames.length > 0
              ? `${line} (only ${rule.resourceNames.join(", ")})`
              : line,
          ),
        ),
      ),
    ]),
    exec: linesOf(execLines),
    // Items of that namespace come before cluster-wide ones.
    unresolved: bindings
      .filter((binding) => roleOf(rbac, binding).state === "unread")
      .sort(
        (a, b) => Number(a.namespace === null) - Number(b.namespace === null),
      ),
  }
}

export interface SecretPod {
  name: string
  uses: ReferenceUse[]
  // Whether it can be read from inside the container. If not, note gives the reason.
  readable: boolean
  note: string
}

// Pods that reference the Secret. Finished ones no longer hold the value.
export function podsWithSecret(
  pods: readonly unknown[],
  secret: string,
): SecretPod[] {
  return pods
    .filter((pod) => isRecord(pod) && !isFinished(pod))
    .flatMap((pod): SecretPod[] => {
      const uses = referencesOf(pod).filter(
        ({ kind, name }) => kind === "Secret" && name === secret,
      )
      if (uses.length === 0) return []
      const readable = uses.some(
        ({ delivery, container }) =>
          container !== null && delivery !== "pull" && delivery !== "driver",
      )
      return [
        {
          name: text(record(record(pod).metadata).name),
          uses,
          readable,
          note: readable
            ? ""
            : uses.every(({ delivery }) => delivery === "pull")
              ? "image pull only, not readable in the container"
              : uses.some(({ delivery }) => delivery === "driver")
                ? "used by the volume driver, not readable in the container"
                : "not mounted in any container",
        },
      ]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}
