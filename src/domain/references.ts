// Extracts what a Pod spec references. Target existence checks, users and the environment variable
// table all use this result. Values are not extracted (including values written directly in
// environment variables).
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import {
  PRIORITY_CLASS_KIND,
  REPLICATION_CONTROLLER_KIND,
  RESOURCE_KINDS,
  type RelatedRef,
  type ResourceKind,
  RUNTIME_CLASS_KIND,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"

export type ReferenceKind =
  | "ConfigMap"
  | "Secret"
  | "ServiceAccount"
  | "PersistentVolumeClaim"
  | "StorageClass"
  | "PriorityClass"
  | "RuntimeClass"

// The path by which a value reaches the container. env and subPath are read only when the container
// starts. A volume is later rewritten by the kubelet. driver is a volume driver, pull is read by
// the kubelet when pulling images, and none is a reference that passes no value.
export type Delivery = "env" | "subPath" | "volume" | "driver" | "pull" | "none"

export interface ReferenceContainer {
  name: string
  role: "init" | "sidecar" | "container" | "ephemeral"
}

export interface ReferenceUse {
  kind: ReferenceKind
  name: string
  // The key used. null means everything.
  key: string | null
  optional: boolean
  delivery: Delivery
  // null for things used by the whole Pod and for volumes no container mounts.
  container: ReferenceContainer | null
  // "env LOG_LEVEL", "envFrom", "volume config", "imagePullSecrets"
  where: string
  // "ServiceAccount/default". Not written in the spec; the API server fills it in.
  via: string | null
}

const kindNamed = (name: string) =>
  RESOURCE_KINDS.find(({ kind }) => kind === name) as ResourceKind
export const REFERENCE_KINDS: Record<ReferenceKind, ResourceKind> = {
  ConfigMap: kindNamed("ConfigMap"),
  Secret: kindNamed("Secret"),
  ServiceAccount: SERVICE_ACCOUNT_KIND,
  PersistentVolumeClaim: kindNamed("PersistentVolumeClaim"),
  StorageClass: kindNamed("StorageClass"),
  PriorityClass: PRIORITY_CLASS_KIND,
  RuntimeClass: RUNTIME_CLASS_KIND,
}

export const referenceKey = ({
  kind,
  name,
}: Pick<ReferenceUse, "kind" | "name">) => `${kind}/${name}`

// Where to open the referenced target in the detail pane.
export function referenceTarget(
  { kind, name }: Pick<ReferenceUse, "kind" | "name">,
  namespace: string | null,
): RelatedRef {
  const { group, namespaced } = REFERENCE_KINDS[kind]
  return { group, kind, namespace: namespaced ? namespace : null, name }
}

const isPod = (object: unknown) =>
  record(object).kind === "Pod" && record(object).apiVersion === "v1"

// The Pod spec. There is no table of kind names, so it is found even in CRDs with a template (such
// as an Argo Rollout). null if absent.
export function podSpecOf(object: unknown): Record<string, unknown> | null {
  const spec = record(record(object).spec)
  if (isPod(object)) return spec
  const template = isRecord(spec.jobTemplate)
    ? record(record(spec.jobTemplate).spec).template
    : spec.template
  const found = record(record(template).spec)
  return Array.isArray(found.containers) ? found : null
}

// Where in a volume the name of the Secret read by the driver is.
const DRIVER_SECRETS: readonly (readonly [string, string, string?])[] = [
  ["csi", "nodePublishSecretRef", "name"],
  ["azureFile", "secretName"],
  ["cephfs", "secretRef", "name"],
  ["rbd", "secretRef", "name"],
  ["iscsi", "secretRef", "name"],
  ["flexVolume", "secretRef", "name"],
  ["scaleIO", "secretRef", "name"],
  ["storageos", "secretRef", "name"],
]

// The fields of a Pod spec needed to extract references. Environment variable value is not
// included.
const POD_SPEC_FIELDS: readonly string[] = [
  "serviceAccountName",
  "serviceAccount",
  "priorityClassName",
  "runtimeClassName",
  "imagePullSecrets",
  ...["initContainers", "containers", "ephemeralContainers"].flatMap(
    (containers) =>
      [
        "name",
        "restartPolicy",
        "envFrom",
        "env/name",
        "env/valueFrom",
        "volumeMounts/name",
        "volumeMounts/subPath",
        "volumeMounts/subPathExpr",
        "volumeDevices/name",
      ].map((field) => `${containers}/${field}`),
  ),
  ...[
    "name",
    "configMap",
    "secret",
    "projected",
    "persistentVolumeClaim",
    "ephemeral/volumeClaimTemplate/spec/storageClassName",
    ...DRIVER_SECRETS.map((path) => path.filter(Boolean).join("/")),
  ].map((field) => `volumes/${field}`),
]

const fieldsUnder = (prefix: string) =>
  POD_SPEC_FIELDS.map((field) => `${prefix}/${field}`)

// The fields for reading Pods with readObjects. References, owners and container start times.
export const POD_REFERENCE_FIELDS: readonly string[] = [
  "apiVersion",
  "kind",
  "metadata/name",
  "metadata/uid",
  "metadata/ownerReferences",
  "metadata/deletionTimestamp",
  ...fieldsUnder("spec"),
  "status/phase",
  ...[
    "initContainerStatuses",
    "containerStatuses",
    "ephemeralContainerStatuses",
  ].flatMap((statuses) => [
    `status/${statuses}/name`,
    `status/${statuses}/state/running/startedAt`,
  ]),
]

// The fields for reading kinds with templates with readObjects.
export const TEMPLATE_REFERENCE_FIELDS: readonly string[] = [
  "apiVersion",
  "kind",
  "metadata/name",
  "metadata/uid",
  "metadata/ownerReferences",
  "spec/replicas",
  "spec/ordinals/start",
  "spec/volumeClaimTemplates/metadata/name",
  "spec/volumeClaimTemplates/spec/storageClassName",
  "spec/volumeClaimTemplates/spec/resources/requests/storage",
  ...fieldsUnder("spec/template/spec"),
  ...fieldsUnder("spec/jobTemplate/spec/template/spec"),
  "status/conditions/type",
  "status/conditions/status",
]

// Built-in kinds that have a Pod template.
export const TEMPLATE_KINDS: readonly ResourceKind[] = [
  REPLICATION_CONTROLLER_KIND,
  ...RESOURCE_KINDS.filter(
    ({ group }) => group === "apps" || group === "batch",
  ),
]

// The fields for reading earlier StatefulSet and DaemonSet revisions (ControllerRevision) with
// readObjects.
export const REVISION_REFERENCE_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/uid",
  "metadata/ownerReferences",
  ...fieldsUnder("data/spec/template/spec"),
]

