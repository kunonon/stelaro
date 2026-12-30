import {
  Fragment,
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { missingDefaultNote } from "@/adapter/in/components/container-label"
import {
  localTime,
  localTimeWithOffset,
} from "@/adapter/in/components/date-time"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Loading } from "@/adapter/in/components/Loading"
import { LogBarRow } from "@/adapter/in/components/LogBarRow"
import { LogDisplayOptions } from "@/adapter/in/components/LogDisplayOptions"
import { LogPatterns } from "@/adapter/in/components/LogPatterns"
import { LogReadingChoice } from "@/adapter/in/components/LogReadingChoice"
import { LogSearchBar } from "@/adapter/in/components/LogSearchBar"
import {
  type ContainerSet,
  LogTargets,
  type PodChoice,
} from "@/adapter/in/components/LogTargets"
import { LogWaitForm } from "@/adapter/in/components/LogWaitForm"
import { logBars } from "@/adapter/in/components/log-bars"
import { logChunks } from "@/adapter/in/components/log-chunks"
import {
  alsoFollowingNote,
  coveredNote,
  type LogWorkloadRange,
  noLinesNote,
  noMatchNote,
  rangeNotes,
  readRangeNote,
  saveNotes,
  unreadPodsNote,
} from "@/adapter/in/components/log-notes"
import {
  type LogPlace,
  NEAR_END_PX,
  nextMatch,
  rowAt,
  survivor,
} from "@/adapter/in/components/log-scroll"
import { parseLogTime } from "@/adapter/in/components/log-time-input"
import {
  type LogReading,
  type LogSearch,
  type LogViewOptions,
  NO_LOG_SEARCH,
} from "@/adapter/in/components/log-view-options"
import { waitNotes } from "@/adapter/in/components/log-wait-notes"
import { type Note, NoteLines } from "@/adapter/in/components/NoteLines"
import { SheetCancel } from "@/adapter/in/components/SheetCancel"
import type { KeyedLogLine, LogStatus } from "@/adapter/in/hooks/log-follow"
import type { LogRange } from "@/adapter/in/hooks/useLogRange"
import type { LogSave } from "@/adapter/in/hooks/useLogSave"
import type { LogWait } from "@/adapter/in/hooks/useLogWait"
import { AnsiText } from "@/adapter/in/ui/ansi-text"
import { Button } from "@/adapter/in/ui/button"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CloseIcon,
  MoreIcon,
  RestartIcon,
} from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { errorText } from "@/domain/error-text"
import { matchesKey } from "@/domain/keys"
import { dividerText, stripControlSequences } from "@/domain/log"
import { logExcerpt } from "@/domain/log-excerpt"
import { patternOf } from "@/domain/log-patterns"
import { type MatchRange, matchLogLine } from "@/domain/log-search"
import type { LogSource } from "@/domain/log-sources"
import { plural } from "@/domain/plural"
import { logTerm, parseQuery, queryHints } from "@/domain/search-query"
import type { DesktopOs } from "@/port/desktop-api"

// Wait after typing stops before applying the search text to the log (milliseconds). While lines
// keep arriving, it re-renders every frame, so with useDeferredValue the deferred render keeps
// restarting and no result appears.
const APPLY_DELAY_MS = 120

// Time from the last movement until the user's scrolling is considered stopped (milliseconds).
const SCROLL_REST_MS = 150

// Maximum body length (characters) when announcing the line moved to.
const MAX_SPOKEN = 200

const number = (value: number) => value.toLocaleString("en-US")

// Maximum length of the selected text shown in a menu item.
const MAX_TERM = 24

// Turns the body of the line moved to into a form to be announced.
const spoken = (body: string) =>
  body.length > MAX_SPOKEN
    ? `${body.slice(0, MAX_SPOKEN)}…`
    : body.trim() || "Empty line"

// Status text. reading is the reading mode; pass latest when reading the previous run failed. If
// signInRequired, no requests are sent even when reconnecting at intervals, so give the same next
// step as other sections.
function statusText(
  status: LogStatus,
  reading: LogReading,
  signInRequired: boolean,
): string {
  if (reading === "previous")
    return status === "ended" ? "Previous run" : "Loading…"
  // The range that could be read is shown on the notice line.
  if (reading === "from") return status === "ended" ? "" : "Reading…"
  switch (status) {
    case "streaming":
      return "Streaming…"
    case "reconnecting":
      return signInRequired ? "Sign in and reconnect" : "Reconnecting…"
    case "waiting":
      return "Waiting for the container…"
    default:
      return "Stream ended"
  }
}

// Current line. So that it is visible even when scrolled horizontally or when the background color
// is hard to tell apart, surround the whole line with an outline. The thick line at the left edge
// is drawn in the left margin of the line. Neither line changes width or height, so the line
// position does not move.
const CURRENT_ROW =
  "bg-match-line shadow-[-4px_0_0_var(--foreground)] outline-1 -outline-offset-1 outline-foreground outline-solid"

// Lines selected as a range. So as not to overlap the outline of the current line, use only the
// thick left edge line and a faint background. The list selection background (--selected) is not
// used because its contrast with the terminal's 16-color text falls below 4.5.
const PICKED_ROW = "bg-match-line shadow-[-4px_0_0_var(--primary)]"

// Continuation of the thick left edge line of range-selected lines. The dark background is hard to
// tell apart, so keep a line at the visible left edge even when horizontal scrolling takes the
// line's left edge out of view. left-1 is the same width as the line's left margin (the list's
// pl-1). The right margin is made negative by the width and the line is drawn to the left with a
// shadow, so the body position does not move.
const PICKED_EDGE =
  "before:sticky before:left-1 before:inline-block before:h-4 before:-mr-1 before:w-1 before:align-top before:shadow-[-4px_0_0_var(--primary)]"

// Current line. by is how it was chosen; only a match line reverts to none when it no longer
// matches.
interface Current {
  key: number
  by: "match" | "divider" | "time"
}

// Selection of a range of lines. lines are the lines at the time selection started; while
// selecting, arriving lines are not mixed in and it is drawn in this order. from and to are the
// keys of the start and end lines (null until the line elements are drawn).
interface Picked {
  lines: readonly KeyedLogLine[]
  from: number | null
  to: number | null
}

// Movement and selection pressed when there were no line elements. Performed only once after
// re-rendering.
type Pending =
  | { kind: "divider"; step: 1 | -1 }
  | { kind: "line"; key: number; label: string }
  // The margin was pressed. y is the vertical position from the top of the content.
  | { kind: "pick"; y: number; extend: boolean }
  | { kind: "extend"; step: 1 | -1 }
  | { kind: "dock" }

// Whether to remove the filter and show surrounding lines from the current line, or return to the
// original filter.
type Around = "show" | "back" | null

// One line when rendered line by line. There can be up to 5,000 lines, so only changed lines are
// re-rendered.
const LogRow = memo(function LogRow({
  prefix,
  text,
  blank,
  ranges,
  current,
  picked,
  separator,
  operation,
  onShowOperation,
  around = null,
  onAround,
}: {
  prefix: string
  text: string
  blank: boolean
  // Ranges to emphasize.
  ranges: readonly MatchRange[] | undefined
  // Whether it is the current line of the search.
  current: boolean
  // Whether it is selected as part of a range.
  picked: boolean
  separator: boolean
  // If it is a divider of a change from this app, the ID of that request's record.
  operation?: number
  onShowOperation?: (id: number) => void
  // Button after the current line that shows surrounding lines or returns to the filter. null if
  // not placed.
  around?: Around
  onAround?: () => void
}) {
  return (
    <div
      aria-current={current ? "true" : undefined}
      data-picked={picked ? "true" : undefined}
      className={`${separator ? "border-b border-foreground/20 py-px" : ""} ${current ? CURRENT_ROW : picked ? PICKED_ROW : ""} ${picked ? PICKED_EDGE : ""}`}
    >
      {/* Empty lines also take the height of one line. */}
      {blank ? (
        separator ? (
          "\u200b"
        ) : (
          <br />
        )
      ) : (
        <>
          {prefix}
          <AnsiText text={text} ranges={ranges} />
          {operation !== undefined && onShowOperation && (
            // Does not change the line height and does not get mixed in when selecting and copying
            // text.
            <Button
              variant="link"
              size="text"
              className="ml-2 h-4 align-top font-sans text-xs select-none"
              onClick={(event) => {
                event.stopPropagation()
                onShowOperation(operation)
              }}
            >
              Show in Operation Log
            </Button>
          )}
        </>
      )}
      {around && (
        // On a long unwrapped line the end of the line is outside the frame, so pin it to the
        // visible right edge. It overlaps the body, so give it a background and a height that does
        // not cover the outline around the line.
        <Button
          variant="link"
          size="text"
          title={
            around === "show"
              ? "Clear the filter and show the lines around this one (Enter)"
              : "Filter the lines again (Enter)"
          }
          className="sticky -right-2 my-px ml-2 h-3.5 rounded-none bg-match-line px-1 align-top font-sans text-xs leading-3.5 whitespace-nowrap underline-offset-2 select-none"
          onClick={(event) => {
            event.stopPropagation()
            onAround?.()
          }}
        >
          {around === "show"
            ? "Show around this line"
            : "Back to filtered lines"}
        </Button>
      )}
    </div>
  )
})

