import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { BackendsTable } from "@/adapter/in/components/overview/BackendsTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { ApiServiceReport } from "@/adapter/in/hooks/useApiService"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { Button } from "@/adapter/in/ui/button"
import { RefreshIcon } from "@/adapter/in/ui/icons"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { API_SERVICE_KIND } from "@/domain/api-service"
import { errorText } from "@/domain/error-text"

function Availability({ report }: { report: ApiServiceReport }) {
  const available = report.apiService?.available
  if (!available) return <p>No Available condition is reported.</p>
  const down = available.status !== "True"
  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-center gap-1.5">
        {down && <StatusDot tone="failing" />}
        <span className={down ? "text-destructive" : undefined}>
          {`Available: ${available.status}${available.reason ? ` (${available.reason})` : ""}`}
        </span>
      </p>
      {available.message && (
        <p className="wrap-anywhere">{available.message}</p>
      )}
      {available.since && (
        <div className="text-muted-foreground">
          <Elapsed at={available.since} verb="changed" />
        </div>
      )}
    </div>
  )
}

function Backend({
  report,
  openRelated,
}: {
  report: ApiServiceReport
  openRelated: OpenRelated
}) {
  const { apiService, backend } = report
  if (!apiService?.service || !backend) return null
  const { namespace, name, port } = apiService.service
  // While the status is not yet written or is Unknown, it cannot be said to be unreachable
  const down = apiService.available?.status === "False"
  const lines = backend.endpoints?.backends ?? []
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Service</h3>
      <p>
        <RelatedLink target={backend.service} openRelated={openRelated}>
          {`${namespace}/${name}:${port}`}
        </RelatedLink>
      </p>
      {backend.state === "missing" && <p>The Service does not exist.</p>}
      {backend.state === "no-port" && (
        <p>{`The Service has no port ${port}.`}</p>
      )}
      {backend.reason && (
        <p className="break-words text-destructive">
          {errorText(backend.reason)}
        </p>
      )}
      {backend.state === "found" && (
        <p>
          {backend.ready === null
            ? "Can't determine how many endpoints are ready."
            : `Ready endpoints: ${backend.ready}`}
        </p>
      )}
      {/* Only the Pod side can be examined, so causes beyond it are not stated */}
      {down && (backend.ready ?? 0) > 0 && (
        <p className="text-warning">
          The pods are ready, but the API server does not reach them. The cause
          is not shown here.
        </p>
      )}
      {lines.length > 0 && (
        <BackendsTable lines={lines} openRelated={openRelated} />
      )}
    </section>
  )
}

// APIService, Service and Pods of an API group that could not be read
export function ApiServiceTool({
  report,
  error,
  loading,
  openRelated,
  onRefresh,
}: {
  // null if not read yet
  report: ApiServiceReport | null
  error: string
  loading: boolean
  openRelated: OpenRelated
  onRefresh: () => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-start gap-5 overflow-auto p-4 text-sm">
      {error && (
        <p role="alert" className="break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {loading && (
        <Loading
          label={report ? "Reading again…" : "Reading the APIService…"}
        />
      )}
      {report && !report.apiService && (
        <p>{`No APIService named ${report.name}.`}</p>
      )}
      {report?.apiService && (
        <>
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">APIService</h3>
            <p>
              <RelatedLink
                target={{
                  group: API_SERVICE_KIND.group,
                  kind: API_SERVICE_KIND.kind,
                  namespace: null,
                  name: report.name,
                }}
                openRelated={openRelated}
              >
                {report.name}
              </RelatedLink>
            </p>
            <Availability report={report} />
            {!report.apiService.service && (
              <p>This group is not served by an aggregated API server.</p>
            )}
          </section>
          <div className="w-full min-w-0">
            <Backend report={report} openRelated={openRelated} />
          </div>
        </>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={loading}
        focusableWhenDisabled
        onClick={onRefresh}
      >
        <RefreshIcon />
        Refresh
      </Button>
    </div>
  )
}
