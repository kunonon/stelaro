// Where the environment variables passed to containers come from. Values are those of the current
// ConfigMap and can differ from what a running container received. Secret values are not handled
// (only the key names, with values dropped, are received).
import { isRecord, list, record, text } from "@/domain/json"
import {
  type Check,
  dataKeysOf,
  podSpecOf,
  type ReferenceContainer,
  type ReferenceUse,
  referenceContainersOf,
  referenceKey,
} from "@/domain/references"

type Reference = Pick<ReferenceUse, "kind" | "name">

export interface EnvironmentRow {
  // The variable name. For a bulk source whose contents are unknown, "All keys of Secret/db".
  name: string
  // The value. Null for Secret values and values that cannot be decided.
  value: string | null
  // Whether it is a Secret value.
  hidden: boolean
  source: string
  status: string
  // Whether it is a shortfall that prevents the container from starting.
  problem: boolean
  // Supplementary notes such as overrides.
  notes: string[]
}

export interface ContainerEnvironment<Row = EnvironmentRow>
  extends ReferenceContainer {
  rows: Row[]
}

// The values the container receives. $(NAME) is expanded, and Secret values that were read are
// included.
export interface ResolvedValue {
  // Null if unknown.
  value: string | null
  // The reason the value is unknown. Empty if known.
  reason: string
  // Whether it is a Secret value or contains one.
  secret: boolean
  // The Secret key holding the value of this variable. Null if it is not from a Secret.
  secretKey: { name: string; key: string } | null
}

export type ResolvedRow = EnvironmentRow & { resolved: ResolvedValue }

// A Secret value that was read. undefined if not read yet.
type SecretValueOf = (name: string, key: string) => string | undefined

// A $(NAME) reference. $$(NAME) is the form that is not expanded.
const EXPANDS = /(^|[^$])(\$\$)*\$\([^)]+\)/

// $$ becomes $, and $(NAME) becomes the value of NAME.
const EXPANSION = /\$(?:\$|\(([^)]+)\))/g

// Expands $(NAME) in a literal value with the values decided before that row (same order as the
// kubelet). If it contains even one unknown variable, the value is not decided.
function expand(
  value: string,
  before: ReadonlyMap<string, { resolved: ResolvedValue }>,
): ResolvedValue {
  let secret = false
  let reason = ""
  const expanded = value.replace(EXPANSION, (_, name?: string) => {
    if (name === undefined) return "$"
    const found = before.get(name)?.resolved
    secret ||= found?.secret ?? false
    if (found?.value === undefined || found.value === null) {
      reason ||= !found
        ? `$(${name}) is not listed here. It may come from a Service or the image`
        : found.secretKey
          ? `Reveal ${name} first`
          : `$(${name}): ${found.reason}`
      return ""
    }
    return found.value
  })
  return {
    value: reason ? null : expanded,
    reason,
    secret,
    secretKey: null,
  }
}

const unread = (check: Check): string =>
  check.state === "unknown"
    ? check.reason
    : check.state === "checking"
      ? "checking"
      : "not checked"

const undecided = (check: Check): string =>
  check.state === "unknown"
    ? `Cannot determine: ${check.reason}`
    : check.state === "checking"
      ? "Checking…"
      : "Not checked"

