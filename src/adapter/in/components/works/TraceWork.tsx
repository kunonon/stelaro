import { daySeconds } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { TraceForm } from "@/adapter/in/components/TraceForm"
import { TraceStages } from "@/adapter/in/components/TraceStages"
import { ConnectionTestSection } from "@/adapter/in/components/works/ConnectionTestSection"
import type { TraceWork as Work } from "@/adapter/in/hooks/useTraceWork"
import { traceSummary } from "@/domain/connection-trace"

// The result of tracing through the configuration from a Pod to the destination. Actual traffic
// results go in a section with a different heading.
export function TraceWork({ work }: { work: Work }) {
  const { trace: result, loading, error, openRelated } = work
  return (
    <div className="flex flex-col gap-5 text-sm">
      <TraceForm
        label="Destination"
        placeholder="http://api:8080"
        hint="Paste an address from an error message. User names, passwords, paths, and queries are removed."
        text={work.text}
        problem={work.problem}
        loading={loading}
        onTextChange={work.onTextChange}
        onTrace={work.onTrace}
      />
      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">From the configuration</h3>
        <p className="text-muted-foreground">
          This is worked out from the configuration. Nothing is sent to the
          destination. Service meshes, policies other than NetworkPolicy, and
          whether the network plugin enforces policies are not checked.
        </p>
        {loading && <Loading label="Reading the configuration…" />}
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {error}
          </p>
        )}
        {/* A live region inserted later is often not announced, so the element is always present */}
        <div role="status" className="empty:sr-only">
          {result && !loading && (
            <>
              <p className="wrap-anywhere text-muted-foreground">
                {`${result.destination}, read at ${daySeconds(result.readAt, Date.now())}.`}
                {result.outdated &&
                  " The destination above was changed after this."}
              </p>
              <p className="font-medium">{traceSummary(result.stages)}</p>
            </>
          )}
        </div>
        {result && !loading && (
          <TraceStages
            label="Trace connection"
            stages={result.stages}
            stuck={result.stuck}
            openRelated={openRelated}
          />
        )}
      </section>
      <ConnectionTestSection test={work.test} />
    </div>
  )
}
