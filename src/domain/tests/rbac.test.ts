import { expect, it } from "vitest"
import {
  aggregatedInto,
  allows,
  bindingsOf,
  grantsOf,
  nearestRules,
  permissionsOf,
  podsWithSecret,
  type RbacRead,
  type RbacRequest,
  type RbacSubject,
  rbacOf,
  resourcesText,
  reviewSubject,
  roleOfObject,
  rulesOf,
  secretAccess,
  subjectLabel,
} from "@/domain/rbac"
import { NAMESPACE_KIND, NODE_KIND } from "@/domain/resource"

type Rule = Record<string, string[]>
const role = (
  name: string,
  rules: Rule[],
  namespace: string | null = null,
  more: object = {},
  labels: Record<string, string> = {},
) => ({
  kind: namespace === null ? "ClusterRole" : "Role",
  metadata: { name, namespace: namespace ?? undefined, labels },
  rules,
  ...more,
})
const binding = (
  name: string,
  roleRef: string,
  subjects: object[],
  namespace: string | null = null,
) => ({
  kind: namespace === null ? "ClusterRoleBinding" : "RoleBinding",
  metadata: { name, namespace: namespace ?? undefined },
  roleRef: { kind: roleRef.split("/")[0], name: roleRef.split("/")[1] },
  subjects,
})
const rbac = (objects: { kind: string }[], partial: string[] = []) =>
  rbacOf(
    (["Role", "ClusterRole", "RoleBinding", "ClusterRoleBinding"] as const).map(
      (kind): RbacRead => ({
        kind,
        namespace: null,
        objects: objects.filter((object) => object.kind === kind),
        partial: partial.includes(kind),
      }),
    ),
  )
const account = (name: string, namespace?: string) => ({
  kind: "ServiceAccount",
  name,
  namespace,
})
const app: RbacSubject = {
  kind: "ServiceAccount",
  namespace: "shop",
  name: "app",
}
const pods: Rule = { apiGroups: [""], resources: ["pods"], verbs: ["get"] }

// All of these were confirmed with kubectl auth can-i on the development cluster (v1.37).
it.each<[string, Rule, RbacRequest, boolean]>([
  [
    "a rule restricted to names also allows list for the same name",
    { ...pods, resources: ["secrets"], verbs: ["list"], resourceNames: ["db"] },
    { verb: "list", group: "", resource: "secrets", name: "db" },
    true,
  ],
  [
    "a rule restricted to names does not allow list without a name",
    { ...pods, resources: ["secrets"], verbs: ["list"], resourceNames: ["db"] },
    { verb: "list", group: "", resource: "secrets" },
    false,
  ],
  [
    "pods/* does not match subresources",
    { ...pods, resources: ["pods/*"], verbs: ["create"] },
    { verb: "create", group: "", resource: "pods", subresource: "exec" },
    false,
  ],
  [
    "*/exec matches subresources",
    { ...pods, resources: ["*/exec"], verbs: ["create"] },
    { verb: "create", group: "", resource: "pods", subresource: "exec" },
    true,
  ],
  [
    "* also matches subresources",
    { apiGroups: ["*"], resources: ["*"], verbs: ["*"] },
    { verb: "deletecollection", group: "", resource: "pods", subresource: "x" },
    true,
  ],
  [
    "pods does not match pods/exec",
    { ...pods, verbs: ["*"] },
    { verb: "create", group: "", resource: "pods", subresource: "exec" },
    false,
  ],
  [
    "a different group does not match",
    { ...pods, resources: ["*"] },
    { verb: "get", group: "apps", resource: "deployments" },
    false,
  ],
])("%s", (_, rule, request, expected) => {
  expect(allows(rulesOf({ rules: [rule] })[0], request)).toBe(expected)
})

