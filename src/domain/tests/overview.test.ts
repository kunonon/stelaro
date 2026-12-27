import { expect, it } from "vitest"
import {
  declaredPorts,
  defaultContainerOf,
  logContainers,
  overviewOf as overviewWith,
  pickContainer,
  podContainers,
  podQueryOf,
  podSelectorOf,
  podsForLogs,
  previousContainersOf,
  ranFor,
  registryDigest,
  resourceEvents,
  shortImage,
  uidOf,
} from "@/domain/overview"

// overviewOf without time formatting. Existing expectations are written with times as the API
// values.
const overviewOf = (object: unknown) => overviewWith(object, (value) => value)

// A container state without times.
const NO_TIMES = { startedAt: "", finishedAt: "" }

const POD = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "web-1",
    namespace: "shop",
    uid: "u-1",
    creationTimestamp: "2026-12-01T00:00:00Z",
    labels: { app: "web" },
    annotations: {
      note: "hello",
      "kubectl.kubernetes.io/last-applied-configuration": "{…}",
    },
    ownerReferences: [
      { apiVersion: "apps/v1", kind: "ReplicaSet", name: "web", uid: "u-rs" },
    ],
  },
  spec: {
    nodeName: "node-1",
    initContainers: [{ name: "init", image: "busybox:1.36" }],
    containers: [{ name: "app", image: "nginx:1.27" }],
  },
  status: {
    phase: "Running",
    podIP: "10.0.0.5",
    conditions: [
      { type: "Ready", status: "False", reason: "ContainersNotReady" },
    ],
    initContainerStatuses: [
      {
        name: "init",
        restartCount: 0,
        state: { terminated: { reason: "Completed" } },
      },
    ],
    containerStatuses: [
      {
        name: "app",
        restartCount: 3,
        state: { waiting: { reason: "CrashLoopBackOff" } },
        lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
      },
    ],
  },
}

it("the Pod overview shows fields with values, conditions and container states", () => {
  const overview = overviewOf(POD)

  expect(overview.fields).toEqual([
    { label: "Kind", value: "Pod" },
    { label: "API version", value: "v1" },
    { label: "Phase", value: "Running" },
    {
      label: "Node",
      value: "node-1",
      target: { group: "", kind: "Node", namespace: null, name: "node-1" },
    },
    { label: "Pod IP", value: "10.0.0.5" },
    // The name and namespace in the heading are not shown. UID and creation time are placed at the
    // end as folded fields.
    { label: "UID", value: "u-1", folded: true },
    { label: "Created", value: "2026-12-01T00:00:00Z", folded: true },
  ])
  expect(overview.labels).toEqual([{ label: "app", value: "web" }])
  // Like kubectl describe, last-applied-configuration is not shown.
  expect(overview.annotations).toEqual([{ label: "note", value: "hello" }])
  expect(overview.conditions).toEqual([
    {
      type: "Ready",
      status: "False",
      reason: "ContainersNotReady",
      lastTransition: "",
      message: "",
    },
  ])
  expect(overview.containers).toEqual([
    {
      name: "init",
      rawName: "init",
      image: "busybox:1.36",
      shortImage: "busybox:1.36",
      imageId: "",
      previousRun: false,
      state: "terminated (Completed)",
      stateTimes: NO_TIMES,
      restarts: 0,
      lastState: "",
      lastStateTimes: NO_TIMES,
    },
    {
      name: "app",
      rawName: "app",
      image: "nginx:1.27",
      shortImage: "nginx:1.27",
      imageId: "",
      previousRun: true,
      state: "waiting (CrashLoopBackOff)",
      stateTimes: NO_TIMES,
      restarts: 3,
      // The cause of repeated crashing is in the last state, not the current one.
      lastState: "terminated (OOMKilled), exit code 137",
      lastStateTimes: NO_TIMES,
    },
  ])
  expect(logContainers(POD)).toEqual(["app", "init"])
  expect(uidOf(POD)).toBe("u-1")
})

it("ReplicaSet shows the ready count and template containers", () => {
  const overview = overviewOf({
    apiVersion: "apps/v1",
    kind: "ReplicaSet",
    metadata: { name: "web" },
    spec: {
      replicas: 3,
      template: {
        spec: { containers: [{ name: "app", image: "nginx:1.27" }] },
      },
    },
    status: { readyReplicas: 2 },
  })

  expect(overview.fields).toContainEqual({
    label: "Replicas",
    value: "2 ready / 3 desired",
  })
  expect(overview.containers).toEqual([
    {
      name: "app",
      rawName: "app",
      image: "nginx:1.27",
      shortImage: "nginx:1.27",
      imageId: "",
      previousRun: false,
      state: "",
      stateTimes: NO_TIMES,
      restarts: null,
      lastState: "",
      lastStateTimes: NO_TIMES,
    },
  ])
  // Without a template either, the Pods under it cannot be selected, so logs cannot be read.
  expect(logContainers({ kind: "Deployment" })).toEqual([])
})

it("treats the ready count as 0 for a just-started ReplicaSet without status", () => {
  expect(
    overviewOf({ kind: "ReplicaSet", spec: { replicas: 3 } }).fields,
  ).toContainEqual({ label: "Replicas", value: "0 ready / 3 desired" })
})

it("does not show Replicas, which counts old Pods too, for kinds with a Rollout section", () => {
  for (const kind of ["Deployment", "StatefulSet", "DaemonSet"])
    expect(
      overviewOf({
        apiVersion: "apps/v1",
        kind,
        spec: { replicas: 3 },
      }).fields.map(({ label }) => label),
    ).not.toContain("Replicas")
})

it("adds the running image ID to Pod containers, reading it as a digest only in registry form", () => {
  const digest = `sha256:${"a".repeat(64)}`
  const [container] = overviewOf({
    kind: "Pod",
    spec: { containers: [{ name: "app", image: "web:1" }] },
    status: {
      containerStatuses: [{ name: "app", imageID: `docker.io/web@${digest}` }],
    },
  }).containers
  expect(container.imageId).toBe(`docker.io/web@${digest}`)
  expect(registryDigest(container.imageId)).toBe(digest)
  expect(registryDigest(digest)).toBe("")
  expect(registryDigest("web:1")).toBe("")
})

