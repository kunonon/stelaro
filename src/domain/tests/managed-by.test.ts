import { expect, it } from "vitest"
import {
  argoCdManagers,
  cluesOf,
  helmManager,
  helmReleaseManager,
  kustomizationManager,
  type ManagedBy,
  managedByLines,
  managedBySummary,
  ownersOf,
  referenceLines,
  type Subject,
  subjectOf,
} from "@/domain/managed-by"
import type { LinkedText } from "@/domain/resource"

const web = (metadata: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", ...metadata },
})
const WEB = subjectOf(web())
const tracked = (id: string, labels = {}) =>
  web({ annotations: { "argocd.argoproj.io/tracking-id": id }, labels })
const plain = (line: LinkedText | null) =>
  line?.map(({ text }) => text).join("") ?? null

it("separates the owner with controller: true from the others", () => {
  const owner = (name: string, controller?: boolean) => ({
    apiVersion: "batch/v1",
    kind: "Job",
    name,
    uid: `u-${name}`,
    controller,
  })
  const ref = (name: string) => ({
    group: "batch",
    kind: "Job",
    namespace: "shop",
    name,
    uid: `u-${name}`,
  })
  expect(
    ownersOf(web({ ownerReferences: [owner("a"), owner("b", true)] })),
  ).toEqual({ controller: ref("b"), references: [ref("a")] })
  expect(ownersOf(web({ ownerReferences: [owner("a", false)] }))).toEqual({
    controller: null,
    references: [ref("a")],
  })
  expect(ownersOf(null)).toEqual({ controller: null, references: [] })
})

it("without marks there are no hints. app.kubernetes.io/managed-by is not used", () => {
  expect(cluesOf(web())).toBeNull()
  expect(cluesOf(null)).toBeNull()
  expect(
    cluesOf(web({ labels: { "app.kubernetes.io/managed-by": "Helm" } })),
  ).toBeNull()
})

it("uses the tracking annotation only when it points to this resource itself", () => {
  const argoCd = (object: unknown) => cluesOf(object)?.argoCd ?? null
  expect(argoCd(tracked("shop:apps/Deployment:shop/web"))).toEqual({
    name: "shop",
    namespace: null,
    marked: true,
  })
  expect(argoCd(tracked("team_shop:apps/Deployment:shop/web"))).toEqual({
    name: "shop",
    namespace: "team",
    marked: true,
  })
  for (const id of [
    "shop:apps/Deployment:shop/api",
    "shop:apps/Deployment:other/web",
    "shop:/Deployment:shop/web",
    "shop",
    "shop:apps:web",
  ])
    expect(argoCd(tracked(id))).toBeNull()
  // With copied annotations, it falls back to the label hint.
  expect(
    argoCd(
      tracked("shop:apps/Deployment:shop/api", {
        "app.kubernetes.io/instance": "web-release",
      }),
    ),
  ).toEqual({ name: "web-release", namespace: null, marked: false })
  // For kinds without a namespace, the destination namespace is written. RBAC names contain ":".
  expect(
    argoCd({
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "system:shop",
        annotations: {
          "argocd.argoproj.io/tracking-id":
            "shop:rbac.authorization.k8s.io/ClusterRole:shop/system:shop",
        },
      },
    }),
  ).toMatchObject({ name: "shop", marked: true })
})

const application = (spec: object = {}, resource: object = {}) => ({
  metadata: { name: "shop", namespace: "argocd" },
  spec: {
    destination: { server: "https://kubernetes.default.svc" },
    syncPolicy: { automated: { selfHeal: true } },
    ...spec,
  },
  status: {
    resources: [
      {
        group: "apps",
        kind: "Deployment",
        namespace: "shop",
        name: "web",
        ...resource,
      },
    ],
  },
})
const MARKED = { name: "shop", namespace: null, marked: true }

it.each([
  [{}, "sync policy: auto-sync, self-heal"],
  [{ syncPolicy: { automated: {} } }, "sync policy: auto-sync"],
  [
    { syncPolicy: { automated: { enabled: false, selfHeal: true } } },
    "sync policy: manual",
  ],
  [{ syncPolicy: undefined }, "sync policy: manual"],
])(
  "confirms Argo CD when listed in status, adding the sync settings %#",
  (spec, note) => {
    expect(argoCdManagers(MARKED, WEB, [application(spec)])).toMatchObject([
      {
        kind: "argoCd",
        name: "Argo CD application shop",
        note,
        target: {
          group: "argoproj.io",
          kind: "Application",
          namespace: "argocd",
          name: "shop",
        },
        confirmed: true,
      },
    ])
  },
)

