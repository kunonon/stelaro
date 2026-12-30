import { type ComponentProps, useRef } from "react"
import {
  type SheetEscape,
  SheetEscapeContext,
} from "@/adapter/in/ui/sheet-escape"

// A frame that receives Escape pressed inside it, outside a Sheet. It cancels from the most
// recently shown, one at a time (useSheetEscape),
// and even with nothing to cancel, does not close an open Sheet (data-captures-escape).
export function EscapeScope(props: ComponentProps<"div">) {
  const escapes = useRef<SheetEscape[]>([])
  return (
    <SheetEscapeContext value={escapes}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: receive only Escape pressed on elements inside */}
      <div
        data-captures-escape=""
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return
          // Do not use the Escape that cancels Japanese input conversion.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          ;[...escapes.current]
            .reverse()
            .find(({ element }) => !element.current?.closest("[hidden]"))
            ?.cancel()
        }}
        {...props}
      />
    </SheetEscapeContext>
  )
}
