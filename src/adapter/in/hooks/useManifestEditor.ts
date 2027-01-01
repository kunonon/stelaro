import { useEffect, useMemo, useRef, useState } from "react"
import {
  type ChangeReasonView,
  useChangeReason,
} from "@/adapter/in/hooks/useChangeReason"
import {
  type SchemaKind,
  useKindSchemas,
} from "@/adapter/in/hooks/useKindSchemas"
import { NAMESPACE_CHECK_DELAY_MS } from "@/adapter/in/hooks/useResourceSearch"
import { type ChangeOutcome, mayHaveApplied } from "@/domain/change"
import {
  type CheckResult,
  checkResult,
  type SentChange,
} from "@/domain/check-result"
import { withoutValues } from "@/domain/data-entries"
import { errorText } from "@/domain/error-text"
import { fieldChanges, isSameValue } from "@/domain/field-changes"
import { type ForecastInput, isServerField } from "@/domain/forecast"
import { isRecord } from "@/domain/json"
import {
  editableManifest,
  maskSecretValues,
  type NamespaceScope,
  parseManifest,
  prepareUpdate,
  type ServerProblem,
  serverProblems,
  toYaml,
  withReloadedResourceVersion,
} from "@/domain/manifest"
import { completeAt, hoverAt } from "@/domain/manifest-assist"
import {
  canSkipCheck,
  type ManifestReview,
  reasonText,
  reviewManifest,
} from "@/domain/manifest-review"
import { resourceVersionOf, uidOf } from "@/domain/overview"
import { isMissing } from "@/domain/refused"
import {
  apiGroupOf,
  apiVersionOf,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"
import { checkSchema, templateText } from "@/domain/schema"
import {
  anchorNote,
  compareThree,
  groupItems,
  isOnlyController,
  type MergeItem,
  mergeText,
} from "@/domain/three-way"
import type { ApiResourceInfo, ApplyMode, ClusterApi } from "@/port/cluster-api"

// Reason the check or save could not be done.
interface Failure {
  // local stopped at the check before sending. check is the confirmation (dry-run), save is
  // replacement, create is creation.
  stage: "local" | "check" | "save" | "create"
  reason: string
  // Whether the API server rejected the text. false for timeouts, communication failures,
  // server-side failures (5xx and so on) and failures before sending, which fixing the text does
  // not solve.
  rejected: boolean
  // The text sent. If the current text differs, the rejection reason is shown as a previous result.
  text: string
  causes: readonly { field: string; message: string }[]
  // Whether it was rejected for a replacement conflict (changed elsewhere).
  conflict: boolean
  // Whether it was recreated as a different object with the same name.
  replaced: boolean
  // Whether the check itself may not have run, so that proceeding without it can be offered.
  canSkip: boolean
  // Reason the newest version could not be read.
  readError: string
}

interface Draft {
  // The version this draft is based on. While there are changes, it stays the base even if a
  // background re-read or Refresh changes the newest version.
  source: unknown
  // Text built from source. If it differs from text, there are changes.
  base: string
  text: string
  failure: Failure | null
}

// What is shown on the confirmation screen. Not used once the draft's base version or text changes.
interface Review {
  source: unknown
  text: string
  // The current version to compare against. Usually the same as source; on a recheck, the newest
  // version read just before.
  current: unknown
  // Text sent by save. The same object as sent for the check.
  manifest: unknown
  // What it looks like after saving, as returned by the API server. null when shown without
  // checking.
  returned: unknown | null
  warnings: string[]
}

// Text added when a save or create ends in 5xx. The same as WRITE_TIMEOUT_NOTE, which Rust attaches
// to timeouts, 502 and 504.
const MAY_HAVE_APPLIED =
  "; the change may have been applied anyway, so check the resource before trying again"

// Reason when it was recreated as a different object with the same name. Saving will not succeed
// even after re-reading the version, so only guides to reading the new object.
const RECREATED =
  "This resource was deleted and created again. Revert your changes, then refresh to see the new one"

// Text for when it is found by reading the newest version while neither the check nor the save was
// rejected. Nothing was sent, so it does not say it was rejected.
const RECREATED_ONLY =
  "This resource was deleted and created again. Your edits were made to the old one. Revert them, then refresh to see the new one."

// Base for when the newest version could not be read before any rejection. It has no rejection
// reason, only the reason reading failed (readError).
const UNREAD = { stage: "save" as const, reason: "", conflict: true }

// Reason kept after the text changes. The reason the newest version could not be read concerns the
// text and version before the change, so it is not kept.
function afterEdit(failure: Failure | null): Failure | null {
  if (!failure || failure.stage === "local" || failure.reason === "")
    return null
  return failure.readError === "" ? failure : { ...failure, readError: "" }
}

// The response being waited for. checking is the confirmation (dry-run), reading is the newest
// version, saving is the real save and create, confirming is the read that checks whether a save or
// create with no response went through.
export type ManifestBusy = "checking" | "reading" | "saving" | "confirming"

// A save or create whose completion could not be verified.
interface Unconfirmed {
  sent: SentChange
  // Draft at the time of sending. If it turns out to have gone through, replaced with the newest
  // contents only while the text is still the same.
  draft: Draft
  // Reason there was no response.
  reason: string
  // Time it was read and the answer derived from it. null if not checked yet or unreadable. object
  // is what was found for a create.
  checked: { at: number; object: unknown | null; result: CheckResult } | null
  // Reason it could not be re-read.
  readError: string
}

// Value passed to the result row.
export interface UnconfirmedView
  extends Pick<Unconfirmed, "reason" | "checked" | "readError"> {
  mode: ApplyMode
  onCheck: () => void
  onDismiss: () => void
}

const UNLOCATED: CheckResult = {
  answer: "unknown",
  basis:
    "The kind of this manifest is not in the list of kinds in this cluster, so the resource could not be read.",
}

// Value passed to the confirmation screen.
export interface ReviewView {
  // Whether this is a result checked by the API server.
  checked: boolean
  content: ManifestReview
  warnings: string[]
  // Reason field attached to a save that creates a new version. null if it creates none.
  reason: ChangeReasonView | null
}

// Reason it could not be done, shown in the UI.
export interface ManifestFailure
  extends Pick<
    Failure,
    | "stage"
    | "reason"
    | "rejected"
    | "conflict"
    | "replaced"
    | "canSkip"
    | "readError"
  > {
  // Whether the reason is from rejecting a text different from the current one.
  stale: boolean
  problems: ServerProblem[]
}

// Reason validation against the cluster's definitions is unavailable, and the re-read for when
// reading failed.
export interface SchemaNote {
  text: string
  onRetry?: () => void
}

export interface ManifestEditorOptions {
  // Whether to read the definition of the kind. false until the YAML tab is shown.
  described?: boolean
  // Number of successful reconnects. When it advances, re-reads the definitions.
  reconnects?: number
  // Shortens the failure reason if it is already shown on the connection row.
  brief?: (reason: string) => string
  // Meaningful only for creation. Replaces source with a template listing the required fields of
  // the definition. Text already being written is not replaced even if the definition arrives
  // later.
  expand?: boolean
  // Meaningful only for replacement. Until reveal is called, shows the Secret values in the text
  // masked and disables typing in the text. Per-key editing (edit) and saving work while masked.
  maskSecrets?: boolean
  // Passed only for creation. Tells where a text with no namespace gets created. kinds are the
  // kinds in the cluster (including discovered CRDs), used to decide whether a kind is namespaced.
  scope?: {
    defaultNamespace: string
    contextSetsNamespace: boolean
    kinds: readonly ResourceKind[]
  }
  // Reads the newest version of the resource being replaced right now, and also updates the value
  // passed to source. Used on a conflict.
  refresh?: () => Promise<unknown>
  // Passed only for creation. Location of the object the text refers to. Used to re-read and verify
  // whether a create with no response went through.
  locate?: (manifest: unknown) => ResourceRef | null
  // Called when a save with no response turns out to have gone through. at is the time it was sent.
  // saved is the post-save form the API server returned at the check, or null if it was sent
  // without checking.
  onConfirmed?: (at: number, before: unknown, saved: unknown | null) => void
  // Called before onSaved when a replacement save succeeds. Called even after the pane is closed
  // (changes no UI, only records).
  onRecorded?: (at: number, before: unknown, saved: unknown) => void
}

// Value passed to the merge screen.
export interface MergeView {
  // Fields changed by both, fields changed only by the other side, and fields changed only by this
  // side.
  both: MergeItem[]
  theirs: MergeItem[]
  mine: MergeItem[]
  // Whether there are changes not listed (status, version, controller annotations).
  unlisted: boolean
  // The chosen sides. Keys are MergeItem keys. Fields not yet chosen are not included.
  choices: ReadonlyMap<string, MergeSide>
  onChoose: (item: MergeItem, side: MergeSide) => void
  // Whether it arrived because the check or save was rejected for a version difference.
  refused: boolean
  // Reason it cannot be merged automatically. Empty if it can.
  blocked: string
  onMerge: () => void
  // Function that reveals Secret values if they are masked. null if values may be shown.
  onReveal: (() => void) | null
  // Masks the revealed Secret values again. null if not revealed.
  onHide: (() => void) | null
  // Whether it is a Secret. data values are shown decoded if readable as text.
  secret: boolean
  // Keeps the text as is and updates only the base version to the newest. Used only when it cannot
  // be merged.
  onKeepText: () => void
  onClose: () => void
}
export type MergeSide = "mine" | "theirs"

// The chosen side. If a value in any of the three versions changes after choosing, the user chooses
// again.
type Choice = { item: MergeItem; side: MergeSide }

const isSameChoice = (a: MergeItem, b: MergeItem) =>
  isSameValue(a.base, b.base) &&
  isSameValue(a.mine, b.mine) &&
  isSameValue(a.theirs, b.theirs)

// Holds, validates and saves the manifest text.
// - update: `source` is the newest resource the detail pane holds. Without changes, the text is
//   also updated to the newest; with changes, the version from the start stays the base. check has
//   the API server verify, then save sends the verified text (replacement).
// - create: `source` is the template. save sends the written text as is (creation).
export function useManifestEditor(
  api: Pick<
    ClusterApi,
    "applyManifest" | "listApiResources" | "getResource" | "readSchema"
  >,
  connectionId: string,
  mode: ApplyMode,
  source: unknown,
  // before is the version before saving (the template on creation). at is the time the success
  // response arrived.
  onSaved: (
    saved: unknown,
    warnings: string[],
    before: unknown,
    at: number,
  ) => void,
  {
    described = false,
    reconnects = 0,
    brief = (reason) => reason,
    expand = false,
    maskSecrets = false,
    scope,
    refresh,
    locate,
    onConfirmed,
    onRecorded,
  }: ManifestEditorOptions = {},
) {
  const draftOf = (from: unknown): Draft => {
    const base = toYaml(mode === "update" ? editableManifest(from) : from)
    return { source: from, base, text: base, failure: null }
  }
  const schemas = useKindSchemas(api, connectionId, reconnects)
  const { schemaOf } = schemas
  const template = expand ? kindIn(source) : null
  const templateSchema =
    template && schemaOf(template.group, template.version, template.kind)
  // biome-ignore lint/correctness/useExhaustiveDependencies: draftOf is determined by mode alone
  const fresh = useMemo(() => {
    const draft = draftOf(source)
    if (!templateSchema) return draft
    const text = templateText(templateSchema, source)
    return { ...draft, base: text, text }
  }, [mode, source, templateSchema])
  const [draft, setDraft] = useState(fresh)
  // What is awaiting a response. While waiting, editing and other operations are not accepted (the
  // result is for the text that was sent).
  const [busy, setBusy] = useState<ManifestBusy | null>(null)
  const [reviewed, setReviewed] = useState<Review | null>(null)
  // API server warnings from a successful save. The save rebuilds the draft, so they are held apart
  // from the draft.
  const [savedWarnings, setSavedWarnings] = useState<string[]>([])
  // With changes, stays at the version from the start. Without, becomes the newest version (not
  // replaced if the contents are the same, so that the reason is kept).
  const current =
    draft.text !== draft.base || draft.base === fresh.base ? draft : fresh
  // Screen for merging with the newest version (source) on a conflict.
  const [merging, setMerging] = useState(false)
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map())
  const [mergeError, setMergeError] = useState("")
  // Text saying what to do next after merging. Cleared when the text changes or on the next
  // operation. Not shown if it changes elsewhere again after that (it can no longer be said to be
  // merged with the newest version).
  const [notice, setNotice] = useState("")
  // A save or create whose completion could not be verified. Kept until it turns out to have gone
  // through, the user dismisses it or the next save completes.
  const [unconfirmed, setUnconfirmed] = useState<Unconfirmed | null>(null)

  // While Secret values are masked. Only the displayed text is masked; the draft holds the real
  // text. The masked text is used neither for validation nor saving (so that mask characters are
  // not saved to the cluster).
  const [revealed, setRevealed] = useState(false)
  const hidden = mode === "update" && maskSecrets && !revealed
  const hide =
    mode === "update" && maskSecrets && revealed
      ? () => setRevealed(false)
      : null
  const dirty = current.text !== current.base

  // Answers from asking the API server, per group/version, whether a kind not in kinds is
  // namespaced. A group/version that could not be read on asking, or does not exist, is null
  // (unknown).
  const [answers, setAnswers] = useState<
    ReadonlyMap<string, ApiResourceInfo[] | null>
  >(new Map())
  const asked = useRef(new Set<string>())
  const defaultNamespace = scope?.defaultNamespace
  const contextSetsNamespace = scope?.contextSetsNamespace ?? false
  const kinds = scope?.kinds
  const namespaceScope = useMemo<NamespaceScope | undefined>(
    () =>
      defaultNamespace === undefined || kinds === undefined
        ? undefined
        : {
            defaultNamespace,
            contextSetsNamespace,
            namespaced: (apiVersion, kind) =>
              namespacedOf(kinds, answers, apiVersion, kind),
          },
    [defaultNamespace, contextSetsNamespace, kinds, answers],
  )
  const parsed = useMemo(
    () =>
      parseManifest(current.text, namespaceScope, (value) => {
        const kind = kindIn(value)
        const schema = kind && schemaOf(kind.group, kind.version, kind.kind)
        return schema
          ? checkSchema(schema, value, { blank: mode === "create" })
          : []
      }),
    [current.text, namespaceScope, schemaOf, mode],
  )
  // The masked text for display is built from the draft's values. Adding or removing keys also
  // shows in the still-masked text.
  const maskedText = useMemo(
    () =>
      hidden
        ? toYaml(
            maskSecretValues(parsed.value ?? editableManifest(current.source))
              .masked,
          )
        : "",
    [hidden, parsed.value, current.source],
  )
  // Reads the definition of the text's kind. While the kind is being rewritten, reads after typing
  // finishes.
  const kind = useMemo(() => kindIn(parsed.value), [parsed.value])
  const kindKey = kind && JSON.stringify(kind)
  const wanted = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: kind is read only when its contents change
  useEffect(() => {
    if (!described || !kind) return
    const timer = setTimeout(
      () => {
        wanted.current = true
        schemas.want(kind)
      },
      wanted.current ? NAMESPACE_CHECK_DELAY_MS : 0,
    )
    return () => clearTimeout(timer)
  }, [described, kindKey, schemas])
  const assist = useMemo(
    () => ({
      hover: (text: string, line: number, column: number) =>
        hoverAt(text, line, column, schemaOf),
      complete: (text: string, line: number, column: number) =>
        completeAt(text, line, column, schemaOf),
    }),
    [schemaOf],
  )
  const note = kind && schemas.noteOf(kind)
  const hasErrors = parsed.problems.some(
    (problem) => problem.severity === "error",
  )
  // If the kind of a text with no namespace is not in kinds, asks for the kinds of the
  // group/version after typing finishes. The same group/version is not asked twice.
  const lookup =
    kinds === undefined ? null : groupVersionToAsk(parsed.value, kinds, answers)
  useEffect(() => {
    if (lookup === null) return
    const timer = setTimeout(() => {
      if (asked.current.has(lookup)) return
      asked.current.add(lookup)
      const answer = (found: ApiResourceInfo[] | null) =>
        setAnswers((known) => new Map(known).set(lookup, found))
      api
        .listApiResources(connectionId, lookup)
        .then(answer, () => answer(null))
    }, NAMESPACE_CHECK_DELAY_MS)
    return () => clearTimeout(timer)
  }, [api, connectionId, lookup])

  // Held in order to know, when the save finishes, whether the pane was closed mid-save. onSaved
  // may close the pane, so calling it after closing would close another pane opened later.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The text at the time the response arrived. If it differs from what was sent, the result is not
  // for the current text and is discarded.
  const latestText = useRef(current)
  latestText.current = current
  const unchangedSince = (sent: Draft) =>
    mounted.current &&
    latestText.current.source === sent.source &&
    latestText.current.text === sent.text

  const failWith = (failure: Partial<Failure> & Pick<Failure, "stage">) =>
    setDraft({
      ...current,
      failure: {
        reason: "",
        rejected: false,
        text: current.text,
        causes: [],
        conflict: false,
        replaced: false,
        canSkip: false,
        readError: "",
        ...failure,
      },
    })
  // The API server's rejection reason stays readable while the text is being fixed, like a failure
  // before sending. A 409 on creation means something with the same name exists, which re-reading
  // does not solve, so it is not treated as a conflict.
  const failFrom = (
    stage: Exclude<Failure["stage"], "local">,
    outcome: Exclude<ChangeOutcome, { kind: "done" }>,
  ) => {
    // Whether it is a failure not necessarily caused by the text.
    const inconclusive = canSkipCheck(outcome)
    const canSkip = stage === "check" && inconclusive
    const reason = errorText(outcome.error)
    if (outcome.kind === "unanswered")
      return failWith({ stage, reason, canSkip })
    if (outcome.replaced)
      return failWith({
        stage,
        reason: RECREATED,
        rejected: true,
        replaced: true,
      })
    failWith({
      stage,
      reason: reasonText(reason, outcome.causes),
      rejected: !inconclusive || outcome.code === 400,
      causes: outcome.causes,
      conflict: mode === "update" && outcome.conflict,
      canSkip,
    })
  }

  // Clears only the notice of a save found to have gone through. Those still unknown remain even if
  // the text is reverted or the next one is sent.
  const forgetApplied = () =>
    setUnconfirmed((before) =>
      before?.checked?.result.answer === "applied" ? null : before,
    )

  // Clears the previous result (rejection reason, warnings, merge notice).
  const clearResult = () => {
    setSavedWarnings([])
    setNotice("")
    setMerging(false)
    forgetApplied()
    setDraft({ ...current, failure: null })
  }

  // Builds the text to send. If stopped by validation, keeps the reason and returns null.
  const prepare = (): { manifest: unknown } | null => {
    const refuse = (reason: string) => {
      failWith({ stage: "local", reason })
      return null
    }
    if (hasErrors || parsed.value === null)
      return refuse("Fix the errors in the manifest first")
    if (mode === "create") return { manifest: parsed.value }
    const prepared = prepareUpdate(current.source, parsed.value)
    return "error" in prepared ? refuse(prepared.error) : prepared
  }

  // Reads the newest version to merge a conflicted draft with. If it is not something that can be
  // merged, keeps the reason and returns null. failure is the earlier rejection reason kept while
  // reading, or null. refused is whether the check or save was just rejected. If not, it says
  // neither rejected nor not saved.
  const readLatest = async (
    failure: (Partial<Failure> & Pick<Failure, "stage">) | null,
    { refused }: { refused: boolean },
  ): Promise<unknown | null> => {
    const sent = current
    // Clears the earlier read failure reason. If kept, failing again for the same reason would not
    // be announced.
    const keep = (changes: Partial<Failure>) =>
      failure
        ? failWith({ ...failure, ...changes })
        : setDraft({ ...current, failure: null })
    keep({ readError: "" })
    if (!refresh) return null
    setBusy("reading")
    try {
      const latest = await refresh()
      if (!unchangedSince(sent)) return null
      if (uidOf(latest) !== uidOf(sent.source)) {
        failWith(
          refused && failure
            ? {
                stage: failure.stage,
                reason: RECREATED,
                rejected: true,
                replaced: true,
              }
            : { stage: "save", reason: RECREATED_ONLY },
        )
        return null
      }
      // If the version is the same, it is not because of an outside change. Keeps only the API
      // server's reason.
      if (resourceVersionOf(latest) === resourceVersionOf(sent.source)) {
        keep({ conflict: false })
        return null
      }
      return latest
    } catch (cause) {
      if (!unchangedSince(sent)) return null
      if (isMissing(cause))
        failWith({
          stage: "save",
          reason: `${refused ? "Not saved. " : ""}This resource no longer exists.`,
        })
      else
        failWith({
          ...(failure ?? UNREAD),
          readError: `Could not read the latest version: ${errorText(cause)}`,
        })
      return null
    }
  }

  // Keeps the rejection reason. On a version conflict, goes on to read the newest version and
  // returns it.
  const readAfterConflict = async (
    stage: "check" | "save",
    outcome: Exclude<ChangeOutcome, { kind: "done" }>,
  ): Promise<unknown | null> => {
    if (outcome.kind !== "rejected" || !outcome.conflict || outcome.replaced) {
      failFrom(stage, outcome)
      return null
    }
    return readLatest(
      {
        stage,
        reason: reasonText(errorText(outcome.error), outcome.causes),
        rejected: true,
        causes: outcome.causes,
        conflict: true,
      },
      { refused: true },
    )
  }

  // Text rebased on the newest version, for when the other change touches only controller fields
  // (status, version) and not the user's edits. Right after saving and during a rollout, the
  // version keeps advancing. There is nothing to choose, so it rechecks without showing a screen.
  const rebased = (latest: unknown): { manifest: unknown } | null => {
    const versions = { base: current.source, theirs: latest }
    const items = compareThree(versions.base, parsed.value, latest, {
      secret: maskSecrets,
    })
    if (!isOnlyController(items)) return null
    const merged = mergeText({
      ...versions,
      text: current.text,
      taken: new Set(),
      secret: maskSecrets,
    })
    if ("error" in merged) return null
    // The merged text takes the newest status and the like, which may hold something that cannot be
    // sent (an integer too large to keep exactly).
    const { value, problems } = parseManifest(merged.text)
    if (problems.some((problem) => problem.severity === "error")) return null
    const prepared = prepareUpdate(latest, value)
    return "error" in prepared ? null : prepared
  }

  // Has the API server verify the replacement (dry-run) and shows the current version and the
  // returned post-save form side by side. Does not save. With skip, lines up the text to be sent
  // without verifying.
  const check = async ({ skip = false } = {}) => {
    if (busy || mode !== "update") return
    const prepared = prepare()
    if (!prepared) return
    let { manifest } = prepared
    let against = current.source
    const sent = current
    const show = (returned: unknown | null, warnings: string[]) =>
      setReviewed({
        source: sent.source,
        text: sent.text,
        current: against,
        manifest,
        returned,
        warnings,
      })
    clearResult()
    if (skip) return show(null, [])
    const send = () => api.applyManifest(connectionId, manifest, "update", true)
    setBusy("checking")
    try {
      let outcome = await send()
      if (!unchangedSince(sent)) return
      if (outcome.kind !== "done") {
        const latest = await readAfterConflict("check", outcome)
        if (latest === null) return
        const again = rebased(latest)
        if (!again) return setMerging(true)
        manifest = again.manifest
        against = latest
        clearResult()
        setBusy("checking")
        outcome = await send()
        if (!unchangedSince(sent)) return
        // Rechecks only once. If it changed again, shows it on the merge screen.
        if (outcome.kind !== "done") {
          if ((await readAfterConflict("check", outcome)) !== null)
            setMerging(true)
          return
        }
      }
      // A check only returns the version as sent. If it differs, an aggregated API server that does
      // not know dryRun may have saved.
      if (resourceVersionOf(outcome.object) !== resourceVersionOf(manifest)) {
        return failWith({
          stage: "check",
          reason:
            "The API server may have saved this manifest instead of only checking it.",
          conflict: true,
        })
      }
      show(outcome.object, outcome.warnings)
    } catch (cause) {
      // Rejected before sending (read-only, no connection, authentication command failure).
      // Proceeding without checking would be rejected for the same reason.
      if (unchangedSince(sent))
        failWith({ stage: "check", reason: errorText(cause) })
    } finally {
      setBusy(null)
    }
  }

  // Reads the newest version and opens the merge screen, keeping the edits.
  const openMerge = async () => {
    if (busy || mode !== "update" || !dirty) return
    if (hasErrors || parsed.value === null)
      return failWith({
        ...(current.failure ?? UNREAD),
        readError: "Fix the errors in the manifest first",
      })
    try {
      if ((await readLatest(current.failure, { refused: false })) === null)
        return
      // If the confirmation screen is shown, switches to the merge screen.
      setReviewed(null)
      setMerging(true)
    } finally {
      setBusy(null)
    }
  }

  const review =
    reviewed &&
    reviewed.source === current.source &&
    reviewed.text === current.text
      ? reviewed
      : null
  const reason = useChangeReason(review, dirty)
  const reviewView = useMemo<Omit<ReviewView, "reason"> | null>(() => {
    if (!review) return null
    const { manifest, returned, warnings } = review
    return {
      checked: returned !== null,
      content: reviewManifest({
        current: review.current,
        sent: manifest,
        returned,
        secret: maskSecrets,
      }),
      warnings,
    }
  }, [review, maskSecrets])

  // For replacement, sends the text shown on the confirmation screen as is. If it changed elsewhere
  // after the check, the API server rejects with 409.
  const save = async () => {
    if (busy) return
    let manifest: unknown
    if (mode === "update") {
      if (!review || reviewView?.content.changes.length === 0) return
      // Only adds or removes annotations. Everything else is sent as the verified text.
      manifest = reason.apply(review.manifest)
    } else {
      const prepared = prepare()
      if (!prepared) return
      manifest = prepared.manifest
    }
    clearResult()
    setBusy("saving")
    const stage = mode === "update" ? "save" : "create"
    const sentAt = Date.now()
    try {
      const outcome = await api.applyManifest(connectionId, manifest, mode)
      const at = Date.now()
      const before = review ? review.current : current.source
      if (outcome.kind === "done" && mode === "update")
        onRecorded?.(at, before, outcome.object)
      if (!mounted.current) return
      setReviewed(null)
      if (
        outcome.kind === "unanswered" ||
        (outcome.kind === "rejected" && mayHaveApplied(outcome.code))
      )
        return setUnconfirmed({
          sent: {
            mode,
            before,
            manifest,
            returned: review?.returned ? reason.apply(review.returned) : null,
            at: sentAt,
          },
          draft: current,
          reason:
            errorText(outcome.error) +
            (outcome.kind === "rejected" ? MAY_HAVE_APPLIED : ""),
          checked: null,
          readError: "",
        })
      if (outcome.kind !== "done") {
        if (stage === "create") return failFrom(stage, outcome)
        // Rejects if it changed after the check. Does not resend automatically.
        if ((await readAfterConflict(stage, outcome)) !== null) setMerging(true)
        return
      }
      setUnconfirmed(null)
      onSaved(outcome.object, outcome.warnings.map(safe), before, at)
      // Replaces it with an unchanged draft based on what was saved. Otherwise the sent text would
      // look like unsaved edits.
      if (mode === "update") {
        setDraft(draftOf(outcome.object))
        // The chosen fields may contain Secret values.
        setChoices(new Map())
        setSavedWarnings(outcome.warnings.map(safe))
      }
    } catch (cause) {
      if (!mounted.current) return
      // Rejected before sending (read-only, outside the writable scope, no connection,
      // authentication command failure). On creation, fixing the destination in the text may allow
      // sending, so this reason is cleared when the text changes.
      setReviewed(null)
      failWith({
        stage: mode === "create" ? "local" : stage,
        reason: errorText(cause),
      })
    } finally {
      setBusy(null)
    }
  }

  // Re-reads to verify whether a save or create with no response went through. Only reads; does not
  // resend.
  const confirm = async () => {
    if (!unconfirmed || busy) return
    const { sent, draft: from } = unconfirmed
    const answer = (changes: Partial<Unconfirmed>) =>
      setUnconfirmed({ ...unconfirmed, readError: "", ...changes })
    const target = mode === "create" ? (locate?.(sent.manifest) ?? null) : null
    if (mode === "create" && target === null)
      return answer({
        checked: { at: Date.now(), object: null, result: UNLOCATED },
      })
    setBusy("confirming")
    try {
      const object = await (target
        ? api.getResource(connectionId, target)
        : refresh?.()
      )?.catch((cause) => {
        if (isMissing(cause)) return null
        throw cause
      })
      if (!mounted.current || object === undefined) return
      const result = checkResult(sent, object)
      answer({
        checked: {
          at: Date.now(),
          object: mode === "create" ? object : null,
          result,
        },
      })
      if (result.answer !== "applied" || mode === "create") return
      onConfirmed?.(sent.at, sent.before, sent.returned)
      if (!unchangedSince(from)) return
      setDraft(draftOf(object))
      setChoices(new Map())
    } catch (cause) {
      if (mounted.current)
        answer({ checked: null, readError: errorText(cause) })
    } finally {
      setBusy(null)
    }
  }

  const { failure } = current
  // Reasons and warnings from the API server and webhooks may contain the sent Secret values. They
  // are removed before being shown.
  const failedText = failure?.text
  const safe = useMemo(() => {
    const versions = [
      source,
      current.source,
      parsed.value,
      failedText === undefined || failedText === current.text
        ? null
        : parseManifest(failedText).value,
    ]
    return (message: string) => withoutValues(message, versions)
  }, [source, current.source, current.text, parsed.value, failedText])
  // Locations are determined within the rejected text.
  const failedProblems = useMemo(
    () => (failure ? serverProblems(failure.text, failure.causes) : []),
    [failure],
  )
  // If the API server returns a reason for the same line, the definition-based finding is not
  // stacked on it.
  const problems = useMemo(() => {
    const refused = new Set(
      failure?.text === current.text
        ? failedProblems.map(({ problem }) => problem?.startLine)
        : [],
    )
    return refused.size === 0
      ? parsed.problems
      : parsed.problems.filter(
          ({ fromSchema, startLine }) => !fromSchema || !refused.has(startLine),
        )
  }, [parsed.problems, failedProblems, failure, current.text])
  // Shows the merge screen only while there is a newest version to merge with. Not if it was
  // recreated as a different object.
  const isNewer =
    dirty &&
    resourceVersionOf(source) !== resourceVersionOf(current.source) &&
    uidOf(source) === uidOf(current.source)
  // Differences only in status or controller fields are rebased onto the newest version at check
  // time (rebased), so they are not reported. During a rollout, status keeps changing.
  const outdated = useMemo(
    () =>
      isNewer &&
      !isOnlyController(
        compareThree(current.source, current.source, source, {
          secret: maskSecrets,
        }),
      ),
    [isNewer, current.source, source, maskSecrets],
  )
  const comparison = useMemo(() => {
    if (!merging || !isNewer || parsed.value === null) return null
    const items = compareThree(current.source, parsed.value, source, {
      secret: maskSecrets,
    })
    return { ...groupItems(items), anchors: anchorNote(current.text) }
  }, [merging, isNewer, parsed.value, current, source, maskSecrets])
  // Fields whose values changed after choosing are chosen again.
  const chosen = new Map(
    (comparison?.both ?? []).flatMap((item) => {
      const choice = choices.get(item.key)
      return choice && isSameChoice(choice.item, item)
        ? [[item.key, choice.side] as const]
        : []
    }),
  )
  const closeMerge = () => {
    setMerging(false)
    setMergeError("")
  }
  // Replaces it with a draft based on the newest version with the changes remaining. It is sent
  // when the user clicks Save on the confirmation screen.
  const rebase = (text: string, notice: string) => {
    setDraft({ ...fresh, text })
    setChoices(new Map())
    setNotice(notice)
    closeMerge()
  }
  const refused = failure?.conflict === true && unconfirmed === null
  const merge: MergeView | null = comparison && {
    ...comparison,
    refused,
    choices: chosen,
    onChoose: (item, side) => {
      setChoices((before) => new Map(before).set(item.key, { item, side }))
      // The reason it could not be merged belongs to the previous choice. After choosing again, it
      // can be retried.
      setMergeError("")
    },
    blocked: comparison.anchors || mergeError,
    secret: maskSecrets,
    onReveal: hidden ? () => setRevealed(true) : null,
    onHide: hide,
    onMerge: () => {
      if (chosen.size < comparison.both.length) return
      const merged = mergeText({
        text: current.text,
        base: current.source,
        theirs: source,
        taken: new Set(
          [...chosen].flatMap(([key, side]) =>
            side === "theirs" ? [key] : [],
          ),
        ),
        secret: maskSecrets,
      })
      if ("error" in merged) setMergeError(merged.error)
      else
        rebase(
          merged.text,
          merged.text === fresh.text
            ? "No edits are left after merging."
            : "Merged with the latest version. Review the text, then save.",
        )
    },
    onKeepText: () =>
      rebase(
        withReloadedResourceVersion(current.text, source),
        `${refused ? "Not saved. " : ""}When you save, your text will replace the latest version. Review the changes first.`,
      ),
    onClose: closeMerge,
  }

  // What the save changes, passed to the forecast of what saving causes. While the confirmation
  // screen is shown, decided by the verified result. Whether an update is in progress is decided by
  // status, so only status is passed from the newest, not from when editing started.
  const change = useMemo<ForecastInput>(() => {
    if (!dirty || mode !== "update") return "unchanged"
    const now = (version: unknown) =>
      isRecord(version) && isRecord(source) && uidOf(version) === uidOf(source)
        ? { ...version, status: source.status }
        : version
    if (review) {
      const { manifest, returned } = review
      return {
        before: now(review.current),
        edited: manifest,
        after: returned ?? manifest,
        checked: returned !== null,
      }
    }
    if (hasErrors || parsed.value === null) return "invalid"
    return fieldChanges(current.source, parsed.value).every(({ path }) =>
      isServerField(path),
    )
      ? "unchanged"
      : {
          before: now(current.source),
          edited: parsed.value,
          after: parsed.value,
          checked: false,
        }
  }, [dirty, mode, review, source, current.source, hasErrors, parsed.value])
  const stale = failure?.rejected === true && current.text !== failure.text
  const shownFailure: ManifestFailure | null = failure && {
    stage: failure.stage,
    reason: safe(failure.reason),
    rejected: failure.rejected,
    conflict: failure.conflict,
    replaced: failure.replaced,
    // If the text changes, starts over from checking.
    canSkip: failure.canSkip && current.text === failure.text,
    readError: failure.readError,
    stale,
    problems: failedProblems.map(({ text, problem }) => ({
      text: safe(text),
      // Lines and columns of the masked text do not match the real text.
      problem: hidden
        ? null
        : problem && { ...problem, message: safe(problem.message) },
    })),
  }
  // Changes the text. The caller decides whether it is masked.
  const changeText = (text: string) => {
    setSavedWarnings([])
    setNotice("")
    setDraft({
      ...current,
      text,
      // The reason from the check before sending changes if the text changes, so it is cleared. The
      // cluster's rejection reason stays readable while the text is being fixed.
      failure: afterEdit(failure),
    })
  }

  return {
    text: hidden ? maskedText : current.text,
    // Lines and columns of the masked text do not match the findings on the real text, so they are
    // not shown while masked.
    problems: hidden ? [] : problems,
    // Value of the written text (null on a syntax error) and whether its kind is namespaced (null
    // if unknown). Used to decide the destination of a create.
    value: parsed.value,
    namespaced: isRecord(parsed.value)
      ? (namespaceScope?.namespaced(
          String(parsed.value.apiVersion),
          String(parsed.value.kind),
        ) ?? null)
      : null,
    assist,
    schemaNote:
      note && kind
        ? {
            text: note.reason
              ? `${note.text} ${brief(note.reason)}`
              : note.text,
            onRetry: note.reason ? () => schemas.retry(kind) : undefined,
          }
        : null,
    hasErrors,
    // Text of the errors blocking saving. Used where the location cannot be shown (masked text, the
    // Data section).
    errors: parsed.problems.flatMap(({ severity, message }) =>
      severity === "error" ? [safe(message)] : [],
    ),
    dirty,
    // A replacement is not sent without changes. A create can be sent even with the unchanged
    // template.
    canSave: !hasErrors && (mode === "create" || dirty),
    busy,
    // true only during the real save, because the question before closing writes "the save
    // completes even if you close".
    saving: busy === "saving",
    failure: shownFailure,
    savedWarnings,
    notice: outdated || uidOf(source) !== uidOf(current.source) ? "" : notice,
    // Whether an outside change was noticed after editing started. recreated if it was recreated as
    // a different object.
    outdated,
    // Whether it changed elsewhere, but only in status or controller fields.
    onlyStatus: isNewer && !outdated,
    // The version the edit is based on.
    source: current.source,
    unconfirmed: unconfirmed && {
      mode,
      reason: safe(unconfirmed.reason),
      checked: unconfirmed.checked,
      readError: unconfirmed.readError,
      onCheck: () => void confirm(),
      onDismiss: () => setUnconfirmed(null),
    },
    recreated: dirty && uidOf(source) !== uidOf(current.source),
    review: reviewView && {
      ...reviewView,
      warnings: reviewView.warnings.map(safe),
      reason: reason.view,
    },
    merge,
    change,
    hidden,
    // Reveals masked values. They stay revealed until masked again or the pane is closed (also
    // after saving or re-reading).
    reveal: () => setRevealed(true),
    // Masks the revealed values again. null if not revealed.
    hide,
    setText: (text: string) => {
      if (!hidden && !busy) changeText(text)
    },
    // Changes only part, with a function that receives the real text and rewrites it. Usable while
    // masked. Returns the reason if it cannot.
    edit: (change: (text: string) => { text: string } | { error: string }) => {
      if (busy) return "Wait for the current check or save to finish."
      const result = change(current.text)
      if ("error" in result) return result.error
      changeText(result.text)
      return ""
    },
    // Discards the changes and takes the text of the newest version.
    revert: () => {
      if (busy) return
      setSavedWarnings([])
      setNotice("")
      setMerging(false)
      forgetApplied()
      setChoices(new Map())
      setDraft(fresh)
    },
    check,
    save,
    // Returns from the confirmation screen to the text.
    closeReview: () => {
      if (busy === null) setReviewed(null)
    },
    openMerge,
  }
}

