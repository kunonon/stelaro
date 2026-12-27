import type { PaneConfirmation } from "@/adapter/in/components/PaneHeader"
import { TEMPORARY_NAMES } from "@/adapter/in/components/temporary-pod-names"
import type { RelayEntry } from "@/adapter/in/hooks/useRelays"
import type { TemporaryPodEntry } from "@/adapter/in/hooks/useTemporaryPods"
import { plural } from "@/domain/plural"
import {
  stopsOnReadOnly,
  TEMPORARY_PURPOSES,
  type TemporaryPurpose,
} from "@/domain/temporary-pod"

// What is lost in a tab by making it readonly or closing it
export interface TabLoss {
  // Number of terminals connecting or open, in the detail pane and the bottom panel
  terminals: number
  // Number of transfers in progress: those in the detail pane, those continuing in the background
  // and log exports
  transfers: { upload: number; download: number }
  // Investigation notes are being exported
  evidence: boolean
  // Unsaved edits (detail pane YAML, unsent tool pane input). Does not include a save in progress.
  unsavedChanges: boolean
  // The edit has been sent for saving and completion is pending
  saving: boolean
  // There is a save or create with no response and an unconfirmed result. Closing removes the means
  // to confirm it.
  unconfirmed: boolean
  // A command the user wrote is running in a Pod
  command: boolean
  // Number of items not yet sent in a sequential change
  queued: number
  // The text of the state left if they are not sent ("Node worker-1 stays cordoned."). Omitted if
  // none.
  queuedNote?: string
  // Debug Pods created in this tab and not yet cleaned up.
  // held are deleted on close, creating are being created, left remain even after closing,
  // unconfirmed could not be confirmed as created,
  // signIn should be deleted but remain because authentication is rejected unless reconnected,
  // deleting are awaiting deletion after Read-only, earlier were created before and left over
  // (closing still asks again on the next connection). uid is empty until creation is confirmed.
  temporaryPods: readonly {
    name: string
    // relay is the relay Job to a host reachable from the cluster
    purpose: TemporaryPurpose | "relay"
    uid: string
    state:
      | "held"
      | "creating"
      | "left"
      | "unconfirmed"
      | "deleting"
      | "earlier"
      | "signIn"
  }[]
}

export const NO_LOSS: TabLoss = {
  terminals: 0,
  transfers: { upload: 0, download: 0 },
  evidence: false,
  unsavedChanges: false,
  saving: false,
  unconfirmed: false,
  command: false,
  queued: 0,
  temporaryPods: [],
}

// Builds what closing would lose from the pane state. The tab counts and adds terminals and file
// transfers. The pane separately adds requests with unconfirmed results. The decision to ask is the
// same as closeConfirmation.
// (a save in progress is not described as discarding; without edits, a save in progress alone does
// not ask).
export function lossOf({
  dirty,
  saving,
}: {
  dirty: boolean
  saving: boolean
}): TabLoss {
  return {
    ...NO_LOSS,
    unsavedChanges: dirty && !saving,
    saving: dirty && saving,
  }
}

