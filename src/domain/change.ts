// Requests that change the cluster and their results. The shape is the same as Rust's change.rs.
import { errorText } from "@/domain/error-text"
import type { ResourceRef } from "@/domain/resource"

// What the request is for. Kept in the Operation Log (same as Purpose in Rust's operations.rs).
export type Purpose =
  | "save"
  | "create"
  | "dryRun"
  | "delete"
  | "kill"
  | "patch"
  | "evict"
  // Runs a command inside a container. exec is anything not one of those up to browse (such as ls
  // to check the destination before Upload).
  // run runs a command the user wrote once (the command is masked in the log).
  | "exec"
  | "run"
  | "shell"
  | "attach"
  | "debug"
  | "upload"
  | "download"
  // Listing a folder in a container (ls). Changes nothing.
  | "browse"
  // A permission query.
  | "review"
  // A read inside port forwarding.
  | "portForward"
  // A read by a tool connected to the MCP server.
  | "mcp"

// The mark of the several requests sent in one operation. The Operation Log groups requests with
// the same id into one label line.
export interface RequestBatch {
  id: string
  label: string
}

// The result of a change. Used for save, create, PATCH and DELETE alike.
// Failures known not to have been sent (read-only, no connection, no uid, wrong value,
// authentication command failure) do not come here;
// the port's Promise rejects with a string.
export type ChangeOutcome =
  // object is the object after the change. On delete it is the value the API server returned, and
  // null when it was already gone.
  | { kind: "done"; object: unknown; warnings: string[] }
  // The API server rejected it. Nothing changed (except that a mayHaveApplied code does not
  // necessarily mean so).
  // conflict means it was changed elsewhere after reading, replaced means it was recreated as
  // another object with the same name,
  // changed means the verified value (expect) had changed.
  // false in replaced and changed means "could not be confirmed to differ", not "does not differ".
  // unchanged means the sentence shows nothing changed, even with a mayHaveApplied code (added by
  // eviction.ts).
  | {
      kind: "rejected"
      code: number
      error: string
      conflict: boolean
      replaced: boolean
      changed: boolean
      // reason is the reason name the API defines (FieldValueInvalid, DisruptionBudget and so on).
      causes: { reason?: string; field: string; message: string }[]
      unchanged?: true
    }
  // Could not confirm whether it completed (timeout, lost connection, accepted but the result is
  // unreadable).
  | { kind: "unanswered"; error: string }

// What is changed. uid is that of the object seen on screen; if unknown, an empty string (Rust
// rejects without sending).
// resourceVersion is passed only when you do not want to overwrite changes made after reading, such
// as when replacing a whole array.
export interface ChangeTarget extends ResourceRef {
  uid: string
  resourceVersion?: string
}

// One operation of JSON Patch (RFC 6902).
export type JsonPatchOperation =
  | { op: "add" | "replace" | "test"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "move" | "copy"; from: string; path: string }

// How to change. json for changes that verify values first, merge for fields whose parent may be
// absent (annotations, labels),
// strategic is used only for resize.
export type ObjectPatch =
  | { type: "json"; body: JsonPatchOperation[] }
  | { type: "merge" | "strategic"; body: Record<string, unknown> }

export interface ObjectChange {
  // scale, resize and so on. If absent, the body is changed.
  subresource?: string
  patch: ObjectPatch
  // Values the API server verifies within the same request. Usable only when patch is json.
  expect?: { pointer: string; value: unknown }[]
  // Only has the API server check, and saves nothing.
  dryRun?: boolean
  // The kind left in the log. patch if absent.
  purpose?: Exclude<
    Purpose,
    | "dryRun"
    | "review"
    | "exec"
    | "run"
    | "shell"
    | "attach"
    | "debug"
    | "upload"
    | "download"
    | "portForward"
    | "mcp"
    | "browse"
  >
  batch?: RequestBatch
}

export interface ObjectDeletion {
  // How dependents are deleted. If absent, left to the API server default (per kind).
  propagation?: "background" | "foreground" | "orphan"
  // The seconds to wait for termination. 0 deletes without waiting (Kill). If absent, the API
  // server default.
  gracePeriodSeconds?: number
  purpose: "delete" | "kill"
  batch?: RequestBatch
}

// A request to roll back to the template of a previous revision (same as Rollback in Rust's
// revisions.rs).
export interface Rollback {
  // The revision to return to (ReplicaSet or ControllerRevision).
  revision: { name: string; uid: string }
  // The templates as shown in the confirmation. Both are as the API server returned them (neither
  // masked nor with fields removed).
  seen: { current: unknown; revision: unknown }
  // Whether to resume a paused Deployment in the same request.
  resume: boolean
}