interface Container extends ReferenceContainer {
  spec: Record<string, unknown>
}

export function referenceContainersOf(
  spec: Record<string, unknown>,
): Container[] {
  const of = (
    key: string,
    role: (spec: unknown) => ReferenceContainer["role"],
  ) =>
    list(spec[key])
      .filter(isRecord)
      .map((container) => ({
        name: text(container.name),
        role: role(container),
        spec: container,
      }))
  return [
    ...of("initContainers", (container) =>
      record(container).restartPolicy === "Always" ? "sidecar" : "init",
    ),
    ...of("containers", () => "container"),
    ...of("ephemeralContainers", () => "ephemeral"),
  ]
}

// One referenced target. Those with an empty name are not counted as references.
type Source = Pick<ReferenceUse, "kind" | "name" | "key" | "optional">

function envUses({ name, role, spec }: Container): ReferenceUse[] {
  const base = {
    delivery: "env",
    container: { name, role },
    via: null,
  } as const
  const source = (
    kind: ReferenceKind,
    ref: unknown,
    where: string,
  ): ReferenceUse[] =>
    isRecord(ref)
      ? [
          {
            ...base,
            kind,
            name: text(ref.name),
            key: text(ref.key) || null,
            optional: ref.optional === true,
            where,
          },
        ]
      : []
  return [
    ...list(spec.envFrom)
      .filter(isRecord)
      .flatMap(({ prefix, configMapRef, secretRef }) => {
        const where = text(prefix) ? `envFrom (prefix ${prefix})` : "envFrom"
        return [
          ...source("ConfigMap", configMapRef, where),
          ...source("Secret", secretRef, where),
        ]
      }),
    ...list(spec.env)
      .filter(isRecord)
      .flatMap((entry) => {
        const from = record(entry.valueFrom)
        const where = `env ${text(entry.name)}`
        return [
          ...source("ConfigMap", from.configMapKeyRef, where),
          ...source("Secret", from.secretKeyRef, where),
        ]
      }),
  ]
}