it("a ServiceAccount gets Bindings by direct name, user name, omitted namespace and three groups", () => {
  const all = rbac([
    role("r", [pods]),
    binding("omitted", "ClusterRole/r", [account("app")], "shop"),
    binding("elsewhere", "ClusterRole/r", [account("app")], "other"),
    binding(
      "user",
      "ClusterRole/r",
      [{ kind: "User", name: "system:serviceaccount:shop:app" }],
      "shop",
    ),
    ...[
      "system:serviceaccounts",
      "system:serviceaccounts:shop",
      "system:serviceaccounts:other",
      "system:authenticated",
      "system:masters",
    ].map((name) => binding(name, "ClusterRole/r", [{ kind: "Group", name }])),
    binding("named", "ClusterRole/r", [account("app", "shop")], "other"),
  ])
  expect(
    grantsOf(all, app).map(({ binding, subject }) => [
      binding.name,
      subject.kind,
    ]),
  ).toEqual([
    // Ordered by direct naming, then narrower groups.
    ["omitted", "ServiceAccount"],
    ["user", "ServiceAccount"],
    ["named", "ServiceAccount"],
    ["system:serviceaccounts:shop", "Group"],
    ["system:serviceaccounts", "Group"],
    ["system:authenticated", "Group"],
  ])
  // For User and Group, only what names them.
  expect(grantsOf(all, { kind: "User", name: "alice" })).toEqual([])
})

it("a RoleBinding to a ClusterRole applies only to that namespace, without URL rules or cluster-wide kinds", () => {
  const all = rbac([
    role("r", [
      { ...pods, resources: ["nodes", "namespaces", "pods"] },
      { nonResourceURLs: ["/metrics"], verbs: ["get"] },
    ]),
    binding("in-shop", "ClusterRole/r", [account("app")], "shop"),
    binding("cluster", "ClusterRole/r", [account("app", "shop")]),
  ])
  const { scopes } = permissionsOf(all, app, [NODE_KIND, NAMESPACE_KIND])
  expect(
    scopes.map(({ namespace, lines }) => [
      namespace,
      lines.map(({ resources, note }) => [resources, note]),
    ]),
  ).toEqual([
    [
      null,
      [
        ["nodes, namespaces, pods", ""],
        ["/metrics", ""],
      ],
    ],
    ["shop", [["nodes, namespaces, pods", "No effect in a namespace: nodes"]]],
  ])
})

it("notes a spelling that matches nothing", () => {
  const all = rbac([
    role("r", [{ ...pods, resources: ["pods/*", "*/log"] }]),
    binding("b", "ClusterRole/r", [account("app", "shop")]),
  ])
  expect(permissionsOf(all, app, []).scopes[0].lines[0].note).toBe(
    "Matches nothing: pods/*",
  )
})

it("distinguishes a missing Role from an unreadable one", () => {
  const objects = [
    binding("a", "Role/gone", [account("app")], "shop"),
    binding("b", "ClusterRole/hidden", [account("app")], "shop"),
  ]
  expect(
    permissionsOf(rbac(objects, ["ClusterRole"]), app, []).unresolved.map(
      ({ binding, note }) => [binding.name, note],
    ),
  ).toEqual([
    ["a", "Role not found. This binding grants nothing."],
    ["b", "The role could not be read, so its rules are missing here."],
  ])
  // If the Role was only read from another namespace, it cannot be said to be missing.
  const elsewhere = rbacOf([
    { kind: "RoleBinding", namespace: null, objects, partial: false },
    { kind: "Role", namespace: "other", objects: [], partial: false },
  ])
  expect(permissionsOf(elsewhere, app, []).unresolved[0].note).toContain(
    "could not be read",
  )
})

it("lists high-impact permissions first", () => {
  const all = rbac([
    role("r", [
      { ...pods, resources: ["secrets"], resourceNames: ["db"] },
      {
        apiGroups: ["apps"],
        resources: ["deployments"],
        verbs: ["create", "patch"],
        resourceNames: ["api"],
      },
      {
        apiGroups: ["rbac.authorization.k8s.io"],
        resources: ["roles", "clusterroles"],
        verbs: ["escalate", "bind"],
      },
      { ...pods, resources: ["users"], verbs: ["impersonate"] },
    ]),
    binding("in-shop", "ClusterRole/r", [account("app")], "shop"),
  ])
  expect(
    permissionsOf(all, app, []).sensitive.map(({ what, operations, names }) => [
      what,
      operations,
      names,
    ]),
  ).toEqual([
    ["Read Secrets", ["get: secrets"], "db"],
    // Creation has no name, so rules that restrict names do not allow it.
    ["Create Pods", ["patch: deployments.apps"], "api"],
    // escalate on ClusterRoles and impersonate on Users are not allowed within a namespace. bind is
    // allowed.
    ["Escalate Roles", ["escalate: roles.rbac.authorization.k8s.io"], "Any"],
    [
      "Bind Roles",
      [
        "bind: roles.rbac.authorization.k8s.io, clusterroles.rbac.authorization.k8s.io",
      ],
      "Any",
    ],
  ])
})

