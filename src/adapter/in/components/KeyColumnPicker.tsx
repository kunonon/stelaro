import { useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { useAnnotationKeys } from "@/adapter/in/hooks/useAnnotationKeys"
import { Button } from "@/adapter/in/ui/button"
import {
  ANNOTATION_COLUMN,
  type KeyCount,
  LABEL_COLUMN,
} from "@/domain/key-columns"

export interface KeyColumnsProps {
  // Label keys attached to the loaded rows. Counted only when opened. null means no row can be
  // checked for labels.
  labels: () => KeyCount[] | null
  annotations: ReturnType<typeof useAnnotationKeys>
}

// Choose label and annotation keys to add as columns. Corresponds to kubectl get -L.
export function KeyColumnPicker({
  labels,
  annotations,
  shown,
  onAdd,
}: KeyColumnsProps & {
  // Columns shown.
  shown: readonly string[]
  onAdd: (column: string) => void
}) {
  const [open, setOpen] = useState(false)

  const list = (label: string, prefix: string, keys: KeyCount[]) => (
    <ul aria-label={label} className="max-h-48 overflow-y-auto">
      {keys.map(({ key, count }) => (
        <li key={key}>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-between gap-2"
            // Keep it after adding, disabled (if the pressed button disappears, focus is lost).
            disabled={shown.includes(prefix + key)}
            focusableWhenDisabled
            title={key}
            onClick={() => onAdd(prefix + key)}
          >
            <span className="min-w-0 truncate">{key}</span>
            <span className="text-muted-foreground">
              {count.toLocaleString("en-US")}
            </span>
          </Button>
        </li>
      ))}
    </ul>
  )

  const found = open ? labels() : []
  const where = annotations.each
    ? "in the first 500 items of each namespace"
    : "in the first 500 items"
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Add label column…
      </Button>
      {open && (
        <>
          <p className="text-xs text-muted-foreground">
            Labels, with the number of rows that have each
          </p>
          {found === null ? (
            <p className="text-xs">Can't tell which labels these rows have.</p>
          ) : found.length === 0 ? (
            <p className="text-xs">No row here has a label.</p>
          ) : (
            list("Label keys", LABEL_COLUMN, found)
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={annotations.state === "reading"}
            focusableWhenDisabled
            onClick={annotations.read}
          >
            Read annotation keys
          </Button>
          <div role="status" className="text-xs">
            {annotations.state === "reading" && <Loading label="Reading…" />}
            {annotations.state === "done" && (
              <p className="text-muted-foreground">
                {annotations.keys === null
                  ? "Can't tell which annotations these rows have"
                  : annotations.keys.length === 0
                    ? "No annotation was found"
                    : "Annotations found"}
                {annotations.more ? ` ${where}.` : "."}
              </p>
            )}
            {annotations.gaps.map(({ namespace, reason }) => (
              <p key={namespace ?? ""} className="break-words text-destructive">
                {`Could not read the annotations${namespace === undefined ? "" : ` in ${namespace}`}: ${reason}`}
              </p>
            ))}
          </div>
          {annotations.keys !== null &&
            annotations.keys.length > 0 &&
            list("Annotation keys", ANNOTATION_COLUMN, annotations.keys)}
        </>
      )}
    </div>
  )
}