it("shows only the name for a running container state, which has no reason", () => {
  expect(
    overviewOf({
      kind: "Pod",
      spec: { containers: [{ name: "app", image: "nginx" }] },
      status: {
        containerStatuses: [
          {
            name: "app",
            restartCount: 0,
            state: { running: { startedAt: "2026-12-01T00:00:00Z" } },
          },
        ],
      },
    }).containers,
  ).toEqual([
    {
      name: "app",
      rawName: "app",
      image: "nginx",
      shortImage: "nginx",
      imageId: "",
      previousRun: false,
      state: "running",
      stateTimes: { startedAt: "2026-12-01T00:00:00Z", finishedAt: "" },
      restarts: 0,
      lastState: "",
      lastStateTimes: NO_TIMES,
    },
  ])
})

it("shows deletionTimestamp and finalizers for resources being deleted", () => {
  const fields = overviewOf({
    kind: "PersistentVolumeClaim",
    metadata: {
      name: "data",
      deletionTimestamp: "2026-12-08T01:00:00Z",
      finalizers: ["kubernetes.io/pvc-protection", "example.com/cleanup"],
    },
  }).fields

  expect(fields).toContainEqual({
    label: "Deletion timestamp",
    value: "2026-12-08T01:00:00Z",
  })
  expect(fields).toContainEqual({
    label: "Finalizers",
    value: "kubernetes.io/pvc-protection, example.com/cleanup",
  })
  // Not shown unless deleted.
  expect(
    overviewOf({
      kind: "PersistentVolumeClaim",
      metadata: { name: "data" },
    }).fields.map((field) => field.label),
  ).toEqual(["Kind"])
  // Finalizers when not deleted are folded, since they are not a reason it will not disappear.
  expect(
    overviewOf({ kind: "Job", metadata: { finalizers: ["x"] } }).fields,
  ).toContainEqual({ label: "Finalizers", value: "x", folded: true })
})

it("attaches link targets to the Pod Service account and the PV Storage class, but not to CRDs with the same fields", () => {
  const targetOf = (object: unknown, label: string) =>
    overviewOf(object).fields.find((field) => field.label === label)?.target
  const spec = {
    nodeName: "n1",
    serviceAccountName: "default",
    storageClassName: "fast",
  }
  const metadata = { name: "x", namespace: "shop" }
  expect(
    targetOf(
      { apiVersion: "v1", kind: "Pod", metadata, spec },
      "Service account",
    ),
  ).toEqual({
    group: "",
    kind: "ServiceAccount",
    namespace: "shop",
    name: "default",
  })
  expect(
    targetOf(
      { apiVersion: "v1", kind: "PersistentVolume", metadata, spec },
      "Storage class",
    ),
  ).toEqual({
    group: "storage.k8s.io",
    kind: "StorageClass",
    namespace: null,
    name: "fast",
  })
  for (const kind of ["Pod", "PersistentVolume"]) {
    const custom = { apiVersion: "example.com/v1", kind, metadata, spec }
    for (const label of ["Node", "Service account", "Storage class"])
      expect(targetOf(custom, label)).toBeUndefined()
  }
  // Pods have no storageClassName field, so no meaning can be assigned.
  expect(
    targetOf(
      { apiVersion: "v1", kind: "Pod", metadata, spec },
      "Storage class",
    ),
  ).toBeUndefined()
})

it("selects Pods shown in the overview by labels and namespace for Pods under it, and by placement for Pods on a Node", () => {
  const deployment = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "web", namespace: "shop" },
    spec: {
      selector: { matchLabels: { app: "web" } },
      template: { spec: {} },
    },
  }
  expect(podQueryOf(deployment)).toEqual({
    basis: "selector",
    labels: "app=web",
    namespace: "shop",
  })
  const node = { apiVersion: "v1", kind: "Node", metadata: { name: "n1" } }
  expect(podQueryOf(node)).toEqual({
    basis: "node",
    fields: "spec.nodeName=n1",
  })
  expect(podQueryOf({ ...node, apiVersion: "example.com/v1" })).toBeNull()
  // Not shown for kinds without a selector.
  expect(
    podQueryOf({
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "c", namespace: "shop" },
      spec: { jobTemplate: { spec: { template: { spec: {} } } } },
    }),
  ).toBeNull()
  expect(podQueryOf(null)).toBeNull()
})

it("builds label selectors from spec.selector for kinds with Pods under them", () => {
  const template = {
    spec: { containers: [{ name: "app" }], initContainers: [{ name: "init" }] },
  }
  const deployment = {
    kind: "Deployment",
    spec: {
      selector: {
        matchLabels: { app: "web" },
        matchExpressions: [
          { key: "tier", operator: "In", values: ["a", "b"] },
          { key: "env", operator: "NotIn", values: ["dev"] },
          { key: "track", operator: "Exists" },
          { key: "legacy", operator: "DoesNotExist" },
        ],
      },
      template,
    },
  }

  expect(podSelectorOf(deployment)).toBe(
    "app=web,tier in (a,b),env notin (dev),track,!legacy",
  )
  // Log containers are taken from the template.
  expect(logContainers(deployment)).toEqual(["app", "init"])

  // Pods themselves, kinds without a template (Service) and input with an empty selector (Job) are
  // excluded.
  expect(podSelectorOf({ kind: "Pod", spec: { containers: [] } })).toBeNull()
  expect(
    podSelectorOf({ kind: "Service", spec: { selector: { app: "web" } } }),
  ).toBeNull()
  expect(podSelectorOf({ kind: "Job", spec: { template } })).toBeNull()
  expect(logContainers({ kind: "Job", spec: { template } })).toEqual([])
})

it("CronJob shows the containers under jobTemplate in Overview but does not make them log targets", () => {
  const cronJob = {
    kind: "CronJob",
    spec: {
      schedule: "* * * * *",
      jobTemplate: {
        spec: {
          template: {
            spec: { containers: [{ name: "backup", image: "busybox:1.36" }] },
          },
        },
      },
    },
  }
  expect(overviewOf(cronJob).containers).toEqual([
    {
      name: "backup",
      rawName: "backup",
      image: "busybox:1.36",
      shortImage: "busybox:1.36",
      imageId: "",
      previousRun: false,
      state: "",
      stateTimes: NO_TIMES,
      restarts: null,
      lastState: "",
      lastStateTimes: NO_TIMES,
    },
  ])
  expect(podSelectorOf(cronJob)).toBeNull()
  expect(logContainers(cronJob)).toEqual([])
})

