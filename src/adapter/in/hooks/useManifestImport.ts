import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import { createdCrd, waitForCrd } from "@/adapter/in/hooks/useKindReload"
import {
  groupVersionToAsk,
  namespacedOf,
} from "@/adapter/in/hooks/useManifestEditor"
import { NAMESPACE_CHECK_DELAY_MS } from "@/adapter/in/hooks/useResourceSearch"
import { type ChangeOutcome, mayHaveApplied } from "@/domain/change"
import { withoutValues } from "@/domain/data-entries"
import { errorText } from "@/domain/error-text"
import { record, text as textOf } from "@/domain/json"
import type { ManifestProblem, NamespaceScope } from "@/domain/manifest"
import {
  documentLabel,
  hasError,
  type ManifestDocument,
  splitManifest,
} from "@/domain/manifest-documents"
import { plural } from "@/domain/plural"
import { apiGroupOf, type ResourceKind } from "@/domain/resource"
import { forCreate } from "@/domain/server-fields"
import { manifestLock, type WriteAccess } from "@/domain/write-access"
import type { ApiResourceInfo, ClusterApi } from "@/port/cluster-api"

type Sent =
  // waiting means waiting for a CustomResourceDefinition created earlier to become usable.
  | { state: "waiting" | "sending" }
  | { state: "created"; warnings: string[] }
  | { state: "exists" | "failed" | "unconfirmed"; reason: string }

// Result of sending one document. text is the text sent; if it differs from the current text, the
// result belongs to the previous text.
type Attempt = Sent & { label: string; text: string }

export interface ImportRow {
  key: string
  label: string
  line: number
  // Destination. Empty for kinds without namespaces. null if not written in the text and it is
  // unknown whether the kind has one.
  namespace: string | null
  state: Sent["state"] | "unsent"
  // Text shown under the status. warning uses an attention-drawing color.
  notes: { tone: "error" | "warning" | "plain"; text: string }[]
  // Opens what was created, or what already existed. null if it cannot be opened.
  onOpen: (() => void) | null
  // Returns something that already existed to the set to be sent again.
  onRetry: (() => void) | null
}

export interface ManifestImport {
  problems: ManifestProblem[]
  rows: ImportRow[]
  // Summary of counts.
  summary: string
  // Number still to send.
  pending: number
  creating: boolean
  // Reason it cannot be sent due to errors in the text or permissions. null if it can.
  blocked: string | null
  // Reason for a document outside the writable scope. null if all are within it.
  lock: string | null
  // Whether there is unfinished work that closing would lose.
  dirty: boolean
  // What to say before closing: while creating, that the rest will not be created; after stopping,
  // the document with no response whose creation could not be verified.
  unconfirmed: string | null
  result: DetailResult | null
  create: () => void
}

const isSettled = (attempt: Attempt | undefined, text: string) =>
  attempt?.state === "created" ||
  (attempt?.state === "exists" && attempt.text === text)

// Whether it is a 409 saying an object with the same name exists. 409 has other reasons too, such
// as a quota update conflict. An object being deleted (object is being deleted: ... already exists)
// can be sent again once it is gone, so it stops as a failure.
const isExisting = (outcome: ChangeOutcome) =>
  outcome.kind === "rejected" &&
  outcome.code === 409 &&
  /\balready exists\b/.test(outcome.error) &&
  !/\bobject is being deleted\b/.test(outcome.error)

