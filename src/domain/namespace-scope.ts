// The namespace scope read by lists, usage and all-kinds search. Empty means "all". Sorted by name,
// with no name twice (built by namespaceScope). With one or more, reads from each namespace's URL.
export type NamespaceScope = readonly string[]

export const ALL_NAMESPACES: NamespaceScope = []

export const namespaceScope = (names: Iterable<string>): NamespaceScope =>
  [...new Set(names)].sort()

// A string identifying the scope. / cannot be used in namespace names.
export const scopeKey = (scope: NamespaceScope) => scope.join("/")

export const sameScope = (a: NamespaceScope, b: NamespaceScope) =>
  scopeKey(a) === scopeKey(b)

// The name when narrowed to one. Null for all or two or more.
export const singleNamespace = (scope: NamespaceScope) =>
  scope.length === 1 ? scope[0] : null

// A namespace in the scope that could not be read, and why.
export interface NamespaceGap {
  namespace: string
  reason: string
}

// A kind that all-kinds search could only read up to the count limit. When read per namespace, also
// holds the cut-off namespace.
export interface CappedKind {
  kind: string
  namespace?: string
}

// What all-kinds search could not read. If there is a namespace, only that namespace of that kind
// could not be read.
export interface SearchFailure {
  // Display name of the kind.
  kind: string
  namespace?: string
  reason: string
  // Refused for lack of permission (403). Not re-read automatically.
  refused: boolean
  // When a previously read result is kept on screen, when it was read (milliseconds).
  keptFrom?: number
}
