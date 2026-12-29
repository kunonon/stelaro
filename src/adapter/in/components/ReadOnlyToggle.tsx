import { type Ref, useId } from "react"
import {
  deadlineText,
  leftText,
} from "@/adapter/in/components/write-access-time"
import { Button } from "@/adapter/in/ui/button"
import { LockIcon, LockOpenIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { scopeNamespace, type WriteAccess } from "@/domain/write-access"

interface ReadOnlyToggleProps {
  access: WriteAccess
  // Current time. Used to render the remaining duration.
  now: number
  // While the readonly value could not be read. Both directions are blocked.
  locked: boolean
  // Whether a switch request is in progress.
  pending: boolean
  onChange: (readOnly: boolean) => void
  // Where focus moves when the expiry bar disappears.
  buttonRef?: Ref<HTMLButtonElement>
}

// The readonly toggle of the selected tab. While readonly, operations that change the cluster
// cannot be done from that tab. Each press toggles it. The state is shown by color (green while
// readonly, red while the cluster can be changed), the shape of the lock, and wording (Read-only
// while readonly; while changeable, Writable with the limited scope and remaining time). The
// accessible name is the same as the visible wording, so that voice control can press it by the
// visible words.
export function ReadOnlyToggle({
  access,
  now,
  locked,
  pending,
  onChange,
  buttonRef,
}: ReadOnlyToggleProps) {
  const hintId = useId()
  const readOnly = access.kind === "readOnly"
  const namespace = scopeNamespace(access)
  const until = access.kind === "writable" ? access.until : null
  const hint = locked
    ? "The read-only state could not be read, so tabs stay read-only."
    : readOnly
      ? "This tab is read-only. Kubernetes objects cannot be changed from this tab. Port forwards and downloads still work. Click to allow changes in this tab."
      : `${
          namespace === null
            ? "This tab can change the cluster."
            : `This tab can change only namespace ${namespace}. Commands run in a shell are not limited to it.`
        }${
          until === null
            ? ""
            : ` It becomes read-only ${deadlineText(until, now)}.`
        } Click to make this tab read-only.`
  const disabled = pending || locked
  // While it cannot be pressed, the color does not change on hover (do not make it look pressable).
  const hoverable = !disabled
  return (
    <>
      {/* Tooltip content is not conveyed to assistive technology, so also link the same text
          with aria-describedby. */}
      <Tooltip content={hint}>
        <Button
          ref={buttonRef}
          variant={readOnly ? "ghost" : "destructive"}
          size="sm"
          aria-describedby={hintId}
          disabled={disabled}
          // Keep it focusable even when it cannot be pressed, so that the Tooltip with the reason
          // also opens on focus.
          focusableWhenDisabled
          onClick={() => onChange(!readOnly)}
          // Button has no variant for green, so decide the color here only while readonly.
          className={`gap-2 rounded-lg px-2 text-sm font-medium ${
            readOnly
              ? `bg-success/10 text-success dark:bg-success/20 ${
                  hoverable
                    ? "hover:bg-success/20 hover:text-success dark:hover:bg-success/30"
                    : ""
                }`
              : ""
          }`}
        >
          {readOnly ? (
            <LockIcon className="size-4" />
          ) : (
            <LockOpenIcon className="size-4" />
          )}
          {readOnly ? (
            "Read-only"
          ) : (
            <span className="flex min-w-0 whitespace-pre">
              Writable
              {namespace !== null && (
                <>
                  {": "}
                  <span className="max-w-40 truncate">{namespace}</span>
                </>
              )}
              {until !== null && ` · ${leftText(until, now)}`}
            </span>
          )}
        </Button>
      </Tooltip>
      <span id={hintId} className="sr-only">
        {hint}
      </span>
    </>
  )
}
