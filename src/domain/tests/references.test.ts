import { expect, it } from "vitest"
import {
  accountPulls,
  type Check,
  isFinished,
  isPullFailing,
  keysText,
  POD_REFERENCE_FIELDS,
  podSpecOf,
  type ReferenceUse,
  referenceRows,
  referenceStatus,
  referencesOf,
  TEMPLATE_REFERENCE_FIELDS,
  whereLines,
} from "@/domain/references"

const pod = (spec: object, extra: object = {}) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web-0", namespace: "shop" },
  spec,
  ...extra,
})
const app = (spec: object = {}) => ({ name: "app", ...spec })

// Kind/name, key, delivery, container, place.
const brief = ({ kind, name, key, delivery, container, where }: ReferenceUse) =>
  `${kind}/${name} ${key ?? "*"} ${delivery} ${container?.name ?? "-"} ${where}`
const briefs = (object: unknown) => referencesOf(object).map(brief)

it("extracts references from env vars, volumes, projected volumes and pull settings", () => {
  const spec = {
    serviceAccountName: "runner",
    priorityClassName: "high",
    imagePullSecrets: [{ name: "reg" }, {}],
    initContainers: [
      { name: "setup", volumeMounts: [{ name: "conf" }] },
      { name: "proxy", restartPolicy: "Always", volumeMounts: [] },
    ],
    containers: [
      app({
        envFrom: [
          { configMapRef: { name: "base" } },
          { prefix: "DB_", secretRef: { name: "db", optional: true } },
        ],
        env: [
          { name: "PLAIN", value: "x" },
          {
            name: "LEVEL",
            valueFrom: { configMapKeyRef: { name: "conf", key: "level" } },
          },
          {
            name: "PASS",
            valueFrom: { secretKeyRef: { name: "db", key: "password" } },
          },
          {
            name: "IP",
            valueFrom: { fieldRef: { fieldPath: "status.podIP" } },
          },
        ],
        volumeMounts: [
          { name: "conf", mountPath: "/a", subPath: "app.conf" },
          { name: "conf", mountPath: "/b" },
          { name: "all" },
          { name: "data" },
        ],
      }),
    ],
    volumes: [
      {
        name: "conf",
        configMap: { name: "conf", items: [{ key: "app.conf", path: "app" }] },
      },
      {
        name: "all",
        projected: {
          sources: [
            { secret: { name: "tls", items: [{ key: "tls.crt" }] } },
            { configMap: { name: "ca", optional: true } },
            { serviceAccountToken: { path: "token" } },
          ],
        },
      },
      { name: "data", persistentVolumeClaim: { claimName: "data" } },
      { name: "unused", secret: { secretName: "spare" } },
      { name: "tmp", emptyDir: {} },
      {
        name: "kube-api-access-x7k2p",
        projected: { sources: [{ configMap: { name: "kube-root-ca.crt" } }] },
      },
    ],
  }
  expect(briefs(pod(spec))).toEqual([
    "ConfigMap/base * env app envFrom",
    "Secret/db * env app envFrom (prefix DB_)",
    "ConfigMap/conf level env app env LEVEL",
    "Secret/db password env app env PASS",
    "ConfigMap/conf app.conf volume setup volume conf",
    // One container mounts the same volume in two ways.
    "ConfigMap/conf app.conf subPath app volume conf",
    "ConfigMap/conf app.conf volume app volume conf",
    "Secret/tls tls.crt volume app volume all",
    "ConfigMap/ca * volume app volume all",
    "PersistentVolumeClaim/data * none app volume data",
    "Secret/spare * volume - volume unused",
    "ServiceAccount/runner * none - serviceAccountName",
    "PriorityClass/high * none - priorityClassName",
    "Secret/reg * pull - imagePullSecrets",
  ])
  const uses = referencesOf(pod(spec))
  expect(
    uses.filter(({ optional }) => optional).map(({ name }) => name),
  ).toEqual(["db", "ca"])
  expect(uses.find(({ where }) => where === "volume conf")?.container).toEqual({
    name: "setup",
    role: "init",
  })
})

it("also extracts Secrets read by volume drivers", () => {
  const volumes = [
    { name: "a", csi: { nodePublishSecretRef: { name: "csi" } } },
    { name: "b", azureFile: { secretName: "azure", shareName: "s" } },
    { name: "c", cephfs: { secretRef: { name: "ceph" } } },
    { name: "d", rbd: { secretRef: { name: "rbd" } } },
    { name: "e", iscsi: { secretRef: { name: "iscsi" } } },
    { name: "f", flexVolume: { secretRef: { name: "flex" } } },
    { name: "g", scaleIO: { secretRef: { name: "scale" } } },
    { name: "h", storageos: { secretRef: { name: "storage" } } },
    { name: "i", csi: { driver: "x" } },
  ]
  const uses = referencesOf(pod({ containers: [app()], volumes })).filter(
    ({ kind }) => kind === "Secret",
  )
  expect(uses.map(({ name }) => name)).toEqual([
    "csi",
    "azure",
    "ceph",
    "rbd",
    "iscsi",
    "flex",
    "scale",
    "storage",
  ])
  expect(new Set(uses.map(({ delivery }) => delivery))).toEqual(
    new Set(["driver"]),
  )
})

