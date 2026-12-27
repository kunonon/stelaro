import { Button } from "@/adapter/in/ui/button"
import { BellIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// The "Notify me" button on the terminal row. Press it again to stop.
export function TerminalNotifyButton({
  size,
  notifying,
  onToggle,
}: {
  size: "xs" | "sm"
  notifying: boolean
  onToggle: () => void
}) {
  return (
    <Tooltip content="Notifies you once, while you are not looking at this terminal, on a bell, after 30 seconds without output, or when the terminal closes">
      <Button
        variant={notifying ? "secondary" : "outline"}
        size={size}
        aria-pressed={notifying}
        onClick={onToggle}
      >
        <BellIcon />
        Notify me
      </Button>
    </Tooltip>
  )
}