it("shows containers added by Debug in Logs candidates and the Overview table with their state", () => {
  const pod = {
    kind: "Pod",
    spec: {
      containers: [{ name: "app", image: "nginx" }],
      ephemeralContainers: [
        {
          name: "debugger-abcde",
          image: "busybox",
          targetContainerName: "app",
        },
      ],
    },
    status: {
      containerStatuses: [
        { name: "app", restartCount: 0, state: { running: {} } },
      ],
      ephemeralContainerStatuses: [
        {
          name: "debugger-abcde",
          restartCount: 0,
          state: { terminated: { reason: "Completed" } },
        },
      ],
    },
  }
  expect(logContainers(pod)).toEqual(["app", "debugger-abcde"])
  expect(overviewOf(pod).containers[1]).toEqual({
    name: "debugger-abcde (ephemeral)",
    rawName: "debugger-abcde",
    image: "busybox",
    shortImage: "busybox",
    imageId: "",
    previousRun: false,
    state: "terminated (Completed)",
    stateTimes: NO_TIMES,
    restarts: 0,
    lastState: "",
    lastStateTimes: NO_TIMES,
    target: "app",
  })
})

it("shows spec.finalizers as Spec finalizers only for a Namespace being deleted", () => {
  const namespace = (deletionTimestamp?: string) => ({
    kind: "Namespace",
    metadata: { name: "demo", deletionTimestamp },
    spec: { finalizers: ["kubernetes"] },
  })
  const labels = (object: unknown) =>
    overviewOf(object).fields.map((field) => field.label)

  expect(overviewOf(namespace("2026-12-01T09:00:00Z")).fields).toContainEqual({
    label: "Spec finalizers",
    value: "kubernetes",
  })
  // Not shown for running Namespaces and kinds other than Namespace.
  expect(labels(namespace())).not.toContain("Spec finalizers")
  expect(
    labels({
      kind: "Pod",
      metadata: { deletionTimestamp: "2026-12-01T09:00:00Z" },
      spec: { finalizers: ["x"] },
    }),
  ).not.toContain("Spec finalizers")
})

it("returns an empty overview even for values of unknown shape", () => {
  expect(overviewOf(null)).toEqual({
    fields: [],
    labels: [],
    annotations: [],
    conditions: [],
    conditionSummary: { text: "0 conditions, all normal", abnormal: false },
    containers: [],
    taints: [],
    sections: [],
  })
})

it("offers containers, native sidecars and ephemeral containers as terminal targets, not ordinary init containers", () => {
  expect(
    podContainers({
      spec: {
        initContainers: [
          { name: "setup" },
          { name: "proxy", restartPolicy: "Always" },
        ],
        containers: [{ name: "app" }, { name: "sidecar" }],
        ephemeralContainers: [{ name: "debugger-abcde" }],
      },
    }),
  ).toEqual([
    { name: "app", ephemeral: false, sidecar: false },
    { name: "sidecar", ephemeral: false, sidecar: false },
    { name: "proxy", ephemeral: false, sidecar: true },
    { name: "debugger-abcde", ephemeral: true, sidecar: false },
  ])
  expect(podContainers(null)).toEqual([])
})