// Later entries win over earlier ones, and env wins over envFrom. When an optional source is
// missing, the row is skipped.
function rowsOf(
  spec: Record<string, unknown>,
  checkOf: (reference: Reference) => Check,
  secretOf: SecretValueOf,
): ResolvedRow[] {
  const rows = new Map<string, ResolvedRow & { overrides: string[] }>()
  const sources: ResolvedRow[] = []
  const secretValue = (name: string, key: string): ResolvedValue => {
    const value = secretOf(name, key) ?? null
    return {
      value,
      reason: value === null ? "Not revealed" : "",
      secret: true,
      secretKey: { name, key },
    }
  }
  // envFrom entries whose contents are not known yet. Which variable names they provide cannot be
  // determined.
  const pending: { prefix: string; label: string }[] = []
  const set = (
    row: Omit<EnvironmentRow, "notes"> & {
      notes?: string[]
      resolved?: ResolvedValue
    },
  ) => {
    const before = rows.get(row.name)
    const overrides = before
      ? [before.source, ...before.overrides].filter((entry) => entry !== "")
      : []
    rows.set(row.name, {
      resolved: {
        value: row.value,
        reason:
          row.value === null
            ? row.status || `Comes from ${row.source}, which only the pod has`
            : "",
        secret: false,
        secretKey: null,
      },
      ...row,
      overrides,
      notes: [
        ...(overrides.length > 0
          ? [`Overrides ${[...new Set(overrides)].join(", ")}`]
          : []),
        ...(row.notes ?? []),
      ],
    })
  }

  for (const entry of list(spec.envFrom).filter(isRecord)) {
    const prefix = text(entry.prefix)
    const secret = isRecord(entry.secretRef)
    const ref = record(secret ? entry.secretRef : entry.configMapRef)
    const reference: Reference = {
      kind: secret ? "Secret" : "ConfigMap",
      name: text(ref.name),
    }
    if (reference.name === "") continue
    const check = checkOf(reference)
    const source = referenceKey(reference)
    if (check.state === "found") {
      const data = record(record(check.object).data)
      for (const key of dataKeysOf(check.object))
        set({
          name: `${prefix}${key}`,
          value: secret ? null : text(data[key]),
          hidden: secret,
          source,
          status: "Found",
          problem: false,
          ...(secret && { resolved: secretValue(reference.name, key) }),
        })
      continue
    }
    const missing = check.state === "missing"
    const optional = ref.optional === true
    const status = missing
      ? optional
        ? "Missing (optional)"
        : "Missing"
      : undecided(check)
    sources.push({
      name: `All keys of ${source}`,
      value: null,
      hidden: false,
      source,
      status,
      resolved: {
        value: null,
        reason: status,
        secret,
        secretKey: null,
      },
      problem: missing && !optional,
      notes: [],
    })
    if (missing) continue
    const label = `${source} (${unread(check)})`
    pending.push({ prefix, label })
    for (const row of rows.values())
      if (row.name.startsWith(prefix)) {
        row.notes.push(`May be overridden by ${label}`)
        row.resolved = {
          ...row.resolved,
          value: null,
          reason: `May be overridden by ${label}`,
        }
      }
  }

  for (const entry of list(spec.env).filter(isRecord)) {
    const name = text(entry.name)
    const from = record(entry.valueFrom)
    const direct = {
      name,
      value: null,
      hidden: false,
      status: "",
      problem: false,
    }
    const field = record(from.fieldRef).fieldPath
    const resource = record(from.resourceFieldRef)
    const file = record(from.fileKeyRef)
    const secret = isRecord(from.secretKeyRef)
    const ref = secret ? from.secretKeyRef : from.configMapKeyRef
    if (field) set({ ...direct, source: `Field ${field}` })
    else if (resource.resource)
      set({
        ...direct,
        source: `Resource ${resource.resource}${resource.containerName ? ` of container ${resource.containerName}` : ""}`,
      })
    else if (file.key)
      set({
        ...direct,
        source: `File ${text(file.path)} in volume ${text(file.volumeName)}, key ${file.key}`,
        status: "Cannot determine: the file is written in the Pod",
      })
    else if (isRecord(ref)) {
      const reference: Reference = {
        kind: secret ? "Secret" : "ConfigMap",
        name: text(ref.name),
      }
      const key = text(ref.key)
      const source = `${referenceKey(reference)}, key ${key}`
      const optional = ref.optional === true
      const check = checkOf(reference)
      const lost =
        check.state === "missing"
          ? "Missing"
          : check.state === "found" && !dataKeysOf(check.object).includes(key)
            ? `Key missing: ${key}`
            : ""
      const row = {
        ...direct,
        source,
        ...(secret && { resolved: secretValue(reference.name, key) }),
      }
      const before = rows.get(name)
      if (lost && optional && before)
        before.notes.push(`Not overridden: ${source} is missing (optional)`)
      else if (lost) {
        const others = pending
          .filter(({ prefix }) => name.startsWith(prefix))
          .map(({ label }) => label)
        set({
          ...direct,
          source,
          status: !optional
            ? lost
            : others.length > 0
              ? `${lost} (optional). May be set by ${others.join(", ")}`
              : `Not set. ${lost} (optional)`,
          problem: !optional,
        })
      } else if (check.state === "found")
        set({
          ...row,
          value: secret ? null : text(record(record(check.object).data)[key]),
          hidden: secret,
          status: "Found",
        })
      else
        set({
          ...row,
          status: undecided(check),
          notes:
            optional && before ? [`Keeps ${before.source} if missing`] : [],
        })
    } else {
      const value = text(entry.value)
      set({
        ...direct,
        value,
        source: "Set in the manifest",
        resolved: expand(value, rows),
        notes: EXPANDS.test(value)
          ? ["$(…) is shown without expanding it"]
          : [],
      })
    }
  }
  return [
    ...sources,
    ...[...rows.values()].map(({ overrides: _, ...row }) => row),
  ]
}

// Returns only containers that have environment variables.
export const environmentOf = (
  object: unknown,
  checkOf: (reference: Reference) => Check,
): ContainerEnvironment[] =>
  resolvedEnvironmentOf(object, checkOf, () => undefined).map(
    ({ rows, ...container }) => ({
      ...container,
      rows: rows.map(({ resolved: _, ...row }) => row),
    }),
  )

// environmentOf with the values the container receives added.
export function resolvedEnvironmentOf(
  object: unknown,
  checkOf: (reference: Reference) => Check,
  secretOf: SecretValueOf,
): ContainerEnvironment<ResolvedRow>[] {
  const spec = podSpecOf(object)
  if (!spec) return []
  return referenceContainersOf(spec)
    .map(({ name, role, spec }) => ({
      name,
      role,
      rows: rowsOf(spec, checkOf, secretOf),
    }))
    .filter(({ rows }) => rows.length > 0)
}

export const ENVIRONMENT_NOTE =
  "These are the current ConfigMap values. A running container keeps the values it started with. Variables from the image and from Services are not listed."
