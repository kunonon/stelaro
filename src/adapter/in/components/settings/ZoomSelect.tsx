import { useId } from "react"
import { keyLabel } from "@/adapter/in/components/key-text"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import type { KeyOs } from "@/domain/keys"
import { ZOOM_LEVELS } from "@/domain/zoom"

// The zoom of the whole app
export function ZoomSelect({
  zoom,
  error,
  os,
  onChange,
}: {
  // The zoom currently applied to the screen (percent)
  zoom: number
  // Why it could not be applied. Empty if none.
  error: string
  os: KeyOs | null
  onChange: (zoom: number) => void
}) {
  const id = useId()
  const hintId = useId()
  // A zoom written directly in the settings file that is not among the choices is also shown as
  // selected
  const levels = ZOOM_LEVELS.includes(zoom)
    ? ZOOM_LEVELS
    : [...ZOOM_LEVELS, zoom].sort((a, b) => a - b)
  return (
    <div className="flex items-center justify-between gap-6 rounded-lg border px-4 py-3">
      <div>
        <label htmlFor={id} className="text-sm font-medium">
          Zoom
        </label>
        <div id={hintId} className="text-xs text-muted-foreground">
          <p>
            {`Size of the whole app. ${keyLabel("app.zoomIn", os)}, ${keyLabel("app.zoomOut", os)}, and ${keyLabel("app.zoomReset", os)} change it too, except on the Cluster Map, where they zoom the map.`}
          </p>
          {error && (
            <p className="text-destructive">
              {`Could not change the zoom: ${error}`}
            </p>
          )}
        </div>
      </div>
      <NativeSelect
        id={id}
        size="sm"
        // Does not shrink next to a long description. Shrinking would cut off "100%".
        className="shrink-0"
        aria-describedby={hintId}
        value={zoom}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      >
        {levels.map((level) => (
          <NativeSelectOption key={level} value={level}>
            {`${level}%`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}