// The form the Argo CD 3.x API server returns. health in status.resources is not included by
// default. To cover both when enabled in settings and mixed rows without it, only the one
// Deployment has it.
const APPLICATION = {
  apiVersion: "argoproj.io/v1alpha1",
  kind: "Application",
  metadata: {
    name: "guestbook",
    namespace: "argocd",
    uid: "app-1",
    finalizers: ["resources-finalizer.argocd.argoproj.io"],
  },
  spec: {
    project: "default",
    source: {
      repoURL: "https://github.com/argoproj/argocd-example-apps.git",
      path: "guestbook",
      targetRevision: "HEAD",
    },
    destination: {
      server: "https://kubernetes.default.svc",
      namespace: "guestbook",
    },
    syncPolicy: {
      automated: { prune: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  },
  status: {
    sync: {
      status: "OutOfSync",
      revision: "53e28ff20cc530b9ada2173fbbd64d48338583ba",
      comparedTo: {
        source: {
          repoURL: "https://github.com/argoproj/argocd-example-apps.git",
          path: "guestbook",
          targetRevision: "HEAD",
        },
        destination: {
          server: "https://kubernetes.default.svc",
          namespace: "guestbook",
        },
      },
    },
    health: {
      status: "Progressing",
      lastTransitionTime: "2026-12-05T10:00:00Z",
    },
    resources: [
      {
        version: "v1",
        kind: "Service",
        namespace: "guestbook",
        name: "guestbook-ui",
        status: "Synced",
      },
      {
        group: "apps",
        version: "v1",
        kind: "Deployment",
        namespace: "guestbook",
        name: "guestbook-ui",
        status: "Synced",
        health: { status: "Progressing" },
      },
      {
        version: "v1",
        kind: "ConfigMap",
        namespace: "guestbook",
        name: "old-config",
        status: "OutOfSync",
        requiresPruning: true,
      },
    ],
    operationState: {
      operation: { sync: { revision: "53e28ff" } },
      phase: "Succeeded",
      message: "successfully synced (all tasks run)",
      startedAt: "2026-12-05T09:59:58Z",
      finishedAt: "2026-12-05T10:00:00Z",
    },
    reconciledAt: "2026-12-05T10:03:00Z",
    conditions: [
      {
        type: "SharedResourceWarning",
        message: "ConfigMap/old-config is part of applications argocd/a and b",
        lastTransitionTime: "2026-12-05T10:00:00Z",
      },
      {
        type: "SharedResourceWarning",
        message: "Service/guestbook-ui is part of applications argocd/a and c",
        lastTransitionTime: "2026-12-05T10:00:00Z",
      },
    ],
    sourceType: "Directory",
    summary: { images: ["gcr.io/heptio-images/ks-guestbook-demo:0.2"] },
  },
}

it("the Application overview shows Argo CD fields and a table of managed resources", () => {
  const overview = overviewOf(APPLICATION)

  expect(overview.sections).toEqual([
    {
      title: "Argo CD",
      fields: [
        { label: "Project", value: "default" },
        {
          label: "Repository",
          value: "https://github.com/argoproj/argocd-example-apps.git",
        },
        { label: "Path", value: "guestbook" },
        { label: "Target revision", value: "HEAD" },
        {
          label: "Destination",
          value: "https://kubernetes.default.svc (namespace guestbook)",
        },
        { label: "Sync status", value: "OutOfSync" },
        {
          label: "Compared revision",
          value: "53e28ff20cc530b9ada2173fbbd64d48338583ba",
          links: [
            {
              label: "Open commit",
              name: "Open commit 53e28ff",
              url: "https://github.com/argoproj/argocd-example-apps/commit/53e28ff20cc530b9ada2173fbbd64d48338583ba",
            },
            {
              label: "Open folder",
              name: "Open folder guestbook at 53e28ff",
              url: "https://github.com/argoproj/argocd-example-apps/tree/53e28ff20cc530b9ada2173fbbd64d48338583ba/guestbook",
            },
          ],
          copy: {
            label: "Copy revision 53e28ff",
            text: "53e28ff20cc530b9ada2173fbbd64d48338583ba",
          },
        },
        { label: "Health", value: "Progressing" },
        { label: "Automated sync", value: "Enabled (prune, self-heal)" },
        { label: "Reconciled at", value: "2026-12-05T10:03:00Z" },
      ],
    },
    {
      title: "Last sync result",
      fields: [
        { label: "Phase", value: "Succeeded" },
        { label: "Started at", value: "2026-12-05T09:59:58Z" },
        { label: "Finished at", value: "2026-12-05T10:00:00Z" },
        { label: "Message", value: "successfully synced (all tasks run)" },
      ],
    },
    {
      title: "Managed resources",
      fields: [],
      table: {
        columns: ["Kind", "Namespace", "Name", "Sync", "Health"],
        rows: [
          // Without health, leaves it empty rather than Unknown.
          ["Service", "guestbook", "guestbook-ui", "Synced", ""],
          ["Deployment", "guestbook", "guestbook-ui", "Synced", "Progressing"],
          ["ConfigMap", "guestbook", "old-config", "OutOfSync (prune)", ""],
        ],
      },
    },
  ])
  // Conditions have no status. Even with the same type repeated, they are shown as is.
  expect(overview.conditions).toEqual([
    {
      type: "SharedResourceWarning",
      status: "",
      reason: "",
      lastTransition: "2026-12-05T10:00:00Z",
      message: "ConfigMap/old-config is part of applications argocd/a and b",
    },
    {
      type: "SharedResourceWarning",
      status: "",
      reason: "",
      lastTransition: "2026-12-05T10:00:00Z",
      message: "Service/guestbook-ui is part of applications argocd/a and c",
    },
  ])
  expect(overview.containers).toEqual([])
})

it("omits the Health column when no managed resource row has health", () => {
  const overview = overviewOf({
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Application",
    metadata: { name: "app", namespace: "argocd" },
    status: {
      resources: [
        { kind: "Service", namespace: "shop", name: "web", status: "Synced" },
      ],
    },
  })
  expect(overview.sections[1]?.table).toEqual({
    columns: ["Kind", "Namespace", "Name", "Sync"],
    rows: [["Service", "shop", "web", "Synced"]],
  })
})

it("shows Application sources in the same order as Argo CD (sourceHydrator, non-empty sources, source)", () => {
  const source = (spec: unknown) =>
    overviewOf({
      apiVersion: "argoproj.io/v1alpha1",
      kind: "Application",
      metadata: { name: "app", namespace: "argocd" },
      spec,
    })
      .sections[0]?.fields.filter((field) =>
        ["Repository", "Path", "Target revision"].includes(field.label),
      )
      // The copy button is checked in another test.
      .map(({ label, value }) => ({ label, value }))
  expect(
    source({
      source: { repoURL: "https://single.example" },
      sources: [{ repoURL: "https://many.example" }],
    }),
  ).toEqual([{ label: "Repository", value: "https://many.example" }])
  expect(
    source({ source: { repoURL: "https://single.example" }, sources: [] }),
  ).toEqual([{ label: "Repository", value: "https://single.example" }])
  // sourceHydrator is chosen over sources and source even when they exist at the same time.
  expect(
    source({
      source: { repoURL: "https://single.example" },
      sources: [{ repoURL: "https://many.example" }],
      sourceHydrator: {
        drySource: { repoURL: "https://dry.example", path: "base" },
        syncSource: { targetBranch: "env/prod", path: "prod" },
      },
    }),
  ).toEqual([
    { label: "Repository", value: "https://dry.example" },
    { label: "Path", value: "prod" },
    { label: "Target revision", value: "env/prod" },
  ])
  // sourceHydrator shows the sync destination (syncSource). Without a repository, that of the
  // origin (drySource).
  expect(
    source({
      sourceHydrator: {
        drySource: { repoURL: "https://dry.example", path: "base" },
        syncSource: { targetBranch: "env/prod", path: "prod" },
      },
    }),
  ).toEqual([
    { label: "Repository", value: "https://dry.example" },
    { label: "Path", value: "prod" },
    { label: "Target revision", value: "env/prod" },
  ])
})

it("an Application with multiple sources gets a table with a row per source, and stopped automated sync is Off", () => {
  const overview = overviewOf({
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Application",
    metadata: { name: "monitoring", namespace: "argocd" },
    spec: {
      project: "platform",
      sources: [
        {
          repoURL: "https://prometheus-community.github.io/helm-charts",
          chart: "prometheus",
          targetRevision: "25.0.0",
        },
        {
          repoURL: "https://github.com/example/values.git",
          path: "monitoring",
          targetRevision: "main",
        },
      ],
      destination: { name: "in-cluster", namespace: "monitoring" },
      // In Argo CD 3.x, it can be stopped with enabled: false while keeping automated.
      syncPolicy: { automated: { enabled: false, prune: true } },
    },
    status: {
      sync: { status: "Synced", revisions: ["25.0.0", "8f2a1c0"] },
      health: { status: "Degraded", message: "Deployment has failed" },
    },
  })

  expect(overview.sections).toEqual([
    {
      title: "Argo CD",
      fields: [
        { label: "Project", value: "platform" },
        { label: "Destination", value: "in-cluster (namespace monitoring)" },
        { label: "Sync status", value: "Synced" },
        { label: "Health", value: "Degraded" },
        { label: "Health message", value: "Deployment has failed" },
        { label: "Automated sync", value: "Off" },
      ],
    },
    {
      title: "Sources",
      fields: [],
      table: {
        columns: [
          "Repository",
          "Path",
          "Chart",
          "Target revision",
          "Compared revision",
        ],
        rows: [
          [
            // For hosts where commit pages cannot be built, adds a button to copy the URL.
            {
              text: "https://prometheus-community.github.io/helm-charts",
              copy: {
                label: "Copy repository URL of prometheus",
                text: "https://prometheus-community.github.io/helm-charts",
              },
            },
            "",
            "prometheus",
            "25.0.0",
            {
              text: "25.0.0",
              links: [],
              copy: { label: "Copy revision 25.0.0", text: "25.0.0" },
            },
          ],
          [
            "https://github.com/example/values.git",
            "monitoring",
            "",
            "main",
            {
              text: "8f2a1c0",
              links: [],
              copy: { label: "Copy revision 8f2a1c0", text: "8f2a1c0" },
            },
          ],
        ],
      },
    },
  ])
})

it("when the number of synced revisions does not match the number of sources, shows them joined rather than per source", () => {
  const overview = overviewOf({
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Application",
    metadata: { name: "monitoring", namespace: "argocd" },
    spec: {
      sources: [
        { repoURL: "https://charts.example", chart: "prometheus" },
        { repoURL: "https://values.example", path: "monitoring" },
      ],
    },
    // For empty values, which source they belong to cannot be decided.
    status: { sync: { status: "Synced", revisions: ["", "8f2a1c0"] } },
  })

  expect(overview.sections[0].fields).toContainEqual({
    label: "Compared revision",
    value: "8f2a1c0",
    links: [],
    copy: { label: "Copy revision 8f2a1c0", text: "8f2a1c0" },
  })
  expect(overview.sections[1].table?.columns).toEqual([
    "Repository",
    "Path",
    "Chart",
    "Target revision",
  ])
})

it("even with a ref source having neither path nor chart, the row tells which source each Path belongs to", () => {
  const overview = overviewOf({
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Application",
    metadata: { name: "app", namespace: "argocd" },
    spec: {
      sources: [
        { repoURL: "https://github.com/example/values.git", ref: "values" },
        { repoURL: "https://github.com/example/app.git", path: "deploy" },
      ],
    },
  })
  const labels = overview.sections[0]?.fields.map((field) => field.label)
  expect(labels).not.toContain("Repository")
  expect(labels).not.toContain("Path")
  expect(overview.sections[1]?.table?.rows).toEqual([
    ["https://github.com/example/values.git", "", "", ""],
    ["https://github.com/example/app.git", "deploy", "", ""],
  ])
})

it("the ApplicationSet overview shows generator kinds, the template and a table of created Applications", () => {
  const set = {
    apiVersion: "argoproj.io/v1alpha1",
    kind: "ApplicationSet",
    metadata: { name: "guestbook", namespace: "argocd" },
    spec: {
      goTemplate: true,
      generators: [
        {
          list: {
            elements: [
              { cluster: "engineering-dev", url: "https://1.2.3.4" },
              { cluster: "engineering-prod", url: "https://2.4.6.8" },
            ],
          },
        },
        {
          clusters: { selector: { matchLabels: { env: "staging" } } },
          // A setting that narrows the created candidates. Not a generator kind.
          selector: { matchLabels: { cluster: "engineering-dev" } },
        },
      ],
      template: {
        metadata: { name: "{{.cluster}}-guestbook" },
        spec: {
          project: "my-project",
          source: {
            repoURL: "https://github.com/argoproj/argo-cd.git",
            targetRevision: "HEAD",
            path: "applicationset/examples/list-generator/guestbook/{{.cluster}}",
          },
          destination: { server: "{{.url}}", namespace: "guestbook" },
        },
      },
    },
    status: {
      conditions: [
        {
          type: "ResourcesUpToDate",
          status: "True",
          reason: "ApplicationSetUpToDate",
          message: "All applications have been generated successfully",
          lastTransitionTime: "2026-12-05T10:00:00Z",
        },
      ],
      resources: [
        {
          group: "argoproj.io",
          version: "v1alpha1",
          kind: "Application",
          namespace: "argocd",
          name: "engineering-dev-guestbook",
          status: "Synced",
          health: { status: "Healthy" },
        },
        {
          group: "argoproj.io",
          version: "v1alpha1",
          kind: "Application",
          namespace: "argocd",
          name: "engineering-prod-guestbook",
          status: "OutOfSync",
        },
      ],
    },
  }
  const overview = overviewOf(set)

  expect(overview.sections).toEqual([
    {
      title: "Argo CD",
      fields: [
        { label: "Generators", value: "list, clusters" },
        { label: "Template project", value: "my-project" },
        {
          label: "Template destination",
          value: "{{.url}} (namespace guestbook)",
        },
      ],
    },
    {
      title: "Applications",
      fields: [],
      table: {
        columns: ["Name", "Namespace", "Status", "Health"],
        rows: [
          ["engineering-dev-guestbook", "argocd", "Synced", "Healthy"],
          ["engineering-prod-guestbook", "argocd", "OutOfSync", ""],
        ],
      },
    },
  ])
  // The template spec is that of the Application and has neither containers nor Pods under it.
  expect(overview.containers).toEqual([])
  expect(podSelectorOf(set)).toBeNull()
  expect(logContainers(set)).toEqual([])
  expect(overview.conditions).toHaveLength(1)
})

it("the AppProject overview shows allowed sources and tables of destinations and sync windows", () => {
  const overview = overviewOf({
    apiVersion: "argoproj.io/v1alpha1",
    kind: "AppProject",
    metadata: { name: "platform", namespace: "argocd" },
    spec: {
      description: "Platform team applications",
      sourceRepos: [
        "https://github.com/example/platform.git",
        "https://prometheus-community.github.io/helm-charts",
      ],
      sourceNamespaces: ["argocd-apps"],
      destinations: [
        { server: "https://kubernetes.default.svc", namespace: "monitoring" },
        { name: "prod", namespace: "*" },
      ],
      clusterResourceWhitelist: [{ group: "*", kind: "*" }],
      syncWindows: [
        {
          kind: "deny",
          schedule: "0 22 * * *",
          timeZone: "Asia/Tokyo",
          duration: "8h",
          applications: ["*-prod"],
          namespaces: ["default"],
          clusters: ["prod"],
          manualSync: true,
        },
        { kind: "allow", schedule: "0 9 * * 1-5", duration: "1h" },
      ],
    },
  })

  expect(overview.sections).toEqual([
    {
      title: "Argo CD",
      fields: [
        { label: "Description", value: "Platform team applications" },
        {
          label: "Source repos",
          value:
            "https://github.com/example/platform.git, https://prometheus-community.github.io/helm-charts",
        },
        { label: "Source namespaces", value: "argocd-apps" },
      ],
    },
    {
      title: "Destinations",
      fields: [],
      table: {
        columns: ["Server", "Name", "Namespace"],
        rows: [
          ["https://kubernetes.default.svc", "", "monitoring"],
          ["", "prod", "*"],
        ],
      },
    },
    {
      title: "Sync windows",
      fields: [],
      table: {
        columns: [
          "Kind",
          "Schedule",
          "Time zone",
          "Duration",
          "Applications",
          "Namespaces",
          "Clusters",
          "Manual sync",
        ],
        rows: [
          [
            "deny",
            "0 22 * * *",
            "Asia/Tokyo",
            "8h",
            "*-prod",
            "default",
            "prod",
            "Allowed",
          ],
          ["allow", "0 9 * * 1-5", "UTC", "1h", "", "", "", "Not allowed"],
        ],
      },
    },
  ])
})

it("shows no Argo CD groups for non-Argo CD kinds or same-named kinds outside argoproj.io", () => {
  expect(overviewOf({ apiVersion: "v1", kind: "Pod" }).sections).toEqual([])
  expect(
    overviewOf({ apiVersion: "app.k8s.io/v1beta1", kind: "Application" })
      .sections,
  ).toEqual([])
  expect(
    overviewOf({ apiVersion: "argoproj.io/v1alpha1", kind: "Rollout" })
      .sections,
  ).toEqual([])
  // An ApplicationSet with no values at all shows no empty group.
  expect(
    overviewOf({ apiVersion: "argoproj.io/v1alpha1", kind: "ApplicationSet" })
      .sections,
  ).toEqual([])
})

it("returns declared TCP ports with container and name, treating an omitted protocol as TCP", () => {
  const pod = {
    kind: "Pod",
    spec: {
      containers: [
        {
          name: "app",
          ports: [
            { name: "http", containerPort: 8080 },
            { name: "dns", containerPort: 53, protocol: "UDP" },
          ],
        },
        { name: "sidecar", ports: [{ containerPort: 9090, protocol: "TCP" }] },
        { name: "worker" },
      ],
      initContainers: [
        {
          name: "proxy",
          restartPolicy: "Always",
          ports: [{ name: "admin", containerPort: 15000 }],
        },
        { name: "setup", ports: [{ containerPort: 7000 }] },
      ],
    },
  }
  // Ordinary init containers finish first, so their ports are not shown.
  expect(declaredPorts(pod)).toEqual([
    { container: "app", name: "http", port: 8080 },
    { container: "sidecar", name: "", port: 9090 },
    { container: "proxy", name: "admin", port: 15000 },
  ])
  // Even if the same container declares the same port twice, they are combined into one (list keys
  // do not collide).
  expect(
    declaredPorts({
      spec: {
        containers: [
          {
            name: "app",
            ports: [
              { containerPort: 8080, hostPort: 80 },
              { containerPort: 8080, hostPort: 81 },
            ],
          },
        ],
      },
    }),
  ).toEqual([{ container: "app", name: "", port: 8080 }])
  expect(declaredPorts(null)).toEqual([])
})

const tableOf = (columns: string[], rows: string[][]) => ({
  columns,
  rows: rows.map(([name, ...cells]) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [name, ...cells],
  })),
  truncated: false,
})