// Per-key references of volumes sourced from a ConfigMap or Secret. Everything if there are no
// items.
function keyed(kind: ReferenceKind, name: unknown, source: unknown): Source[] {
  const { items, optional } = record(source)
  const keys = list(items)
    .filter(isRecord)
    .map(({ key }) => text(key))
  return (keys.length > 0 ? keys : [null]).map((key) => ({
    kind,
    name: text(name),
    key,
    optional: optional === true,
  }))
}

// The API token volume the API server adds to every Pod. It references kube-root-ca.crt, but it is
// not configuration the user wrote.
const isApiAccess = (volume: Record<string, unknown>) =>
  text(volume.name).startsWith("kube-api-access-") && isRecord(volume.projected)

// What a volume references. podName is the Pod's name (null for a template).
function volumeSources(
  volume: Record<string, unknown>,
  podName: string | null,
): (Source & { delivery?: Delivery; where?: string })[] {
  if (isApiAccess(volume)) return []
  const whole = (kind: ReferenceKind, name: unknown): Source => ({
    kind,
    name: text(name),
    key: null,
    optional: false,
  })
  const name = text(volume.name)
  const ephemeral = record(volume.ephemeral)
  return [
    ...(isRecord(volume.configMap)
      ? keyed("ConfigMap", volume.configMap.name, volume.configMap)
      : []),
    ...(isRecord(volume.secret)
      ? keyed("Secret", volume.secret.secretName, volume.secret)
      : []),
    ...list(record(volume.projected).sources)
      .filter(isRecord)
      .flatMap(({ configMap, secret }) => [
        ...(isRecord(configMap)
          ? keyed("ConfigMap", configMap.name, configMap)
          : []),
        ...(isRecord(secret) ? keyed("Secret", secret.name, secret) : []),
      ]),
    ...DRIVER_SECRETS.map(([type, field, inner]) => {
      const value = record(volume[type])[field]
      return {
        ...whole("Secret", inner ? record(value)[inner] : value),
        delivery: "driver" as const,
      }
    }),
    {
      ...whole(
        "PersistentVolumeClaim",
        record(volume.persistentVolumeClaim).claimName,
      ),
      delivery: "none",
    },
    // An ephemeral PVC is created as "Pod name-volume name". In a template the name is not fixed.
    ...(isRecord(volume.ephemeral)
      ? [
          {
            ...whole(
              "PersistentVolumeClaim",
              podName === null ? "" : `${podName}-${name}`,
            ),
            delivery: "none" as const,
            where: `${EPHEMERAL}${name}`,
          },
          {
            ...whole(
              "StorageClass",
              record(record(ephemeral.volumeClaimTemplate).spec)
                .storageClassName,
            ),
            delivery: "none" as const,
            where: `${EPHEMERAL}${name}`,
          },
        ]
      : []),
  ]
}

const EPHEMERAL = "ephemeral volume "
// Whether the PVC is created from the Pod name. A template has no name, so it is not reported as
// absent from the template.
export const isEphemeralClaim = ({ kind, where }: ReferenceUse) =>
  kind === "PersistentVolumeClaim" && where.startsWith(EPHEMERAL)

// Whether a controller creates this PVC when the Pod is placed (ephemeral volume PVCs and those of
// a StatefulSet's volumeClaimTemplates). If it does not exist yet where no Pod has been placed, it
// cannot be called missing.
export const isGeneratedClaim = (object: unknown, use: ReferenceUse): boolean =>
  isEphemeralClaim(use) ||
  (use.kind === "PersistentVolumeClaim" &&
    controllerOf(object)?.kind === "StatefulSet" &&
    use.where ===
      `volume ${use.name.slice(0, -1 - text(record(record(object).metadata).name).length)}`)

// Whether it is a ServiceAccount not written in the Pod spec and filled in by the API server.
export const isAssumedAccount = ({ kind, where }: ReferenceUse) =>
  kind === "ServiceAccount" && where === NOT_SET

const NOT_SET = "default (not set)"

