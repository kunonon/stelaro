import { expect, it } from "vitest"
import {
  APP_PROJECT_KIND,
  APPLICATION_KIND,
  ARGO_CD_GROUP_VERSION,
  ARGO_CD_KINDS,
  apiGroupOf,
  type DiscoveredKind,
  EVENT_KIND,
  groupByApiGroup,
  isRowDensity,
  isSameKind,
  kindsFromDiscovery,
  NAMESPACE_KIND,
  namespaceOfRow,
  POD_KIND,
  podHealth,
  RESOURCE_CATEGORIES,
  RESOURCE_KINDS,
  ROW_DENSITIES,
  resourceRefOf,
  searchableKinds,
  withArgoCd,
} from "@/domain/resource"

it("podHealth returns four states by the same rules as the list coloring", () => {
  expect(podHealth("Running", "1/1")).toBe("ok")
  expect(podHealth("Running", "0/0")).toBe("ok")
  expect(podHealth("Running", "0/1")).toBe("progressing")
  expect(podHealth("ContainerCreating", "0/1")).toBe("progressing")
  expect(podHealth("OutOfcpu", "0/1")).toBe("failing")
  expect(podHealth("NodeAffinity", "0/1")).toBe("failing")
  expect(podHealth("Completed", "0/1")).toBe("done")
  expect(podHealth("Succeeded", "0/1")).toBe("done")
})

// One entry returned by discovery.
const found = (
  group: string,
  plural: string,
  kind: string,
  shortNames: string[] = [],
  version = "v1",
): DiscoveredKind => ({
  group,
  version,
  plural,
  kind,
  namespaced: true,
  shortNames,
})

const BUILT_IN = [...RESOURCE_KINDS, ...ARGO_CD_KINDS]

it("withArgoCd appends only the found Argo CD kinds to the end as an 'Argo CD' category", () => {
  const kinds = kindsFromDiscovery(
    [
      found("argoproj.io", "applications", "Application", [], "v1alpha1"),
      found("argoproj.io", "appprojects", "AppProject", [], "v1alpha1"),
      found("argoproj.io", "rollouts", "Rollout", [], "v1alpha1"),
    ],
    BUILT_IN,
  )
  const categories = withArgoCd(RESOURCE_CATEGORIES, kinds)
  expect(categories.slice(0, -1)).toEqual(RESOURCE_CATEGORIES)
  // The same constant is used if there are no short names.
  expect(categories[categories.length - 1]).toEqual({
    id: "argo-cd",
    kinds: [APPLICATION_KIND, APP_PROJECT_KIND],
  })
  expect(categories[categories.length - 1].kinds[0]).toBe(APPLICATION_KIND)
  expect(APPLICATION_KIND.version).toBe("v1alpha1")
})

it("withArgoCd returns the categories as is if there are no Argo CD kinds or discovery is unread (null)", () => {
  expect(withArgoCd(RESOURCE_CATEGORIES, null)).toBe(RESOURCE_CATEGORIES)
  expect(withArgoCd(RESOURCE_CATEGORIES, [])).toBe(RESOURCE_CATEGORIES)
  const rollouts = kindsFromDiscovery(
    [found("argoproj.io", "rollouts", "Rollout", [], "v1alpha1")],
    BUILT_IN,
  )
  expect(withArgoCd(RESOURCE_CATEGORIES, rollouts)).toBe(RESOURCE_CATEGORIES)
})

it("kindsFromDiscovery uses the fixed kind for the same group and kind, adding discovery short names if it has none", () => {
  const kinds = kindsFromDiscovery(
    [
      found("", "pods", "Pod", ["po", "pod-short"]),
      found("argoproj.io", "applications", "Application", ["app", "apps"]),
      found("", "serviceaccounts", "ServiceAccount", ["sa"]),
    ],
    BUILT_IN,
  )
  // Kinds with fixed short names stay as the fixed ones.
  expect(kinds[0]).toBe(POD_KIND)
  // Argo CD has no fixed short names, so the discovery values are layered on. The version is the
  // fixed one.
  expect(kinds[1]).toEqual({ ...APPLICATION_KIND, shortNames: ["app", "apps"] })
  // Kinds not in the fixed list use kind as the display name.
  expect(kinds[2]).toEqual({
    group: "",
    version: "v1",
    plural: "serviceaccounts",
    kind: "ServiceAccount",
    namespaced: true,
    label: "ServiceAccount",
    shortNames: ["sa"],
  })
})

it("kindsFromDiscovery adds the group to the display name if another group has a same-named kind", () => {
  const kinds = kindsFromDiscovery(
    [
      found("traefik.io", "middlewares", "Middleware"),
      found("hub.traefik.io", "middlewares", "Middleware"),
      found("serving.knative.dev", "services", "Service"),
      found("cert-manager.io", "certificates", "Certificate"),
    ],
    BUILT_IN,
  )
  expect(kinds.map((kind) => kind.label)).toEqual([
    "Middleware (traefik.io)",
    "Middleware (hub.traefik.io)",
    // Same kind as the fixed Services.
    "Service (serving.knative.dev)",
    "Certificate",
  ])
})

