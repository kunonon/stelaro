import {
  CENTER_SCREENS,
  type CenterScreen,
} from "@/adapter/in/components/center-screens"
import { Button } from "@/adapter/in/ui/button"

const SCREENS = Object.keys(CENTER_SCREENS) as CenterScreen[]

// Rows at the top of the left list for choosing a center screen.
export function CenterScreenList({
  selected,
  onSelect,
}: {
  // Screen shown. null if the list is shown.
  selected: CenterScreen | null
  onSelect: (screen: CenterScreen) => void
}) {
  return (
    <div className="px-2 pt-2">
      {SCREENS.map((screen) => {
        const { label, Icon } = CENTER_SCREENS[screen]
        const current = screen === selected
        return (
          <Button
            key={screen}
            variant={current ? "secondary" : "ghost"}
            size="sm"
            className="w-full justify-start"
            aria-current={current ? "page" : undefined}
            onClick={() => onSelect(screen)}
          >
            <Icon />
            {label}
          </Button>
        )
      })}
    </div>
  )
}