// Returns references in the order written. Empty for anything but Pods and kinds with templates.
export function referencesOf(object: unknown): ReferenceUse[] {
  const spec = podSpecOf(object)
  if (!spec) return []
  const podName = isPod(object)
    ? text(record(record(object).metadata).name)
    : null
  const containers = referenceContainersOf(spec)
  const whole = {
    key: null,
    optional: false,
    container: null,
    via: null,
  }
  const volumes = list(spec.volumes)
    .filter(isRecord)
    .flatMap((volume) =>
      volumeSources(volume, podName).flatMap((source): ReferenceUse[] => {
        const name = text(volume.name)
        const base = { via: null, where: `volume ${name}`, ...source }
        // The same volume can be mounted differently by each container, so split by volumeMounts.
        const mounts = containers.flatMap(({ name: container, role, spec }) => {
          const used = [...list(spec.volumeMounts), ...list(spec.volumeDevices)]
            .filter(isRecord)
            .filter((mount) => mount.name === name)
            .map((mount): Delivery => {
              if (source.delivery) return source.delivery
              return text(mount.subPath) || text(mount.subPathExpr)
                ? "subPath"
                : "volume"
            })
          return [...new Set(used)].map((delivery) => ({
            ...base,
            delivery,
            container: { name: container, role },
          }))
        })
        // Even a volume no container uses blocks Pod startup if its target is missing.
        return mounts.length > 0
          ? mounts
          : [
              {
                ...base,
                delivery: source.delivery ?? "volume",
                container: null,
              },
            ]
      }),
    )
  const account = text(spec.serviceAccountName) || text(spec.serviceAccount)
  const uses: ReferenceUse[] = [
    ...containers.flatMap(envUses),
    ...volumes,
    ...claimTemplatesOf(object).map(
      ({ name, storageClass }): ReferenceUse => ({
        ...whole,
        kind: "StorageClass",
        name: storageClass,
        delivery: "none",
        where: `volumeClaimTemplate ${name}`,
      }),
    ),
    {
      ...whole,
      kind: "ServiceAccount",
      name: account || "default",
      delivery: "none",
      where: account ? "serviceAccountName" : NOT_SET,
    },
    {
      ...whole,
      kind: "PriorityClass",
      name: text(spec.priorityClassName),
      delivery: "none",
      where: "priorityClassName",
    },
    {
      ...whole,
      kind: "RuntimeClass",
      name: text(spec.runtimeClassName),
      delivery: "none",
      where: "runtimeClassName",
    },
    ...pullSecretsOf(spec).map(
      (name): ReferenceUse => ({
        ...whole,
        kind: "Secret",
        name,
        delivery: "pull",
        where: PULL,
      }),
    ),
  ]
  return uses.filter(({ name }) => name !== "")
}

const PULL = "imagePullSecrets"

// Templates of the PVCs a StatefulSet creates per Pod.
export function claimTemplatesOf(
  object: unknown,
): { name: string; storageClass: string; size: string }[] {
  const { kind, spec } = record(object)
  if (kind !== "StatefulSet") return []
  return list(record(spec).volumeClaimTemplates)
    .filter(isRecord)
    .map(({ metadata, spec }) => ({
      name: text(record(metadata).name),
      storageClass: text(record(spec).storageClassName),
      size: text(record(record(record(spec).resources).requests).storage),
    }))
}

// The ordinal of a PVC created by the StatefulSet (set) from the template (template). The name is
// "template-StatefulSet-ordinal". null if it does not match.
export function claimOrdinal(
  claim: string,
  template: string,
  set: string,
): number | null {
  const prefix = `${template}-${set}-`
  const rest = claim.startsWith(prefix) ? claim.slice(prefix.length) : ""
  return /^(0|[1-9]\d*)$/.test(rest) ? Number(rest) : null
}

// Names of the pull Secrets written in a Pod spec or ServiceAccount.
export const pullSecretsOf = (holder: unknown): string[] =>
  list(record(holder).imagePullSecrets)
    .map((entry) => text(record(entry).name))
    .filter((name) => name !== "")

// The API server copies the ServiceAccount's settings to a Pod that has no pull settings at all.
// Templates are filled in by the same rule. account is the ServiceAccount object itself.
export function accountPulls(
  uses: readonly ReferenceUse[],
  account: unknown,
): ReferenceUse[] {
  const name = uses.find(({ kind }) => kind === "ServiceAccount")?.name
  if (!name || !lacksPulls(uses)) return []
  return pullSecretsOf(account).map((secret) => ({
    kind: "Secret",
    name: secret,
    key: null,
    optional: false,
    delivery: "pull",
    container: null,
    where: PULL,
    via: `ServiceAccount/${name}`,
  }))
}

