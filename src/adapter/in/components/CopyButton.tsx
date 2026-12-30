import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon, CopyIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// Copy button next to a value. When pressed, it changes to "Copied" for a short while.
export function CopyButton({
  label,
  text,
  onCopy,
  more = [],
}: {
  // Name of the button ("Copy name").
  label: string
  text: string
  onCopy: (text: string) => Promise<void>
  // Other ways of copying, placed in the adjacent ▾. The result appears in the same place.
  more?: { label: string; text: () => string }[]
}) {
  const { notice, write } = useCopyNotice(onCopy)
  return (
    // Do not change the line height of the value text.
    <span
      data-sheet-skip-focus
      // The failure reason can be long. So as not to squash the adjacent title, shrink and wrap
      // this first.
      className={`-my-1 ml-1 inline-flex items-center align-middle ${
        notice?.failed ? "max-w-full min-w-48 shrink-[9999]" : "shrink-0"
      }`}
    >
      <Tooltip content={label}>
        <Button
          variant="ghost"
          size={notice ? "xs" : "icon-xs"}
          aria-label={label}
          onClick={() => write(text, "Copied")}
        >
          {notice && !notice.failed ? "Copied" : <CopyIcon />}
        </Button>
      </Tooltip>
      {more.length > 0 && (
        <EntryMenu
          label="More ways to copy"
          icon={<ChevronDownIcon className="size-3" />}
          variant="ghost"
          align="start"
          className="w-5"
          entries={more.map((entry) => ({
            id: entry.label,
            label: entry.label,
            select: () => write(entry.text(), "Copied"),
          }))}
        />
      )}
      {/* Announcements go to a region that is always rendered. The failure reason is also shown
          on screen. */}
      <span
        role="status"
        className={
          notice?.failed
            ? "ml-1 min-w-0 text-xs wrap-anywhere text-destructive"
            : "sr-only"
        }
      >
        {notice?.text}
      </span>
    </span>
  )
}
