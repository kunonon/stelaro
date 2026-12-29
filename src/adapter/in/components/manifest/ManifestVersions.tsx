import { lazy, Suspense, useEffect, useRef } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { READ_ONLY_REASON } from "@/adapter/in/components/read-only-text"
import type { VersionsView } from "@/adapter/in/hooks/useSavedVersions"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { plural } from "@/domain/plural"
import type { ColorScheme } from "@/domain/settings"

// Not loaded until opened (same as ManifestReview)
const DiffViewer = lazy(() => import("@/adapter/in/ui/diff-viewer"))

const CURRENT = "Current version"
const RESTORED = "With this save undone"

// Choose a version saved in this tab, and compare the current content with a body in which the
// fields changed by that save are reverted to their previous values.
// It only puts it into the body; it does not save.
export function ManifestVersions({
  versions,
  readOnly,
  colorScheme,
}: {
  versions: VersionsView
  readOnly: boolean
  colorScheme: ColorScheme
}) {
  const { options, selected, restored, skipped, error } = versions
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  const nothing =
    error === "" && restored.length === 0
      ? "There is nothing to restore from this save"
      : null
  const reason = readOnly ? READ_ONLY_REASON : error || nothing
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <h3
          ref={title}
          tabIndex={-1}
          className="text-sm font-medium outline-none"
        >
          Previous versions
        </h3>
        <NativeSelect
          size="sm"
          aria-label="Save to undo"
          className="mr-auto"
          value={String(selected)}
          onChange={(event) => versions.onSelect(Number(event.target.value))}
        >
          {options.map(({ at, label }) => (
            <NativeSelectOption key={at} value={String(at)}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button variant="outline" size="sm" onClick={versions.onClose}>
          Back to editing
        </Button>
        <Button variant="outline" size="sm" onClick={versions.onCopy}>
          Copy as diff
        </Button>
        <DisabledHint reason={reason}>
          <Button
            size="sm"
            disabled={reason !== null}
            focusableWhenDisabled
            onClick={versions.onEdit}
          >
            Edit this version
          </Button>
        </DisabledHint>
      </div>
      {/* Always draw the container so that copying, and the chosen version having no fields to
          revert, are announced */}
      <div role="status" className="text-sm">
        {versions.reading && (
          <p className="border-b px-3 py-1.5">
            <Loading label="Reading the latest version…" />
          </p>
        )}
        {versions.notice && (
          <p className="border-b px-3 py-1.5">{versions.notice}</p>
        )}
        {nothing && (
          <p className="border-b px-3 py-1.5">
            {skipped.length > 0
              ? `${nothing}.`
              : "The fields that this save changed already have their earlier values."}
          </p>
        )}
      </div>
      {versions.readError && (
        <div className="border-b px-3 py-1.5 text-sm">
          <p role="alert" className="wrap-anywhere text-destructive">
            {versions.readError}
          </p>
          <p>The current version shown here is the last one that was read.</p>
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="border-b px-3 py-1.5 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {skipped.length > 0 && (
        <p className="border-b px-3 py-1.5 text-sm wrap-anywhere">
          Changed again after this save, so not restored:{" "}
          <span className="font-mono text-xs">{skipped.join(", ")}</span>
        </p>
      )}
      {versions.dropped && (
        <p className="border-b px-3 py-1.5 text-sm text-muted-foreground">
          Older saves are not kept. Only the last{" "}
          {plural(options.length, "save")} can be undone.
        </p>
      )}
      {error || nothing ? (
        <div className="min-h-0 flex-1" />
      ) : (
        <>
          <p className="flex gap-4 border-b px-3 py-1 font-mono text-xs">
            <span>- {CURRENT}</span>
            <span>+ {RESTORED}</span>
          </p>
          <Suspense
            fallback={
              <Loading
                className="min-h-0 flex-1 p-3 text-sm"
                label="Loading the diff…"
              />
            }
          >
            <DiffViewer
              className="min-h-0 flex-1"
              original={versions.before}
              modified={versions.after}
              originalLabel={CURRENT}
              modifiedLabel={RESTORED}
              colorScheme={colorScheme}
            />
          </Suspense>
        </>
      )}
    </div>
  )
}
