import { expect, it } from "vitest"
import { isRefusalText, parseForbidden } from "@/domain/forbidden"

// All are in the forms of sentences produced by the API server and client-go.
it("reads a Forbidden for listing ServiceAccounts", () => {
  expect(
    parseForbidden(
      'E1223 reflector.go:150] failed to list *v1.Pod: pods is forbidden: User "system:serviceaccount:shop:web" cannot list resource "pods" in API group "" in the namespace "shop"',
    ),
  ).toEqual({
    subject: { kind: "ServiceAccount", namespace: "shop", name: "web" },
    question: { verb: "list", group: "", resource: "pods", namespace: "shop" },
    more: false,
  })
})

it("reads the name, subresource and group, including quotes inside JSON", () => {
  expect(
    parseForbidden(
      String.raw`{"level":"error","msg":"deployments.apps \"web\" is forbidden: User \"alice\" cannot patch resource \"deployments/scale\" in API group \"apps\" in the namespace \"shop\""}`,
    ),
  ).toEqual({
    subject: { kind: "User", name: "alice" },
    question: {
      verb: "patch",
      group: "apps",
      resource: "deployments",
      subresource: "scale",
      name: "web",
      namespace: "shop",
    },
    more: false,
  })
})

it("sets namespace to null for cluster-wide requests", () => {
  expect(
    parseForbidden(
      'nodes "n1" is forbidden: User "" cannot get resource "nodes" in API group ""\n at the cluster scope',
    ),
  ).toEqual({
    subject: { kind: "User", name: "system:anonymous" },
    question: {
      verb: "get",
      group: "",
      resource: "nodes",
      name: "n1",
      namespace: null,
    },
    more: false,
  })
})

it("tells that the first was read when a sentence with different content follows", () => {
  const message = (resource: string) =>
    `${resource} is forbidden: User "a" cannot list resource "${resource}" in API group "" at the cluster scope`
  expect(parseForbidden(`${message("nodes")}\n${message("nodes")}`)?.more).toBe(
    false,
  )
  expect(parseForbidden(`${message("nodes")}\n${message("pods")}`)?.more).toBe(
    true,
  )
})

it.each([
  "",
  "permission denied",
  // Requests to a URL are not decided by resource rules.
  'forbidden: User "alice" cannot get path "/metrics"',
  // Cut off partway, so the scope is unknown.
  'pods is forbidden: User "alice" cannot list resource "pods" in API group ""',
  // A sentence rejected by admission.
  'pods "web" is forbidden: violates PodSecurity "restricted:latest"',
])("returns null for an unreadable sentence: %s", (text) => {
  expect(parseForbidden(text)).toBeNull()
})

it("distinguishes a rejection from an aggregated API not responding", () => {
  expect(
    isRefusalText(
      'Usage is not available: pods.metrics.k8s.io is forbidden: User "u" cannot list resource "pods" in API group "metrics.k8s.io" at the cluster scope',
    ),
  ).toBe(true)
  expect(
    isRefusalText(
      'forbidden: User "u" cannot get path "/apis/metrics.k8s.io/v1beta1"',
    ),
  ).toBe(true)
  expect(isRefusalText("the server is currently unable to handle it")).toBe(
    false,
  )
})
