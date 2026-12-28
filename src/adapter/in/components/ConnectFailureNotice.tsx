import { AuthOutput } from "@/adapter/in/components/AuthOutput"
import type { LinkQuestion } from "@/adapter/in/hooks/useLinkQuestion"
import type { ClientCertificate } from "@/domain/certificate"
import {
  type ConnectFailure,
  type ConnectStage,
  connectAdvice,
} from "@/domain/connect-failure"
import { errorMessage, errorText } from "@/domain/error-text"

const STAGES: Record<ConnectStage, string> = {
  authCommand: "Stopped at: Auth command",
  dns: "Stopped at: DNS",
  tcp: "Stopped at: TCP",
  tls: "Stopped at: TLS",
  apiServer: "Stopped at: API server",
  unknown: "Could not determine where it stopped",
}

// Failure of connect and reconnect. Shows the stage where it stopped, the original text, guidance
// for the stage, and the last few lines of the authentication command.
export function ConnectFailureNotice({
  failure,
  certificate,
  now,
  link,
  prefix = "",
  reconnect = false,
}: {
  failure: ConnectFailure
  // Client certificate this connection uses.
  certificate: ClientCertificate | null
  now: number
  link: LinkQuestion
  // Word put before the original text.
  prefix?: string
  // Whether a connected tab failed to reconnect.
  reconnect?: boolean
}) {
  const advice = connectAdvice(failure, certificate, now, reconnect)
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm">
      {/* Standard error text is long and contains operable things, so only the reason and
          guidance are announced. */}
      <div role="alert" className="flex flex-col gap-1 wrap-anywhere">
        {failure.stage !== null && (
          <p className="font-medium text-destructive">
            {STAGES[failure.stage]}
          </p>
        )}
        <p className="text-destructive">
          {prefix === ""
            ? errorText(failure.message)
            : `${prefix}${errorMessage(failure.message)}`}
        </p>
        {advice.map((line) => (
          <p key={line} className="text-foreground">
            {line}
          </p>
        ))}
      </div>
      {failure.output !== null && (
        <AuthOutput text={failure.output} link={link} />
      )}
    </div>
  )
}
