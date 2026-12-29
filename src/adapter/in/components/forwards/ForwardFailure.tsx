import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import type { ForwardAttempt } from "@/adapter/in/hooks/usePortForwards"

// The reason shown below a row whose forward could not be started. Only when the local port was in
// use can it be started again with another number.
export function ForwardFailure({
  error,
  onUseFreePort,
  label,
}: Pick<ForwardAttempt, "error" | "onUseFreePort"> & {
  // Which target (svc/api:80). Added so that screen readers can tell apart the buttons in a row.
  label: string
}) {
  if (!error) return null
  return (
    <div className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <p role="alert" className="wrap-anywhere text-destructive">
        {error}
      </p>
      {onUseFreePort && (
        <LeavingButton
          to="row"
          type="button"
          variant="outline"
          size="xs"
          aria-label={`Use a free port for ${label}`}
          onClick={onUseFreePort}
        >
          Use a free port
        </LeavingButton>
      )}
    </div>
  )
}