it("matches Bindings that reference a Role down to namespace and kind", () => {
  const all = rbac([
    binding("a", "Role/r", [], "shop"),
    binding("b", "Role/r", [], "other"),
    binding("c", "ClusterRole/r", [], "other"),
    binding("d", "ClusterRole/r", []),
  ])
  const names = (kind: "Role" | "ClusterRole", namespace: string | null) =>
    bindingsOf(all, { kind, namespace, name: "r" }).map(({ name }) => name)
  expect(names("Role", "shop")).toEqual(["a"])
  expect(names("ClusterRole", null)).toEqual(["c", "d"])
})

it("follows aggregation targets to the second level", () => {
  const to = (name: string) => ({
    aggregationRule: {
      clusterRoleSelectors: [{ matchLabels: { [`to-${name}`]: "true" } }],
    },
  })
  const all = rbac([
    role("view", [], null, to("view"), { "to-edit": "true" }),
    role("edit", [], null, to("edit"), { "to-admin": "true" }),
    role("admin", [], null, to("admin")),
    role("other", [], null, to("other")),
  ])
  const custom = roleOfObject(
    role("custom", [], null, {}, { "to-view": "true" }),
  )
  expect(aggregatedInto(all, custom)).toEqual(["admin", "edit", "view"])
  expect(aggregatedInto(all, { name: "x", labels: {} })).toEqual([])
})

it("splits the subjects that can reach a Secret by path", () => {
  const all = rbac([
    role("secrets", [
      {
        ...pods,
        resources: ["secrets"],
        verbs: ["get", "list"],
        resourceNames: ["db"],
      },
    ]),
    role("other-secret", [
      { ...pods, resources: ["secrets"], resourceNames: ["other"] },
    ]),
    role("deployer", [
      {
        apiGroups: ["apps"],
        resources: ["deployments"],
        verbs: ["patch"],
        resourceNames: ["api"],
      },
    ]),
    role("exec", [
      {
        ...pods,
        resources: ["pods/exec"],
        verbs: ["create"],
        resourceNames: ["web-1"],
      },
      { ...pods, resources: ["pods/exec"] },
    ]),
    role("admin", [{ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }]),
    binding("masters", "ClusterRole/admin", [
      { kind: "Group", name: "system:masters" },
    ]),
    binding("read", "ClusterRole/secrets", [account("app")], "shop"),
    binding("no", "ClusterRole/other-secret", [account("no")], "shop"),
    binding("deploy", "ClusterRole/deployer", [account("ci")], "shop"),
    binding(
      "exec",
      "ClusterRole/exec",
      [{ kind: "User", name: "alice" }],
      "shop",
    ),
    binding("outside", "ClusterRole/admin", [account("x")], "other"),
  ])
  const access = secretAccess(all, "shop", "db", ["web-1", "web-2"])
  const shown = (key: "read" | "create" | "exec") =>
    access[key].map(({ subject, how }) => [subjectLabel(subject), ...how])
  // Built-in subjects go last.
  expect(shown("read")).toEqual([
    ["ServiceAccount shop/app", "get, list"],
    ["Group system:masters", "get, list, watch"],
  ])
  expect(shown("create")).toEqual([
    ["ServiceAccount shop/ci", "patch: deployments.apps (only api)"],
    [
      "Group system:masters",
      "create: pods, jobs.batch",
      "create, update, patch: replicationcontrollers, deployments.apps, replicasets.apps, statefulsets.apps, daemonsets.apps, cronjobs.batch",
    ],
  ])
  expect(shown("exec")).toEqual([
    [
      "User alice",
      "create (only web-1)",
      "get only: works on Kubernetes before 1.35 (only web-2)",
    ],
    ["Group system:masters", "create"],
  ])
  // With no Pod using it, there is no one to exec into either.
  expect(secretAccess(all, "shop", "db", []).exec).toEqual([])
})

it("separates Bindings whose Role could not be read as possibly reaching the Secret", () => {
  const bindings = [
    binding("all", "ClusterRole/view", [account("a", "shop")]),
    binding("edit", "ClusterRole/edit", [account("b")], "shop"),
    binding("gone", "Role/none", [account("c")], "shop"),
    binding("outside", "ClusterRole/edit", [account("d")], "other"),
  ]
  const names = (partial: string[]) =>
    secretAccess(rbac(bindings, partial), "shop", "db", []).unresolved.map(
      ({ name }) => name,
    )
  expect(names(["ClusterRole"])).toEqual(["edit", "all"])
  // A Role that is absent after a complete read allows nothing.
  expect(names([])).toEqual([])
})

