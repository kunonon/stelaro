import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { isTheme, THEMES, type Theme } from "@/domain/settings"

interface ThemeSelectProps {
  theme: Theme
  onChange: (theme: Theme) => void
}

// The UI names of the color themes. A Record, so that forgetting one after adding a value to domain
// fails the type check.
const THEME_LABELS: Record<Theme, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
}

// The control for choosing the color theme
export function ThemeSelect({ theme, onChange }: ThemeSelectProps) {
  return (
    <NativeSelect
      size="sm"
      aria-label="Theme"
      value={theme}
      onChange={(event) => {
        const next = event.currentTarget.value
        if (isTheme(next)) onChange(next)
      }}
    >
      {THEMES.map((value) => (
        <NativeSelectOption key={value} value={value}>
          {THEME_LABELS[value]}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
}
