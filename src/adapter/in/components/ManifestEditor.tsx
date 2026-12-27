import { type ReactNode, useEffect, useId, useMemo, useRef } from "react"
import { TabClusterMark } from "@/adapter/in/components/ClusterMark"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { ForecastList } from "@/adapter/in/components/ForecastList"
import { ManagedByLine } from "@/adapter/in/components/ManagedByLine"
import { ManifestFindings } from "@/adapter/in/components/ManifestFindings"
import { ManifestReview } from "@/adapter/in/components/ManifestReview"
import { DraftLine } from "@/adapter/in/components/manifest/DraftLine"
import { FieldExamples } from "@/adapter/in/components/manifest/FieldExamples"
import {
  failureText,
  listedProblems,
} from "@/adapter/in/components/manifest-failure"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ExamplesSection } from "@/adapter/in/hooks/useFieldExamples"
import type { ManagedBySection } from "@/adapter/in/hooks/useManagedBy"
import type {
  ManifestBusy,
  ManifestFailure,
  ReviewView,
  SchemaNote,
} from "@/adapter/in/hooks/useManifestEditor"
import type { ReadOnlyDraft } from "@/adapter/in/hooks/useReadOnlyDraft"
import { Button } from "@/adapter/in/ui/button"
import { CodeEditor, type CodeEditorHandle } from "@/adapter/in/ui/code-editor"
import type { EditorAssist } from "@/adapter/in/ui/editor-assist"
import { LockIcon, MoreIcon } from "@/adapter/in/ui/icons"
import type { Forecast, ManifestForecasts } from "@/domain/forecast"
import type { ManifestProblem } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import type { ColorScheme } from "@/domain/settings"

export interface ManifestEditorProps {
  text: string
  problems: ManifestProblem[]
  // While readonly, save operations cannot be pressed. The text can be changed only when drafting
  // has started.
  readOnly: boolean
  // Draft while readonly. null when not readonly and for kinds that offer no draft (Secret).
  draft?: ReadOnlyDraft | null
  // Reason the text can be changed but not saved as is (the destination is outside the writable
  // scope).
  saveLocked?: string | null
  // Reason when permission to save is known to be missing. No lock is added.
  saveDenied?: string | null
  colorScheme: ColorScheme
  // Whether the content can be saved (there are changes and no errors).
  canSave: boolean
  // Whether it differs from the original text. Can be reverted even with errors.
  dirty: boolean
  // Response being waited for. While waiting, neither editing nor other operations are accepted.
  busy: ManifestBusy | null
  // Source of this text and where it will be created, shown above the text. Passed only when opened
  // by passing text to the add-resource pane.
  notes?: string[]
  // Notice of the result of a merge or copy. Empty if none.
  notice?: string
  // Reason the check or save failed.
  failure: ManifestFailure | null
  // API server warnings on a successful save.
  savedWarnings?: string[]
  // Button of the save operation. For replacement it opens the review screen; for creation it sends
  // directly.
  saveLabel: string
  onChange: (text: string) => void
  onSave: () => void
  // Discards changes and restores the original text. Not passed when there is nothing to restore to
  // (new creation).
  onRevert?: () => void
  // Reads the latest version keeping the edits and opens the merge screen. Passed only on conflict
  // (changes made elsewhere are reported by the result line).
  onReloadKeepingEdits?: () => void
  // Shows the difference from the text to be sent without checking. Passed only when the check
  // failed.
  onSkipCheck?: () => void
  // What is shown on the review screen. While shown, the editor is hidden rather than removed
  // (keeping the cursor and undo history).
  review?: ReviewView | null
  onCloseReview?: () => void
  // Other screens shown in the same place as the editor (merge, saved versions). Like review, the
  // editor is hidden while shown.
  panel?: ReactNode
  // Save on the review screen.
  onConfirm?: () => void
  // Forecast of what saving will cause. null for unsupported kinds.
  forecasts?: ManifestForecasts | null
  // Number of requests and announcement text of the forecast read on request (reachability).
  preview?: { runs: number; status: string } | null
  // That a manager may revert the change. Empty until editing starts.
  reverts?: Forecast[]
  // Who may revert a saved change. Not passed for new creation.
  managedBy?: Pick<ManagedBySection, "checking" | "summary"> | null
  openRelated?: OpenRelated
  // Items of the ⋯ above the editor. No ⋯ if none.
  menu?: MenuEntry[]
  // Buttons added below the rejection reason (open the settings of the rejecting webhook).
  failureLinks?: { label: string; onSelect: () => void }[]
  // Field descriptions and candidates.
  assist?: EditorAssist
  // Reason it cannot be checked against the definition. null if it can or is not yet known.
  schemaNote?: SchemaNote | null
  // Examples for the field at the cursor. If passed, Examples appears under ⋯.
  examples?: ExamplesSection
  // While Secret values are masked. The text cannot be typed. Changes made in the Data section can
  // be saved while masked.
  hidden?: boolean
  // Error messages blocking the save while masked. Locations cannot be shown in masked text, so
  // only the messages are shown.
  hiddenErrors?: string[]
  onReveal?: () => void
  // Masks the revealed values again. Not passed if nothing is revealed.
  onHide?: (() => void) | null
}

