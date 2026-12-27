import { Loading } from "@/adapter/in/components/Loading"
import type { Progress } from "@/adapter/in/hooks/read-scoped"
import { Button } from "@/adapter/in/ui/button"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// Secrets are read only when this is pressed. It is also pressed to re-read the result, so it stays
// after being pressed.
export function CheckSecretsButton({
  label = "Check Secrets",
  shows = "key names and results",
  busy = "Checking Secrets…",
  checking,
  progress = null,
  disabled,
  onCheck,
}: {
  label?: string
  // What is shown on screen after reading. Values are not shown.
  shows?: string
  // The text while reading
  busy?: string
  checking: boolean
  progress?: Progress | null
  disabled?: boolean
  onCheck: () => void
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Tooltip
        content={`Reads the referenced Secrets once. Only ${shows} are shown, never values.`}
      >
        <Button
          variant="outline"
          size="xs"
          disabled={disabled || checking}
          // Focus is not lost even though it is disabled while reading
          focusableWhenDisabled={checking}
          onClick={onCheck}
        >
          {label}
        </Button>
      </Tooltip>
      {checking && <Loading label={busy} progress={progress} />}
    </span>
  )
}