it("extracts from kinds with templates, omitting PVCs with undetermined names", () => {
  const spec = {
    containers: [app({ volumeMounts: [{ name: "scratch" }] })],
    volumes: [
      {
        name: "scratch",
        ephemeral: {
          volumeClaimTemplate: { spec: { storageClassName: "ssd" } },
        },
      },
    ],
  }
  const template = { spec: { template: { spec } } }
  const expected = [
    "StorageClass/ssd * none app ephemeral volume scratch",
    "ServiceAccount/default * none - default (not set)",
  ]
  expect(
    briefs({ apiVersion: "apps/v1", kind: "Deployment", ...template }),
  ).toEqual(expected)
  // There is no kind table, so CRDs with a template behave the same.
  expect(
    briefs({
      apiVersion: "argoproj.io/v1alpha1",
      kind: "Rollout",
      ...template,
    }),
  ).toEqual(expected)
  expect(
    briefs({
      apiVersion: "batch/v1",
      kind: "CronJob",
      spec: { jobTemplate: template },
    }),
  ).toEqual(expected)
  // In a Pod the name is fixed.
  expect(briefs(pod(spec))[0]).toBe(
    "PersistentVolumeClaim/web-0-scratch * none app ephemeral volume scratch",
  )
  expect(
    briefs({
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      spec: {
        template: { spec: { containers: [app()] } },
        volumeClaimTemplates: [
          { metadata: { name: "data" }, spec: { storageClassName: "ssd" } },
          { metadata: { name: "logs" }, spec: {} },
        ],
      },
    }),
  ).toEqual([
    "StorageClass/ssd * none - volumeClaimTemplate data",
    "ServiceAccount/default * none - default (not set)",
  ])
  expect(podSpecOf({ kind: "Service", spec: { selector: {} } })).toBeNull()
  expect(referencesOf(null)).toEqual([])
})

it("does not include env var values in the fields to read", () => {
  for (const fields of [POD_REFERENCE_FIELDS, TEMPLATE_REFERENCE_FIELDS]) {
    expect(fields.filter((field) => field.includes("/env/"))).not.toEqual([])
    for (const field of fields) {
      expect(field).not.toMatch(
        /env$|env\/value$|containers$|Containers$|spec$/,
      )
      expect(field).not.toContain("annotations")
    }
  }
})

it("fills in the ServiceAccount's settings only when there are no pull settings", () => {
  const account = { imagePullSecrets: [{ name: "reg" }] }
  const uses = referencesOf(pod({ serviceAccountName: "ci", containers: [] }))
  expect(accountPulls(uses, account)).toMatchObject([
    { name: "reg", via: "ServiceAccount/ci", delivery: "pull" },
  ])
  const own = referencesOf(
    pod({ containers: [], imagePullSecrets: [{ name: "own" }] }),
  )
  expect(accountPulls(own, account)).toEqual([])
  expect(accountPulls(uses, null)).toEqual([])
})

const use = (change: Partial<ReferenceUse> = {}): ReferenceUse => ({
  kind: "ConfigMap",
  name: "conf",
  key: null,
  optional: false,
  delivery: "env",
  container: { name: "app", role: "container" },
  where: "envFrom",
  via: null,
  ...change,
})
const calm = { pullFailing: false, finished: false }
const status = (
  uses: ReferenceUse[],
  check: Check,
  state: Partial<typeof calm> = {},
) => {
  const [row] = referenceRows(uses)
  const { text, problem } = referenceStatus(row, check, { ...calm, ...state })
  return [text, problem]
}
const found = (object: unknown, extra: object = {}): Check => ({
  state: "found",
  object,
  ...extra,
})