export const lacksPulls = (uses: readonly ReferenceUse[]) =>
  !uses.some(({ delivery }) => delivery === "pull")

// Finished things (Pods and Jobs) that are unaffected if a referenced target disappears.
export function isFinished(object: unknown): boolean {
  const { kind, status } = record(object)
  const { phase, conditions } = record(status)
  if (isPod(object)) return phase === "Succeeded" || phase === "Failed"
  return (
    kind === "Job" &&
    list(conditions)
      .map(record)
      .some(
        ({ type, status }) =>
          (type === "Complete" || type === "Failed") && status === "True",
      )
  )
}

// Whether any container is failing to pull its image.
export const isPullFailing = (pod: unknown): boolean => {
  const status = record(record(pod).status)
  return [
    ...list(status.initContainerStatuses),
    ...list(status.containerStatuses),
  ].some((entry) =>
    ["ErrImagePull", "ImagePullBackOff"].includes(
      text(record(record(record(entry).state).waiting).reason),
    ),
  )
}

// The result of checking a referenced target.
export type Check =
  | { state: "unchecked" }
  | { state: "checking" }
  | { state: "missing" }
  | { state: "unknown"; reason: string }
  | {
      state: "found"
      // The object with its fields narrowed. For a Secret the values are null.
      object: unknown
      // Registries for which the Secret holds pull credentials. null if unreadable, undefined if
      // not checked.
      registries?: readonly string[] | null
      // Whether the StorageClass waits for the first Pod before choosing the PVC's
      // PersistentVolume.
      waitsForPod?: boolean
    }

// The fields for reading a referenced target with readObject. Secrets are read only by a separate
// path (readSecret and checkSecret).
export const CHECK_FIELDS: Record<
  Exclude<ReferenceKind, "Secret">,
  readonly string[]
> = {
  ConfigMap: [
    "metadata/creationTimestamp",
    "metadata/managedFields",
    "immutable",
    "data",
    "binaryData",
  ],
  ServiceAccount: ["metadata/uid", "imagePullSecrets"],
  PersistentVolumeClaim: ["status/phase", "spec/storageClassName"],
  StorageClass: ["volumeBindingMode"],
  PriorityClass: ["metadata/uid"],
  RuntimeClass: ["metadata/uid"],
}

// The row for one referenced target.
export interface ReferenceRow {
  kind: ReferenceKind
  name: string
  uses: ReferenceUse[]
  // Whether it is absent from the current template and referenced only by the Pods underneath.
  podsOnly: boolean
}

// Combines references into one row per target. podUses are the references held by the Pods
// underneath.
export function referenceRows(
  uses: readonly ReferenceUse[],
  podUses: readonly ReferenceUse[] = [],
): ReferenceRow[] {
  const rows = new Map<string, ReferenceRow>()
  const add = (use: ReferenceUse, podsOnly: boolean) => {
    const key = referenceKey(use)
    const row = rows.get(key)
    if (!row) {
      rows.set(key, { kind: use.kind, name: use.name, uses: [use], podsOnly })
    } else if (row.podsOnly === podsOnly) row.uses.push(use)
  }
  for (const use of uses) add(use, false)
  for (const use of podUses) add(use, true)
  return [...rows.values()]
}

// Keys usable as environment variables. binaryData keys do not become environment variables.
export const dataKeysOf = (object: unknown): string[] =>
  Object.keys(record(record(object).data))

// Keys in use that are missing from the target that was read (object).
export function lackingKeys(
  { kind, uses }: Pick<ReferenceRow, "kind" | "uses">,
  object: unknown,
): ReferenceUse[] {
  if (kind !== "ConfigMap" && kind !== "Secret") return []
  const data = dataKeysOf(object)
  const files = [...data, ...Object.keys(record(record(object).binaryData))]
  return uses.filter(
    ({ key, delivery }) =>
      key !== null && !(delivery === "env" ? data : files).includes(key),
  )
}

