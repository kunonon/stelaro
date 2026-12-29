import { type ReactNode, use, useId } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { axisTop } from "@/adapter/in/components/history-axis"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import type { UsageHistoryValue } from "@/adapter/in/hooks/useUsageHistory"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { LineChart } from "@/adapter/in/ui/line-chart"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import {
  HISTORY_SPANS,
  type HistoryPart,
  type HistorySpan,
  serviceKey,
} from "@/domain/prometheus"
import { formatCpu, formatMemory } from "@/domain/usage"

// The open-state ID. Same as HISTORY_ID of useUsageHistory.
const HISTORY = "resources:history"
const PROMQL = "resources:history:promql"

const SPAN_NAMES: Record<HistorySpan, string> = {
  "1h": "Last hour",
  "6h": "Last 6 hours",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
}

const PART_NAMES: Record<HistoryPart, string> = {
  cpu: "CPU",
  memory: "Memory",
  requests: "Requests",
  limits: "Limits",
  restarts: "Restarts",
}

function Choice({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <span className="flex items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground">
        {label}
      </label>
      <NativeSelect
        id={id}
        size="sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </NativeSelect>
    </span>
  )
}

// CPU and memory history read from the Prometheus in the cluster. Read only when opened.
export function UsageHistory(props: UsageHistoryValue) {
  const { isOpen, setOpen } = use(SectionStateContext)
  const open = isOpen(HISTORY)
  return (
    <div className="mt-2">
      <Disclosure
        open={open}
        onOpenChange={(next) => setOpen(HISTORY, next)}
        className="font-medium"
      >
        History
      </Disclosure>
      {open && <Contents {...props} />}
    </div>
  )
}

function Contents({
  span,
  onSpanChange,
  services,
  searched,
  service,
  onServiceChange,
  containers,
  onContainerChange,
  shown,
  failed,
  read,
  looking,
  loading,
  error,
  queries,
  refresh,
}: UsageHistoryValue) {
  const { isOpen, setOpen } = use(SectionStateContext)
  const promql = isOpen(PROMQL)
  const waiting = looking || loading
  return (
    <div className="mt-1.5 flex flex-col gap-2 wrap-anywhere">
      {service && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <Choice
            label="Range"
            value={span}
            onChange={(value) => onSpanChange(value as HistorySpan)}
          >
            {HISTORY_SPANS.map((entry) => (
              <NativeSelectOption key={entry} value={entry}>
                {SPAN_NAMES[entry]}
              </NativeSelectOption>
            ))}
          </Choice>
          {containers.length > 1 && shown && (
            <Choice
              label="Container"
              value={shown.name}
              onChange={onContainerChange}
            >
              {containers.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </Choice>
          )}
          {services.length > 1 && (
            <Choice
              label="Prometheus"
              value={serviceKey(service)}
              onChange={onServiceChange}
            >
              {services.map((entry) => (
                <NativeSelectOption
                  key={serviceKey(entry)}
                  value={serviceKey(entry)}
                >
                  {serviceKey(entry)}
                </NativeSelectOption>
              ))}
            </Choice>
          )}
        </div>
      )}
      {waiting && (
        <Loading
          label={looking ? "Looking for Prometheus…" : "Reading history…"}
        />
      )}
      {error && !waiting && (
        <p className="flex flex-wrap items-center gap-2 text-destructive">
          {error}
          <JumpButton onClick={refresh}>Try again</JumpButton>
        </p>
      )}
      {!waiting && !error && !service && (
        <p className="text-muted-foreground">
          {`No Prometheus Service was found${searched.length > 0 ? ` in ${searched.join(", ")}. Other namespaces could not be read` : ""}. A Service is used when it has prometheus in its name and port 9090.`}
        </p>
      )}
      {read && !shown && (
        <p>
          This Prometheus has no CPU or memory series for this pod in this
          range.
        </p>
      )}
      {shown &&
        (["cpu", "memory"] as const).map((resource) => {
          const { usage, requests, limits } = shown[resource]
          if (usage.length === 0)
            return (
              <p key={resource}>
                {`This Prometheus has no ${resource === "cpu" ? "CPU" : "memory"} series for this container in this range.`}
              </p>
            )
          return (
            <LineChart
              key={resource}
              label={`${resource === "cpu" ? "CPU" : "Memory"} of ${shown.name}`}
              lines={[
                { name: "Usage", points: usage, look: "main" as const },
                {
                  name: "Requests",
                  points: requests,
                  look: "dotted" as const,
                },
                { name: "Limits", points: limits, look: "dashed" as const },
              ].filter(({ points }) => points.length > 0)}
              marks={[
                ...shown.restarts.map((at) => ({
                  at,
                  name: "Restart",
                  alert: true,
                })),
                ...(shown.created > shown.from && shown.created < shown.to
                  ? [{ at: shown.created, name: "Pod created", alert: false }]
                  : []),
              ]}
              from={shown.from}
              to={shown.to}
              step={shown.step}
              top={axisTop(shown[resource], resource)}
              format={resource === "cpu" ? formatCpu : formatMemory}
              formatTime={(at) => dayTime(at, Date.now())}
            />
          )
        })}
      {shown && shown.missing.length > 0 && (
        <p className="text-muted-foreground">
          {`This Prometheus has no series for ${shown.missing.join(", ")} of this container.`}
        </p>
      )}
      {failed.map(({ part, error: reason }) => (
        <p key={part} className="text-destructive">
          {`Could not read ${PART_NAMES[part].toLowerCase()}: ${reason}`}
        </p>
      ))}
      {service && (
        <div>
          <p className="text-xs text-muted-foreground">
            {`Read through the API server from Service ${serviceKey(service)}.`}
          </p>
          <Disclosure
            open={promql}
            onOpenChange={(next) => setOpen(PROMQL, next)}
            className="text-xs text-muted-foreground"
          >
            PromQL
          </Disclosure>
          {promql && (
            <dl className="mt-1 text-xs">
              {queries.map(({ part, query }) => (
                <div key={part} className="mb-1">
                  <dt className="text-muted-foreground">{PART_NAMES[part]}</dt>
                  <dd className="font-mono select-text">{query}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  )
}