// Changes replicas from from to to. from is the replicas the screen shows, and it is rejected if
// changed.
// A scale of 0 replicas returns with spec.replicas omitted entirely (spec becomes {}), so only the
// check against 0 has a different shape.
// The field may be absent, so write with add rather than replace (add replaces if it already
// exists).
export function scaleChange(from: number, to: number): ObjectChange {
  return {
    subresource: "scale",
    patch: {
      type: "json",
      body: [{ op: "add", path: "/spec/replicas", value: to }],
    },
    expect: [
      from === 0
        ? { pointer: "/spec", value: {} }
        : { pointer: "/spec/replicas", value: from },
    ],
  }
}

// A code where the change may have completed even though it arrived as a rejection.
// An etcd timeout returns as 500, and the write may have completed.
export const mayHaveApplied = (code: number) => code === 408 || code >= 500

// The line of a change result. note is a notice that is neither success nor failure (changed
// elsewhere, cannot decide whether it completed, and so on).
export interface ResultLine {
  tone: "progress" | "done" | "failed" | "note"
  text: string
  detail?: string
  // failed, but whether to keep watching because it proceeds once fixed (useProgress).
  recoverable?: boolean
  // Whether this operation removed the resource itself. Say it completed before the line that says
  // it no longer exists.
  removed?: boolean
}

// Whether it is a line to keep watching.
export const isOngoing = ({ tone, recoverable }: ResultLine): boolean =>
  tone === "progress" || recoverable === true

// Turns a change result into a line. done is the sentence on completion.
export function outcomeLine(outcome: ChangeOutcome, done: string): ResultLine {
  switch (outcome.kind) {
    case "done":
      return outcome.warnings.length === 0
        ? { tone: "done", text: done }
        : { tone: "done", text: done, detail: outcome.warnings.join("\n") }
    case "rejected":
      return {
        tone: "failed",
        text:
          mayHaveApplied(outcome.code) && !outcome.unchanged
            ? UNCONFIRMED
            : rejectionText(outcome),
        detail: errorText(outcome.error),
      }
    case "unanswered":
      return {
        tone: "failed",
        text: UNCONFIRMED,
        detail: errorText(outcome.error),
      }
  }
}

// The sentence reporting it was recreated, without the next step.
export const REPLACED_TEXT =
  "Nothing was changed: this resource was deleted and created again"

// The reason it cannot be pressed while another change is being sent.
export const SENDING = "A change is being sent"

const UNCONFIRMED = "Could not confirm the result of the change"

function rejectionText(
  outcome: Extract<ChangeOutcome, { kind: "rejected" }>,
): string {
  if (outcome.replaced) return `${REPLACED_TEXT}. Refresh to see the new one`
  if (outcome.changed || outcome.conflict)
    return "Nothing was changed: this resource changed after it was read. Refresh and try again"
  return "The cluster rejected the change"
}

// Turns a failure known not to have been sent (rejection of the port's Promise) into a line.
export function notSentLine(cause: unknown): ResultLine {
  return {
    tone: "failed",
    text: "The change was not sent",
    detail: errorText(cause),
  }
}

// That it cannot be sent yet. text is the reason for waiting. seen is the status of what is waited
// on (keeps waiting while it changes; compares text if absent).
export interface HeldChange {
  text: string
  seen?: string
}

// Watching a change that was sent. Reads with read and turns it into a status line with judge.
export interface Follow {
  read: () => Promise<unknown>
  judge: (value: unknown) => ResultLine
}

// One change of those sent one after another.
export interface QueuedChange {
  target: ChangeTarget
  // The sentence on completion. A function receives what the API server returned (null when it was
  // already gone).
  done: string | ((object: unknown) => string)
  // The reason this one cannot be sent, found by the caller before sending.
  problem?: string
  // The reason stated in the question before starting for not sending. It is not counted as a
  // failure and remains as not sent.
  skip?: string
  // Checks before sending whether it can be sent now. If not, returns a reason, sends the other
  // targets first, and checks again after a while.
  hold?: () => Promise<HeldChange | null>
  // Sends the change. Calls port's changeObject or the like.
  send: () => Promise<ChangeOutcome>
  // If rejected but it may pass after waiting, returns the reason for waiting.
  heldBy?: (outcome: ChangeOutcome) => HeldChange | null
  // Whether to stop without sending the rest if this one fails.
  stopsOn?: (outcome: ChangeOutcome) => boolean
  // Watching after it was sent. If passed, the next one is not sent until this completes. Ending
  // with a line other than done counts as that one's failure.
  follow?: Follow
}