it("orders Pods for log reading with running ready ones first and finished ones last, keeping arrival order within a state", () => {
  const table = tableOf(
    ["Name", "Ready", "Status"],
    [
      ["a-done", "0/1", "Completed"],
      ["b-crash", "0/1", "CrashLoopBackOff"],
      ["c-ok", "1/1", "Running"],
      ["d-starting", "0/1", "Running"],
      ["e-ok", "1/1", "Running"],
    ],
  )
  expect(podsForLogs(table)).toEqual([
    "c-ok",
    "e-ok",
    "b-crash",
    "d-starting",
    "a-done",
  ])
})

it("orders the events table by oldest Last Seen, removing Namespace and Object columns, keeping order without Last Seen", () => {
  const events = tableOf(
    ["Name", "Namespace", "Last Seen", "Object", "Message"],
    [
      ["e1", "shop", "5s", "pod/web", "newest"],
      ["e2", "shop", "2d3h", "pod/web", "oldest"],
      ["e3", "shop", "10m", "pod/web", "middle"],
    ],
  )
  const shown = resourceEvents(events)
  expect(shown.columns).toEqual(["Name", "Last Seen", "Message"])
  expect(shown.rows.map((row) => row.cells)).toEqual([
    ["e2", "2d3h", "oldest"],
    ["e3", "10m", "middle"],
    ["e1", "5s", "newest"],
  ])

  const unsorted = tableOf(["Name", "Reason"], [["b"], ["a"]])
  expect(resourceEvents(unsorted).rows.map((row) => row.name)).toEqual([
    "b",
    "a",
  ])
})

