import { cn } from "cn"
import type * as React from "react"

// A small dot showing state. The shape also varies so it can be told apart without color:
// ok is a filled circle, progressing a ring, failing a filled square, done a faint circle, idle a
// dotted ring.
const TONES = {
  ok: "rounded-full bg-success",
  progressing: "rounded-full border-2 border-warning",
  failing: "rounded-[2px] bg-destructive",
  done: "rounded-full bg-foreground/25",
  idle: "rounded-full border border-dashed border-foreground/40",
}

// The dot is decoration. Meaning is conveyed by the adjacent text (including sr-only) or the
// parent's aria-label.
// The dot's own title does not reach assistive technology because of aria-hidden.
function StatusDot({
  tone,
  className,
  ...props
}: Omit<React.ComponentProps<"span">, "children"> & {
  tone: keyof typeof TONES
}) {
  return (
    <span
      data-slot="status-dot"
      data-tone={tone}
      aria-hidden="true"
      className={cn("inline-block size-2.5 shrink-0", TONES[tone], className)}
      {...props}
    />
  )
}

export { StatusDot }
