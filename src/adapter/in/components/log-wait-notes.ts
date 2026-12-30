import type { Note } from "@/adapter/in/components/NoteLines"
import type { LogWait } from "@/adapter/in/hooks/useLogWait"

// Maximum length (characters) of a line shown in the bar. A long line takes up log space.
const LINE_LIMIT = 500

// Notices that a word is being waited for, and its result. docked is the log in the bottom panel.
export function waitNotes(
  { state, text, clear }: LogWait,
  clock: (time: string) => string,
  docked: boolean,
): Note[] {
  if (state === null) return []
  if (state.status === "waiting")
    return [
      {
        id: "wait",
        tone: "muted",
        text: `Waiting for ${text} in new lines. ${docked ? "Stopping these logs" : "Closing this pane"} stops the wait.`,
        status: true,
        action: { label: "Stop waiting", onSelect: clear },
      },
    ]
  const { line } = state
  const found =
    line &&
    `${line.time ? `${clock(line.time)} ` : ""}${line.text.length > LINE_LIMIT ? `${line.text.slice(0, LINE_LIMIT)}…` : line.text}`
  return [
    {
      id: "wait",
      tone: line ? "muted" : "warning",
      text: [state.text, found].filter(Boolean).join("\n"),
      status: true,
      action: { label: "Dismiss", onSelect: clear },
    },
  ]
}
