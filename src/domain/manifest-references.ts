// Problems from checking against the cluster the references that the Pod definition in the body
// names. referencesOf decides which references exist; here the targets to check are chosen and the
// results turned into locations in the body.
import { isRecord, list, record, text } from "@/domain/json"
import type { Finding } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import { USED_KINDS } from "@/domain/reference-users"
import {
  type Check,
  isAssumedAccount,
  isGeneratedClaim,
  lackingKeys,
  podSpecOf,
  type ReferenceKind,
  type ReferenceRow,
  referenceKey,
  referenceRows,
  referencesOf,
} from "@/domain/references"

// References to check. Excludes optional ones, the unwritten default ServiceAccount and PVCs
// created together with the Pod.
export const writtenReferences = (manifest: unknown): ReferenceRow[] =>
  referenceRows(
    referencesOf(manifest).filter(
      (use) =>
        USED_KINDS.some((kind) => kind === use.kind) &&
        !use.optional &&
        !isAssumedAccount(use) &&
        !isGeneratedClaim(manifest, use),
    ),
  )

type Path = readonly (string | number)[]

// Fields that write references, and the name fields inside them.
const NAME_FIELDS: Record<string, readonly [ReferenceKind, string][]> = {
  configMap: [["ConfigMap", "name"]],
  configMapRef: [["ConfigMap", "name"]],
  configMapKeyRef: [["ConfigMap", "name"]],
  // secretName in volume, name inside projected.
  secret: [
    ["Secret", "secretName"],
    ["Secret", "name"],
  ],
  secretRef: [["Secret", "name"]],
  secretKeyRef: [["Secret", "name"]],
  nodePublishSecretRef: [["Secret", "name"]],
  azureFile: [["Secret", "secretName"]],
  imagePullSecrets: [["Secret", "name"]],
  persistentVolumeClaim: [["PersistentVolumeClaim", "claimName"]],
}

interface Place {
  // "ConfigMap/app"
  reference: string
  path: Path
  // A key and its location.
  keys: { key: string; path: Path }[]
}

// Collects the places in the Pod definition where reference names are written, in written order.
function placesOf(manifest: unknown): Place[] {
  const spec = podSpecOf(manifest)
  if (!spec) return []
  const { spec: outer } = record(manifest)
  const base =
    outer === spec
      ? ["spec"]
      : isRecord(record(outer).jobTemplate)
        ? ["spec", "jobTemplate", "spec", "template", "spec"]
        : ["spec", "template", "spec"]
  const places: Place[] = []
  const walk = (node: unknown, path: Path, field: string) => {
    if (Array.isArray(node)) {
      node.forEach((item, at) => {
        walk(item, [...path, at], field)
      })
      return
    }
    if (!isRecord(node)) return
    if (node.optional !== true)
      for (const [kind, name] of NAME_FIELDS[field] ?? [])
        if (text(node[name]))
          places.push({
            reference: referenceKey({ kind, name: text(node[name]) }),
            path: [...path, name],
            keys: [
              { key: text(node.key), path: [...path, "key"] },
              ...list(node.items).map((item, at) => ({
                key: text(record(item).key),
                path: [...path, "items", at, "key"],
              })),
            ],
          })
    for (const [key, value] of Object.entries(node))
      walk(value, [...path, key], key)
  }
  for (const name of ["serviceAccountName", "serviceAccount"])
    if (text(spec[name]))
      places.push({
        reference: referenceKey({
          kind: "ServiceAccount",
          name: text(spec[name]),
        }),
        path: [...base, name],
        keys: [],
      })
  walk(spec, base, "")
  return places
}

// A missing reference is a warning; unverifiable ones become one info per kind. Targets not in
// checks have not been checked yet, so nothing is written.
export function referenceFindings(
  manifest: unknown,
  namespace: string,
  checks: Readonly<Record<string, Check & { detail?: string }>>,
  brief: (reason: string) => string,
): Finding[] {
  const places = placesOf(manifest)
  const whole = podSpecOf(manifest) === null ? [] : ["spec"]
  const findings: Finding[] = []
  const unknown = new Map<
    ReferenceKind,
    { rows: ReferenceRow[]; why: string }
  >()
  for (const row of writtenReferences(manifest)) {
    const reference = referenceKey(row)
    const check = checks[reference]
    if (!check) continue
    const own = places.filter((place) => place.reference === reference)
    const path = own[0]?.path ?? whole
    const named = `${row.kind} "${row.name}"`
    if (check.state === "missing")
      findings.push({
        path,
        severity: "warning",
        message: `${named} was not found in namespace ${namespace}.`,
      })
    else if (check.state === "found")
      for (const key of new Set(
        lackingKeys(row, check.object).map(({ key }) => key ?? ""),
      ))
        findings.push({
          path:
            own.flatMap(({ keys }) => keys).find((place) => place.key === key)
              ?.path ?? path,
          severity: "warning",
          message: `Key "${key}" was not found in ${named} in namespace ${namespace}.`,
        })
    else if (check.state === "unknown") {
      const known = unknown.get(row.kind)
      if (known) known.rows.push(row)
      else
        unknown.set(row.kind, {
          rows: [row],
          why: brief(check.detail ?? check.reason),
        })
    }
  }
  for (const [kind, { rows, why }] of unknown)
    findings.push({
      path:
        places.find(({ reference }) => reference === referenceKey(rows[0]))
          ?.path ?? whole,
      severity: "info",
      message: `Could not check ${
        rows.length === 1
          ? `${kind} "${rows[0].name}"`
          : plural(rows.length, kind)
      } in namespace ${namespace}: ${why}`,
    })
  return findings
}