it("formats times with the passed function only for Created, Deletion timestamp, sync start and finish and Reconciled at, never for empty values", () => {
  const seen: string[] = []
  const mark = (value: string) => {
    seen.push(value)
    return `<${value}>`
  }
  const app = overviewWith(
    {
      apiVersion: "argoproj.io/v1alpha1",
      kind: "Application",
      metadata: {
        name: "shop",
        creationTimestamp: "2026-12-01T00:00:00Z",
        deletionTimestamp: "2026-12-02T00:00:00Z",
      },
      status: {
        operationState: {
          phase: "Succeeded",
          finishedAt: "2026-12-03T00:00:00Z",
        },
        reconciledAt: "2026-12-04T00:00:00Z",
      },
    },
    mark,
  )
  const value = (label: string) =>
    [...app.fields, ...app.sections.flatMap((section) => section.fields)].find(
      (field) => field.label === label,
    )?.value
  expect(value("Created")).toBe("<2026-12-01T00:00:00Z>")
  expect(value("Deletion timestamp")).toBe("<2026-12-02T00:00:00Z>")
  expect(value("Finished at")).toBe("<2026-12-03T00:00:00Z>")
  expect(value("Reconciled at")).toBe("<2026-12-04T00:00:00Z>")
  expect(seen).toHaveLength(4)

  // Not called for resources without times.
  seen.length = 0
  overviewWith(
    { apiVersion: "argoproj.io/v1alpha1", kind: "Application", status: {} },
    mark,
  )
  expect(seen).toEqual([])
})

