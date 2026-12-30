// Result text for things being waited on. OS notifications (notice) remain outside the screen, so
// build them only from names and fixed words, without API server reason text, logs or terminal
// output. The full reason goes only into the in-app text (text).

// Progress and end of a wait (same shape as WaitEvent in Rust's waiting.rs).
export type WaitEvent =
  | { kind: "waiting"; text: string }
  | {
      kind: "end"
      outcome:
        | "done"
        | "failed"
        | "held"
        | "gone"
        | "replaced"
        | "unreadable"
        | "signIn"
        | "disconnected"
      // Except unreadable, made only of numbers and reason words.
      text: string
      // Already finished when waiting started.
      first: boolean
    }

export interface Notice {
  title: string
  body: string
}

export interface WaitResult {
  tone: "done" | "failed" | "muted"
  text: string
  // OS notification. null if none.
  notice: Notice | null
}

// Notification body. Empty parts are omitted.
const body = (...parts: string[]) => parts.filter(Boolean).join(" · ")

// The result of waiting on one resource. subject is "Deployment web", place is namespace and
// connection.
export function waitResult(
  subject: string,
  place: string,
  { outcome, text, first }: Extract<WaitEvent, { kind: "end" }>,
): WaitResult {
  const said = (
    tone: WaitResult["tone"],
    title: string,
    facts = text,
  ): WaitResult => ({
    tone,
    text: [title, facts].filter(Boolean).join(". "),
    notice: { title, body: body(facts, place) },
  })
  // What had finished when pressed is not notified, since the person who pressed is looking at the
  // screen.
  const now = (result: WaitResult): WaitResult =>
    first ? { ...result, notice: null } : result
  switch (outcome) {
    case "done":
      return now(
        said(
          "done",
          first ? `${subject} is already done` : `${subject} is done`,
        ),
      )
    case "failed":
      return now(
        said(
          "failed",
          first ? `${subject} has already failed` : `${subject} failed`,
        ),
      )
    case "held":
      return now(said("muted", `${subject} is on hold`))
    case "gone":
      return said("muted", `${subject} no longer exists`)
    case "replaced":
      return said("muted", `${subject} was deleted and created again`)
    case "unreadable": {
      const title = `Stopped waiting for ${subject}`
      return {
        tone: "failed",
        text: `${title}. Could not read it: ${text}`,
        notice: { title, body: body("It could not be read", place) },
      }
    }
    case "signIn":
      return said(
        "failed",
        `Stopped waiting for ${subject}`,
        "Sign-in is required. Reconnect, then start waiting again",
      )
    case "disconnected":
      return {
        tone: "muted",
        text: `Stopped waiting for ${subject}, because its tab was closed`,
        notice: null,
      }
  }
}

// The result of waiting for a word to appear in logs.
export type LogWaitEnd =
  // line is the text of the matched line and is not put in notifications.
  | { kind: "found"; line: string; time: string | null; pod: string }
  // Following ended. missed means some lines may not have been read.
  | { kind: "ended"; missed: boolean }
  // The pane was closed or the followed target changed.
  | { kind: "stopped" }

export function logWaitResult(
  text: string,
  subject: string,
  place: string,
  end: LogWaitEnd,
): WaitResult {
  if (end.kind === "stopped")
    return {
      tone: "muted",
      text: `Stopped waiting for “${text}”, because these logs were closed or something else was chosen to follow`,
      notice: null,
    }
  if (end.kind === "found") {
    const title = `“${text}” appeared in the logs`
    return {
      tone: "done",
      text: title,
      notice: { title, body: body(`Pod ${end.pod}`, place) },
    }
  }
  const title = `The logs ended without “${text}”`
  const facts = end.missed
    ? "Some lines could not be read, so it may have been written"
    : "It was not in the lines that were read"
  return {
    tone: "muted",
    text: `${title}. ${facts}`,
    notice: { title, body: body(facts, subject, place) },
  }
}

export type TerminalWaitEnd =
  | { kind: "bell" }
  | { kind: "silent" }
  // error is the text of why the terminal ended. Only the exit code is used.
  | { kind: "closed"; error: string }

export const TERMINAL_SILENCE_SECONDS = 30

export function terminalWaitResult(
  subject: string,
  place: string,
  end: TerminalWaitEnd,
): WaitResult {
  const code =
    end.kind === "closed" ? /^exit code (-?\d+)$/.exec(end.error)?.[1] : null
  const title =
    end.kind === "bell"
      ? "Bell"
      : end.kind === "silent"
        ? `No output for ${TERMINAL_SILENCE_SECONDS}s`
        : `Terminal closed${code ? ` (exit code ${code})` : ""}`
  return {
    tone: "done",
    text: `${title}. ${subject}`,
    notice: { title, body: body(subject, place) },
  }
}
