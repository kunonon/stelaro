import { useRef, useState } from "react"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { useOverflow } from "@/adapter/in/ui/overflow"
import { plural } from "@/domain/plural"

export interface Note {
  id: string
  // failed means could not be read, warning means only partly, muted is an unobtrusive notice.
  tone: "failed" | "warning" | "muted"
  text: string
  // Button to the right of a notice. Added only when there is a next step that can be taken on the
  // spot.
  action?: { label: string; onSelect: () => void; disabled?: boolean }
  // Tell assistive technology that it arrived (role="status"). failed announces even without this.
  status?: true
  // Sentence added to a copied table. Writes only why the rows shown are not everything, excluding
  // on-screen operation guidance. Not added if absent.
  source?: string
}

const TONES: Record<Note["tone"], string> = {
  failed: "text-destructive",
  warning: "text-warning",
  muted: "text-muted-foreground",
}

// Number of lines shown at once.
const SHOWN = 2

// Text of one item. So that long text does not take the place of the table below, limit it to three
// and a half lines and scroll inside (the half line shows there is more).
function NoteText({ note }: { note: Note }) {
  const [element, setElement] = useState<HTMLParagraphElement | null>(null)
  const { top, bottom } = useOverflow(element)
  return (
    <p
      ref={setElement}
      role={
        note.tone === "failed" ? "alert" : note.status ? "status" : undefined
      }
      // Make it readable by keyboard only while it overflows.
      tabIndex={top || bottom ? 0 : undefined}
      className={`-mx-1 max-h-14 min-w-0 flex-1 overflow-y-auto px-1 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring ${TONES[note.tone]}`}
    >
      {/* Per-Pod reasons are listed on separate lines. */}
      <span className="block break-words whitespace-pre-line">{note.text}</span>
    </p>
  )
}

// Notice lines above lists, search results, and logs. below is for placing them underneath rather
// than above. Pass them in order of importance. From the third on they are collapsed into "2 more
// notes".
export function NoteLines({
  notes,
  below = false,
}: {
  notes: Note[]
  below?: boolean
}) {
  const [open, setOpen] = useState(false)
  const lines = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const hidden = notes.length - SHOWN
  // Close when nothing is left to collapse. The next time they increase, start from 2 lines again.
  if (open && hidden <= 0) setOpen(false)
  useFocusFallback(more, hidden > 0, lines)
  // Some buttons change along with the whole notice when pressed (Stop disappears once searching
  // finishes, and so on). When one disappears, move focus to the notice list.
  const actions = useRef<HTMLButtonElement>(null)
  const shown = notes.slice(0, open ? undefined : SHOWN)
  useFocusFallback(
    actions,
    shown.some(({ action }) => action !== undefined),
    lines,
  )
  return (
    // Placed even without notices. It is the destination when a focused button disappears with its
    // notice. Even with everything opened, the height is at most half so that the table below stays
    // visible.
    <div
      ref={lines}
      tabIndex={open ? 0 : -1}
      className={
        open
          ? "max-h-1/2 shrink-0 overflow-y-auto outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
          : "shrink-0"
      }
    >
      {shown.map((note, at) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: do not recreate the button on the second line even when notices are replaced
          key={at}
          className={`flex items-start gap-3 px-3 py-1 text-xs ${below ? "border-t" : "border-b"}`}
        >
          <NoteText key={note.id} note={note} />
          {note.action && (
            <Button
              ref={actions}
              variant="outline"
              size="xs"
              className="-my-0.5 shrink-0"
              disabled={note.action.disabled}
              focusableWhenDisabled
              onClick={note.action.onSelect}
            >
              {note.action.label}
            </Button>
          )}
          {/* Put it at the right end of the second line so that the button position is the same
              open or closed. */}
          {at === SHOWN - 1 && hidden > 0 && (
            <Button
              ref={more}
              variant="ghost"
              size="xs"
              // Do not increase the height of the notice line.
              className="-my-1 shrink-0"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {plural(hidden, "more note")}
              <ChevronDownIcon
                className={`transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
              />
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}