it("only containers with lastState.terminated have a previous run", () => {
  const pod = {
    kind: "Pod",
    status: {
      containerStatuses: [
        {
          name: "app",
          lastState: { terminated: { exitCode: 137, reason: "OOMKilled" } },
        },
        { name: "sidecar", lastState: {} },
        { name: "proxy" },
      ],
      initContainerStatuses: [
        { name: "init", lastState: { terminated: { exitCode: 1 } } },
      ],
      ephemeralContainerStatuses: [
        { name: "debugger", lastState: { terminated: { exitCode: 0 } } },
      ],
    },
  }
  expect(previousContainersOf(pod)).toEqual(["app", "init", "debugger"])
  expect(previousContainersOf({ kind: "Pod" })).toEqual([])
  expect(previousContainersOf(null)).toEqual([])
})

it("keeps condition last-transition times as API text, and empties missing, null and 1970 times", () => {
  const times = [
    "2026-12-19T06:00:00Z",
    undefined,
    null,
    "1970-01-01T00:00:00Z",
    "soon",
  ]
  expect(
    overviewOf({
      status: {
        conditions: times.map((lastTransitionTime) => ({
          type: "Ready",
          lastTransitionTime,
        })),
      },
    }).conditions.map((condition) => condition.lastTransition),
  ).toEqual(["2026-12-19T06:00:00Z", "", "", "", "soon"])
})

it("extracts start and finish times from the current and last container states, with none for waiting", () => {
  const containers = overviewOf({
    kind: "Pod",
    spec: { containers: [{ name: "app" }, { name: "proxy" }] },
    status: {
      containerStatuses: [
        {
          name: "app",
          state: { running: { startedAt: "2026-12-22T10:00:00Z" } },
          lastState: {
            terminated: {
              exitCode: 128,
              reason: "StartError",
              // The start of a container that failed to start.
              startedAt: "1970-01-01T00:00:00Z",
              finishedAt: "2026-12-22T09:59:00Z",
            },
          },
        },
        { name: "proxy", state: { waiting: { reason: "CrashLoopBackOff" } } },
      ],
    },
  }).containers
  expect(
    containers.map(({ stateTimes, lastStateTimes }) => [
      stateTimes,
      lastStateTimes,
    ]),
  ).toEqual([
    [
      { startedAt: "2026-12-22T10:00:00Z", finishedAt: "" },
      { startedAt: "", finishedAt: "2026-12-22T09:59:00Z" },
    ],
    [NO_TIMES, NO_TIMES],
  ])
})

it("shows the exit code in the current state of a finished container too", () => {
  const states = (...terminated: Record<string, unknown>[]) =>
    overviewOf({
      kind: "Pod",
      spec: { containers: terminated.map((_, at) => ({ name: `c${at}` })) },
      status: {
        containerStatuses: terminated.map((detail, at) => ({
          name: `c${at}`,
          state: { terminated: detail },
        })),
      },
    }).containers.map(({ state }) => state)
  expect(
    states({ reason: "Error", exitCode: 1 }, { exitCode: 0 }, { reason: "X" }),
  ).toEqual([
    "terminated (Error), exit code 1",
    "terminated, exit code 0",
    "terminated (X)",
  ])
})

it("returns the running duration only when both start and finish are known and in order", () => {
  const startedAt = "2026-12-22T06:00:00Z"
  const finishedAt = "2026-12-22T10:00:00Z"
  expect(ranFor({ startedAt, finishedAt })).toBe("4h")
  expect(ranFor({ startedAt, finishedAt: startedAt })).toBe("0s")
  expect(ranFor({ startedAt: finishedAt, finishedAt: startedAt })).toBe("")
  // Even reversed by just 1 second, it is not treated as clock skew and shown as 0s.
  expect(ranFor({ startedAt, finishedAt: "2026-12-22T05:59:59Z" })).toBe("")
  expect(ranFor({ startedAt: "", finishedAt })).toBe("")
  expect(ranFor({ startedAt, finishedAt: "" })).toBe("")
})

it("extracts taints only for Nodes, keeping the time added only when present", () => {
  const taints = [
    {
      key: "node.kubernetes.io/unreachable",
      effect: "NoExecute",
      timeAdded: "2026-12-22T10:00:00Z",
    },
    { key: "dedicated", value: "gpu", effect: "NoSchedule" },
  ]
  expect(
    overviewOf({ apiVersion: "v1", kind: "Node", spec: { taints } }).taints,
  ).toEqual([
    {
      key: "node.kubernetes.io/unreachable",
      value: "",
      effect: "NoExecute",
      added: "2026-12-22T10:00:00Z",
    },
    { key: "dedicated", value: "gpu", effect: "NoSchedule", added: "" },
  ])
  // Some CRDs have spec.taints, like Karpenter's NodeClaim.
  expect(
    overviewOf({
      apiVersion: "karpenter.sh/v1",
      kind: "NodeClaim",
      spec: { taints },
    }).taints,
  ).toEqual([])
})

it("the short image form drops registry location and digest, keeping the start of the digest without a tag", () => {
  const digest = `sha256:${"0123456789abcdef".repeat(4)}`
  expect(shortImage("nginx")).toBe("nginx")
  expect(shortImage("registry.example.com:5000/team/web:1.2")).toBe("web:1.2")
  expect(shortImage(`registry.k8s.io/pause:3.10@${digest}`)).toBe("pause:3.10")
  expect(shortImage(`ghcr.io/team/web@${digest}`)).toBe(
    "web@sha256:0123456789ab",
  )
  expect(shortImage("")).toBe("")
})

it("reads the default container annotation from the Pod itself, or from the template for kinds with Pods under them", () => {
  const annotations = (name: string) => ({
    annotations: { "kubectl.kubernetes.io/default-container": name },
  })
  expect(
    defaultContainerOf({ kind: "Pod", metadata: annotations("app"), spec: {} }),
  ).toBe("app")
  expect(
    defaultContainerOf({
      kind: "Deployment",
      // The workload's own annotations are not used.
      metadata: annotations("own"),
      spec: {
        selector: { matchLabels: { app: "web" } },
        template: { metadata: annotations("tpl"), spec: {} },
      },
    }),
  ).toBe("tpl")
  expect(
    defaultContainerOf({ kind: "ConfigMap", metadata: annotations("app") }),
  ).toBe("")
  expect(defaultContainerOf(null)).toBe("")
})