// Creates multiple documents one at a time in the order written. Stops there if rejected or there
// is no response. Clicking again after fixing sends only what has not been created. Objects with
// the same name are not overwritten, and it moves on. When the pane is closed, the rest are not
// sent.
export function useManifestImport(
  api: Pick<ClusterApi, "applyManifest" | "listApiResources" | "readObject">,
  connectionId: string,
  text: string,
  {
    access,
    kinds,
    kindsUnread,
    defaultNamespace,
    contextSetsNamespace,
    locate,
    onCreated,
  }: {
    access: WriteAccess
    // Kinds in the cluster (including discovered CRDs).
    kinds: readonly ResourceKind[]
    // Whether all or part of the list of kinds has not been read. While unread, does not say the
    // kind does not exist.
    kindsUnread: boolean
    defaultNamespace: string
    contextSetsNamespace: boolean
    // Function that opens the object the text refers to. null for kinds that cannot be opened.
    locate: (manifest: unknown) => (() => void) | null
    // Receives, together, what was created in this run when sending finishes or stops. Called even
    // after the pane is closed.
    onCreated: (made: unknown[]) => void
  },
): ManifestImport {
  const [attempts, setAttempts] = useState<ReadonlyMap<string, Attempt>>(
    new Map(),
  )
  const [creating, setCreating] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  // Answers from asking whether a kind not in kinds is namespaced. null if it could not be read.
  const [answers, setAnswers] = useState<
    ReadonlyMap<string, ApiResourceInfo[] | null>
  >(new Map())
  const scope = useMemo<NamespaceScope>(
    () => ({
      defaultNamespace,
      contextSetsNamespace,
      namespaced: (apiVersion, kind) =>
        namespacedOf(kinds, answers, apiVersion, kind),
    }),
    [defaultNamespace, contextSetsNamespace, kinds, answers],
  )
  // Splitting the whole of a large text is expensive, so typed characters are shown first. Until it
  // catches up, it is blocked so that the previous text is not sent.
  const settled = useDeferredValue(text)
  const { documents, empty } = useMemo(
    () => splitManifest(settled, scope),
    [settled, scope],
  )
  const texts = useMemo(
    () =>
      new Map(documents.map(({ key, value }) => [key, JSON.stringify(value)])),
    [documents],
  )
  // Editor squiggles. Recreating them on every render would run the squiggle effect every time.
  const problems = useMemo(
    () => documents.flatMap(({ problems }) => problems),
    [documents],
  )
  const unknown = [
    ...new Set(
      documents.flatMap(
        ({ value }) => groupVersionToAsk(value, kinds, answers) ?? [],
      ),
    ),
  ].join("\n")
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (unknown === "") return
    const timer = setTimeout(() => {
      for (const version of unknown.split("\n")) {
        if (asked.current.has(version)) continue
        asked.current.add(version)
        const answer = (found: ApiResourceInfo[] | null) =>
          setAnswers((known) => new Map(known).set(version, found))
        api
          .listApiResources(connectionId, version)
          .then(answer, () => answer(null))
      }
    }, NAMESPACE_CHECK_DELAY_MS)
    return () => clearTimeout(timer)
  }, [api, connectionId, unknown])

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const running = useRef(false)
  const batches = useRef(0)
  // CRDs created in this pane that have not yet been waited on to become usable. Keys are the kinds
  // they add.
  const crds = useRef(new Map<string, string>())
  const latest = useRef(onCreated)
  useEffect(() => {
    latest.current = onCreated
  })

  const textAt = (key: string) => texts.get(key) ?? ""
  const pending = documents.filter(
    ({ key }) => !isSettled(attempts.get(key), textAt(key)),
  )
  const lockOf = ({ value, apiVersion, kind }: ManifestDocument) =>
    manifestLock(
      access,
      value,
      scope.namespaced(apiVersion, kind),
      defaultNamespace,
    )
  const blocked =
    settled !== text
      ? "Reading the manifests…"
      : documents.length === 0
        ? "Paste manifests or choose files first"
        : pending.length === 0
          ? "There is nothing left to create"
          : pending.some(hasError)
            ? "Fix the errors in the manifests first"
            : null
  const lock =
    pending.map(lockOf).find((reason) => reason !== null) ??
    (pending.length === 0 && access.kind === "readOnly"
      ? manifestLock(access, null, null, defaultNamespace)
      : null)

  const create = async () => {
    if (running.current || blocked !== null || lock !== null) return
    running.current = true
    setCreating(true)
    setDismissed(false)
    batches.current += 1
    const label = `Create ${plural(pending.length, "resource")}`
    const batch = { id: `create-${Date.now()}-${batches.current}`, label }
    // Reasons and warnings from the API server and webhooks may contain the sent Secret values.
    const values = documents.map(({ value }) => value)
    const safe = (message: string) => withoutValues(message, values)
    const made: unknown[] = []
    for (const document of pending) {
      if (!alive.current) break
      const { key, value, apiVersion, kind } = document
      const note = (sent: Sent) =>
        setAttempts((before) =>
          new Map(before).set(key, {
            ...sent,
            label: documentLabel(document),
            text: textAt(key),
          }),
        )
      const adds = `${apiGroupOf(apiVersion)}/${kind}`
      const crd = crds.current.get(adds)
      if (crd !== undefined) {
        note({ state: "waiting" })
        await waitForCrd(api, connectionId, crd, () => alive.current)
        if (!alive.current) break
        crds.current.delete(adds)
      }
      note({ state: "sending" })
      const sent = await api
        .applyManifest(
          connectionId,
          manifestToSend(value).manifest,
          "create",
          false,
          batch,
        )
        .then(
          (outcome): Sent => {
            if (outcome.kind === "done") {
              made.push(outcome.object)
              const added = createdCrd(outcome.object)
              if (added)
                crds.current.set(`${added.group}/${added.kind}`, added.name)
              return { state: "created", warnings: outcome.warnings.map(safe) }
            }
            const reason = safe(errorText(outcome.error))
            if (isExisting(outcome))
              return {
                state: "exists",
                reason:
                  attempts.get(key)?.state === "unconfirmed"
                    ? `${reason}. The request that was not answered may have created it.`
                    : reason,
              }
            return {
              state:
                outcome.kind === "unanswered" || mayHaveApplied(outcome.code)
                  ? "unconfirmed"
                  : "failed",
              reason,
            }
          },
          // Rejected before sending (Read-only, outside the writable scope, unknown kind, no
          // connection).
          (cause): Sent => ({
            state: "failed",
            reason: safe(errorText(cause)),
          }),
        )
      note(sent)
      if (sent.state !== "created" && sent.state !== "exists") break
    }
    running.current = false
    setCreating(false)
    if (made.length > 0) latest.current(made)
  }

  // Also keeps documents whose name changed after a fix but that were sent under the old name with
  // no response.
  const unanswered = [...attempts.values()].filter(
    ({ state }) => state === "unconfirmed",
  )
  const created = documents.filter(
    ({ key }) => attempts.get(key)?.state === "created",
  )
  const count = (wanted: Attempt["state"]) =>
    documents.filter(({ key }) => {
      const attempt = attempts.get(key)
      return attempt?.state === wanted && attempt.text === textAt(key)
    }).length
  const [existing, failed, unsure] = (
    ["exists", "failed", "unconfirmed"] as const
  ).map(count)
  const left = pending.length - failed - unsure
  const summary = [
    plural(documents.length, "resource"),
    ...(attempts.size === 0
      ? []
      : [
          `${created.length} created`,
          ...(existing > 0 ? [`${existing} already existed`] : []),
          ...(failed > 0 ? [`${failed} failed`] : []),
          ...(unsure > 0 ? [`${unsure} not confirmed`] : []),
          ...(left > 0 ? [`${left} not created yet`] : []),
        ]),
    ...(empty > 0 ? [`${plural(empty, "empty document")} skipped`] : []),
  ].join(", ")

  const result = (): DetailResult | null => {
    if (creating || dismissed || attempts.size === 0) return null
    const onDismiss = () => setDismissed(true)
    const stopped = documents.find(({ key }) => {
      const attempt = attempts.get(key)
      return (
        attempt?.text === textAt(key) &&
        (attempt.state === "failed" || attempt.state === "unconfirmed")
      )
    })
    if (stopped) {
      const attempt = attempts.get(stopped.key)
      return {
        tone: "failed",
        text:
          attempt?.state === "failed"
            ? `Stopped at ${documentLabel(stopped)}: it was not created`
            : `Stopped at ${documentLabel(stopped)}: could not confirm whether it was created`,
        detail: attempt && "reason" in attempt ? attempt.reason : undefined,
        onDismiss,
      }
    }
    if (pending.length > 0 || documents.length === 0) return null
    const warnings = created.reduce((sum, { key }) => {
      const attempt = attempts.get(key)
      return sum + (attempt?.state === "created" ? attempt.warnings.length : 0)
    }, 0)
    const tail = [
      ...(warnings > 0
        ? [` with ${plural(warnings, "warning")} from the API server`]
        : []),
      ...(existing > 0
        ? [
            `. ${existing} already existed and ${existing === 1 ? "was" : "were"} not changed`,
          ]
        : []),
    ].join("")
    if (created.length === 0)
      return {
        tone: "note",
        text: `Nothing was created. ${plural(existing, "resource")} already existed and ${existing === 1 ? "was" : "were"} not changed`,
        onDismiss,
      }
    if (created.length > 1)
      return {
        tone: "done",
        text: `Created ${created.length} resources${tail}`,
        onDismiss,
      }
    const [only] = created
    const namespace = placeOf(only)
    const open = locate(only.value)
    return {
      tone: "done",
      text: `Created ${documentLabel(only)}${namespace ? ` in ${namespace}` : ""}${tail}`,
      actions: open ? [{ label: "Open the resource", onSelect: open }] : [],
      onDismiss,
    }
  }
  const placeOf = ({ apiVersion, kind, namespace }: ManifestDocument) => {
    const namespaced = scope.namespaced(apiVersion, kind)
    if (namespaced === false) return ""
    return namespace || (namespaced ? defaultNamespace : null)
  }

  // Kinds added by CRDs in the text.
  const defined = new Set(
    documents.flatMap(({ value }) => {
      const crd = createdCrd(value)
      return crd ? [`${crd.group}/${crd.kind}`] : []
    }),
  )
  const isUnlisted = ({ apiVersion, kind }: ManifestDocument) =>
    !kindsUnread &&
    apiVersion !== "" &&
    kind !== "" &&
    !defined.has(`${apiGroupOf(apiVersion)}/${kind}`) &&
    !kinds.some(
      (known) => known.kind === kind && known.group === apiGroupOf(apiVersion),
    )

  const rowOf = (document: ManifestDocument): ImportRow => {
    const { key, line, value, problems } = document
    const attempt = attempts.get(key)
    const edited = attempt !== undefined && attempt.text !== textAt(key)
    const notes: ImportRow["notes"] = []
    const add = (tone: ImportRow["notes"][number]["tone"], text: string) =>
      notes.push({ tone, text })
    if (attempt?.state === "created") {
      for (const warning of attempt.warnings)
        add("warning", `Warning from the server: ${warning}`)
      if (edited)
        add(
          "warning",
          "Edited after it was created. These edits are not sent. Open the resource to change it.",
        )
    } else if (attempt && "reason" in attempt) {
      if (edited) add("plain", `Last attempt: ${attempt.reason}`)
      else add(attempt.state === "exists" ? "plain" : "error", attempt.reason)
      if (attempt.state === "unconfirmed")
        add(
          "warning",
          "It may have been created. If you create it again and it already exists, nothing is overwritten.",
        )
    }
    if (!isSettled(attempt, textAt(key))) {
      const lock = lockOf(document)
      if (lock !== null && access.kind !== "readOnly") add("error", lock)
      for (const { severity, message } of problems)
        add(
          severity === "info" ? "plain" : severity,
          `${{ error: "Error", warning: "Warning", info: "Hint" }[severity]}: ${message}`,
        )
      const { removed, notes: about } = manifestToSend(value)
      if (removed.length > 0)
        add("plain", `Fields removed before sending: ${removed.join(", ")}`)
      for (const note of about) add("warning", note)
      if (isUnlisted(document))
        add(
          "warning",
          `${document.kind} (${document.apiVersion}) is not in the list of kinds in this cluster.`,
        )
    }
    const state =
      attempt === undefined || (edited && attempt.state !== "created")
        ? "unsent"
        : attempt.state
    const openable = state === "created" || state === "exists"
    return {
      key,
      label: documentLabel(document),
      line,
      namespace: placeOf(document),
      state,
      notes,
      onOpen: openable ? locate(value) : null,
      onRetry:
        state === "exists" && !creating
          ? () =>
              setAttempts((before) => {
                const next = new Map(before)
                next.delete(key)
                return next
              })
          : null,
    }
  }

  return {
    problems,
    rows: documents.map(rowOf),
    summary,
    pending: pending.length,
    creating,
    blocked,
    lock,
    dirty:
      text.trim() !== "" &&
      (documents.length === 0
        ? attempts.size === 0
        : pending.length > 0 ||
          created.some(({ key }) => attempts.get(key)?.text !== textAt(key))),
    unconfirmed: creating
      ? pending.length > 1
        ? `The other ${plural(pending.length - 1, "resource")} will not be created.`
        : null
      : unanswered.length === 0
        ? null
        : `Could not confirm whether ${unanswered.map(({ label }) => label).join(", ")} ${unanswered.length === 1 ? "was" : "were"} created.`,
    result: result(),
    create: () => void create(),
  }
}

// Text exported from a cluster (with a version or uid) is rejected if sent as is, so the same
// fields as for recreation are removed. Hand-written text is sent as written.
function manifestToSend(value: unknown): ReturnType<typeof forCreate> {
  const { resourceVersion, uid } = record(record(value).metadata)
  return textOf(resourceVersion) || textOf(uid)
    ? forCreate(value)
    : { manifest: value, removed: [], notes: [] }
}
