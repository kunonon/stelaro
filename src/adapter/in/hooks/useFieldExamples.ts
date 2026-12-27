import { useEffect, useRef, useState } from "react"
import { errorText } from "@/domain/error-text"
import {
  type ExampleTarget,
  examplePath,
  exampleTarget,
  type FieldExample,
  type FieldExamples,
  placeExample,
} from "@/domain/field-examples"
import { isSecretKind } from "@/domain/manifest"
import type { ResourceKind } from "@/domain/resource"
import type { TextRange } from "@/domain/yaml-cursor"
import type { ClusterApi } from "@/port/cluster-api"

// Values passed to the Examples screen
export interface ExamplesView {
  // The field the examples were looked up for. Empty for places that cannot be resolved.
  label: string
  kind: string
  // null while reading
  examples: FieldExamples | null
  // Why it cannot be resolved or could not be read
  error: string
  onClose: () => void
}

export interface ExamplesSection {
  // Why it cannot be pressed
  disabled: string | null
  // Reads examples for the field under the cursor (1-based) and opens the screen
  onOpen: (line: number, column: number) => void
  view: ExamplesView | null
  // The body replacement for inserting the chosen example. If the place to insert is gone, shows
  // why and returns null.
  place: (example: FieldExample) => { range: TextRange; text: string } | null
}

// How other resources of the same kind write the field under the cursor. Read on open and not
// re-read until reconnect.
export function useFieldExamples(
  api: Pick<ClusterApi, "fieldExamples">,
  connectionId: string,
  {
    kind,
    namespace,
    text,
    reconnects = 0,
    brief = (reason) => reason,
  }: {
    // Kind of the body. null if not in the cluster's kind list.
    kind: ResourceKind | null
    // Namespace to read when all namespaces cannot be read.
    namespace: string | null
    text: string
    // Number of times the connection has been reconnected. When it advances, re-reads what has not
    // been read.
    reconnects?: number
    // Shortens the failure reason if it is already shown on the connection row.
    brief?: (reason: string) => string
  },
): ExamplesSection {
  const [shown, setShown] = useState<{
    target: ExampleTarget | null
    kind: string
    examples: FieldExamples | null
    error: string
  } | null>(null)
  // Discards responses that arrive after closing, or after reopening on another field.
  const latest = useRef(0)
  const onClose = () => {
    latest.current++
    setShown(null)
  }
  // before is an example that has been read partway. It is kept during a re-read and when the
  // re-read fails.
  const read = (
    kind: ResourceKind,
    target: ExampleTarget,
    before: FieldExamples | null,
  ) => {
    const turn = ++latest.current
    const put = (examples: FieldExamples | null, error: string) => {
      if (latest.current === turn)
        setShown({ target, kind: kind.kind, examples, error })
    }
    put(before, "")
    api
      .fieldExamples(
        connectionId,
        kind,
        kind.namespaced ? namespace : null,
        examplePath(target.path),
      )
      .then(
        (outcome) =>
          outcome.kind === "read"
            ? put(outcome, "")
            : put(before, errorText(outcome.error)),
        (cause) => put(before, errorText(cause)),
      )
  }
  const seen = useRef(reconnects)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-reads only when the connection is reconnected
  useEffect(() => {
    if (seen.current === reconnects) return
    seen.current = reconnects
    if (!kind || !shown?.target) return
    const { target, examples } = shown
    if (!examples || examples.incomplete !== null) read(kind, target, examples)
  }, [reconnects])
  return {
    disabled: !kind
      ? "The kind of this manifest is not in the list of kinds in this cluster"
      : isSecretKind(kind)
        ? "Values of Secrets are not listed"
        : null,
    onOpen: (line, column) => {
      if (!kind || isSecretKind(kind)) return
      const target = exampleTarget(text, line, column)
      if (!("error" in target)) return read(kind, target, null)
      latest.current++
      setShown({
        target: null,
        kind: kind.kind,
        examples: null,
        error: target.error,
      })
    },
    view: shown && {
      label: shown.target?.label ?? "",
      kind: shown.kind,
      examples: shown.examples,
      error: brief(shown.error),
      onClose,
    },
    place: (example) => {
      const edit = shown?.target && placeExample(text, shown.target, example)
      if (!edit && shown)
        setShown({
          ...shown,
          error: "There is no place for this value in the manifest",
        })
      return edit ?? null
    },
  }
}