it("separates Pods using a Secret whose containers cannot read it", () => {
  const pod = (name: string, spec: object, phase = "Running") => ({
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name },
    spec: { containers: [{ name: "app" }], ...spec },
    status: { phase },
  })
  const volume = { name: "v", secret: { secretName: "db" } }
  expect(
    podsWithSecret(
      [
        pod("unmounted", { volumes: [volume] }),
        pod("env", {
          containers: [{ name: "a", envFrom: [{ secretRef: { name: "db" } }] }],
        }),
        pod("pull", { imagePullSecrets: [{ name: "db" }] }),
        pod("none", {}),
        pod(
          "done",
          {
            volumes: [volume],
            containers: [{ name: "a", volumeMounts: [{ name: "v" }] }],
          },
          "Succeeded",
        ),
      ],
      "db",
    ).map(({ name, readable, note }) => [name, readable, note]),
  ).toEqual([
    ["env", true, ""],
    ["pull", false, "image pull only, not readable in the container"],
    ["unmounted", false, "not mounted in any container"],
  ])
})

it("writes rule resources the same way as kubectl describe role", () => {
  const text = (rule: Rule) => resourcesText(rulesOf({ rules: [rule] })[0])
  expect(
    text({ apiGroups: ["", "apps"], resources: ["pods"], verbs: [] }),
  ).toBe("pods, pods.apps")
  expect(text({ apiGroups: ["*"], resources: ["*"], verbs: [] })).toBe("*")
  expect(
    text({
      apiGroups: ["apps"],
      resources: ["*", "deployments/scale"],
      verbs: [],
    }),
  ).toBe("*.apps, deployments.apps/scale")
})

it("picks the rule closest to the operation per Binding and lists what does not match", () => {
  const request = {
    verb: "list",
    group: "",
    resource: "pods",
    namespace: "shop",
  }
  const near = (rules: Rule[], from: string | null = "shop") =>
    nearestRules(
      rbac([
        role("r", rules, from),
        binding(
          "b",
          `${from === null ? "ClusterRole" : "Role"}/r`,
          [account("app", "shop")],
          from,
        ),
      ]),
      app,
      request,
    ).map(({ mismatches }) => mismatches)
  expect(near([pods, { ...pods, resources: ["secrets"] }])).toEqual([["verb"]])
  expect(near([{ ...pods, verbs: ["list"] }], "ops")).toEqual([["namespace"]])
  expect(near([{ ...pods, verbs: ["list"], apiGroups: ["apps"] }])).toEqual([
    ["group"],
  ])
  expect(near([{ ...pods, verbs: ["list"], resourceNames: ["web"] }])).toEqual([
    ["name"],
  ])
  expect(near([{ ...pods, verbs: ["*"] }], null)).toEqual([[]])
  // A rule that matches nothing is still shown as a Role bound to that subject.
  expect(near([{ ...pods, resources: ["secrets"] }])).toEqual([
    ["resource", "verb"],
  ])
})

it("sorts by closeness; built-in group Bindings show only rules for the same resource", () => {
  const group = { kind: "Group", name: "system:authenticated" }
  const found = nearestRules(
    rbac([
      role("far", [{ ...pods, resources: ["secrets"] }], "shop"),
      role("close", [pods], "shop"),
      role("basic", [{ ...pods, resources: ["secrets"], verbs: ["list"] }]),
      role("viewers", [{ ...pods, verbs: ["watch"] }]),
      binding("far", "Role/far", [account("app", "shop")], "shop"),
      binding("close", "Role/close", [account("app", "shop")], "shop"),
      binding("basic", "ClusterRole/basic", [group]),
      binding("viewers", "ClusterRole/viewers", [group]),
    ]),
    app,
    { verb: "list", group: "", resource: "pods", namespace: "shop" },
  )
  expect(found.map(({ binding: { name } }) => name)).toEqual([
    "close",
    "viewers",
    "far",
  ])
})

it("a ServiceAccount can pass all its groups; a User's groups are unknown", () => {
  expect(reviewSubject(app)).toEqual({
    user: "system:serviceaccount:shop:app",
    groups: [
      "system:serviceaccounts:shop",
      "system:serviceaccounts",
      "system:authenticated",
    ],
    whole: true,
  })
  expect(reviewSubject({ kind: "User", name: "alice" }).whole).toBe(false)
})
