// Reasons and sentences for why something could not be read when reading another cluster's tab
// (comparing, searching together, opening the same place).
import { errorMessage } from "@/domain/error-text"
import { RefusedError } from "@/domain/refused"
import {
  apiVersionOf,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"

export type ElsewhereProblem =
  // The credentials cannot be used (401, or the auth command failed).
  | { kind: "sign-in" }
  | { kind: "forbidden"; reason: string }
  // There is no object with that name.
  | { kind: "missing" }
  // The cluster does not serve that kind or that version. what is how the kind is written.
  | { kind: "unserved"; what: string }
  // Communication failures, timeouts and so on.
  | { kind: "failed"; reason: string }

// Decided from the API server code (null if there is no response) and the reason.
export function problemOf(
  code: number | null,
  reason: string,
): ElsewhereProblem {
  if (code === 401) return { kind: "sign-in" }
  if (code === 403) return { kind: "forbidden", reason }
  if (code === 404) return { kind: "missing" }
  return { kind: "failed", reason }
}

// Decided from the reason for the rejection (RefusedError or a string).
export const problemOfCause = (cause: unknown): ElsewhereProblem =>
  problemOf(
    cause instanceof RefusedError ? cause.code : null,
    errorMessage(cause),
  )

// what is the object that was read ("Deployment web in namespace shop"), and cluster is the tab
// name.
export function problemText(
  problem: ElsewhereProblem,
  what: string,
  cluster: string,
): string {
  switch (problem.kind) {
    case "sign-in":
      return signInText(cluster)
    case "forbidden":
      return `Not allowed to read ${what} in ${cluster}: ${problem.reason}`
    case "missing":
      return `There is no ${what} in ${cluster}.`
    case "unserved":
      return `${cluster} does not serve ${problem.what}.`
    case "failed":
      return `Could not read ${what} in ${cluster}: ${problem.reason}`
  }
}

export const signInText = (cluster: string) =>
  `Sign in and reconnect in the tab ${cluster}.`

export const noNamespaceText = (names: readonly string[], cluster: string) =>
  `There is no namespace ${names.join(" or ")} in ${cluster}.`

export const uncheckedNamespaceText = (
  name: string,
  cluster: string,
  reason: string,
) =>
  `Could not check whether the namespace ${name} exists in ${cluster}: ${reason}`

// "Deployment web in namespace shop"
export const placeLabel = ({ kind, namespace, name }: ResourceRef) =>
  `${kind.kind} ${name}${namespace === null ? "" : ` in namespace ${namespace}`}`

// "apps/v1 Deployment"
export const versionedKind = (kind: ResourceKind) =>
  `${apiVersionOf(kind)} ${kind.kind}`

// "Certificate (cert-manager.io)"
export const groupedKind = ({ kind, group }: ResourceKind) =>
  group === "" ? kind : `${kind} (${group})`

// Looks up the same kind in another cluster's kind list. The version can differ between clusters,
// so group and kind are compared.
export const sameKindIn = (
  kinds: readonly ResourceKind[],
  kind: ResourceKind,
): ResourceKind | null =>
  kinds.find(
    (candidate) =>
      candidate.group === kind.group && candidate.kind === kind.kind,
  ) ?? null