it("adds that it will be deleted on the next sync when so", () => {
  expect(
    argoCdManagers(MARKED, WEB, [application({}, { requiresPruning: true })])[0]
      .note,
  ).toBe(
    "sync policy: auto-sync, self-heal; may delete this resource at its next sync",
  )
})

it("when Argo CD cannot be checked, shows it marked unchecked only if there is an annotation", () => {
  const remote = { destination: { server: "https://prod.example.com" } }
  for (const objects of [
    [],
    [application(remote)],
    [application({}, { name: "api" })],
    [application({}, { namespace: "other" })],
  ]) {
    expect(argoCdManagers(MARKED, WEB, objects)).toMatchObject([
      {
        name: "Argo CD application shop",
        note: "from an annotation, not confirmed",
        confirmed: false,
        target: objects.length === 0 ? null : { name: "shop" },
      },
    ])
    expect(argoCdManagers({ ...MARKED, marked: false }, WEB, objects)).toEqual(
      [],
    )
  }
  expect(
    argoCdManagers({ ...MARKED, marked: false }, WEB, [application()]),
  ).toMatchObject([{ confirmed: true }])
})

const FLUX_LABELS = {
  "kustomize.toolkit.fluxcd.io/name": "apps",
  "kustomize.toolkit.fluxcd.io/namespace": "flux-system",
}
const inventory = (id: string) => ({
  inventory: { entries: [{ id, v: "v1" }] },
})
const kustomizationOf = (
  object: unknown,
  kustomization: unknown,
  subject: Subject = subjectOf(object),
) => {
  const clue = cluesOf(object)?.fluxKustomization
  if (!clue) throw new Error("no clue")
  return kustomizationManager(clue, subject, kustomization)
}

it("confirms a Flux Kustomization when listed in its inventory", () => {
  const object = web({ labels: FLUX_LABELS })
  const status = inventory("shop_web_apps_Deployment")
  expect(
    kustomizationOf(object, { spec: { interval: "10m" }, status }),
  ).toMatchObject({
    kind: "fluxKustomization",
    name: "Flux Kustomization flux-system/apps",
    note: "every 10m",
    target: {
      group: "kustomize.toolkit.fluxcd.io",
      kind: "Kustomization",
      namespace: "flux-system",
      name: "apps",
    },
    confirmed: true,
  })
  expect(
    kustomizationOf(object, {
      spec: { interval: "10m", suspend: true },
      status,
    }).note,
  ).toBe("suspended, may overwrite changes when it resumes")
  // Unreadable, not listed, or for another cluster: not confirmed.
  for (const kustomization of [
    null,
    { spec: {}, status: inventory("shop_api_apps_Deployment") },
    { spec: { kubeConfig: { secretRef: { name: "prod" } } }, status },
  ])
    expect(kustomizationOf(object, kustomization)).toMatchObject({
      note: "from a label, not confirmed",
      confirmed: false,
    })
})

it("RBAC names in the Flux inventory write ':' as '__', and the leading part is empty for kinds without a namespace", () => {
  const role = {
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "ClusterRole",
    metadata: { name: "system:shop", labels: FLUX_LABELS },
  }
  expect(
    kustomizationOf(role, {
      status: inventory("_system__shop_rbac.authorization.k8s.io_ClusterRole"),
    }).confirmed,
  ).toBe(true)
})

it("adds the Flux settings on the resource side, omitting Merge since it is the same as normal", () => {
  const noteOf = (annotations: object) =>
    kustomizationOf(web({ labels: FLUX_LABELS, annotations }), {
      spec: { interval: "10m" },
      status: inventory("shop_web_apps_Deployment"),
    }).note
  expect(noteOf({ "kustomize.toolkit.fluxcd.io/reconcile": "disabled" })).toBe(
    "every 10m, reconcile: disabled",
  )
  expect(noteOf({ "kustomize.toolkit.fluxcd.io/ssa": "IfNotPresent" })).toBe(
    "every 10m, ssa: IfNotPresent",
  )
  expect(noteOf({ "kustomize.toolkit.fluxcd.io/ssa": "Merge" })).toBe(
    "every 10m",
  )
})