// Recreating the default on every render would run CodeEditor's mark effect every time.
const NONE: never[] = []

const count = (
  problems: ManifestProblem[],
  severity: string,
  label: string,
) => {
  const total = problems.filter(
    (problem) => problem.severity === severity,
  ).length
  return total === 0 ? [] : [plural(total, label)]
}

// Manifest editor. Shows syntax errors and unsafe setting findings both as underlines in the text
// and in the list below.
export function ManifestEditor({
  text,
  problems,
  readOnly,
  draft = null,
  saveLocked = null,
  saveDenied = null,
  colorScheme,
  canSave,
  dirty,
  busy,
  notes = NONE,
  notice = "",
  failure,
  savedWarnings = NONE,
  saveLabel,
  onChange,
  onSave,
  onRevert,
  onReloadKeepingEdits,
  onSkipCheck,
  review = null,
  onCloseReview,
  panel = null,
  onConfirm,
  forecasts = null,
  preview = null,
  reverts = NONE,
  managedBy = null,
  openRelated,
  menu = NONE,
  failureLinks = [],
  assist,
  schemaNote = null,
  examples,
  hidden = false,
  hiddenErrors = NONE,
  onReveal,
  onHide,
}: ManifestEditorProps) {
  const summaryId = useId()
  const editor = useRef<CodeEditorHandle>(null)
  // While waiting for a response, stop the pressed button and the text under the same condition,
  // because the result is for the text that was sent.
  const locked = busy !== null
  // Whether the text cannot be changed.
  const fixed = readOnly && !draft?.on
  // Whether to lock the save button.
  const keyed = readOnly || saveLocked !== null
  // Whether to disable saving with a reason shown.
  const barred = keyed || saveDenied !== null
  // When a review or similar screen closes, return focus to the text. On opening, that screen moves
  // it to its heading.
  const showsExamples = !review && !panel && !!examples?.view
  const reviewing = review !== null || panel !== null || showsExamples
  const reviewed = useRef(reviewing)
  // Whether the text was changed while hidden, so the cursor should be shown on return.
  const placed = useRef(false)
  useEffect(() => {
    if (reviewed.current && !reviewing) {
      const at = placed.current ? editor.current?.position() : undefined
      if (at) editor.current?.goTo(at.line, at.column)
      else editor.current?.focus()
      placed.current = false
    }
    reviewed.current = reviewing
  }, [reviewing])
  // Reload and keep my edits disappears when the re-read finishes. If it disappears while holding
  // focus, move to the text so that fixing can continue.
  const reloadable = onReloadKeepingEdits !== undefined
  const wasReloadable = useRef(reloadable)
  useEffect(() => {
    if (
      wasReloadable.current &&
      !reloadable &&
      dirty &&
      document.activeElement === document.body
    )
      editor.current?.focus()
    wasReloadable.current = reloadable
  }, [reloadable, dirty])
  // Underlines for rejection reasons. Not drawn after the text changes, because lines may have
  // shifted.
  const serverProblems = useMemo(
    () =>
      failure && !failure.stale
        ? failure.problems.flatMap(({ problem }) => (problem ? [problem] : []))
        : NONE,
    [failure],
  )
  const markers = useMemo(
    () => [...problems, ...serverProblems],
    [problems, serverProblems],
  )
  const listed = failure?.stale ? 0 : listedProblems(failure).length
  const summary = [
    ...count(problems, "error", "error"),
    ...count(problems, "warning", "warning"),
    ...count(problems, "info", "hint"),
    // Reasons whose location cannot be determined also appear in the list below, so count them.
    ...(listed > 0 ? [`${plural(listed, "problem")} from the API server`] : []),
  ]
  const actions = [
    // Read-only operations do not change the cluster, so they can be pressed while readonly.
    { label: "Reload and keep my edits", onSelect: onReloadKeepingEdits },
    { label: "Review without the check", onSelect: onSkipCheck },
  ].flatMap(({ label, onSelect }) => (onSelect ? [{ label, onSelect }] : []))
  // Opens the settings of the webhook that rejected. Not shown once it is no longer the reason for
  // the text being fixed.
  if (failure && !failure.stale) actions.push(...failureLinks)

  const entries: MenuEntry[] = examples
    ? [
        ...menu,
        {
          id: "examples",
          label: "Examples…",
          disabled: examples.disabled,
          select: () => {
            const at = editor.current?.position()
            if (at) examples.onOpen(at.line, at.column)
          },
        },
      ]
    : menu
  // The ManagedByLine above shows that it is still checking.
  const shownReverts = reverts.filter(({ reading }) => !reading)
  const failed = failure ? failureText(failure) : ""
  const status = busy === "reading" ? "Reading the latest version…" : notice

  return (
    <>
      {/* Always render the container so that the text appearing is announced. Do not place it
          inside the editor, which is hidden during the review screen. */}
      <p role="status" className="sr-only">
        {status ||
          (savedWarnings.length > 0 &&
            `Saved with ${plural(savedWarnings.length, "warning")} from the API server`)}
      </p>
      {review && (
        <ManifestReview
          review={review}
          forecasts={forecasts}
          reverts={reverts}
          readOnly={readOnly}
          saving={busy === "saving"}
          colorScheme={colorScheme}
          onBack={() => onCloseReview?.()}
          onSave={() => onConfirm?.()}
        />
      )}
      {!review && panel}
      {showsExamples && examples?.view && (
        <FieldExamples
          view={examples.view}
          readOnly={fixed}
          onUse={(example) => {
            const edit = examples.place(example)
            if (!edit) return
            editor.current?.replace(edit.range, edit.text)
            placed.current = true
            examples.view?.onClose()
          }}
        />
      )}
      {/* When height is short, keep the editor at minimum height and scroll the whole
          vertically. */}
      <div
        className="flex h-full min-h-0 flex-col overflow-y-auto"
        hidden={reviewing}
      >
        {/* With a mark tag it does not fit a narrow pane, so wrap rather than push out. */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-b px-3 py-1.5">
          <span className="mr-auto text-sm text-muted-foreground">
            {/* Nothing is checked while masked, so do not write that there are no findings. */}
            {hidden
              ? "Values hidden"
              : summary.length > 0
                ? summary.join(", ")
                : "No problems"}
          </span>
          {/* Reverting does not change the cluster, so it can be pressed while readonly. */}
          {onRevert && (
            <Button
              variant="outline"
              size="sm"
              disabled={!dirty || locked}
              onClick={onRevert}
            >
              Revert
            </Button>
          )}
          <TabClusterMark />
          {draft && !draft.on && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                draft.onStart()
                // The pressed button disappears, so move to the text so that typing can continue.
                editor.current?.focus()
              }}
            >
              Draft a change
            </Button>
          )}
          {/* Until writing starts, show only Draft a change instead of save. If there are edits
              written while Writable, show both. */}
          {(!draft || draft.on || dirty) && (
            <ReadOnlyHint
              readOnly={readOnly}
              reason={saveLocked}
              blocked={saveDenied}
            >
              <Button
                size="sm"
                disabled={barred || !canSave || locked}
                // Keep focus while waiting, so that operation can continue after returning from a
                // rejection.
                focusableWhenDisabled={barred || busy !== null}
                // While readonly, use only the reason it cannot be pressed (ReadOnlyHint) as the
                // description.
                {...(forecasts && !barred
                  ? { "aria-describedby": summaryId }
                  : {})}
                onClick={onSave}
              >
                {/* While it cannot be pressed because of readonly or being outside the scope,
                    show a lock. */}
                {keyed && <LockIcon />}
                {busy === "saving"
                  ? saveLabel === "Create"
                    ? "Creating…"
                    : "Saving…"
                  : busy === "checking"
                    ? "Checking…"
                    : saveLabel}
              </Button>
            </ReadOnlyHint>
          )}
          <EntryMenu label="More" icon={<MoreIcon />} entries={entries} />
        </div>
        {draft && <DraftLine draft={draft} />}
        {managedBy && (
          <ManagedByLine {...managedBy} openRelated={openRelated} />
        )}
        {(hidden || onHide) && (
          <div className="flex items-center gap-2 border-b px-3 py-1.5 text-sm">
            <span className="mr-auto">
              Secret values are {hidden ? "hidden" : "shown"}.
            </span>
            {/* Revealing does not change the cluster, so it can be pressed while readonly. */}
            <Button variant="outline" size="sm" onClick={onHide ?? onReveal}>
              {onHide ? "Hide values" : "Reveal"}
            </Button>
          </div>
        )}
        {hidden &&
          hiddenErrors.map((message) => (
            <p
              key={message}
              className="border-b px-3 py-1.5 text-sm break-words text-destructive"
            >
              {message}
            </p>
          ))}
        {notes.length > 0 && (
          // Leave room for the text even with many removed fields.
          <section
            aria-label="About this manifest"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
            tabIndex={0}
            className="max-h-32 shrink-0 space-y-1 overflow-auto border-b px-3 py-1.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {notes.map((note) => (
              <p key={note} className="wrap-anywhere">
                {note}
              </p>
            ))}
          </section>
        )}
        {status && <p className="border-b px-3 py-1.5 text-sm">{status}</p>}
        {failure &&
          failed &&
          (failure.stale ? (
            // While the text is being fixed, do not make it an alert, so that it is not
            // re-announced.
            <p className="border-b px-3 py-2 text-sm break-words text-muted-foreground">
              {failed}
            </p>
          ) : (
            <p
              role="alert"
              className="border-b px-3 py-2 text-sm break-words text-destructive"
            >
              {failed}
            </p>
          ))}
        {actions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
            {actions.map(({ label, onSelect }) => (
              <Button
                key={label}
                variant="outline"
                size="sm"
                disabled={locked}
                // Keep focus while waiting, so that operation can continue after a failure.
                focusableWhenDisabled
                onClick={onSelect}
              >
                {label}
              </Button>
            ))}
            {failure?.readError && (
              <p role="alert" className="text-sm break-words text-destructive">
                {failure.readError}
              </p>
            )}
          </div>
        )}
        <CodeEditor
          ref={editor}
          aria-label="Manifest"
          className="min-h-24 flex-1"
          value={text}
          onChange={onChange}
          markers={markers}
          assist={assist}
          // Edits while waiting for a response would be lost with the result (success or failure),
          // so do not accept them. The masked text is not the real one, so do not accept edits.
          readOnly={fixed || locked || hidden}
          colorScheme={colorScheme}
        />
        {/* It appears when typing starts, so put it below the editor so that the text lines do
            not move. */}
        {shownReverts.length > 0 && (
          <div className="shrink-0 border-t px-3 py-1.5 text-xs">
            <ForecastList
              items={shownReverts}
              label="What may undo this change"
            />
          </div>
        )}
        <ManifestFindings
          problems={problems}
          failure={failure}
          savedWarnings={savedWarnings}
          forecasts={forecasts}
          // Write the forecast line with the same word as the button.
          verb={saveLabel === "Create" ? "create" : "save"}
          preview={preview}
          summaryId={summaryId}
          schemaNote={schemaNote}
          onLeave={() => editor.current?.focus()}
          onGoTo={(line, column) => editor.current?.goTo(line, column)}
        />
      </div>
    </>
  )
}