export interface ReferenceStatus {
  text: string
  // Supplementary notes (such as registry names).
  notes: string[]
  // Whether the shortage blocks operation.
  problem: boolean
  // Whether it was checked and found sufficient.
  found: boolean
}

export function referenceStatus(
  { kind, uses }: ReferenceRow,
  check: Check,
  { pullFailing, finished }: { pullFailing: boolean; finished: boolean },
): ReferenceStatus {
  const plain = (text: string, problem = false): ReferenceStatus => ({
    text,
    notes: [],
    problem,
    found: false,
  })
  // Without a pull Secret, public images and Node credentials can still pull. Counted as a problem
  // only when pulls are failing.
  const blocks = (use: ReferenceUse) =>
    !finished && !use.optional && (use.delivery !== "pull" || pullFailing)
  switch (check.state) {
    case "unchecked":
      return plain("Not checked")
    case "checking":
      return plain("Checking…")
    case "unknown":
      return plain(`Can't tell: ${check.reason}`)
    case "missing":
      return plain(
        uses.every(({ optional }) => optional)
          ? "Missing (optional)"
          : uses.every(({ delivery }) => delivery === "pull")
            ? "Missing (image pull secret)"
            : "Missing",
        uses.some(blocks),
      )
  }
  const { object } = check
  const lacking = lackingKeys({ kind, uses }, object)
  if (lacking.length > 0) {
    const required = lacking.filter(({ optional }) => !optional)
    const names = (missing: readonly ReferenceUse[]) =>
      [...new Set(missing.map(({ key }) => key))].join(", ")
    return required.length > 0
      ? plain(`Key missing: ${names(required)}`, required.some(blocks))
      : plain(`Key missing (optional): ${names(lacking)}`)
  }
  const phase =
    kind === "PersistentVolumeClaim"
      ? text(record(record(object).status).phase)
      : ""
  const notes =
    check.registries !== undefined &&
    uses.some(({ delivery }) => delivery === "pull")
      ? [
          check.registries
            ? `Registries: ${check.registries.join(", ") || "none"}`
            : "Can't read registries",
        ]
      : []
  return {
    text: !phase
      ? "Found"
      : check.waitsForPod
        ? "Found. Pending: waits for the first Pod"
        : `Found (${phase})`,
    notes,
    problem: false,
    found: true,
  }
}

// Text for the places of use. Like "env LOG_LEVEL, DB_HOST; volume config (subPath)", words are not
// repeated for the same form.
export function whereText(uses: readonly ReferenceUse[]): string {
  const groups = new Map<string, Set<string>>()
  for (const { where, delivery, container, via } of uses) {
    const [, word, rest] = /^(env|volume) (.*)$/.exec(where) ?? ["", where, ""]
    const names = groups.get(word) ?? new Set()
    groups.set(word, names)
    // An init container does not re-read changed files even from the same volume, so make it
    // distinguishable.
    const form =
      delivery === "subPath"
        ? " (subPath)"
        : delivery === "volume" && container?.role === "init"
          ? " (init container)"
          : ""
    if (rest) names.add(`${rest}${form}`)
    else if (via) names.add(`(via ${via})`)
  }
  return [...groups]
    .map(([word, names]) =>
      names.size > 0 ? `${word} ${[...names].join(", ")}` : word,
    )
    .join("; ")
}

// Makes places of use into one line per container. For a Pod with only one container, the name is
// not added.
export function whereLines(
  uses: readonly ReferenceUse[],
  named: boolean,
): string[] {
  const groups = new Map<string, ReferenceUse[]>()
  for (const use of uses) {
    const name = named && use.container ? use.container.name : ""
    groups.set(name, [...(groups.get(name) ?? []), use])
  }
  return [...groups].map(([name, group]) =>
    name ? `${name}: ${whereText(group)}` : whereText(group),
  )
}

// Text for the keys used. Empty for references without keys and for uses that cannot select keys.
export function keysText(uses: readonly ReferenceUse[]): string {
  const readable = uses.filter(
    ({ kind, delivery }) =>
      (kind === "ConfigMap" || kind === "Secret") &&
      delivery !== "pull" &&
      delivery !== "driver" &&
      delivery !== "none",
  )
  if (readable.length === 0) return ""
  if (readable.some(({ key }) => key === null)) return "All keys"
  return [...new Set(readable.map(({ key }) => key))].join(", ")
}
