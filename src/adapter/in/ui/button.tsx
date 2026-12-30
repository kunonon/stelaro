import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cn } from "cn"
import type * as React from "react"

const base =
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

// The sink while pressed and the per-variant hover color are applied only while pressable (see
// Button).
const pressed = "active:not-aria-[haspopup]:translate-y-px"

const variants = {
  default: {
    style: "bg-primary text-primary-foreground",
    hover: "hover:bg-primary/80",
  },
  // The dark resting fill (dark:bg-field/30) has higher specificity through :is(.dark *) and comes
  // later, so
  // dark: is also added to the hover and open backgrounds to make them win.
  outline: {
    style:
      "border-border bg-background aria-expanded:bg-selected aria-expanded:text-foreground dark:border-input dark:bg-field/30 dark:aria-expanded:bg-selected",
    hover:
      "hover:bg-hover hover:text-foreground dark:hover:bg-hover aria-expanded:hover:bg-selected-hover dark:aria-expanded:hover:bg-selected-hover",
  },
  // Used to show selected and pressed states. Darker than when the neighboring ghost and outline
  // are hovered.
  secondary: {
    style: "bg-selected text-foreground",
    hover: "hover:bg-selected-hover",
  },
  // While open or pressed, uses the selected background, and hovering does not weaken it.
  ghost: {
    style:
      "aria-expanded:bg-selected aria-expanded:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground",
    hover:
      "hover:bg-hover hover:text-foreground aria-expanded:hover:bg-selected-hover aria-pressed:hover:bg-selected-hover",
  },
  // Also placed on the confirmation band (destructive/10). The text at rest and on hover is dark
  // enough to keep 4.5 to 1 even on the band.
  // Darkening the background further breaks the text, so hover is told apart by the border (dark
  // stays at the same strength as at rest).
  destructive: {
    style:
      "bg-destructive/10 text-destructive focus-visible:border-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40",
    hover:
      "hover:border-destructive hover:bg-destructive/16 dark:hover:bg-destructive/20",
  },
  // A text link placed inside a sentence. It has no background and is underlined so as not to rely
  // on color alone. Use it with size="text".
  // The text size has no border, so focus is dark enough to be told apart by the ring alone.
  link: {
    style:
      "underline decoration-muted-foreground underline-offset-4 focus-visible:ring-ring",
    hover: "hover:decoration-foreground hover:decoration-2",
  },
}

const sizes = {
  default: "h-8 gap-1.5 px-2.5",
  xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
  sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] [&_svg:not([class*='size-'])]:size-3.5",
  "icon-xs":
    "size-6 rounded-[min(var(--radius-md),10px)] [&_svg:not([class*='size-'])]:size-3",
  "icon-sm": "size-7 rounded-[min(var(--radius-md),12px)]",
  // Same height and weight as the surrounding sentence, and long names wrap.
  text: "h-auto justify-start rounded-sm border-0 text-left font-normal whitespace-normal wrap-anywhere select-text",
}

// props are only the standard attributes of the button element and the variant / size /
// focusableWhenDisabled this component defines.
// Exposing Base UI's props type as is would let the screen side depend on Base UI-specific props.
function Button({
  className,
  variant = "default",
  size = "default",
  focusableWhenDisabled,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: keyof typeof variants
  size?: keyof typeof sizes
  // Accepts focus and pointer even while unpressable (to show the reason in a tooltip).
  focusableWhenDisabled?: boolean
}) {
  // In this state the disabled attribute is not set, so :disabled rules do not apply. Removes the
  // hover and sink that make it look pressable.
  const inert = focusableWhenDisabled && props.disabled
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(
        base,
        variants[variant].style,
        !inert && [variants[variant].hover, pressed],
        sizes[size],
        className,
      )}
      focusableWhenDisabled={focusableWhenDisabled}
      {...props}
    />
  )
}

export { Button }
