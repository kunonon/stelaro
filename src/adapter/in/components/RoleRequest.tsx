import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { Button } from "@/adapter/in/ui/button"

// Role and Binding body for requesting missing permissions. Only copied; the app neither applies
// nor sends it.
export function RoleRequest({
  yaml,
  label,
  onCopy,
}: {
  yaml: string
  // What the body is. Used as the accessible name.
  label: string
  onCopy: (text: string) => Promise<void>
}) {
  const { notice, write } = useCopyNotice(onCopy)
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground">
        Send this to a cluster administrator. Nothing is applied from here.
      </p>
      {/* Make the frame focusable so that it can also be scrolled and read by keyboard. */}
      <section
        aria-label={label}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: to scroll and read the overflowing body with the keyboard
        tabIndex={0}
        className="max-h-80 overflow-auto rounded-md border p-3 outline-none focus-visible:ring-3 focus-visible:ring-ring"
      >
        <pre className="font-mono text-xs select-text">{yaml}</pre>
      </section>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => write(yaml, "Copied")}
        >
          Copy YAML
        </Button>
        {/* Always place the element so that it can be announced. */}
        <span
          role="status"
          className={`min-w-0 text-xs wrap-anywhere ${notice?.failed ? "text-destructive" : "text-muted-foreground"}`}
        >
          {notice?.text}
        </span>
      </div>
    </div>
  )
}
