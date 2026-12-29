// The scope and expiry in which each tab (connection) may change the cluster. Only Rust (access.rs)
// owns the value and decides to refuse changes; this only holds rules for rendering the received
// values. Same shape as Rust's WriteAccess.
import { isRecord } from "@/domain/json"

// all is everything; namespace is only inside one namespace (kinds without namespaces cannot be
// changed either).
export type WriteScope = { kind: "all" } | { kind: "namespace"; name: string }

export type WriteAccess =
  | { kind: "readOnly" }
  // until is the end time (UNIX milliseconds). null if no expiry.
  | { kind: "writable"; scope: WriteScope; until: number | null }

export const READ_ONLY: WriteAccess = { kind: "readOnly" }

// Why actions changing the cluster cannot be pressed because the tab is readonly.
export const READ_ONLY_REASON =
  "This tab is read-only. Switch it to Writable to make changes."

// The name, if the writable scope is one namespace.
export const scopeNamespace = (access: WriteAccess): string | null =>
  access.kind === "writable" && access.scope.kind === "namespace"
    ? access.scope.name
    : null

// The state name. Excludes the expiry.
export function accessText(access: WriteAccess): string {
  if (access.kind === "readOnly") return "Read-only"
  const only = scopeNamespace(access)
  return only === null ? "Writable" : `Writable in ${only}`
}

// Why something in that namespace (null for things without one) cannot be changed from the tab.
// null if it can. Where namespaces vary, such as list rows, compute per row.
export function lockReason(
  access: WriteAccess,
  namespace: string | null,
): string | null {
  if (access.kind === "readOnly") return READ_ONLY_REASON
  const only = scopeNamespace(access)
  if (only === null || only === namespace) return null
  return `Writable only in ${only}. ${
    namespace === null
      ? "This resource is not in a namespace."
      : `This resource is in ${namespace}.`
  }`
}

// Why the creation body cannot be sent. null if it can, or if the kind is unknown and undecidable
// (left to Rust after asking the kind). If a namespace outside the scope is written, it is out of
// scope whether or not the kind has namespaces, so do not wait for the kind. namespaced says
// whether the body's kind has namespaces. null if unknown.
export function manifestLock(
  access: WriteAccess,
  manifest: unknown,
  namespaced: boolean | null,
  defaultNamespace: string,
): string | null {
  if (access.kind === "readOnly" || scopeNamespace(access) === null)
    return lockReason(access, null)
  const metadata = isRecord(manifest) ? manifest.metadata : undefined
  const written = isRecord(metadata) ? metadata.namespace : undefined
  const named = typeof written === "string" && written !== ""
  if (namespaced === false) return lockReason(access, null)
  if (named) return lockReason(access, written)
  return namespaced === null ? null : lockReason(access, defaultNamespace)
}