const operationOf = ({ divider }: KeyedLogLine) =>
  divider?.kind === "change" ? divider.operation : undefined

// Block of body text when not rendering line by line. Only blocks whose text changed are
// re-rendered. Color codes close per line, so color each line. Newlines go between lines, giving
// the same characters as emitting them as is.
const LogChunk = memo(function LogChunk({ text }: { text: string }) {
  return (
    <div>
      {text.includes("\x1b")
        ? text.split("\n").map((line, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines within a block have nothing but position to tell them apart
            <Fragment key={at}>
              {at > 0 && "\n"}
              <AnsiText text={line} />
            </Fragment>
          ))
        : text}
    </div>
  )
})

export interface LogViewProps {
  // Passed when choosing from child Pods (Deployment and so on). null for the log of a Pod itself.
  podChoice: PodChoice | null
  containers: string[]
  // Of containers, those added by Debug. "(ephemeral)" is added to the option name. The value
  // remains the name.
  ephemeralContainers?: string[]
  container: string
  // Passed when several containers can be selected.
  containerSet?: ContainerSet
  // Opens the screen for choosing workloads to follow together.
  onEditWorkloads?: () => void
  // Range per workload being followed together. The first is the open resource. Empty if none were
  // added.
  workloads?: readonly LogWorkloadRange[]
  // Source name prefixed to lines. null when only one is being read. label is the name of the field
  // that chooses whether to add it.
  names?: { label: string; of: (source: LogSource) => string } | null
  // Sentence saying only some are being read because of the limit on simultaneous follows. Empty if
  // all are read.
  followNote?: string
  // Choice of how to read. If previousAvailable is false, the chosen container has not restarted.
  // onRead reads from the entered time (UTC) onward.
  reading: {
    value: LogReading
    previousAvailable: boolean
    withoutStart?: boolean
    onChange: (reading: LogReading) => void
    canRead: boolean
    onRead: (start: string) => void
    // Text of the input field. The parent holds it so that it remains after leaving this tab.
    text?: string
    onTextChange?: (text: string) => void
  }
  // Range read from a time. null if the reading mode is from and nothing has been read yet.
  range?: LogRange | null
  // Read the continuation of the range.
  onReadNext?: () => void
  // Value that changes every time the target or reading mode changes. When it changes, discard the
  // held lines, selection, and position.
  session?: string
  // Why Pod events could not be read, or a notice that only some were read. Empty if none.
  eventsError?: string
  eventsLimit?: string
  // Whether the read log starts so far back that events from that time may no longer remain.
  eventsExpired?: boolean
  // State of writing to a file. canSave is whether there is something to write.
  save?: LogSave | null
  canSave?: boolean
  onSave?: () => void
  lines: readonly KeyedLogLine[]
  status: LogStatus
  error: string
  // Why the connection was lost and is being re-established.
  reconnecting: string
  // Whether requests on this connection are halted because the authentication command failed. The
  // full reason is shown on the connection row.
  signInRequired?: boolean
  // Why it is waiting for the container to start.
  waiting: string
  // Whether old lines were discarded after exceeding the limit.
  dropped: boolean
  options: LogViewOptions
  onContainerChange: (container: string) => void
  onOptionsChange: (options: LogViewOptions) => void
  // Restarts following Pods that ended in failure.
  onRetry: () => void
  // Search text, and whether to filter to matching lines only. The parent holds it so that it
  // remains after leaving this tab.
  search?: LogSearch
  onSearchChange?: (search: LogSearch) => void
  // Whether the cluster tab is selected.
  active?: boolean
  // OS. Decides the key that enters the search box. null until read.
  os?: DesktopOs | null
  // Default container named by the annotation. (default) is added in the selector.
  defaultContainer?: string
  // Whether the default container is not among the options and the first one is selected instead.
  defaultMissing?: boolean
  // Name of the kubeconfig context written when copying.
  contextName?: string
  onCopy?: (text: string) => Promise<void>
  // From a divider of a change from this app, shows that request in the Operation Log.
  onShowOperation?: (id: number) => void
  // Opens the screen that examines the selected text as a Forbidden message. Empty if nothing is
  // selected, in which case the user pastes it on the screen.
  onExplainForbidden?: (text: string) => void
  // For a log whose target and reading mode cannot be changed (bottom area), what is shown instead
  // of the selectors. When passed, it is packed into one tier.
  fixed?: ReactNode
  // Place to show at first render. If absent, show the end.
  place?: LogPlace | null
  // Moves the follow to the bottom area. What is passed is the position that was being read, or
  // null if following the end. disabled is the reason it cannot be moved.
  dock?: {
    disabled: string | null
    onSelect: (place: LogPlace | null) => void
  } | null
  // Waits for a word to appear.
  wait?: LogWait | null
}

