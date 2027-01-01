// Splits multiple documents separated by `---` into single resources and validates them. Used by
// bulk creation and comparison with the cluster.
import { isAlias, isMap, isSeq } from "yaml"
import { isRecord, record, text as textOf } from "@/domain/json"
import {
  aliasTargets,
  checkManifest,
  integerProblems,
  isEmptyDocument,
  lineEnd,
  type ManifestProblem,
  type NamespaceScope,
  type Path,
  rangeOf,
  readDocuments,
  readValue,
  syntaxProblems,
} from "@/domain/manifest"
import { apiGroupOf } from "@/domain/resource"

export interface ManifestDocument {
  // A key that stays the same after edits for documents that refer to the same resource. For
  // documents whose target cannot be read, built from the position in the sequence.
  key: string
  // The line where it starts (starting at 1).
  line: number
  // The value read. Null if it cannot be read because of a syntax error.
  value: unknown
  apiVersion: string
  kind: string
  name: string
  // The namespace written in the body. Empty if none.
  namespace: string
  problems: ManifestProblem[]
}

export interface ManifestDocuments {
  documents: ManifestDocument[]
  // Number of documents with no content (only comments, consecutive `---`) and Lists without items.
  empty: number
}

export const hasError = ({ problems }: Pick<ManifestDocument, "problems">) =>
  problems.some(({ severity }) => severity === "error")

// The wrapper that kubectl get -o yaml writes. As kubectl does, an items array is split into single
// items.
const isList = (value: unknown): value is { items?: unknown } =>
  isRecord(value) &&
  (value.kind === "List"
    ? value.items == null || Array.isArray(value.items)
    : textOf(value.kind).endsWith("List") && Array.isArray(value.items))

export function splitManifest(
  text: string,
  scope: NamespaceScope,
): ManifestDocuments {
  const { documents, problemAt } = readDocuments(text)
  const found: Omit<ManifestDocument, "key">[] = []
  let empty = 0
  const add = (
    line: number,
    value: unknown,
    problems: ManifestProblem[],
  ): void => {
    const { apiVersion, kind, metadata } = record(value)
    const { name, namespace } = record(metadata)
    found.push({
      line,
      value,
      apiVersion: textOf(apiVersion),
      kind: textOf(kind),
      name: textOf(name),
      namespace: textOf(namespace),
      problems,
    })
  }
  for (const document of documents) {
    if (isEmptyDocument(document)) {
      empty += 1
      continue
    }
    const start = rangeOf(document, [], text)[0]
    const syntax = syntaxProblems(document, problemAt)
    const lineOf = (from: number) => problemAt("info", "", from, from).startLine
    if (syntax.some(({ severity }) => severity === "error")) {
      add(lineOf(start), null, syntax)
      continue
    }
    const read = readValue(document)
    if ("error" in read) {
      const problem = problemAt(
        "error",
        read.error,
        start,
        lineEnd(text, start),
      )
      add(lineOf(start), null, [...syntax, problem])
      continue
    }
    const targets = aliasTargets(document)
    const follow = (node: unknown) => (isAlias(node) ? targets.get(node) : node)
    // For items that cannot be told apart in the text (a List that takes its items through `<<`),
    // the whole document is checked, once.
    let whole: ManifestProblem[] | undefined
    const wholeProblems = () => {
      whole ??= integerProblems(document.contents, targets, problemAt)
      return whole
    }
    // base is the location of the value within the document, and node is where it is written
    // (undefined if that cannot be told). Problems in List elements are still reported by line and
    // column of the original body.
    const walk = (value: unknown, node: unknown, base: Path) => {
      if (isList(value)) {
        const items = Array.isArray(value.items) ? value.items : []
        if (items.length === 0) empty += 1
        const list = follow(node)
        const written = follow(
          isMap(list) ? list.get("items", true) : undefined,
        )
        items.forEach((item, at) => {
          walk(item, isSeq(written) ? written.items[at] : undefined, [
            ...base,
            "items",
            at,
          ])
        })
        return
      }
      add(lineOf(rangeOf(document, base, text)[0]), value, [
        // Syntax notes are per document, so they are not repeated on List elements.
        ...(base.length === 0 ? syntax : []),
        ...(node === undefined
          ? wholeProblems()
          : integerProblems(node, targets, problemAt)),
        ...checkManifest(value, {
          scope,
          locate: ({ path, severity, message }) =>
            problemAt(
              severity,
              message,
              ...rangeOf(document, [...base, ...path], text),
            ),
        }),
      ])
    }
    walk(read.value, document.contents, [])
  }
  return { documents: keyed(found, scope.defaultNamespace), empty }
}

// The key is built from kind, namespace and name. Omitting the namespace is the same as writing the
// default namespace. If the same resource is written twice, the second and later ones get a number
// and a note.
function keyed(
  documents: readonly Omit<ManifestDocument, "key">[],
  defaultNamespace: string,
): ManifestDocument[] {
  const seen = new Map<string, { line: number; count: number }>()
  return documents.map((document, at) => {
    const { apiVersion, kind, name, namespace, line, problems } = document
    if (!kind || !name) return { ...document, key: `#${at}` }
    const own = JSON.stringify([
      apiGroupOf(apiVersion),
      kind,
      namespace || defaultNamespace,
      name,
    ])
    const first = seen.get(own)
    if (!first) {
      seen.set(own, { line, count: 1 })
      return { ...document, key: own }
    }
    first.count += 1
    return {
      ...document,
      key: `${own}#${first.count}`,
      problems: [
        ...problems,
        {
          severity: "warning",
          message: `This is the same resource as the document at line ${first.line}`,
          startLine: line,
          startColumn: 1,
          endLine: line,
          endColumn: 2,
        },
      ],
    }
  })
}

// A line heading used before deciding whether the body can be created. Documents whose target
// cannot be read are indicated by line.
export const documentLabel = ({
  kind,
  name,
  line,
}: Pick<ManifestDocument, "kind" | "name" | "line">): string =>
  kind || name
    ? `${kind || "Unknown kind"} ${name || "(no name)"}`
    : `Document at line ${line}`
