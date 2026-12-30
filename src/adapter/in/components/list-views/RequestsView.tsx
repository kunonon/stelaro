import { useId } from "react"
import { daySeconds, dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import {
  type AboutUsage,
  UsageNote,
} from "@/adapter/in/components/list-views/UsageNote"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { RequestsViewValue } from "@/adapter/in/hooks/useRequestsView"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { errorText } from "@/domain/error-text"
import { formatAmount } from "@/domain/pod-requests"
import { asOfNote } from "@/domain/read-note"
import {
  type ContainerTotals,
  type RequestResource,
  type RequestSort,
  rangeText,
} from "@/domain/workload-requests"

const RESOURCES: Record<RequestResource, string> = {
  cpu: "CPU",
  memory: "Memory",
}

const SORTS: Record<RequestSort, string> = {
  unused: "Most unused",
  limits: "Closest to limits",
}

const podsText = ({ pods, measured }: ContainerTotals, hasUsage: boolean) => {
  if (pods === null) return "Unknown"
  return hasUsage && measured < pods ? `${measured} of ${pods}` : String(pods)
}

// "Requests" of the workload list. Puts requests and limits next to current usage, per container.
export function RequestsView(
  view: RequestsViewValue & { aboutUsage: AboutUsage },
) {
  const { rows, resource, sort, hasUsage, measuredAt, error } = view
  const resourceId = useId()
  const sortId = useId()
  const amount = (value: number | null) =>
    value === null ? "—" : formatAmount(resource, value)
  const columns: SectionColumn<ContainerTotals>[] = [
    {
      name: view.kindLabel,
      cell: ({ workload }) => (
        <>
          <RelatedLink
            target={{
              group: "apps",
              kind: view.kindLabel,
              namespace: workload.namespace,
              name: workload.name,
            }}
            openRelated={view.openRelated}
          >
            {workload.name}
          </RelatedLink>
          <div className="text-muted-foreground">{workload.namespace}</div>
        </>
      ),
      sortValue: ({ workload }) => `${workload.namespace}/${workload.name}`,
      wrap: "wide",
    },
    {
      name: "Container",
      cell: ({ container }) => container || "—",
      sortValue: ({ container }) => container,
    },
    {
      name: "Pods",
      cell: (row) => podsText(row, hasUsage),
      sortValue: ({ pods }) => pods,
    },
    {
      name: "Requests",
      cell: ({ requests }) => rangeText(resource, requests),
      sortValue: ({ requests }) => requests?.max ?? null,
    },
    {
      name: "Limits",
      cell: ({ limits }) => rangeText(resource, limits),
      sortValue: ({ limits }) => limits?.max ?? null,
    },
    ...(hasUsage
      ? ([
          {
            name: "Max usage",
            cell: ({ maxUsage, maxShare }) =>
              maxShare === null
                ? amount(maxUsage)
                : `${amount(maxUsage)} (${Math.round(maxShare * 100)}% of limit)`,
            sortValue: ({ maxUsage }) => maxUsage,
          },
          {
            name: "Unused",
            cell: ({ unused }) => amount(unused),
            sortValue: ({ unused }) => unused,
          },
        ] satisfies SectionColumn<ContainerTotals>[])
      : []),
  ]
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {error && (
        <p role="alert" className="pb-2 text-sm break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {!error && !rows && (
        <p className="text-sm">
          <Loading label="Reading pods and usage…" />
        </p>
      )}
      {rows && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 text-sm">
            <label htmlFor={resourceId} className="text-muted-foreground">
              Resource
            </label>
            <NativeSelect
              id={resourceId}
              size="sm"
              value={resource}
              onChange={(event) =>
                view.setResource(event.target.value as RequestResource)
              }
            >
              {Object.entries(RESOURCES).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {hasUsage && (
              <>
                <label htmlFor={sortId} className="text-muted-foreground">
                  Order
                </label>
                <NativeSelect
                  id={sortId}
                  size="sm"
                  value={sort}
                  onChange={(event) =>
                    view.setSort(event.target.value as RequestSort)
                  }
                >
                  {Object.entries(SORTS).map(([value, label]) => (
                    <NativeSelectOption key={value} value={value}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </>
            )}
            {/* It is not re-read over time, so show when the requests and limits values are from */}
            {view.readAt !== null && (
              <span className="text-muted-foreground">
                {asOfNote(dayTime(view.readAt, Date.now()))}
              </span>
            )}
            {measuredAt !== null && (
              <span className="text-muted-foreground">
                Usage measured at {daySeconds(measuredAt, Date.now())}
              </span>
            )}
          </div>
          {hasUsage && (
            <p className="pb-2 text-sm break-words text-muted-foreground">
              Usage is a single measurement, not a recommendation. Unused is
              requests minus usage, added over the running pods that were
              measured.
            </p>
          )}
          {view.usageNote && (
            <UsageNote text={view.usageNote} about={view.aboutUsage} />
          )}
          {view.notes.map((note) => (
            <p
              key={note}
              className="pb-2 text-sm break-words text-muted-foreground"
            >
              {note}
            </p>
          ))}
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No workloads</p>
          ) : (
            <div>
              {/* Sorting by a header takes precedence over the order of rows, so clear it when
                  Order is chosen */}
              <SectionTable
                key={sort}
                label="Requests"
                columns={columns}
                rows={rows}
                rowKey={({ key }) => key}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}
