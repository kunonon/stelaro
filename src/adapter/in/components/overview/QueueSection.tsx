import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import type { KueueQueueSection } from "@/adapter/in/hooks/useKueueQueue"

// The Kueue wait. The whole section appears only when the Job's Workload is found, and when showing
// that it is being read or why it could not be read.
export function QueueSection({
  workload,
  clusterQueue,
  position,
  error,
  loading,
  readAt,
}: KueueQueueSection) {
  const fields: [string, string][] = workload
    ? [
        ["LocalQueue", workload.localQueue || "—"],
        ["ClusterQueue", clusterQueue || "—"],
        ["State", workload.state],
        ...(position ? [["Position", position] as [string, string]] : []),
      ]
    : []
  return (
    <OverviewSection
      id="queue"
      title="Queue"
      summary={workload?.state}
      readAt={readAt}
      initiallyOpen
      error={error && `Can't read the Kueue Workload: ${error}`}
    >
      {loading && <Loading label="Reading the Kueue Workload…" />}
      {workload && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {fields.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
          {workload.conditions.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1">
              {workload.conditions.map(({ type, status, reason, message }) => (
                <li key={type} className="break-words">
                  {type}: {status}
                  {reason && ` (${reason})`}
                  {message && (
                    <div className="text-muted-foreground">{message}</div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </OverviewSection>
  )
}