// The question before closing the pane, and before moving to another resource within it (away).
// Lists everything lost.
// null if nothing is lost (close or move without asking).
// draft is unsent input on a work screen. It is discarded even while a YAML save is in progress.
// An operation in progress (pending: the text of what is lost by leaving) is asked about only when
// moving, because staying in the same pane suggests the result will appear here too.
// A request with no response and an unconfirmed result (unconfirmed: its text) is always asked
// about, since leaving removes the means to confirm it.
// Work that stops on leaving (stops: its text) is also always asked about.
export function closeConfirmation(
  {
    dirty,
    saving,
    draft = false,
    terminalLive,
    transferring,
    evidence = false,
    pending = null,
    unconfirmed = null,
    deletes = null,
    stops = null,
  }: {
    dirty: boolean
    saving: boolean
    draft?: boolean
    terminalLive: boolean
    transferring: boolean
    evidence?: boolean
    pending?: string | null
    unconfirmed?: string | null
    // Pods deleted when the terminal closes ("temporary pod run-abcde"). null if none.
    deletes?: string | null
    stops?: string | null
  },
  to: "close" | "away" = "close",
): PaneConfirmation | null {
  // During a save the body has already been sent and closing cannot cancel it. It does not say it
  // is discarded.
  const discarding = draft || (dirty && !saving)
  // A save in progress alone does not ask. Without edits, terminals or transfers, closing loses
  // nothing.
  const lostResults = [
    unconfirmed,
    stops,
    to === "away" ? pending : null,
  ].filter((fact): fact is string => fact !== null)
  const resultLost = lostResults.length > 0
  const stopping = terminalLive || transferring || evidence
  if (!dirty && !draft && !stopping && !resultLost) return null
  if (discarding && !stopping && !resultLost) {
    return {
      question: "Discard unsaved changes?",
      cancel: "Keep editing",
      confirm: "Discard",
    }
  }
  // The question starts with closing or moving, to match the confirm button (Close, Leave)
  const parts = [
    terminalLive
      ? "Close the terminal session"
      : to === "away"
        ? "Leave this resource"
        : "Close the pane",
  ]
  if (terminalLive && deletes) parts.push(`delete the ${deletes}`)
  if (transferring) parts.push("cancel the file transfer")
  if (evidence) parts.push("cancel saving the evidence")
  if (discarding) parts.push("discard unsaved changes")
  const last = parts.pop()
  const question =
    parts.length > 0 ? `${parts.join(", ")} and ${last}?` : `${last}?`
  const facts: string[] = []
  if (saving)
    facts.push(
      `The save in progress still completes if you ${to === "away" ? "leave" : "close"}.`,
    )
  facts.push(...lostResults)
  return {
    question: [...facts, question].join(" "),
    cancel: "Keep open",
    confirm: to === "away" ? "Leave" : "Close",
  }
}

const isTransferring = ({ transfers }: TabLoss) =>
  transfers.upload + transfers.download > 0

// Whether something is stopped midway (terminals, transfers, notes export)
const isStopping = (loss: TabLoss) =>
  loss.terminals > 0 || isTransferring(loss) || loss.evidence

export function hasLoss(loss: TabLoss) {
  return (
    isStopping(loss) ||
    loss.unsavedChanges ||
    loss.saving ||
    loss.unconfirmed ||
    loss.command ||
    loss.queued > 0 ||
    loss.temporaryPods.some(({ state }) => state !== "earlier")
  )
}

export function sameLoss(a: TabLoss, b: TabLoss) {
  return (
    a.terminals === b.terminals &&
    a.transfers.upload === b.transfers.upload &&
    a.transfers.download === b.transfers.download &&
    a.evidence === b.evidence &&
    a.unsavedChanges === b.unsavedChanges &&
    a.saving === b.saving &&
    a.unconfirmed === b.unconfirmed &&
    a.command === b.command &&
    a.queued === b.queued &&
    a.queuedNote === b.queuedNote &&
    JSON.stringify(a.temporaryPods) === JSON.stringify(b.temporaryPods)
  )
}

