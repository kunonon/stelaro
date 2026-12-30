import { expect, it } from "vitest"
import {
  changeKindOf,
  filterReleases,
  type HelmResource,
  helmReleaseTarget,
  releaseRefOf,
  releasesOf,
  statusTone,
} from "@/domain/helm-release"
import { CLUSTER_ROLE_KIND, RESOURCE_KINDS } from "@/domain/resource"

const secret = (
  name: string,
  version: string,
  status: string,
  labels: object = {},
  namespace = "shop",
) => ({
  metadata: {
    name: `sh.helm.release.v1.${name}.v${version}`,
    namespace,
    uid: `${namespace}-${name}-${version}`,
    creationTimestamp: "2026-12-01T00:00:00Z",
    labels: { owner: "helm", name, version, status, ...labels },
  },
})

it("per release, takes the revision with the highest number as latest, and keeps the previous version still deployed", () => {
  const { releases, unreadable } = releasesOf([
    secret("web", "9", "deployed"),
    secret("web", "10", "failed"),
    secret("web", "8", "superseded"),
    // The same name in a different namespace is a different release.
    secret("web", "1", "deployed", {}, "blog"),
    secret("api", "2", "deployed"),
    secret("api", "1", "superseded"),
    { metadata: { name: "x", labels: { owner: "helm", name: "x" } } },
    { metadata: { name: "y", labels: { owner: "helm", version: "1" } } },
  ])
  expect(
    releases.map(({ key, latest, deployed }) => [
      key,
      latest.revision,
      deployed,
    ]),
  ).toEqual([
    ["shop/api", 2, null],
    ["blog/web", 1, null],
    ["shop/web", 10, 9],
  ])
  expect(unreadable).toBe(2)
  expect(filterReleases(releases, "WEB failed").map(({ key }) => key)).toEqual([
    "shop/web",
  ])
})

it("decides the update time in the order modifiedAt, createdAt, Secret creation time", () => {
  const updated = (labels: object) =>
    releasesOf([secret("web", "1", "deployed", labels)]).releases[0].latest
      .updatedAt
  expect(updated({ createdAt: "1700000000", modifiedAt: "1700000060" })).toBe(
    "2023-11-14T22:14:20.000Z",
  )
  expect(updated({ createdAt: "1700000000" })).toBe("2023-11-14T22:13:20.000Z")
  expect(updated({ modifiedAt: "soon" })).toBe("2026-12-01T00:00:00Z")
  expect(updated({})).toBe("2026-12-01T00:00:00Z")
})

it("separates pending, failed and finished in the status mark", () => {
  expect(
    ["deployed", "failed", "pending-upgrade", "uninstalling", "superseded"].map(
      statusTone,
    ),
  ).toEqual(["ok", "failing", "progressing", "progressing", "done"])
})

const resource = (rest: Partial<HelmResource>): HelmResource => ({
  apiVersion: "v1",
  kind: "ConfigMap",
  namespace: null,
  name: "web",
  hook: null,
  ...rest,
})

it("fills an omitted namespace with the release namespace, and does not decide unknown kinds", () => {
  const ref = (rest: Partial<HelmResource>) =>
    releaseRefOf([...RESOURCE_KINDS, CLUSTER_ROLE_KIND], resource(rest), "shop")
  expect(ref({})?.namespace).toBe("shop")
  expect(ref({ namespace: "other" })?.namespace).toBe("other")
  expect(
    ref({ apiVersion: "rbac.authorization.k8s.io/v1", kind: "ClusterRole" })
      ?.namespace,
  ).toBeNull()
  expect(ref({ apiVersion: "example.com/v1", kind: "Thing" })).toBeNull()
  expect(ref({ name: "" })).toBeNull()
})

it("splits changes into added, removed, changed, and version label only", () => {
  const labels = (chart: string, rest: object = {}) => ({
    "helm.sh/chart": chart,
    "app.kubernetes.io/version": chart,
    app: "web",
    ...rest,
  })
  const deployment = (chart: string, rest: object = {}, labelled = {}) => ({
    apiVersion: "apps/v1",
    metadata: { name: "web", labels: labels(chart, labelled) },
    spec: { template: { metadata: { labels: labels(chart) } } },
    ...rest,
  })
  const kindOf = (before: unknown, after: unknown) =>
    changeKindOf({ resource: resource({}), before, after })
  expect(kindOf(null, deployment("1"))).toBe("added")
  expect(kindOf(deployment("1"), null)).toBe("removed")
  // The same applies to labels inside templates.
  expect(kindOf(deployment("1"), deployment("2"))).toBe("labels")
  expect(kindOf(deployment("1"), deployment("2", {}, { app: "api" }))).toBe(
    "changed",
  )
  expect(
    kindOf(deployment("1"), deployment("1", { apiVersion: "apps/v2" })),
  ).toBe("changed")
  // An empty annotations: is the same as the field being absent.
  expect(
    kindOf(
      { metadata: { name: "web", annotations: null } },
      { metadata: { name: "web" } },
    ),
  ).toBe("same")
  // chart in a place that is not a label.
  expect(kindOf({ data: { chart: "1" } }, { data: { chart: "2" } })).toBe(
    "changed",
  )
})

it("decides the location of a HelmRelease's release in the order post-install record, spec, default", () => {
  const target = (spec: object, status: object = {}) =>
    helmReleaseTarget({
      metadata: { name: "web", namespace: "flux-system" },
      spec,
      status,
    })
  expect(target({})).toEqual({ namespace: "flux-system", name: "web" })
  expect(target({ targetNamespace: "shop" })).toEqual({
    namespace: "flux-system",
    name: "shop-web",
  })
  expect(target({ releaseName: "store", storageNamespace: "helm" })).toEqual({
    namespace: "helm",
    name: "store",
  })
  expect(
    target(
      { releaseName: "new" },
      { storageNamespace: "old-ns", history: [{ name: "old" }] },
    ),
  ).toEqual({ namespace: "old-ns", name: "old" })
  expect(target({ kubeConfig: { secretRef: { name: "x" } } })).toHaveProperty(
    "reason",
  )
  expect(target({ releaseName: "a".repeat(54) })).toHaveProperty("reason")
  expect(target({ releaseName: "a".repeat(53) })).toHaveProperty("name")
})
