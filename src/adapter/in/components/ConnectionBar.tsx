import {
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react"
import { ClusterMark } from "@/adapter/in/components/ClusterMark"
import {
  ConnectionMenu,
  type ConnectionMenuContent,
} from "@/adapter/in/components/ConnectionMenu"
import { MARK_BANDS, type Mark } from "@/adapter/in/components/cluster-mark"
import type { ReconnectState } from "@/adapter/in/hooks/useTabs"
import { Button } from "@/adapter/in/ui/button"
import { CheckIcon, ReconnectIcon, WarningIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import type { CredentialProblem } from "@/domain/cluster"
import { errorText } from "@/domain/error-text"
import { type ServerVersion, shortVersion } from "@/domain/server-version"

// Description of the Reconnect button.
const RECONNECT_HINT =
  "Get new credentials from the kubeconfig for this tab. Runs the same auth command that was shown when this tab connected. Terminals and transfers keep the old credentials. Port forwards use the new ones for new connections, and running logs use them when they next reconnect."

// How long "Reconnected" is shown after a successful reconnect.
const RECONNECTED_MS = 4000

// Connection row. From the left: leading (back and forward), the connection name (menu button),
// version, status text, status (refresh state), Reconnect, and children (readonly switch).
// Attention is drawn only when the credentials are unusable (the API server rejects with 401, or
// the authentication command failed and requests are halted). In that case, show the status text
// and give the button a label and warning color. Normally it is a quiet icon button. The
// reconnecting state and the reason for a failure are shown in the bar below the row (App). The row
// height does not change with state.
export function ConnectionBar({
  title,
  connectionId,
  version = null,
  reconnect,
  problem,
  certificateWarning,
  onReconnect,
  reconnectRef,
  menu,
  mark = null,
  writable = false,
  leading,
  status,
  children,
}: {
  // Connection name (full text).
  title: string
  connectionId: string
  // Version of the API server. null if unknown.
  version?: ServerVersion | null
  reconnect: ReconnectState
  // Reason the credentials are unusable. null if usable.
  problem: CredentialProblem | null
  // Notice when the client certificate has under 30 days left or has expired. null if none.
  certificateWarning: { expired: boolean; text: string } | null
  onReconnect: () => void
  // Reconnect button. The parent receives it to move focus after the bar's Cancel and Dismiss.
  reconnectRef?: Ref<HTMLButtonElement>
  // Menu opened by pressing the connection name, and the content of Connection Details.
  menu: ConnectionMenuContent
  // Mark attached to the connection. null if none.
  mark?: Mark | null
  // Whether writing is possible. For a marked connection, the whole row becomes a band in the mark
  // color.
  writable?: boolean
  // What is placed left of the connection name.
  leading?: ReactNode
  // What is placed between the status text and Reconnect.
  status?: ReactNode
  children?: ReactNode
}) {
  const hintId = useId()
  // ID of the connection showing "Reconnected". There is one row in App, and switching tabs puts
  // another connection's value into it, so show it only when the count advanced on the same
  // connection, and clear it when the connection changes.
  const [reconnected, setReconnected] = useState<string | null>(null)
  const seen = useRef({ connectionId, count: reconnect.count })
  useEffect(() => {
    const previous = seen.current
    seen.current = { connectionId, count: reconnect.count }
    if (previous.connectionId !== connectionId) {
      setReconnected(null)
      return
    }
    if (reconnect.count <= previous.count) return
    setReconnected(connectionId)
    const timer = setTimeout(() => setReconnected(null), RECONNECTED_MS)
    return () => clearTimeout(timer)
  }, [connectionId, reconnect.count])
  const { pending } = reconnect
  const warned = problem !== null
  // Only while a marked connection is Writable, make the row a band in the mark color.
  const band = mark && writable ? MARK_BANDS[mark.color] : ""
  // While the credentials are rejected, give certificate expiry as a candidate reason, not as a
  // separate notice.
  const reason =
    problem?.kind === "signInRequired"
      ? problem.reason
      : problem !== null && certificateWarning?.expired
        ? `${certificateWarning.text}, which may be the cause`
        : null
  // When the next reconnect starts, clear the previous success notice, so that it is not shown
  // alongside the failure bar and the next success rewrites status and is announced.
  useEffect(() => {
    if (pending) setReconnected(null)
  }, [pending])
  // Do not show the previous connection's notice on the render right after switching connections.
  const showReconnected = reconnected === connectionId
  return (
    // Tell screen readers too which connection the two buttons affect.
    // biome-ignore lint/a11y/useSemanticElements: a group of actions that affect the connection, not a form control (fieldset)
    <div
      role="group"
      aria-label="Connection"
      className={`flex h-10 shrink-0 items-center gap-2 border-b px-3 ${band}`}
    >
      {leading}
      <div
        // When shown alongside a long reason, reserve the connection name width first so that it
        // stays readable which connection it is, and give the rest to the reason. With a mark tag
        // too, narrow it so that width remains for the reason as well. If that is still not enough,
        // shrink the connection name before it overlaps the status text. The version does not
        // shrink, so make the minimum width long enough for the version and the start of the
        // connection name.
        className={`flex items-center gap-2 text-sm text-muted-foreground ${reason === null ? `${mark ? "min-w-28" : "min-w-32"} flex-1` : `min-w-28 ${mark ? "max-w-1/3" : "max-w-1/2"}`}`}
      >
        <ConnectionMenu title={title} connectionId={connectionId} {...menu} />
        {version && (
          <span className="shrink-0" title={version.gitVersion}>
            <span className="sr-only">Kubernetes </span>
            {shortVersion(version)}
          </span>
        )}
      </div>
      {mark && (
        <ClusterMark mark={mark} writable={writable} className="shrink-0" />
      )}
      {warned ? (
        <div
          className={`flex min-w-min items-center gap-2 text-sm ${reason === null ? "" : "flex-1"}`}
        >
          <p
            role="alert"
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-warning"
          >
            <WarningIcon className="size-4" />
            {problem?.kind === "signInRequired"
              ? "Sign-in required"
              : "Credentials rejected (401 Unauthorized)"}
          </p>
          {/* Fit the reason on one line and give the full text in the Reconnect description
              (readable by keyboard and screen reader too). The list failure notice also
              announces the same reason, so it is not put in an alert. */}
          {reason !== null && (
            <p
              // Grow the width from 0 so that the length of the reason does not push out the status
              // text and tag.
              className="w-0 flex-1 truncate text-muted-foreground"
              title={errorText(reason)}
            >
              {errorText(reason)}
            </p>
          )}
        </div>
      ) : (
        showReconnected && (
          // The announcement is conveyed by the status below.
          <p
            aria-hidden="true"
            className="flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap text-success"
          >
            <CheckIcon className="size-4" />
            Reconnected
          </p>
        )
      )}
      {!warned && certificateWarning !== null && (
        <p
          className={`flex min-w-0 shrink items-center gap-1.5 text-sm ${certificateWarning.expired ? "text-destructive" : "text-warning"}`}
          title={certificateWarning.text}
        >
          <WarningIcon className="size-4 shrink-0" />
          <span className="truncate">{certificateWarning.text}</span>
        </p>
      )}
      {/* Live regions inserted later are often not announced, so always render the element and
          switch only its content. */}
      <span role="status" className="sr-only">
        {showReconnected ? "Reconnected" : ""}
      </span>
      {status}
      {/* Use the same button element in every state, keeping focus after it is pressed and while
          reconnecting. The content of a Tooltip is not conveyed to assistive technology, so also
          link the description with aria-describedby. */}
      <Tooltip
        className="break-words whitespace-pre-line"
        content={`${reason === null ? "" : `${problem?.kind === "signInRequired" ? "Sign-in required" : "Credentials rejected"}: ${reason}\n\n`}Reconnect: ${RECONNECT_HINT}`}
      >
        <Button
          ref={reconnectRef}
          variant={warned ? "outline" : "ghost"}
          size={warned ? "sm" : "icon-sm"}
          // In the form without text, give the name with aria-label.
          aria-label={
            warned ? undefined : pending ? "Reconnecting…" : "Reconnect"
          }
          aria-describedby={hintId}
          disabled={pending}
          focusableWhenDisabled
          onClick={onReconnect}
          // The outline hover turns the text to foreground, so keep the warning color. On the band
          // in the mark color, the ratio between the hover background and the warning color is
          // insufficient, so do not lighten the border and let the text turn to foreground.
          className={
            warned
              ? `text-warning ${band ? "border-warning dark:border-warning" : "border-warning/70 hover:text-warning dark:border-warning/70"}`
              : "text-muted-foreground"
          }
        >
          {pending ? (
            // In the form with text, match the size of the other icons.
            <Spinner className={warned ? "size-3.5" : undefined} />
          ) : warned ? (
            <WarningIcon />
          ) : (
            <ReconnectIcon />
          )}
          {warned && (pending ? "Reconnecting…" : "Reconnect")}
        </Button>
      </Tooltip>
      <span id={hintId} className="sr-only">
        {reason === null
          ? RECONNECT_HINT
          : `${errorText(reason)}. ${RECONNECT_HINT}`}
      </span>
      {children}
    </div>
  )
}