it("counts missing keys and targets as problems, separating optional ones", () => {
  const level = use({ key: "level" })
  const color = use({ key: "color", optional: true })
  expect(status([level], { state: "unchecked" })).toEqual([
    "Not checked",
    false,
  ])
  expect(status([level], { state: "checking" })).toEqual(["Checking…", false])
  expect(status([level], { state: "unknown", reason: "forbidden" })).toEqual([
    "Can't tell: forbidden",
    false,
  ])
  expect(status([level], { state: "missing" })).toEqual(["Missing", true])
  expect(status([color], { state: "missing" })).toEqual([
    "Missing (optional)",
    false,
  ])
  expect(status([level, color], { state: "missing" })).toEqual([
    "Missing",
    true,
  ])
  const data = found({ data: { level: "x" } })
  expect(status([level], data)).toEqual(["Found", false])
  expect(status([level, color], data)).toEqual([
    "Key missing (optional): color",
    false,
  ])
  expect(status([level, use({ key: "a" }), use({ key: "b" })], data)).toEqual([
    "Key missing: a, b",
    true,
  ])
  // binaryData keys can become volumes but not environment variables.
  const binary = found({ binaryData: { level: "AA==" } })
  expect(status([level], binary)).toEqual(["Key missing: level", true])
  expect(status([use({ key: "level", delivery: "volume" })], binary)).toEqual([
    "Found",
    false,
  ])
  // A finished Pod is no longer affected.
  expect(status([level], { state: "missing" }, { finished: true })).toEqual([
    "Missing",
    false,
  ])
})

it("counts a pull Secret as a problem only when image pulls are failing", () => {
  const pull = use({
    kind: "Secret",
    delivery: "pull",
    where: "imagePullSecrets",
  })
  expect(status([pull], { state: "missing" })).toEqual([
    "Missing (image pull secret)",
    false,
  ])
  expect(status([pull], { state: "missing" }, { pullFailing: true })).toEqual([
    "Missing (image pull secret)",
    true,
  ])
  const notes = (registries: string[] | null) =>
    referenceStatus(referenceRows([pull])[0], found({}, { registries }), calm)
      .notes
  expect(notes(["ghcr.io", "quay.io"])).toEqual([
    "Registries: ghcr.io, quay.io",
  ])
  expect(notes(null)).toEqual(["Can't read registries"])
  const waiting = (reason: string) =>
    pod(
      {},
      { status: { containerStatuses: [{ state: { waiting: { reason } } }] } },
    )
  expect(isPullFailing(waiting("ImagePullBackOff"))).toBe(true)
  expect(isPullFailing(waiting("CrashLoopBackOff"))).toBe(false)
})

it("adds the PVC status, separating those waiting for the first Pod from failures", () => {
  const claim = use({ kind: "PersistentVolumeClaim", delivery: "none" })
  expect(status([claim], found({ status: { phase: "Bound" } }))[0]).toBe(
    "Found (Bound)",
  )
  const pending = { status: { phase: "Pending" } }
  expect(status([claim], found(pending))[0]).toBe("Found (Pending)")
  expect(status([claim], found(pending, { waitsForPod: true }))[0]).toBe(
    "Found. Pending: waits for the first Pod",
  )
})

it("combines into one row per target, separating references held only by Pods", () => {
  const rows = referenceRows(
    [use(), use({ key: "level", where: "env LEVEL" })],
    [use({ where: "env OLD", key: "old" }), use({ name: "old-conf" })],
  )
  expect(
    rows.map(({ name, uses, podsOnly }) => [name, uses.length, podsOnly]),
  ).toEqual([
    ["conf", 2, false],
    ["old-conf", 1, true],
  ])
})

it("writes usage places and keys without repeating words", () => {
  const uses = [
    use({ where: "env A", key: "a" }),
    use({ where: "env B", key: "b" }),
    use({ where: "volume conf", key: "c", delivery: "subPath" }),
    use({
      where: "envFrom",
      key: "d",
      container: { name: "side", role: "sidecar" },
    }),
  ]
  expect(whereLines(uses, true)).toEqual([
    "app: env A, B; volume conf (subPath)",
    "side: envFrom",
  ])
  expect(whereLines(uses.slice(0, 2), false)).toEqual(["env A, B"])
  expect(
    whereLines(
      [
        use({
          where: "imagePullSecrets",
          container: null,
          via: "ServiceAccount/default",
        }),
      ],
      true,
    ),
  ).toEqual(["imagePullSecrets (via ServiceAccount/default)"])
  expect(keysText(uses)).toBe("a, b, c, d")
  expect(keysText([...uses, use()])).toBe("All keys")
  expect(keysText([use({ kind: "Secret", delivery: "pull" })])).toBe("")
})

it("identifies finished Pods and Jobs", () => {
  expect(isFinished(pod({}, { status: { phase: "Failed" } }))).toBe(true)
  expect(isFinished(pod({}, { status: { phase: "Running" } }))).toBe(false)
  const job = (type: string, status: string) => ({
    kind: "Job",
    status: { conditions: [{ type, status }] },
  })
  expect(isFinished(job("Complete", "True"))).toBe(true)
  expect(isFinished(job("Failed", "True"))).toBe(true)
  expect(isFinished(job("Suspended", "True"))).toBe(false)
})