it("confirms a HelmRelease by the inventory, or by the current release matching the Helm annotations", () => {
  const managerOf = (release: unknown, annotations: object = {}) => {
    const clues = cluesOf(
      web({
        labels: {
          "helm.toolkit.fluxcd.io/name": "shop",
          "helm.toolkit.fluxcd.io/namespace": "flux-system",
        },
        annotations: {
          "meta.helm.sh/release-name": "shop",
          "meta.helm.sh/release-namespace": "shop",
          ...annotations,
        },
      }),
    )
    if (!clues?.fluxHelmRelease) throw new Error("no clue")
    return helmReleaseManager(clues.fluxHelmRelease, clues.helm, WEB, release)
  }
  const status = { history: [{ name: "shop", namespace: "shop" }] }
  expect(managerOf({ status })).toMatchObject({
    name: "Flux HelmRelease flux-system/shop",
    note: "drift detection off",
    confirmed: true,
  })
  const enabled = { interval: "5m", driftDetection: { mode: "enabled" } }
  expect(managerOf({ spec: enabled, status }).note).toBe(
    "drift detection on, every 5m",
  )
  expect(
    managerOf(
      { spec: enabled, status },
      { "helm.toolkit.fluxcd.io/driftDetection": "disabled" },
    ).note,
  ).toBe("drift detection off")
  expect(
    managerOf({ spec: { driftDetection: { mode: "warn" } }, status }).note,
  ).toBe("drift detection warns only")
  expect(managerOf({ spec: { ...enabled, suspend: true }, status }).note).toBe(
    "suspended, may overwrite changes when it resumes, drift detection on",
  )
  // If there is an inventory, it is decided by the inventory alone.
  expect(
    managerOf({
      status: { ...status, ...inventory("shop_web_apps_Deployment") },
    }).confirmed,
  ).toBe(true)
  expect(
    managerOf({
      status: { ...status, ...inventory("shop_api_apps_Deployment") },
    }).confirmed,
  ).toBe(false)
  for (const release of [
    null,
    { status: { history: [{ name: "other", namespace: "shop" }] } },
    { status: {} },
  ])
    expect(managerOf(release).confirmed).toBe(false)
})

const EMPTY: ManagedBy = {
  owners: [],
  references: [],
  managers: [],
  unknown: [],
}
const owner = (kind: string, name: string) => ({
  group: "apps",
  kind,
  namespace: "shop",
  name,
})

it("writes management through owners after the top owner, one item per line, and in YAML condenses only the top owner to one line", () => {
  const value: ManagedBy = {
    owners: [owner("ReplicaSet", "web-1"), owner("Deployment", "web")],
    references: [owner("Job", "seed")],
    managers: [
      ...argoCdManagers(MARKED, WEB, [application()]),
      helmManager({ namespace: "shop", name: "web" }),
    ],
    unknown: [
      {
        what: "Could not check Flux Kustomization flux-system/apps",
        reason: "forbidden",
      },
    ],
  }
  const top =
    "Deployment web, which is managed by Argo CD application shop (sync policy: auto-sync, self-heal) and Helm release shop/web (from annotations)"
  expect(managedByLines(value).map(plain)).toEqual([
    "ReplicaSet web-1",
    top,
    "Could not check Flux Kustomization flux-system/apps: forbidden",
  ])
  expect(plain(managedBySummary(value))).toBe(
    `Managed by ${top} · Could not check Flux Kustomization flux-system/apps`,
  )
  // Owners that are not controllers are not mixed into Managed by.
  expect(referenceLines(value).map(plain)).toEqual(["Job seed"])
  // The link is only on the name part, and Helm releases get none.
  expect(
    managedByLines(value)[1].flatMap(({ text, target }) =>
      target ? [text] : [],
    ),
  ).toEqual(["Deployment web", "Argo CD application shop"])
})

it("the one YAML line is omitted when there is no party that may revert and none that could not be checked", () => {
  expect(managedBySummary(EMPTY)).toBeNull()
  expect(
    managedBySummary({ ...EMPTY, references: [owner("Job", "seed")] }),
  ).toBeNull()
  // If it merely could not be checked, it is not written as managed.
  expect(
    plain(
      managedBySummary({
        ...EMPTY,
        unknown: [
          { what: "Could not check Argo CD applications", reason: "forbidden" },
        ],
      }),
    ),
  ).toBe("Could not check Argo CD applications")
})