// Pod log. New lines are inserted in time order as they arrive. Time, Pod name (when showing them
// together), wrapping, auto-scroll to the end, and rules between lines can be toggled. Searching
// emphasizes matching words and allows moving between matching lines. Only lines kept locally are
// searched. You can jump to lines from restart dividers and from the bars of line counts over time,
// and select a range with the left margin or Shift+Up/Down and copy it.
export function LogView({
  podChoice,
  containers,
  ephemeralContainers = [],
  container,
  containerSet,
  onEditWorkloads,
  workloads = [],
  names = null,
  followNote = "",
  reading,
  range: read = null,
  onReadNext = () => {},
  session = "",
  eventsError = "",
  eventsLimit = "",
  eventsExpired = false,
  save = null,
  canSave = false,
  onSave,
  lines: received,
  status,
  error,
  reconnecting,
  signInRequired = false,
  waiting,
  dropped,
  options,
  onContainerChange,
  onOptionsChange,
  onRetry,
  search = NO_LOG_SEARCH,
  onSearchChange = () => {},
  active = true,
  os = null,
  defaultContainer = "",
  defaultMissing = false,
  contextName = "",
  onCopy = async () => {},
  onShowOperation,
  onExplainForbidden,
  fixed,
  place = null,
  dock = null,
  wait = null,
}: LogViewProps) {
  const box = useRef<HTMLPreElement>(null)
  // Whether the field for the word to wait for is shown.
  const [choosingWait, setChoosingWait] = useState(false)
  const previous = reading.value === "previous"
  // When reading from a time, do not scroll to the end, so that it can be read from the start.
  const fromTime = reading.value === "from"
  // Text of the From a time input, and why it could not be parsed.
  const [startText, setStartText] = useState(reading.text ?? "")
  const [startError, setStartError] = useState("")
  const readFrom = () => {
    const parsed = parseLogTime(
      startText,
      Date.now(),
      options.timestamps === "utc",
    )
    setStartError("error" in parsed ? parsed.error : "")
    if ("time" in parsed) reading.onRead(parsed.time)
  }
  // Shape used to filter to lines of the same shape. null means no filter.
  const [pattern, setPattern] = useState<string | null>(null)
  // Filter removed to show surrounding lines. Used when returning.
  const [cleared, setCleared] = useState<{
    onlyMatching: boolean
    pattern: string | null
  } | null>(null)
  // Whether the table of counts per shape is shown instead of the lines.
  const [counting, setCounting] = useState(false)
  // Whether the notices collapsed in the bottom area of a low window are open.
  const [notesOpen, setNotesOpen] = useState(false)
  // Name prefixed to lines. null when not added.
  const nameOf = names && options.podNames ? names.of : null

  // If the user scrolls while rendering line by line, keep rendering the lines as of that moment
  // until it stops. If null, render arriving lines as they are. Writing scrollTop to keep the
  // position makes WebKit stop the wheel's smooth scrolling midway. With lines arriving every
  // frame, turning the wheel would barely move anything.
  const [held, setHeld] = useState<readonly KeyedLogLine[] | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  // Result of copying: number of lines copied, or the reason for failure.
  const [copied, setCopied] = useState<number | null>(null)
  const [copyError, setCopyError] = useState("")
  const clearPicked = () => {
    setPicked(null)
    setCopied(null)
    setCopyError("")
  }
  // When the Pod or container is reselected, do not keep the previous lines and selection. With
  // events interleaved, the lines are replaced without ever becoming empty.
  const [seenSession, setSeenSession] = useState(session)
  if (seenSession !== session) setSeenSession(session)
  if ((held || picked) && (received.length === 0 || seenSession !== session)) {
    setHeld(null)
    clearPicked()
  }
  if (cleared && seenSession !== session) setCleared(null)
  // A divider of a change from this app has a button, so it is rendered line by line. So that the
  // position is kept even if one arrives while reading back, switch to line-by-line rendering
  // before showing the divider and measure the line being read (effect below).
  const [changesReady, setChangesReady] = useState(false)
  const marksChanges = received.some((line) => line.divider?.kind === "change")
  const incoming = useMemo(
    () =>
      marksChanges && !changesReady
        ? received.filter((line) => line.divider?.kind !== "change")
        : received,
    [received, marksChanges, changesReady],
  )
  const lines = picked?.lines ?? held ?? incoming
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(rest.current), [])
  const hold = () => {
    if (!byRow) return
    setHeld((current) => current ?? incoming)
    clearTimeout(rest.current)
    rest.current = setTimeout(() => setHeld(null), SCROLL_REST_MS)
  }

  // Text selected in the body. Used for the operation that filters to lines containing it. When
  // lines arrive and the body is replaced, the on-screen selection can be lost, so remember it
  // until the body is pressed next.
  const [selected, setSelected] = useState("")
  useEffect(() => {
    const onSelectionChange = () => {
      const selection = window.getSelection()
      const element = box.current
      if (!selection || selection.isCollapsed || !element) return
      if (
        element.contains(selection.anchorNode) &&
        element.contains(selection.focusNode)
      )
        setSelected(selection.toString().trim())
    }
    document.addEventListener("selectionchange", onSelectionChange)
    return () =>
      document.removeEventListener("selectionchange", onSelectionChange)
  }, [])
  const term = selected.includes("\n") ? null : logTerm(selected)

  // Times converted to the local time zone. Remembered so that all lines are not reformatted each
  // time a line arrives.
  const localTimes = useRef(new WeakMap<KeyedLogLine, string>())
  // Formats a line's time in the chosen time zone. Divider times use the local time zone even when
  // Off.
  const timeOf = (line: KeyedLogLine) => {
    if (line.time === null) return ""
    if (options.timestamps === "utc") return line.time
    let local = localTimes.current.get(line)
    if (local === undefined) {
      local = localTimeWithOffset(line.time)
      localTimes.current.set(line, local)
    }
    return local
  }

  // Per-line prefix ([source name] and time, with one space before the body) and body. The body may
  // contain terminal control sequences.
  // biome-ignore lint/correctness/useExhaustiveDependencies: timeOf reads only options.timestamps
  const shown = useMemo(
    () =>
      lines.map((line) => {
        // A divider does not take the time and name as a prefix; they go inside the sentence,
        // emitted on one line.
        if (line.divider) {
          // Events say which Pod they belong to even with the setting that does not prefix names to
          // lines.
          const who =
            line.divider.kind === "event"
              ? (names?.of(line.source) ?? "")
              : nameOf
                ? nameOf(line.source)
                : "Container"
          return {
            prefix: "",
            text: dividerText(line.divider, who, timeOf(line)),
            blank: false,
          }
        }
        const parts = [
          nameOf ? `[${nameOf(line.source)}]` : null,
          options.timestamps !== "off" && line.time !== null
            ? timeOf(line)
            : null,
        ].filter((part) => part !== null)
        const prefix = parts.length > 0 ? `${parts.join(" ")} ` : ""
        return {
          prefix,
          text: line.text,
          // Lines with only color codes are also empty lines on screen.
          blank:
            prefix === "" &&
            (line.text.includes("\x1b")
              ? stripControlSequences(line.text)
              : line.text) === "",
        }
      }),
    [lines, nameOf, names, options.timestamps],
  )

  // Search text applied to the log. It waits for typing to stop and then catches up with the search
  // box text.
  const [applied, setApplied] = useState(search.text)
  useEffect(() => {
    if (applied === search.text) return
    const timer = setTimeout(() => setApplied(search.text), APPLY_DELAY_MS)
    return () => clearTimeout(timer)
  }, [applied, search.text])

  // Match results per line. Remembered per query, and only arriving lines are examined.
  const matcher = useMemo(() => {
    const query = parseQuery(applied, "log")
    if (query.type === "all") return null
    const known = new WeakMap<KeyedLogLine, readonly MatchRange[] | null>()
    return (line: KeyedLogLine) => {
      // Dividers are not examined.
      if (line.divider) return null
      let found = known.get(line)
      if (found === undefined) {
        found = matchLogLine(query, stripControlSequences(line.text))
        known.set(line, found)
      }
      return found
    }
  }, [applied])

  // Lines shown on screen, and the indexes of the matching ones among them.
  const { rows, matches, searched } = useMemo(() => {
    const rows: { key: number; at: number; ranges?: readonly MatchRange[] }[] =
      []
    const matches: number[] = []
    let searched = 0
    for (const [at, line] of lines.entries()) {
      if (pattern !== null && !line.divider && patternOf(line) !== pattern)
        continue
      if (!line.divider) searched += 1
      const ranges = matcher?.(line) ?? undefined
      if (ranges) matches.push(rows.length)
      else if (matcher && search.onlyMatching && !line.divider) continue
      rows.push({ key: line.key, at, ranges })
    }
    return { rows, matches, searched }
  }, [lines, matcher, search.onlyMatching, pattern])

  // Whether to render with per-line elements. Search movement and position keeping require line
  // elements. It starts when the search box is entered so that the line being read is measured
  // before filtering reduces the lines. It also starts when Display is opened, to measure before
  // wrapping and the like change line heights (leaving it to WebKit's correction also shifts the
  // horizontal position when a time is added at the start of lines). It does not switch back
  // immediately when the search is stopped, so as to keep the line that was being read when it was
  // cleared. When following the end there is no line to keep, so switch back to blocks when the
  // next line arrives (per-line rendering roughly triples the CPU used by following).
  const [rowsUsed, setRowsUsed] = useState(place !== null)
  const [displaying, setDisplaying] = useState(false)
  const needsRows =
    picked !== null ||
    matcher !== null ||
    search.text !== "" ||
    search.onlyMatching ||
    pattern !== null ||
    fromTime ||
    options.separators ||
    // Change dividers on display have buttons.
    (marksChanges && changesReady)
  // Also keep the position from when the search was stopped, when searching after switching back to
  // blocks.
  if (!rowsUsed && (matcher !== null || search.text !== "")) setRowsUsed(true)
  const byRow = rowsUsed || needsRows

  // Blocks of body text when not rendering line by line.
  const chunks = useMemo(
    () =>
      byRow ? [] : logChunks(lines, (at) => shown[at].prefix + shown[at].text),
    [byRow, lines, shown],
  )

  // Current line (the one moved to, or the one pressed).
  const [chosen, setChosen] = useState<Current | null>(null)
  // Text announced when the current line is selected. Not rewritten when lines arrive and numbers
  // or counts change.
  const [moved, setMoved] = useState("")
  const currentRow =
    chosen === null ? -1 : rows.findIndex((row) => row.key === chosen.key)
  // If it was discarded, or a match line stopped matching, revert to none. Merely invalidating it
  // by comparison would revive it when the text is restored.
  const lost =
    chosen !== null &&
    (currentRow < 0 || (chosen.by === "match" && !rows[currentRow].ranges))
  if (lost) {
    setChosen(null)
    setMoved("")
  }
  const currentKey = lost ? null : (chosen?.key ?? null)
  const narrowed = pattern !== null || (matcher !== null && search.onlyMatching)
  // Once filtered again (by the button or any other operation), forget the removed filter.
  if (cleared && narrowed) setCleared(null)
  const around: Around =
    currentKey === null ? null : narrowed ? "show" : cleared ? "back" : null
  // Position among the matching lines (-1 if the current line is not a match).
  const current = currentRow >= 0 ? matches.indexOf(currentRow) : -1
  // Indexes of the restart divider lines.
  const restarts = useMemo(
    () =>
      rows.flatMap((row, at) =>
        lines[row.at].divider?.kind === "restart" ? [at] : [],
      ),
    [rows, lines],
  )

  // Selected range (indexes into lines). Start and end do not change even if lines are hidden by
  // the filter.
  const range = useMemo(() => {
    if (picked === null || picked.from === null) return null
    const from = lines.findIndex((line) => line.key === picked.from)
    const to = lines.findIndex((line) => line.key === picked.to)
    return from < 0 || to < 0
      ? null
      : ([Math.min(from, to), Math.max(from, to)] as const)
  }, [picked, lines])
  const inRange = (at: number) =>
    range !== null && at >= range[0] && at <= range[1]
  // Lines to copy are those within the range that are currently on screen. Dividers are not counted
  // as lines.
  const pickedRows = range === null ? [] : rows.filter((row) => inRange(row.at))
  const pickedCount = pickedRows.filter((row) => !lines[row.at].divider).length

  // Frame holding the line elements. The order of its elements is the same as rows.
  const list = useRef<HTMLDivElement>(null)
  const rowElements = () =>
    (list.current?.children ?? []) as ArrayLike<HTMLElement>

  // Whether the end is being viewed. Recorded on every scroll. While reading back, do not scroll
  // even when lines arrive.
  const atEnd = useRef(place === null)
  // scrollTop after the UI moved it itself. Distinguishes subsequent scroll notifications from the
  // user's scrolling.
  const placed = useRef<number | null>(null)
  // Last known scrollTop.
  const known = useRef(0)
  // While not scrolling to the end, the line whose position is kept, and its position on screen
  // (from the top of the frame).
  const anchor = useRef<LogPlace | null>(place)
  // Lines drawn last. Used to find the neighbor of the anchor line when it disappears.
  const drawn = useRef(rows)
  const drawnOnly = useRef(search.onlyMatching)
  // Whether to center the current line on the next render.
  const centering = useRef(false)
  // Choices that determine line height and count as of the last render. If unchanged, only arrived
  // and discarded lines changed.
  const shape = JSON.stringify([
    options.timestamps,
    options.wrap,
    options.separators,
    // When name lengths change, the height of wrapped lines also changes.
    nameOf && names?.label,
    search.onlyMatching && [applied],
    pattern,
  ])
  const drawnShape = useRef(shape)
  const drawnSession = useRef(session)
  const drawnByRow = useRef(byRow)

  // Height left blank at the start of the list. Leaving blank the height of lines discarded at the
  // limit while reading back keeps the position of the line being read, without writing scrollTop.
  // WebKit may paint a frame with shrunken content before the rewritten scrollTop, so text appears
  // to jitter while lines keep arriving.
  const gap = () => Number.parseFloat(list.current?.style.paddingTop ?? "") || 0
  const setGap = (height: number) => {
    if (list.current && height !== gap())
      list.current.style.paddingTop = height > 0 ? `${height}px` : ""
  }

  // Whether the end is being followed.
  const following = () => options.autoScroll && atEnd.current && !fromTime
  // Height of the frame when last moved by itself.
  const sized = useRef(0)

  const scrollTo = (top: number) => {
    if (!box.current) return
    box.current.scrollTop = top
    // It stops at the edge, so read the value after writing.
    known.current = box.current.scrollTop
    placed.current = known.current
    sized.current = box.current.clientHeight
  }

  // Once scrolled up to where the blank height is visible, close it and put the first line at the
  // top.
  const closeGap = () => {
    if (!box.current || box.current.scrollTop >= gap()) return
    setGap(0)
    scrollTo(0)
  }

  // Decide the anchor line for keeping the position. Look through candidates in order, and if none
  // is visible, use the first visible line. Do not change it while there are no lines (0 lines due
  // to filtering), so that it can return to the line being read when lines come back.
  const pickAnchor = (candidates: readonly number[]) => {
    const element = box.current
    const elements = rowElements()
    if (!element || elements.length !== rows.length || rows.length === 0) return
    const { scrollTop, clientHeight } = element
    const at =
      candidates.find(
        (row) =>
          row >= 0 &&
          elements[row].offsetTop < scrollTop + clientHeight &&
          elements[row].offsetTop + elements[row].offsetHeight > scrollTop,
      ) ?? rowAt(elements, scrollTop)
    anchor.current = {
      key: rows[at].key,
      offset: elements[at].offsetTop - scrollTop,
    }
  }

  const onScroll = (event: React.UIEvent<HTMLElement>) => {
    const element = event.currentTarget
    known.current = element.scrollTop
    if (known.current === placed.current) return
    // When the frame height changes, WebKit may move it to keep the reading position. Treating that
    // as the user's scrolling would stop following.
    if (following() && element.clientHeight !== sized.current) {
      scrollTo(element.scrollHeight)
      return
    }
    placed.current = null
    closeGap()
    hold()
    atEnd.current =
      element.scrollHeight - element.scrollTop - element.clientHeight <=
      NEAR_END_PX
    pickAnchor([currentRow])
  }

  // Center the line in the frame. For a line taller than the frame, center the first matching word.
  const center = (at: number) => {
    const element = box.current
    const row = rowElements()[at]
    if (!element || !row) return
    const target =
      row.offsetHeight > element.clientHeight
        ? (row.querySelector("mark") ?? row)
        : row
    scrollTo(
      target.offsetTop - (element.clientHeight - target.offsetHeight) / 2,
    )
    closeGap()
  }

  // Clearing the selection or a failure disappearing removes the pressed button from the screen.
  // Move focus to the log frame so that selecting can continue.
  const clearButton = useRef<HTMLButtonElement>(null)
  useFocusFallback(clearButton, picked !== null, box)
  const retryButton = useRef<HTMLButtonElement>(null)
  useFocusFallback(retryButton, error !== "", box)
  const patternButton = useRef<HTMLButtonElement>(null)
  useFocusFallback(patternButton, pattern !== null, box)
  // Choosing a shape removes the whole table, so move to the log frame.
  const pickedPattern = useRef(false)
  useLayoutEffect(() => {
    if (counting || !pickedPattern.current) return
    pickedPattern.current = false
    box.current?.focus({ preventScroll: true })
  }, [counting])

  // Make the line current and announce which line it is.
  const select = (at: number, by: Current["by"], label: string) => {
    setChosen({ key: rows[at].key, by })
    const body =
      by === "divider"
        ? shown[rows[at].at].text
        : stripControlSequences(lines[rows[at].at].text)
    setMoved(`${label}: ${spoken(body)}`)
  }
  // Keeping the current line centered, remove the filter to show surrounding lines, or restore the
  // removed filter.
  const toggleAround = () => {
    if (around === null) return
    centering.current = true
    setMoved(
      around === "show"
        ? "Filter cleared, showing all lines around this one"
        : "Filtered again",
    )
    if (around === "show") {
      setCleared({ onlyMatching: search.onlyMatching, pattern })
      setPattern(null)
      if (search.onlyMatching)
        onSearchChange({ ...search, onlyMatching: false })
      return
    }
    setPattern(cleared?.pattern ?? null)
    if (cleared?.onlyMatching) onSearchChange({ ...search, onlyMatching: true })
  }
  const matchLabel = (at: number) =>
    `${number(matches.indexOf(at) + 1)} of ${number(matches.length)}`

  // Make the line current and move it into view. As when the user scrolls up, it no longer scrolls
  // to the end.
  const moveTo = (at: number, by: Current["by"], label: string) => {
    const element = box.current
    const row = rowElements()[at]
    if (!element || !row) return
    atEnd.current = false
    select(at, by, label)
    const mark = row.querySelector("mark")
    const target = row.offsetHeight > element.clientHeight ? (mark ?? row) : row
    const { scrollTop, clientHeight } = element
    if (
      target.offsetTop < scrollTop ||
      target.offsetTop + target.offsetHeight > scrollTop + clientHeight
    ) {
      center(at)
    }
    // Remember the current position even when not moved vertically. Otherwise the notification of
    // the horizontal movement below is treated as the user's scrolling, and near the end it goes
    // back to following.
    known.current = element.scrollTop
    placed.current = known.current
    // Without wrapping, the matching word may be off to the side.
    if (mark) {
      const { scrollLeft, clientWidth } = element
      if (
        mark.offsetLeft < scrollLeft ||
        mark.offsetLeft + mark.offsetWidth > scrollLeft + clientWidth
      ) {
        element.scrollLeft =
          mark.offsetLeft - Math.max(0, clientWidth - mark.offsetWidth) / 2
      }
    }
    pickAnchor([at])
  }

  // Moves to the previous or next restart divider. From the current line if there is one; otherwise
  // the nearest divider above the visible bottom edge.
  const moveDivider = (step: 1 | -1) => {
    const element = box.current
    if (!element) return
    const target = nextMatch(
      restarts,
      currentRow,
      step,
      rowAt(rowElements(), element.scrollTop + element.clientHeight - 1),
    )
    if (target !== null)
      moveTo(
        target,
        "divider",
        `Restart ${restarts.indexOf(target) + 1} of ${restarts.length}`,
      )
  }

  // Makes the line where the margin was pressed the start or end of the range.
  const pickRow = (y: number, extend: boolean) => {
    const at = rowAt(rowElements(), y)
    if (at < 0) return
    const { key } = rows[at]
    setCopied(null)
    setCopyError("")
    setPicked((now) => ({
      lines: now?.lines ?? lines,
      from: extend ? (now?.from ?? key) : key,
      to: key,
    }))
  }

  // Selects a range with keys. If nothing is selected, select the current line (or the first
  // visible line if none); if selected, move the end. If the end is hidden by the filter, move to
  // the nearest on-screen line in the direction of travel from there.
  const extendRange = (step: 1 | -1) => {
    const element = box.current
    if (!element) return
    const elements = rowElements()
    const end = picked ? lines.findIndex((line) => line.key === picked.to) : -1
    // If there is no line in the direction of travel, the end stays (-1 if the end is also hidden).
    const beyond =
      step > 0
        ? rows.findIndex((row) => row.at > end)
        : rows.filter((row) => row.at < end).length - 1
    const at =
      end >= 0
        ? beyond >= 0
          ? beyond
          : rows.findIndex((row) => row.at === end)
        : currentRow >= 0
          ? currentRow
          : rowAt(elements, element.scrollTop)
    const row = elements[at]
    if (at < 0 || !row) return
    const { key } = rows[at]
    setCopied(null)
    setCopyError("")
    setPicked((now) => ({
      lines: now?.lines ?? lines,
      from: end >= 0 ? (now?.from ?? key) : key,
      to: key,
    }))
    // Move so that the end is visible.
    const bottom = row.offsetTop + row.offsetHeight - element.clientHeight
    const top =
      row.offsetTop < element.scrollTop
        ? row.offsetTop
        : bottom > element.scrollTop
          ? bottom
          : null
    if (top === null) return
    atEnd.current = false
    scrollTo(top)
    pickAnchor([at])
  }

  const pending = useRef<Pending | null>(null)
  const act = (action: Pending) => {
    if (action.kind === "divider") moveDivider(action.step)
    else if (action.kind === "pick") pickRow(action.y, action.extend)
    else if (action.kind === "extend") extendRange(action.step)
    else if (action.kind === "dock") {
      // Divider lines such as events are recreated at their destination, so do not use them as the
      // position anchor.
      const element = box.current
      const elements = rowElements()
      const top = element ? rowAt(elements, element.scrollTop) : -1
      const at = rows.findIndex(
        (row, index) => index >= top && !lines[row.at].divider,
      )
      dock?.onSelect(
        following() || !element || top < 0 || at < 0
          ? null
          : {
              key: rows[at].key,
              offset: elements[at].offsetTop - element.scrollTop,
            },
      )
    } else {
      const at = rows.findIndex((row) => row.key === action.key)
      if (at >= 0) moveTo(at, "time", action.label)
    }
  }
  // Operations that need line elements. If there are none yet, do it after drawing them.
  const request = (action: Pending) => {
    if (byRow) act(action)
    else {
      pending.current = action
      setRowsUsed(true)
    }
  }

  // Movement pressed while the text is not yet applied to the log. Move just once after it is
  // applied.
  const pendingMove = useRef<1 | -1 | null>(null)
  const move = (step: 1 | -1) => {
    // While the table is shown, there are no lines.
    if (counting) return
    if (applied !== search.text) {
      pendingMove.current = step
      setApplied(search.text)
      return
    }
    const element = box.current
    if (!element) return
    const target = nextMatch(
      matches,
      currentRow,
      step,
      rowAt(rowElements(), element.scrollTop + element.clientHeight - 1),
    )
    if (target !== null) moveTo(target, "match", matchLabel(target))
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: when lines are added or removed, and when the size changes because wrapping, rules, or what is prefixed changed, scroll to the end if the end was being viewed, otherwise keep the position of the line being read
  useLayoutEffect(() => {
    // When the lines become empty (when the Pod or container was reselected), scroll to the end and
    // follow from the next line. When reading from a time, read from the start.
    const renewed = drawnSession.current !== session
    drawnSession.current = session
    if (lines.length === 0 || renewed) {
      atEnd.current = !fromTime
      anchor.current = null
    }
    const element = box.current
    // While hidden there is no layout, so do not measure.
    if (!element || !active || counting) return
    const before = drawn.current
    drawn.current = rows
    const filtered =
      centering.current || drawnOnly.current !== search.onlyMatching
    centering.current = false
    drawnOnly.current = search.onlyMatching
    const reshaped = drawnShape.current !== shape
    drawnShape.current = shape
    const follows = following()
    if (reshaped || follows) setGap(0)
    const { scrollTop, scrollHeight, clientHeight } = element
    // Whether the user moved it and the notification has not arrived yet. Does not include stopping
    // at the edge because content shrank.
    const moved =
      scrollTop !== known.current &&
      known.current <= scrollHeight - clientHeight
    if (filtered && currentRow >= 0) {
      // When the filter is toggled, center the current line so that its surroundings can be read.
      // If the end was being followed and the end is still visible after filtering, keep following.
      // When the filter is removed, stop so that the surrounding lines do not flow away. However,
      // if all lines fit in the frame, do not stop, because scrolling cannot return to following.
      center(currentRow)
      const below = scrollHeight - element.scrollTop - clientHeight
      atEnd.current &&= search.onlyMatching
        ? below <= NEAR_END_PX
        : scrollHeight <= clientHeight
    } else if (follows) {
      scrollTo(scrollHeight)
    } else if (renewed && fromTime) {
      scrollTo(0)
    } else {
      const from = anchor.current
      // The render that switched to line-by-line rendering. The whole content is replaced, so if
      // layout is computed midway through the replacement, the position returns to the start. Line
      // heights do not change, so restore the previous position.
      const switched = byRow && !drawnByRow.current && from === null
      const key = from && survivor(before, rows, from.key)
      const row =
        rowElements()[rows.findIndex((candidate) => candidate.key === key)]
      let top = switched ? known.current : scrollTop
      if (from && row) {
        top =
          row.offsetTop - from.offset + (moved ? scrollTop - known.current : 0)
        // Absorb the lines' movement with the blank height at the start. If it cannot be absorbed,
        // or the blank area is visible, close it and adjust with scrollTop.
        const kept = moved ? scrollTop : known.current
        const wanted = gap() + kept - top
        const height = !reshaped && wanted >= 0 && wanted <= kept ? wanted : 0
        top += height - gap()
        setGap(height)
      }
      if (top !== scrollTop) element.scrollTop = top
      known.current = element.scrollTop
      // The notification for the user's own movement is handled as usual.
      placed.current = moved && !switched ? null : known.current
      if (key !== null && from) from.key = key
    }
    drawnByRow.current = byRow
    if (byRow) {
      const kept = anchor.current?.key
      pickAnchor([currentRow, rows.findIndex((row) => row.key === kept)])
    }
  }, [
    rows,
    shown,
    byRow,
    active,
    counting,
    session,
    search.onlyMatching,
    options.wrap,
    options.separators,
  ])

  // Once line elements are no longer needed and the end is being followed, switch back to blocks.
  // While body text is selected, wait, because the selection would be lost.
  const rowsIdle =
    rowsUsed && !needsRows && chosen === null && !displaying && !counting
  // biome-ignore lint/correctness/useExhaustiveDependencies: check when lines arrive
  useEffect(() => {
    if (
      rowsIdle &&
      options.autoScroll &&
      atEnd.current &&
      pending.current === null &&
      window.getSelection()?.isCollapsed !== false
    ) {
      setRowsUsed(false)
      // The next time a change divider arrives, switch to line-by-line rendering again before
      // showing it.
      setChangesReady(false)
    }
  }, [received])

  // When the frame height changes because notice lines are added or removed or the pane width
  // changes, also scroll to the end if the end is being followed.
  const stick = useRef(() => {})
  useEffect(() => {
    stick.current = () => {
      if (active && !counting && following())
        scrollTo(box.current?.scrollHeight ?? 0)
    }
  })
  useEffect(() => {
    // The test environment (jsdom) has no ResizeObserver.
    if (!box.current || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => stick.current())
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])

  // While body text is selected, wait, because changing the rendering would lose the selection.
  useLayoutEffect(() => {
    if (!marksChanges || changesReady) return
    if (byRow) setChangesReady(true)
    else if (window.getSelection()?.isCollapsed !== false) setRowsUsed(true)
  })

  // Placed after the position-keeping effect, so that it moves after the line elements are drawn
  // and the position is decided.
  // biome-ignore lint/correctness/useExhaustiveDependencies: do only once, when the line elements exist
  useLayoutEffect(() => {
    const action = pending.current
    if (action === null || !byRow) return
    pending.current = null
    act(action)
  }, [byRow])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the pending movement is done only once, when the text has been applied to the log
  useLayoutEffect(() => {
    const step = pendingMove.current
    pendingMove.current = null
    if (step !== null) move(step)
  }, [applied])

  // When Auto-scroll is turned on, scroll to the end wherever the user was reading and resume
  // following. If there is a place to show at first render, show it as is.
  const scrolledFor = useRef(place === null ? null : options.autoScroll)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only when toggled
  useLayoutEffect(() => {
    if (scrolledFor.current === options.autoScroll) return
    scrolledFor.current = options.autoScroll
    if (box.current && options.autoScroll && !fromTime) {
      scrollTo(box.current.scrollHeight)
      atEnd.current = true
    }
  }, [options.autoScroll])

  // Pressing a matching line makes it current. Auto-scroll to the end is not stopped.
  const onRowClick = (event: React.MouseEvent) => {
    // Do not change it when text was selected.
    if (matcher === null || window.getSelection()?.isCollapsed === false) return
    const elements = Array.from(rowElements())
    const at = elements.findIndex((row) => row.contains(event.target as Node))
    if (at < 0 || !rows[at].ranges) return
    select(at, "match", matchLabel(at))
    pickAnchor([at])
  }

  // Copy. Line times are given in UTC regardless of the on-screen time zone, and the body is the
  // same prefix as on screen with control sequences removed.
  const copy = async () => {
    const entries = pickedRows.map((row) => ({
      line: lines[row.at],
      shown: shown[row.at],
    }))
    const distinct = (of: (source: LogSource) => string) => [
      ...new Set(entries.map(({ line }) => of(line.source))),
    ]
    const text = logExcerpt({
      context: contextName,
      namespaces: distinct(({ namespace }) => namespace),
      // Workload change dividers belong to no Pod.
      pods: distinct(({ pod }) => pod).filter(Boolean),
      // Events belong to a Pod and have no container.
      containers: distinct(({ container }) => container).filter(Boolean),
      previous,
      filter: matcher && search.onlyMatching ? applied : null,
      pattern,
      missed: entries.some(
        ({ line }) => line.divider?.kind === "restart" && line.divider.missed,
      ),
      lines: entries.map(({ line, shown }) => ({
        time: line.time,
        divider: line.divider !== undefined,
        text: shown.prefix + stripControlSequences(shown.text),
      })),
    })
    setCopyError("")
    setCopied(null)
    try {
      await onCopy(text)
      setCopied(pickedCount)
    } catch (cause) {
      setCopyError(`Could not copy to the clipboard: ${errorText(cause)}`)
    }
  }

  // Lines counted per shape. Only the search filter is applied, not the shape filter.
  const counted = useMemo(
    () =>
      counting && matcher && search.onlyMatching
        ? lines.filter((line) => matcher(line))
        : lines,
    [counting, lines, matcher, search.onlyMatching],
  )

  // The bar chart counts the lines on screen (while filtered to matching lines or lines of the same
  // shape, that number of lines).
  const bars = useMemo(
    () =>
      logBars(
        rows.map((row) => lines[row.at]),
        ({ source }) => names?.of(source) ?? "",
      ),
    [rows, lines, names],
  )

  // Of the workloads being followed together, those with matching lines.
  const matched = useMemo(
    () => new Set(matches.map((at) => lines[rows[at].at].source.group)),
    [matches, rows, lines],
  )
  const readRange = readRangeNote({
    dropped,
    hasBars: bars !== null,
    previous,
    unit: !names
      ? null
      : containerSet?.value && containers.length > 1
        ? "container"
        : "pod",
    workloads,
    timeOf: (time) =>
      options.timestamps === "utc"
        ? `${time.slice(11, 19)}Z`
        : localTimeWithOffset(time).slice(11, 19),
  })
  const unreadPods = unreadPodsNote(workloads)
  const alsoFollowing = alsoFollowingNote(
    workloads,
    reading.value === "latest" ? "following" : "reading",
  )
  // Sentence saying the target was narrowed. After reading from a time, merged into one item with
  // the range sentence.
  const ranged = read !== null && read.readAt !== null
  const targets = [
    !alsoFollowing && followNote,
    defaultMissing && missingDefaultNote(defaultContainer, container),
  ]
    .filter(Boolean)
    .join("\n")
  // While filtering by shape, lines of other shapes are not examined, so do not say there are no
  // matches.
  const unmatched =
    matcher && pattern === null ? noMatchNote(workloads, matched) : ""
  // For a previous run, the read count notice shows 0. Nothing will arrive later either, so do not
  // write "yet".
  const silent = reading.value === "latest" ? noLinesNote(workloads) : ""
  // Add the date to times that are not today.
  const clock = (time: string) => {
    const utc = options.timestamps === "utc"
    const today = new Date().toISOString()
    const day = (utc ? today : localTime(today)).slice(0, 10)
    const text = utc ? time.replace("T", " ") : localTimeWithOffset(time)
    return `${text.slice(0, 10) === day ? "" : `${text.slice(0, 10)} `}${text.slice(11, 19)}${utc ? "Z" : ""}`
  }
  const scrolls = options.autoScroll && !fromTime
  // Notices below the bar. From the third one on they are collapsed, so put the result of the
  // user's own operation first, then order by importance (cannot read, cannot read right now,
  // target narrowed, range read).
  const notes = [
    copyError && { id: "copy", tone: "failed", text: copyError },
    fromTime && startError && { id: "start", tone: "failed", text: startError },
    ...(save ? saveNotes(save) : []),
    ...(wait ? waitNotes(wait, clock, fixed !== undefined) : []),
    podChoice?.error && {
      id: "pods",
      tone: "failed",
      text: podChoice.error,
    },
    unreadPods && { id: "workload-pods", tone: "failed", text: unreadPods },
    error && { id: "error", tone: "failed", text: error },
    eventsError && { id: "events", tone: "failed", text: eventsError },
    reconnecting &&
      !signInRequired && {
        id: "reconnecting",
        tone: "muted",
        text: reconnecting,
        status: true,
      },
    waiting && { id: "waiting", tone: "muted", text: waiting, status: true },
    unmatched && {
      id: "unmatched",
      tone: "muted",
      text: unmatched,
      status: true,
    },
    alsoFollowing && {
      id: "workloads",
      tone: "muted",
      text: [alsoFollowing, coveredNote(workloads), followNote]
        .filter(Boolean)
        .join(". "),
      action: onEditWorkloads && {
        label: "Edit workloads",
        onSelect: onEditWorkloads,
      },
    },
    targets && !ranged && { id: "targets", tone: "muted", text: targets },
    silent && { id: "silent", tone: "muted", text: silent },
    podChoice?.leaderError && {
      id: "leader",
      tone: "muted",
      text: `The leader mark in the pod list may be missing or out of date. Could not read leases: ${podChoice.leaderError}`,
    },
    eventsLimit && { id: "events-limit", tone: "warning", text: eventsLimit },
    ...(read ? rangeNotes(read, clock, targets) : []),
    eventsExpired && {
      id: "events-expired",
      tone: "muted",
      text: "The cluster keeps events for a limited time only, so older ones may be missing.",
    },
    // It says the same thing in every reading mode, so put it last.
    !fromTime &&
      status !== "idle" && {
        id: "read",
        tone: "muted",
        text: readRange,
        status: true,
      },
  ].filter(Boolean) as Note[]
  // Whether there are only unobtrusive notices. Collapsed in the bottom area of a low window.
  // Failures, warnings, and notices with actions are not collapsed.
  const quiet =
    notes.length > 0 &&
    notes.every(({ tone, action }) => tone === "muted" && !action)

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      {/* The bottom area is low, so lay them out in one tier while the width suffices. */}
      <div className={fixed ? "flex flex-wrap border-b" : "border-b"}>
        <div
          className={`flex flex-wrap items-center gap-2 px-3 pt-1.5 ${fixed ? "min-w-0 flex-[3_1_28rem]" : ""}`}
        >
          {fixed ?? (
            <>
              <LogTargets
                podChoice={podChoice}
                containers={containers}
                ephemeralContainers={ephemeralContainers}
                container={container}
                defaultContainer={defaultContainer}
                containerSet={containerSet}
                onContainerChange={onContainerChange}
                onEditWorkloads={onEditWorkloads}
              />
              <LogReadingChoice
                value={reading.value}
                previousAvailable={reading.previousAvailable}
                withoutStart={reading.withoutStart}
                utc={options.timestamps === "utc"}
                text={startText}
                invalid={startError !== ""}
                canRead={reading.canRead}
                onChange={reading.onChange}
                onTextChange={(text) => {
                  setStartText(text)
                  reading.onTextChange?.(text)
                  setStartError("")
                }}
                onRead={readFrom}
              />
            </>
          )}
          {fixed && quiet && (
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={notesOpen}
              className="hidden [@media(height<45rem)]:inline-flex"
              onClick={() => setNotesOpen(!notesOpen)}
            >
              {notesOpen ? "Hide notes" : plural(notes.length, "note")}
            </Button>
          )}
          {/* The notice while selecting is shown within this row. Adding a row below the bar
              would push the log down and shift the line pressed next. Set the width basis to 0
              so that wrapping does not change with the notice length. It is shown even when only
              dividers are selected and when all selected lines are hidden by the filter, because
              new lines are stopped. When packed into one tier and while the time input is shown,
              to avoid an empty row, leave room for Clear only when there is something to show. */}
          <div
            className={`flex min-h-7 flex-1 basis-0 items-center justify-end gap-2 ${
              !fromTime && !fixed
                ? "min-w-56 @max-[36rem]:min-w-44"
                : picked || error || status === "streaming"
                  ? "min-w-20"
                  : "min-w-0"
            }`}
          >
            {/* Inserted together with its content it might not be announced, so keep the element
                always present. role="status" is used by the notice line below. */}
            <span
              aria-live="polite"
              title={
                picked
                  ? "New lines are not shown until you clear the selection (Esc)"
                  : undefined
              }
              // When narrow, wrap into two lines without changing the row height.
              className="min-w-0 truncate text-sm @max-[36rem]:line-clamp-2 @max-[36rem]:text-xs @max-[36rem]:leading-3.5 @max-[36rem]:whitespace-normal"
            >
              {picked === null
                ? ""
                : copied !== null
                  ? `Copied ${plural(copied, "line")}`
                  : `${plural(pickedCount, "line")} selected, new lines on hold`}
            </span>
            {picked && (
              <Button
                ref={clearButton}
                size="xs"
                variant="outline"
                onClick={clearPicked}
              >
                Clear
              </Button>
            )}
            {status !== "idle" && (
              <span
                // When narrow, while lines are selected and new lines are stopped, give the place
                // to the sentence saying they are stopped.
                className={`shrink-0 text-sm text-muted-foreground ${picked ? "@max-[36rem]:hidden" : ""}`}
              >
                {statusText(
                  status,
                  previous && error ? "latest" : reading.value,
                  signInRequired,
                )}
              </span>
            )}
            {/* While showing together, one Pod ending in failure does not make it ended, so show
                it based on whether there is a reason. */}
            {error && (
              <Button
                ref={retryButton}
                size="xs"
                variant="outline"
                title={
                  fromTime
                    ? read?.readAt === null
                      ? "Read again from the start time"
                      : "Read again from where the logs stopped"
                    : "Follow the logs again for the pods and containers that failed"
                }
                onClick={onRetry}
              >
                Retry
              </Button>
            )}
          </div>
        </div>
        <div
          className={`flex flex-wrap items-start gap-2 px-3 py-1.5 ${fixed ? "flex-[1_1_44rem]" : ""}`}
        >
          <LogSearchBar
            text={search.text}
            hints={queryHints(search.text, "log")}
            count={
              matcher !== null &&
              search.text !== "" &&
              lines.length > 0 &&
              !counting
                ? {
                    position: current >= 0 ? current + 1 : null,
                    matches: matches.length,
                    searched,
                  }
                : null
            }
            settled={applied === search.text}
            moved={moved}
            onlyMatching={search.onlyMatching}
            active={active}
            os={os}
            onTextChange={(text) => {
              setMoved("")
              setCleared(null)
              onSearchChange({ ...search, text })
            }}
            onMove={move}
            onOnlyMatchingChange={(onlyMatching) =>
              onSearchChange({ ...search, onlyMatching })
            }
            onFocus={() => setRowsUsed(true)}
          />
          {pattern !== null && (
            <Button
              ref={patternButton}
              size="xs"
              variant="secondary"
              className="max-w-56"
              title={pattern}
              aria-label={`Clear the pattern filter: ${pattern || "(empty line)"}`}
              onClick={() => setPattern(null)}
            >
              <span className="truncate">
                Pattern: {pattern || "(empty line)"}
              </span>
              <CloseIcon />
            </Button>
          )}
          <fieldset aria-label="Show" className="flex gap-1">
            {(
              [
                [false, "Lines", "Show the log lines"],
                [true, "Patterns", "Group similar lines and count them"],
              ] as const
            ).map(([value, label, title]) => (
              <Button
                key={label}
                size="xs"
                variant={counting === value ? "secondary" : "outline"}
                aria-pressed={counting === value}
                title={title}
                className={
                  counting === value ? undefined : "text-muted-foreground"
                }
                onClick={() => setCounting(value)}
              >
                {label}
              </Button>
            ))}
          </fieldset>
          {restarts.length > 0 && !counting && (
            <div className="flex min-h-7 items-center gap-1">
              {/* To leave width for the search count, make the appearance just the mark and the
                  number. */}
              <span
                title={plural(restarts.length, "restart")}
                className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
              >
                <RestartIcon className="size-3.5" />
                <span aria-hidden="true">{number(restarts.length)}</span>
                <span className="sr-only">
                  {plural(restarts.length, "restart")}
                </span>
              </span>
              {(
                [
                  [-1, "Previous restart", ArrowUpIcon],
                  [1, "Next restart", ArrowDownIcon],
                ] as const
              ).map(([step, label, Icon]) => (
                <Tooltip key={step} content={label}>
                  <Button
                    size="icon-xs"
                    variant="outline"
                    aria-label={label}
                    onClick={() => request({ kind: "divider", step })}
                  >
                    <Icon />
                  </Button>
                </Tooltip>
              ))}
            </div>
          )}
          {/* When width is short, move the three together to the next line. Even when the search
              box becomes two lines, match the height of the first line. */}
          <div className="flex min-h-7 items-center gap-2">
            <Button
              size="xs"
              variant={scrolls ? "secondary" : "outline"}
              aria-pressed={scrolls}
              disabled={fromTime}
              // Show the reason even while disabled.
              focusableWhenDisabled
              title={
                fromTime
                  ? "Logs read from a time do not follow new lines"
                  : "Scroll to the newest line as lines arrive"
              }
              className={scrolls ? undefined : "text-muted-foreground"}
              onClick={() =>
                onOptionsChange({ ...options, autoScroll: !options.autoScroll })
              }
            >
              Auto-scroll
            </Button>
            <LogDisplayOptions
              options={options}
              namesLabel={names?.label ?? null}
              onOpenChange={(open) => {
                setDisplaying(open)
                if (open) setRowsUsed(true)
              }}
              onChange={onOptionsChange}
            />
            <EntryMenu
              label="More log actions"
              icon={<MoreIcon />}
              variant="ghost"
              entries={[
                ...(dock
                  ? [
                      {
                        id: "dock",
                        label: "Move to bottom panel",
                        disabled: dock.disabled,
                        select: () => request({ kind: "dock" }),
                      },
                    ]
                  : []),
                {
                  id: "copy",
                  label: "Copy with source",
                  disabled:
                    pickedCount > 0
                      ? null
                      : picked
                        ? "The selection has no visible log lines."
                        : "Click the left margin or press Shift+Down in the log to select lines.",
                  select: () => void copy(),
                },
                ...(onSave
                  ? [
                      {
                        id: "save",
                        label: "Save to file…",
                        disabled:
                          save?.status === "running"
                            ? "Logs are being saved."
                            : canSave
                              ? null
                              : "There are no logs to save.",
                        select: onSave,
                      },
                    ]
                  : []),
                {
                  id: "filter",
                  label:
                    selected && term
                      ? `Only lines with "${selected.length > MAX_TERM ? `${selected.slice(0, MAX_TERM)}…` : selected}"`
                      : "Only lines with selected text",
                  disabled: !selected
                    ? "Select text in a log line first."
                    : selected.includes("\n")
                      ? "Select text within one line."
                      : term === null
                        ? "The search cannot express this text."
                        : null,
                  select: () => {
                    if (term !== null)
                      onSearchChange({ text: term, onlyMatching: true })
                  },
                },
                ...(wait
                  ? [
                      {
                        id: "wait",
                        label: "Notify on text…",
                        disabled: wait.disabled,
                        select: () => setChoosingWait(true),
                      },
                    ]
                  : []),
                ...(onExplainForbidden
                  ? [
                      {
                        id: "forbidden",
                        label: "Explain a Forbidden message…",
                        select: () => onExplainForbidden(selected),
                      },
                    ]
                  : []),
                ...(picked
                  ? [
                      {
                        id: "clear",
                        label: "Clear selection",
                        select: clearPicked,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        </div>
      </div>
      {wait && choosingWait && (
        <LogWaitForm
          disabled={wait.disabled}
          onStart={wait.start}
          onClose={() => {
            setChoosingWait(false)
            box.current?.focus({ preventScroll: true })
          }}
        />
      )}
      <div
        className={
          fixed && quiet && !notesOpen
            ? "[@media(height<45rem)]:hidden"
            : "contents"
        }
      >
        <NoteLines notes={notes} />
      </div>
      {/* In a low window, leave enough height in the bottom area for lines to be visible. */}
      <div className={fixed ? "[@media(height<45rem)]:hidden" : "contents"}>
        {bars && !counting && (
          <LogBarRow
            {...bars}
            time={options.timestamps}
            perPod={names !== null}
            matching={
              pattern !== null || (matcher !== null && search.onlyMatching)
            }
            dropped={dropped}
            onPick={(key, from) =>
              request({ kind: "line", key, label: `First line of ${from}` })
            }
          />
        )}
      </div>
      {picked && <SheetCancel element={box} onCancel={clearPicked} />}
      {counting && (
        <LogPatterns
          lines={counted}
          matching={matcher !== null && search.onlyMatching}
          timeOf={clock}
          onPick={(pattern) => {
            pickedPattern.current = true
            // Keep the position of the line being read even after the pattern is removed.
            setRowsUsed(true)
            setPattern(pattern)
            setCounting(false)
          }}
        />
      )}
      {/* Hidden rather than removed while the table is shown, to keep the reading position. */}
      <div className={counting ? "hidden" : "flex min-h-0 flex-1"}>
        {/* Margin for selecting a range of lines. Placed outside the scrolling frame so that it
            does not overlap the body even when scrolled horizontally. With the keyboard, use
            Shift+Up/Down in the log frame. */}
        <div
          aria-hidden="true"
          data-slot="log-margin"
          className="w-3 shrink-0 cursor-pointer border-r bg-muted"
          onMouseDown={(event) => {
            // Keep body text from being selected when Shift-pressing to set the end.
            event.preventDefault()
            window.getSelection()?.removeAllRanges()
            box.current?.focus({ preventScroll: true })
          }}
          onClick={(event) => {
            const element = box.current
            if (!element || shown.length === 0) return
            const y =
              event.clientY -
              element.getBoundingClientRect().top +
              element.scrollTop
            request({ kind: "pick", y, extend: event.shiftKey })
          }}
          onWheel={(event) => {
            if (!box.current) return
            hold()
            box.current.scrollTop += event.deltaY
          }}
        />
        <pre
          ref={box}
          onScroll={onScroll}
          onClick={onRowClick}
          onMouseDown={() => setSelected("")}
          // Smooth scrolling can stop before the first scroll notification, so start waiting at the
          // time of the moving operation.
          onWheel={hold}
          onKeyDown={(event) => {
            // Enter pressed on a button inside a line is received by that button.
            if (
              around !== null &&
              !event.repeat &&
              event.target === event.currentTarget &&
              matchesKey("logs.context", event)
            ) {
              event.preventDefault()
              toggleAround()
              return
            }
            const step = matchesKey("logs.extendUp", event)
              ? -1
              : matchesKey("logs.extendDown", event)
                ? 1
                : null
            // While body text is selected, extend the browser selection.
            if (
              step !== null &&
              shown.length > 0 &&
              window.getSelection()?.isCollapsed !== false
            ) {
              event.preventDefault()
              request({ kind: "extend", step })
              return
            }
            hold()
          }}
          role="log"
          // The whole text is replaced every time a line arrives, so announcing it would re-read
          // the long body.
          aria-live="off"
          aria-label="Logs"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
          tabIndex={0}
          // relative makes a line's offsetTop the position within this frame. leading-4 makes the
          // line height exactly 16px (the text-xs line height does not divide evenly, and measuring
          // with integer offsetTop when lines are discarded is off by 1px). While rendering line by
          // line we keep the position ourselves, so that it is not moved twice with the browser's
          // correction (which some WebViews do not support).
          className={`relative min-h-0 min-w-0 flex-1 overflow-auto ${fixed ? "py-1.5" : "py-3"} pr-3 font-mono text-xs leading-4 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring ${
            options.wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre"
          } ${byRow ? "[overflow-anchor:none]" : ""} ${byRow && rows.length > 0 ? "" : "pl-1"}`}
        >
          {fromTime && !read ? (
            "Enter a start time, then select Read"
          ) : shown.length === 0 ? (
            // If other workloads are also followed, we are waiting for their lines.
            podChoice && !podChoice.pods?.length && workloads.length === 0 ? (
              // When it could not be read, show only the reason given above, because we cannot say
              // there are no Pods.
              podChoice.error ? null : podChoice.pods ? (
                "No pods found for this resource"
              ) : (
                <Loading label="Loading pods…" />
              )
            ) : fromTime && status === "streaming" ? (
              <Loading label="Reading logs…" />
            ) : status === "ended" ? (
              // When nothing could be read from the time, show only the reason given above.
              read && !ranged ? null : (
                "No log lines"
              )
            ) : status === "streaming" || status === "reconnecting" ? (
              // Following becomes streaming before the response arrives. Do not say there are no
              // lines while nothing has been read.
              <Loading
                label={previous ? "Reading logs…" : "Waiting for log lines…"}
              />
            ) : (
              "No log lines yet"
            )
          ) : byRow ? (
            rows.length === 0 ? (
              "No matching lines"
            ) : (
              // Without wrapping, extend the rules and the current line background to the width of
              // the longest line. The left margin is here rather than on the frame, because whether
              // frame padding is included in the sticky reference may differ between WebViews.
              <div
                ref={list}
                className={`pl-1 ${options.wrap ? "" : "w-max min-w-full"}`}
              >
                {rows.map((row) => (
                  <LogRow
                    // Keying by position would rewrite every line each time the first one is
                    // discarded at the limit.
                    key={row.key}
                    {...shown[row.at]}
                    ranges={row.ranges}
                    current={row.key === currentKey}
                    picked={inRange(row.at)}
                    separator={options.separators}
                    operation={operationOf(lines[row.at])}
                    onShowOperation={onShowOperation}
                    around={row.key === currentKey ? around : null}
                    onAround={row.key === currentKey ? toggleAround : undefined}
                  />
                ))}
              </div>
            )
          ) : (
            // Without wrapping, make every block the width of the longest line.
            <div className={options.wrap ? undefined : "w-max min-w-full"}>
              {chunks.map(({ key, text }) => (
                <LogChunk key={key} text={text} />
              ))}
            </div>
          )}
          {read && read.readAt !== null && (
            // Placed at the end of the read lines. Outside the line list, so it does not enter line
            // indexes or position calculations.
            <div className="flex items-center gap-2 pt-2 pl-1 font-sans whitespace-normal">
              <Button
                size="xs"
                variant="outline"
                disabled={read.reading !== null}
                // Keep focus even when disabled while reading.
                focusableWhenDisabled
                onClick={onReadNext}
              >
                Read next
              </Button>
              {read.reading === "next" && (
                <Loading className="text-xs" label="Reading the next lines…" />
              )}
              <span role="status" className="text-xs text-muted-foreground">
                {read.empty
                  ? `No newer lines as of ${clock(new Date(read.readAt).toISOString())}`
                  : ""}
              </span>
            </div>
          )}
        </pre>
      </div>
    </div>
  )
}
