import { type ComponentProps, useRef } from "react"
import {
  mapPanelHeading,
  useFocusPanelOnRemoval,
} from "@/adapter/in/components/overview/focus-panel"
import { Button } from "@/adapter/in/ui/button"

// A button in the map's right panel that can disappear on a refresh. If removed while focused, move
// to the panel heading.
export function PanelButton(props: Omit<ComponentProps<typeof Button>, "ref">) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button, mapPanelHeading)
  return <Button ref={button} {...props} />
}
