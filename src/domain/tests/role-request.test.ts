import { expect, it } from "vitest"
import { parseAllDocuments } from "yaml"
import { roleRequest } from "@/domain/role-request"

const need = (
  verb: string,
  resource: string,
  namespace: string | null,
  group = "",
  subresource?: string,
) => ({ verb, resource, namespace, group, subresource })
const documents = (text: string) =>
  parseAllDocuments(text).map((document) => document.toJS())

it("creates a Role per namespace and a ClusterRole for cluster-wide, grouping rules with the same verbs", () => {
  const text = roleRequest(
    [
      need("list", "nodes", null),
      need("get", "pods", "shop"),
      need("list", "pods", "shop"),
      need("list", "configmaps", "shop"),
      need("get", "configmaps", "shop"),
      need("get", "pods", "shop", "", "exec"),
      need("patch", "deployments", "shop", "apps"),
    ],
    { kind: "User", name: "alice@example.com" },
    "https://dev.example.com",
  )
  expect(text.startsWith("# Cluster: https://dev.example.com\n")).toBe(true)
  const [clusterRole, clusterBinding, role, binding, ...rest] = documents(text)
  expect(rest).toEqual([])
  const clusterName = clusterRole.metadata.name
  const { name } = role.metadata
  expect(clusterName).toMatch(/^access-request-[a-z0-9]+$/)
  expect(clusterRole).toEqual({
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "ClusterRole",
    metadata: { name: clusterName },
    rules: [{ apiGroups: [""], resources: ["nodes"], verbs: ["list"] }],
  })
  expect(clusterBinding.kind).toBe("ClusterRoleBinding")
  expect(clusterBinding.metadata.name).toBe(clusterName)
  expect(clusterBinding.roleRef).toMatchObject({
    kind: "ClusterRole",
    name: clusterName,
  })
  expect(role.metadata).toEqual({ name, namespace: "shop" })
  expect(role.rules).toEqual([
    {
      apiGroups: [""],
      resources: ["pods", "configmaps"],
      verbs: ["get", "list"],
    },
    { apiGroups: [""], resources: ["pods/exec"], verbs: ["get"] },
    { apiGroups: ["apps"], resources: ["deployments"], verbs: ["patch"] },
  ])
  expect(binding).toEqual({
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "RoleBinding",
    metadata: { name, namespace: "shop" },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name,
    },
    subjects: [
      {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "User",
        name: "alice@example.com",
      },
    ],
  })
})

it("adds the namespace to a ServiceAccount, and leaves the user empty with a note if unknown", () => {
  const [, binding] = documents(
    roleRequest([need("get", "pods", "shop")], {
      kind: "ServiceAccount",
      namespace: "ci",
      name: "runner",
    }),
  )
  expect(binding.subjects).toEqual([
    { kind: "ServiceAccount", name: "runner", namespace: "ci" },
  ])
  const unknown = roleRequest([need("get", "pods", "shop")], null)
  expect(unknown).toContain("# Enter the user name in subjects")
  expect(documents(unknown)[1].subjects[0].name).toBe("")
})

it("gives different names for different subjects or contents so a later request does not overwrite an earlier one, and the same name for the same request", () => {
  const name = (verb: string, user: string) =>
    documents(
      roleRequest([need(verb, "pods", "shop")], { kind: "User", name: user }),
    )[0].metadata.name
  expect(
    new Set([name("get", "alice"), name("get", "bob"), name("list", "alice")])
      .size,
  ).toBe(3)
  expect(name("get", "alice")).toBe(name("get", "alice"))
})

it("an operation rejected for a specific name allows only that name; not applied to verbs that cannot be name-limited or to mixed requests", () => {
  const text = roleRequest(
    [
      { ...need("delete", "secrets", "shop"), name: "b" },
      { ...need("delete", "secrets", "shop"), name: "a" },
      { ...need("create", "configmaps", "shop"), name: "a" },
      { ...need("create", "pods", "shop", "", "exec"), name: "web" },
      { ...need("get", "services", "shop"), name: "web" },
      need("get", "services", "shop"),
    ],
    { kind: "User", name: "alice" },
  )
  expect(documents(text)[0].rules).toEqual([
    {
      apiGroups: [""],
      resources: ["secrets"],
      resourceNames: ["a", "b"],
      verbs: ["delete"],
    },
    { apiGroups: [""], resources: ["configmaps"], verbs: ["create"] },
    {
      apiGroups: [""],
      resources: ["pods/exec"],
      resourceNames: ["web"],
      verbs: ["create"],
    },
    { apiGroups: [""], resources: ["services"], verbs: ["get"] },
  ])
  expect(text).toContain("# resourceNames limits a rule")
  expect(
    roleRequest([need("get", "pods", "shop")], { kind: "User", name: "alice" }),
  ).not.toContain("#")
})