// Lists in the form "a, b and c"
function listed(parts: string[]) {
  const last = parts[parts.length - 1]
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${last}`
    : last
}

type LossPods = TabLoss["temporaryPods"]

// Decides from a temporary Pod's state what happens on close. live is whether a terminal is
// connected.
export function podLossState(
  {
    state,
    held,
    earlier,
    undeletable = null,
  }: Pick<TemporaryPodEntry, "state" | "held" | "earlier"> &
    Partial<Pick<TemporaryPodEntry, "undeletable">>,
  live: boolean,
): LossPods[number]["state"] {
  if (state === "unconfirmed") return state
  if (state === "checking") return "deleting"
  if (held && state === "creating") return state
  // Without delete permission, the automatic deletion on close is rejected too and it remains
  if (held && undeletable !== "denied") return undeletable ?? "held"
  // Even while being created, it remains after Read-only
  return earlier && !live ? "earlier" : "left"
}

// Decides from the relay Job's state what happens on close. While Rust holds the cleanup (holdId),
// it is deleted on close.
// One that could not be created leaves nothing, so null.
export function relayLossState({
  state,
  holdId,
}: Pick<RelayEntry, "state" | "holdId">): LossPods[number]["state"] | null {
  if (state === "failed") return null
  if (state === "creating" || state === "unconfirmed") return state
  if (state === "stopping" || state === "checking") return "deleting"
  return holdId === null ? "left" : "held"
}

const podsIn = (
  pods: LossPods,
  ...states: LossPods[number]["state"][]
): LossPods => pods.filter(({ state }) => states.includes(state))

// "the debug copies a and b and the temporary pod c". A name per purpose.
const podsText = (pods: LossPods) =>
  listed(
    ([...TEMPORARY_PURPOSES, "relay"] as const).flatMap((purpose) => {
      const names = pods
        .filter((pod) => pod.purpose === purpose)
        .map(({ name }) => name)
      const { one, many } =
        purpose === "relay"
          ? { one: "relay Job", many: "relay Jobs" }
          : TEMPORARY_NAMES[purpose]
      return names.length > 0
        ? [`the ${names.length === 1 ? one : many} ${listed(names)}`]
        : []
    }),
  )

const deletedPart = (pods: LossPods) =>
  pods.length > 0 ? [`deletes ${podsText(pods)}`] : []

const stays = (pods: LossPods, unless = "") =>
  pods.length > 0
    ? [
        `${capitalized(podsText(pods))} ${pods.length === 1 ? "stays" : "stay"} in the cluster${unless}.`,
      ]
    : []

const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1)

// Pods that remain or may remain after closing. One being created is deleted once created if only
// the tab is closed, but cannot be deleted if the app quits.
const leftSentences = (pods: LossPods, quitting: boolean) => {
  const creating = podsIn(pods, "creating")
  const deleting = podsIn(pods, "deleting")
  const unconfirmed = podsIn(pods, "unconfirmed")
  return [
    ...stays(podsIn(pods, "left")),
    ...stays(podsIn(pods, "signIn"), " unless you sign in and reconnect first"),
    ...(creating.length > 0
      ? [
          `${capitalized(podsText(creating))} ${creating.length === 1 ? "is" : "are"} still being created and ${quitting ? "can stay in the cluster" : "will be deleted once created"}.`,
        ]
      : []),
    ...(deleting.length > 0
      ? [
          `It is not confirmed yet that ${podsText(deleting)} ${deleting.length === 1 ? "was" : "were"} deleted.`,
        ]
      : []),
    ...(unconfirmed.length > 0
      ? [
          `It is not known whether ${podsText(unconfirmed)} ${unconfirmed.length === 1 ? "was" : "were"} created. If so, ${unconfirmed.length === 1 ? "it stays" : "they stay"} in the cluster.`,
        ]
      : []),
  ]
}

const terminalsPart = ({ terminals }: TabLoss) =>
  terminals > 0
    ? [
        terminals === 1
          ? "ends the terminal session"
          : `ends ${terminals} terminal sessions`,
      ]
    : []

const transfersPart = ({ transfers }: TabLoss) =>
  (["upload", "download"] as const).flatMap((direction) =>
    transfers[direction] > 0
      ? [
          transfers[direction] === 1
            ? `cancels the file ${direction}`
            : `cancels ${transfers[direction]} file ${direction}s`,
        ]
      : [],
  )

const queuedPart = (queued: number) =>
  queued > 0 ? [`leaves ${plural(queued, "queued change")} unsent`] : []

const queuedNotes = ({ queued, queuedNote }: TabLoss) =>
  queued > 0 && queuedNote ? [queuedNote] : []

// The question before closing a tab. Lists what closing loses. Port forwards are not a reason to
// ask; it only adds that they stop.
export function closeTabConfirmation(
  title: string,
  loss: TabLoss,
  forwards: boolean,
): PaneConfirmation {
  const parts = [...terminalsPart(loss), ...transfersPart(loss)]
  if (loss.evidence) parts.push("cancels saving the evidence")
  if (loss.command) parts.push("stops the running command")
  if (loss.unsavedChanges) parts.push("discards unsaved changes")
  parts.push(...queuedPart(loss.queued))
  parts.push(...deletedPart(podsIn(loss.temporaryPods, "held")))
  const sentences = [`Close the tab "${title}"?`]
  if (parts.length > 0) sentences.push(`This ${listed(parts)}.`)
  sentences.push(...queuedNotes(loss))
  if (loss.saving) sentences.push("The save in progress still completes.")
  if (loss.unconfirmed)
    sentences.push("The result of a save or creation is not confirmed.")
  sentences.push(...leftSentences(loss.temporaryPods, false))
  if (forwards) sentences.push("Its port forwards stop too.")
  return {
    question: sentences.join(" "),
    cancel: "Keep open",
    confirm: "Close Tab",
  }
}

// The question before closing the window (quitting the app). Lists the kinds of things lost and the
// headings of the tabs that have them.
export function quitConfirmation(
  tabs: { title: string; loss: TabLoss }[],
  forwards: boolean,
): PaneConfirmation {
  const parts: string[] = []
  if (tabs.some(({ loss }) => loss.terminals > 0))
    parts.push("ends terminal sessions")
  if (tabs.some(({ loss }) => isTransferring(loss)))
    parts.push("cancels file transfers")
  if (tabs.some(({ loss }) => loss.evidence))
    parts.push("cancels saving the evidence")
  if (tabs.some(({ loss }) => loss.command))
    parts.push("stops running commands")
  if (tabs.some(({ loss }) => loss.unsavedChanges))
    parts.push("discards unsaved changes")
  parts.push(
    ...queuedPart(tabs.reduce((total, { loss }) => total + loss.queued, 0)),
  )
  const copies = tabs.flatMap(({ loss }) => loss.temporaryPods)
  parts.push(...deletedPart(podsIn(copies, "held")))
  // A tab with only a save in progress loses nothing, so its heading is not listed
  const losing = tabs
    .filter(
      ({ loss }) =>
        isStopping(loss) ||
        loss.unsavedChanges ||
        loss.command ||
        loss.queued > 0 ||
        podsIn(loss.temporaryPods, "held").length > 0,
    )
    .map(({ title }) => title)
  const sentences = ["Quit stelaro?"]
  if (parts.length > 0)
    sentences.push(`This ${listed(parts)} in ${losing.join(", ")}.`)
  sentences.push(...tabs.flatMap(({ loss }) => queuedNotes(loss)))
  if (tabs.some(({ loss }) => loss.saving))
    sentences.push("Saves in progress still complete.")
  const unconfirmed = tabs.filter(({ loss }) => loss.unconfirmed)
  if (unconfirmed.length > 0)
    sentences.push(
      `The result of a save or creation in ${unconfirmed.map(({ title }) => title).join(", ")} is not confirmed.`,
    )
  sentences.push(...leftSentences(copies, true))
  if (forwards) sentences.push("All port forwards stop.")
  return {
    question: sentences.join(" "),
    cancel: "Keep open",
    confirm: "Quit",
  }
}

// Of the Pods not yet deleted, those that readonly deletes and those that can no longer be deleted
// and remain after closing
const readOnlyPods = ({ temporaryPods }: TabLoss) => {
  const pods = podsIn(temporaryPods, "held", "creating", "signIn")
  // While sign-in is required, Rust's attempt to delete is rejected
  const stops = ({ purpose, state }: LossPods[number]) =>
    (purpose === "relay" || stopsOnReadOnly(purpose)) && state !== "signIn"
  return {
    deleted: pods.filter(stops),
    kept: pods.filter((pod) => !stops(pod)),
  }
}

// What readonly stops (terminals, files being uploaded, running commands, unsent changes, Node
// inspection Pods).
// Downloads and port forwards continue, so they are not listed.
function stoppedByReadOnly(loss: TabLoss): string[] {
  const parts = terminalsPart(loss)
  const { upload } = loss.transfers
  if (upload > 0)
    parts.push(
      upload === 1 ? "cancels the upload" : `cancels ${upload} uploads`,
    )
  if (loss.command) parts.push("stops the running command")
  parts.push(...queuedPart(loss.queued))
  parts.push(...deletedPart(readOnlyPods(loss).deleted))
  return parts
}

// Remaining Pods are not something that stops, so they alone do not ask
const keptByReadOnly = (loss: TabLoss) => stays(readOnlyPods(loss).kept)

// The question before making a tab readonly. null if nothing stops (make readonly without asking).
export function readOnlyConfirmation(loss: TabLoss): PaneConfirmation | null {
  const parts = stoppedByReadOnly(loss)
  if (parts.length === 0) return null
  return {
    question: [
      `Turn on read-only for this tab? This ${listed(parts)}.`,
      ...queuedNotes(loss),
      ...keptByReadOnly(loss),
    ].join(" "),
    cancel: "Keep writable",
    confirm: "Turn on read-only",
  }
}

// The notice that write access is about to expire. at is the text of the end time. The remaining
// duration is not written, so it is not announced every minute.
export function endingSoonText(title: string, loss: TabLoss, at: string) {
  const parts = stoppedByReadOnly(loss)
  return [
    `${title} becomes read-only ${at}.`,
    ...(parts.length > 0 ? [`This ${listed(parts)}.`] : []),
    ...queuedNotes(loss),
    ...(loss.unsavedChanges ? ["Unsaved YAML stays."] : []),
    ...keptByReadOnly(loss),
  ].join(" ")
}
