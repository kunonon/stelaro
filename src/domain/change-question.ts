// The question confirming an operation that changes the cluster. What (kind, name, namespace) is
// changed in which target is always told in the first sentence.
// The caller appends the result and caution sentences after it.
export function changeQuestion(change: {
  // The operation name. It starts the sentence, so capitalize it (Delete, Kill).
  action: string
  // The kind name in the sentence (pod).
  kind: string
  name: string
  // null for kinds that are not namespaced. An empty string is treated the same as null.
  namespace: string | null
  // The connection name. The one with the mark telling same-named connections apart (full of
  // tabTitles).
  connection: string
}): string {
  const place = change.namespace ? ` in namespace ${change.namespace}` : ""
  return `${change.action} ${change.kind} ${change.name}${place} on ${change.connection}?`
}
