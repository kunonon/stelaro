import type { ComponentProps, RefObject } from "react"
import {
  exceptText,
  KEY_NAMES,
  PLACE_NAMES,
} from "@/adapter/in/components/key-names"
import { keyLabel, keyLabels, keyText } from "@/adapter/in/components/key-text"
import { Button } from "@/adapter/in/ui/button"
import { ShortcutsIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { KEYS, type KeyId, type KeyOs, type KeyPlace } from "@/domain/keys"

const IDS = Object.keys(KEYS) as KeyId[]
const PLACES = Object.keys(PLACE_NAMES) as KeyPlace[]

// Button that opens the list of keys. The content is built from the key assignment table.
export function Shortcuts({
  os,
  open,
  onOpenChange,
  onClosed,
  finalFocus,
  buttonRef,
}: {
  os: KeyOs | null
  // Held by the parent because it also opens by key and from the menu.
  open: boolean
  onOpenChange: (open: boolean) => void
  // Called when the closing animation finishes.
  onClosed: () => void
  finalFocus: ComponentProps<typeof Popover>["finalFocus"]
  buttonRef: RefObject<HTMLButtonElement | null>
}) {
  return (
    <Popover
      label={KEY_NAMES["app.shortcuts"]}
      align="end"
      className="w-[min(26rem,90vw)] gap-3 p-3"
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      finalFocus={finalFocus}
      trigger={
        <Tooltip
          content={`${KEY_NAMES["app.shortcuts"]} (${keyLabel("app.shortcuts", os)})`}
          disabled={open}
        >
          <Button
            ref={buttonRef}
            variant="ghost"
            size="icon-sm"
            aria-label={KEY_NAMES["app.shortcuts"]}
            aria-keyshortcuts={keyText("app.shortcuts", os)}
          >
            <ShortcutsIcon />
          </Button>
        </Tooltip>
      }
    >
      <h2 className="font-medium">{KEY_NAMES["app.shortcuts"]}</h2>
      {PLACES.map((place) => (
        <ShortcutGroup key={place} place={place} os={os} />
      ))}
    </Popover>
  )
}

function ShortcutGroup({ place, os }: { place: KeyPlace; os: KeyOs | null }) {
  // Do not show operations not assigned on that OS.
  const rows = IDS.filter((id) => KEYS[id].place === place)
    .map((id) => ({ id, keys: keyLabels(id, os) }))
    .filter(({ keys }) => keys.length > 0)
  if (rows.length === 0) return null
  return (
    <section aria-label={PLACE_NAMES[place]}>
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">
        {PLACE_NAMES[place]}
      </h3>
      <dl className="flex flex-col gap-1">
        {rows.map(({ id, keys }) => {
          const except = exceptText(KEYS[id].except)
          return (
            <div key={id} className="flex items-baseline justify-between gap-4">
              <dt className="min-w-0">
                {KEY_NAMES[id]}
                {except && (
                  <span className="block text-xs text-muted-foreground">
                    {except}
                  </span>
                )}
              </dt>
              <dd className="flex shrink-0 gap-1">
                {keys.map((key) => (
                  <kbd key={key} className="rounded border px-1.5 text-xs">
                    {key}
                  </kbd>
                ))}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