it("kindsFromDiscovery drops metrics.k8s.io and events.k8s.io kinds since lists and search omit them", () => {
  const kinds = kindsFromDiscovery(
    [
      found("metrics.k8s.io", "pods", "PodMetrics", [], "v1beta1"),
      found("events.k8s.io", "events", "Event", ["ev"]),
      found("", "events", "Event", ["ev"]),
    ],
    BUILT_IN,
  )
  expect(kinds).toEqual([EVENT_KIND])
})

it("groupByApiGroup puts core first, other groups by name, and kinds inside by display name", () => {
  const kinds = kindsFromDiscovery(
    [
      found("rbac.authorization.k8s.io", "roles", "Role"),
      found("", "serviceaccounts", "ServiceAccount"),
      found(
        "apiextensions.k8s.io",
        "customresourcedefinitions",
        "CustomResourceDefinition",
      ),
      found("", "limitranges", "LimitRange"),
    ],
    BUILT_IN,
  )
  expect(
    groupByApiGroup(kinds).map(({ group, kinds: members }) => [
      group,
      members.map((kind) => kind.label),
    ]),
  ).toEqual([
    ["", ["LimitRange", "ServiceAccount"]],
    ["apiextensions.k8s.io", ["CustomResourceDefinition"]],
    ["rbac.authorization.k8s.io", ["Role"]],
  ])
})

it("all-kinds search covers kinds except events and those of metrics.k8s.io and events.k8s.io", () => {
  const metrics = { ...POD_KIND, group: "metrics.k8s.io", version: "v1beta1" }
  const events = { ...EVENT_KIND, group: "events.k8s.io" }
  const kinds = searchableKinds([
    ...RESOURCE_KINDS,
    APPLICATION_KIND,
    metrics,
    events,
  ])
  expect(kinds).not.toContain(EVENT_KIND)
  expect(kinds).not.toContain(metrics)
  expect(kinds).not.toContain(events)
  expect(kinds).toContain(APPLICATION_KIND)
  expect(kinds).toHaveLength(RESOURCE_KINDS.length)
})

it("isSameKind compares group / version / plural, not references", () => {
  expect(isSameKind(POD_KIND, { ...POD_KIND })).toBe(true)
  expect(isSameKind(POD_KIND, EVENT_KIND)).toBe(false)
  // The same manifest kind with a different group is a different kind.
  expect(isSameKind(POD_KIND, { ...POD_KIND, group: "example.com" })).toBe(
    false,
  )
})

it("searchableKinds recognizes Event even for rebuilt kinds", () => {
  expect(searchableKinds([{ ...EVENT_KIND }, POD_KIND])).toEqual([POD_KIND])
})

it("namespaceOfRow returns the name for a Namespace row, otherwise the row's namespace", () => {
  const row = { name: "web", namespace: "shop" }
  expect(namespaceOfRow(POD_KIND, row)).toBe("shop")
  expect(namespaceOfRow({ ...NAMESPACE_KIND }, row)).toBe("web")
  expect(
    namespaceOfRow(NAMESPACE_KIND, { name: "shop", namespace: null }),
  ).toBe("shop")
})

// A regression test against forgetting to update one of the three kinds or apiVersion when bumping
// the version.
it("all three Argo CD kinds have the group and version of ARGO_CD_GROUP_VERSION", () => {
  expect(ARGO_CD_KINDS).toHaveLength(3)
  for (const kind of ARGO_CD_KINDS) {
    expect(`${kind.group}/${kind.version}`).toBe(ARGO_CD_GROUP_VERSION)
  }
})

it("ROW_DENSITIES lists only stored values in option order, and isRowDensity rejects UI names", () => {
  expect(ROW_DENSITIES).toEqual(["comfortable", "standard", "compact"])
  for (const density of ROW_DENSITIES) {
    expect(isRowDensity(density)).toBe(true)
  }
  expect(isRowDensity("Compact")).toBe(false)
  expect(isRowDensity(undefined)).toBe(false)
})

it("resourceRefOf finds kinds by group and kind, ignoring version; namespace presence follows the kind", () => {
  const app = { group: "apps", kind: "ReplicaSet", namespace: "shop" }
  expect(resourceRefOf(RESOURCE_KINDS, { ...app, name: "web" })).toEqual({
    kind: RESOURCE_KINDS.find((kind) => kind.plural === "replicasets"),
    namespace: "shop",
    name: "web",
  })
  // A static Pod's owner is a Node. The referrer's namespace is not added.
  expect(
    resourceRefOf(RESOURCE_KINDS, {
      group: "",
      kind: "Node",
      namespace: "kube-system",
      name: "n1",
    })?.namespace,
  ).toBeNull()
  // A same-named kind with a different group does not open. Kinds not found and kinds with unknown
  // namespaces do not open either.
  expect(
    resourceRefOf(RESOURCE_KINDS, { ...app, group: "example.com", name: "x" }),
  ).toBeNull()
  expect(resourceRefOf([], { ...app, name: "x" })).toBeNull()
  expect(
    resourceRefOf(RESOURCE_KINDS, { ...app, namespace: null, name: "x" }),
  ).toBeNull()
})

it("apiGroupOf returns the group of apiVersion, and an empty string for core", () => {
  expect(apiGroupOf("apps/v1")).toBe("apps")
  expect(apiGroupOf("v1")).toBe("")
})