// Kind of the text. null if apiVersion or kind is missing or half-written.
function kindIn(value: unknown): SchemaKind | null {
  if (!isRecord(value)) return null
  const { apiVersion, kind } = value
  if (typeof apiVersion !== "string" || typeof kind !== "string" || !kind)
    return null
  // Only v1 is in the core group.
  if (!/^(v1|[a-z0-9][a-z0-9.-]*\/v[a-z0-9]+)$/.test(apiVersion)) return null
  return {
    group: apiGroupOf(apiVersion),
    version: apiVersion.slice(apiVersion.indexOf("/") + 1),
    kind,
  }
}

// Whether the kind is namespaced. The value of the entry in kinds matching the text's apiVersion
// and kind, otherwise looked up from the API server's answers. null if unknown.
export function namespacedOf(
  kinds: readonly ResourceKind[],
  answers: ReadonlyMap<string, ApiResourceInfo[] | null>,
  apiVersion: string,
  kind: string,
): boolean | null {
  const known = kinds.find(
    (candidate) =>
      candidate.kind === kind && apiVersionOf(candidate) === apiVersion,
  )
  if (known) return known.namespaced
  const found = answers.get(apiVersion)?.find((info) => info.kind === kind)
  return found ? found.namespaced : null
}

// The group/version to ask the API server about. null if a namespace is written, kinds decides it
// or an answer was already obtained.
export function groupVersionToAsk(
  value: unknown,
  kinds: readonly ResourceKind[],
  answers: ReadonlyMap<string, ApiResourceInfo[] | null>,
): string | null {
  if (!isRecord(value)) return null
  const { apiVersion, kind, metadata } = value
  if (
    typeof apiVersion !== "string" ||
    apiVersion === "" ||
    typeof kind !== "string" ||
    kind === "" ||
    answers.has(apiVersion)
  ) {
    return null
  }
  const namespace = isRecord(metadata) ? metadata.namespace : undefined
  if (typeof namespace === "string" && namespace !== "") return null
  const known = kinds.some(
    (candidate) =>
      candidate.kind === kind && apiVersionOf(candidate) === apiVersion,
  )
  return known ? null : apiVersion
}