it("selects a container by user choice, then annotated name, then first, and reports a missing annotated name until reselected", () => {
  const names = ["proxy", "app"]
  expect(pickContainer(names, { name: "", chosen: false }, "app")).toEqual({
    name: "app",
    missing: false,
  })
  expect(pickContainer(names, { name: "proxy", chosen: true }, "app")).toEqual({
    name: "proxy",
    missing: false,
  })
  expect(pickContainer(names, { name: "", chosen: false }, "")).toEqual({
    name: "proxy",
    missing: false,
  })
  expect(pickContainer(names, { name: "", chosen: false }, "gone")).toEqual({
    name: "proxy",
    missing: true,
  })
  expect(pickContainer(names, { name: "app", chosen: true }, "gone")).toEqual({
    name: "app",
    missing: false,
  })
  // Keeps the reason it was selected even after fixing the automatically decided name.
  expect(
    pickContainer(names, { name: "proxy", chosen: false }, "gone"),
  ).toEqual({ name: "proxy", missing: true })
  // While loading and the containers are unknown, it does not say there are none.
  expect(pickContainer([], { name: "", chosen: false }, "app")).toEqual({
    name: "",
    missing: false,
  })
})

it("shows the time and writer of the last value write only for ConfigMap and Secret", () => {
  const lastWrite = (kind: string, managedFields: unknown[]) =>
    overviewOf({
      apiVersion: "v1",
      kind,
      metadata: { creationTimestamp: "2026-12-01T00:00:00Z", managedFields },
    }).fields.find(({ label }) => label === "Last write")?.value
  const write = {
    manager: "helm",
    time: "2026-12-02T00:00:00Z",
    fieldsV1: { "f:data": {} },
  }
  expect(lastWrite("ConfigMap", [write])).toBe("2026-12-02T00:00:00Z by helm")
  expect(lastWrite("Secret", [])).toBe(
    "2026-12-01T00:00:00Z (created, no write recorded)",
  )
  expect(lastWrite("Pod", [write])).toBeUndefined()
})

it("leaves PVC state and Storage class out of Details since the Storage section shows them, but shows them for CRDs with the same fields", () => {
  const labelsOf = (apiVersion: string) =>
    overviewOf({
      apiVersion,
      kind: "PersistentVolumeClaim",
      metadata: { name: "data" },
      spec: { storageClassName: "fast" },
      status: { phase: "Bound" },
    }).fields.map(({ label }) => label)
  expect(labelsOf("v1")).toEqual(["Kind", "API version"])
  expect(labelsOf("example.com/v1")).toEqual([
    "Kind",
    "API version",
    "Phase",
    "Storage class",
  ])
})

const syncedApp = (destination: unknown) => ({
  apiVersion: "argoproj.io/v1alpha1",
  kind: "Application",
  metadata: {
    name: "web",
    namespace: "argocd",
    annotations: {
      docs: "https://wiki.example.com/web",
      note: "see https://wiki.example.com",
    },
  },
  spec: { destination },
  status: {
    history: [{ id: 1, revision: "abc", deployedAt: "2026-12-01T00:00:00Z" }],
    operationState: {
      phase: "Failed",
      syncResult: {
        revision: "def",
        resources: [
          {
            group: "batch",
            kind: "Job",
            namespace: "shop",
            name: "migrate",
            hookType: "PreSync",
            hookPhase: "Failed",
            message: "BackoffLimitExceeded",
          },
        ],
      },
    },
  },
})

it("shows a failed sync as an unapplied revision, with a way from hook Job rows to logs", () => {
  const overview = overviewOf(syncedApp({ name: "in-cluster" }))
  const last = overview.sections.find(
    (section) => section.title === "Last sync result",
  )
  expect(last?.fields.map(({ label, value }) => [label, value])).toEqual([
    ["Phase", "Failed"],
    ["Attempted revision", "def (Failed)"],
  ])
  expect(last?.table?.rows[0]?.[2]).toEqual({
    text: "migrate",
    below: "shop",
    target: {
      group: "batch",
      kind: "Job",
      namespace: "shop",
      name: "migrate",
    },
    logs: true,
  })
  expect(last?.notes).toEqual([
    "The last successful full sync is at the top of Sync history.",
  ])
  const history = overview.sections.find(
    (section) => section.title === "Sync history",
  )
  // In versions that do not record the actor, the column is not shown.
  expect(history?.table?.columns).toEqual(["Deployed", "Revision", "Duration"])
  expect(history?.notes).toEqual(["Only successful full syncs are recorded."])
  // Only annotations whose whole value is a URL are linked.
  const annotations = overview.annotations.map(({ lines }) => lines?.[0])
  expect(annotations).toEqual([
    [
      {
        text: "https://wiki.example.com/web",
        url: "https://wiki.example.com/web",
      },
    ],
    undefined,
  ])
})

it("cannot open rows of sync results to another cluster", () => {
  const overview = overviewOf(syncedApp({ name: "prod" }))
  const last = overview.sections.find(
    (section) => section.title === "Last sync result",
  )
  expect(last?.table?.rows[0]?.[2]).toEqual({ text: "migrate", below: "shop" })
  expect(last?.notes).toContain(
    "These resources are in another cluster, so they can't be opened here.",
  )
})

it("does not show the revision of a successful dry run as the synced revision", () => {
  const app = syncedApp({ name: "in-cluster" })
  const overview = overviewOf({
    ...app,
    status: {
      ...app.status,
      resources: [{ kind: "Service", name: "web", status: "Synced" }],
      operationState: {
        phase: "Succeeded",
        operation: { sync: { dryRun: true } },
        syncResult: { revision: "def" },
      },
    },
  })
  const last = overview.sections.find(
    (section) => section.title === "Last sync result",
  )
  expect(last?.fields.map(({ label, value }) => [label, value])).toEqual([
    ["Phase", "Succeeded, dry run"],
    ["Attempted revision", "def (Succeeded, dry run)"],
  ])
  // Current resources are placed before history.
  expect(overview.sections.map(({ title }) => title)).toEqual([
    "Argo CD",
    "Last sync result",
    "Managed resources",
    "Sync history",
  ])
})
