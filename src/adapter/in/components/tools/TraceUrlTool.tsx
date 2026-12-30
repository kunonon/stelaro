import { daySeconds } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { TraceForm } from "@/adapter/in/components/TraceForm"
import { TraceStages } from "@/adapter/in/components/TraceStages"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { UrlTraceValue } from "@/adapter/in/hooks/useUrlTrace"
import { traceSummary } from "@/domain/connection-trace"

// The result of tracing through the configuration from the rule receiving the URL to the Service,
// endpoints and certificate
export function TraceUrlTool({
  trace,
  openRelated,
}: {
  trace: UrlTraceValue
  openRelated: OpenRelated
}) {
  const { result, loading, error } = trace
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-4 text-sm">
      <TraceForm
        label="URL"
        placeholder="https://shop.example.com/cart"
        hint="User names, passwords, and queries are removed. Without http:// or https://, both are checked."
        text={trace.text}
        problem={trace.problem}
        loading={loading}
        onTextChange={trace.onTextChange}
        onTrace={trace.onTrace}
      />
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>
          This is worked out from the configuration. Nothing is sent to the
          destination.
        </p>
        <p>Whether this address leads to this cluster is not checked.</p>
        <p>
          Network policies are not checked here. Only Ingress and HTTPRoute are
          read, not GRPCRoute, TCPRoute, Traefik IngressRoute, or Istio
          VirtualService.
        </p>
      </div>
      {loading && <Loading label="Reading the configuration…" />}
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div role="status" className="empty:sr-only">
        {result && !loading && (
          <>
            <p className="wrap-anywhere text-muted-foreground">
              {`${result.url}, read at ${daySeconds(result.readAt, Date.now())}.`}
              {result.outdated && " The URL above was changed after this."}
            </p>
            {result.found > 1 && (
              <p>{`${result.found} entry points could receive this URL. Which one receives it depends on the scheme and on where the address leads.`}</p>
            )}
            {result.entries.length === 1 && (
              <p className="font-medium">
                {traceSummary(result.entries[0].stages)}
              </p>
            )}
          </>
        )}
      </div>
      {result && !loading && result.notes.length > 0 && (
        <div className="flex flex-col gap-1 text-warning">
          {result.notes.map((note) => (
            <p key={note} className="wrap-anywhere">
              {note}
            </p>
          ))}
        </div>
      )}
      {result &&
        !loading &&
        result.entries.map(({ key, title, stages, stuck }) => (
          <section key={key} className="flex flex-col gap-2">
            <h3 className="font-semibold wrap-anywhere">{title}</h3>
            {result.entries.length > 1 && (
              <p className="font-medium">{traceSummary(stages)}</p>
            )}
            <TraceStages
              label={title}
              stages={stages}
              stuck={stuck}
              openRelated={openRelated}
            />
          </section>
        ))}
    </div>
  )
}
