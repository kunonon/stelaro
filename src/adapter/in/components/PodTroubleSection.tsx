import { type ReactNode, useRef } from "react"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { FieldList } from "@/adapter/in/components/FieldList"
import { LastLogLines } from "@/adapter/in/components/LastLogLines"
import { Loading } from "@/adapter/in/components/Loading"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { ReasonLine } from "@/adapter/in/components/ReasonLine"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { LastLines } from "@/adapter/in/hooks/useLastLines"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/adapter/in/ui/table"
import { ranFor } from "@/domain/overview"
import type {
  ContainerRun,
  PodTrouble,
  PodWarning,
  TroubledContainer,
} from "@/domain/pod-trouble"

export interface PodTroubleSectionProps {
  trouble: PodTrouble
  // Whether events have been read at least once.
  eventsRead: boolean
  // Why events could not be read. When there is a table read before, shown with it.
  eventsError: string
  // Tail of the log of the finished run. Read only when pressed.
  lastLines: LastLines
  onOpenLogs: (container: string, previous: boolean) => void
  onOpenEvents: () => void
}

// Role of the container, added to the name.
const ROLE = { init: " (init)", sidecar: " (sidecar)", container: "" }

function Source({ children }: { children: string }) {
  return <span className="text-xs text-muted-foreground">from {children}</span>
}

// Text returned by the API server. Wraps to show it in full, keeping newlines.
function Message({ children }: { children: string }) {
  return <p className="whitespace-pre-wrap wrap-anywhere">{children}</p>
}

// A part that holds focusable elements and may be removed while the section remains.
function RemovablePart({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const part = useRef<HTMLDivElement>(null)
  useFocusPanelOnRemoval(part)
  return (
    <div ref={part} className={className}>
      {children}
    </div>
  )
}

function Run({ run }: { run: ContainerRun }) {
  return (
    <>
      <p>{run.exit}</p>
      <Elapsed
        at={run.times.finishedAt}
        verb="finished"
        ran={ranFor(run.times)}
      />
      {run.message && <Message>{run.message}</Message>}
    </>
  )
}

function Container({
  container,
  lastLines,
  onOpenLogs,
}: {
  container: TroubledContainer
  lastLines: LastLines
  onOpenLogs: PodTroubleSectionProps["onOpenLogs"]
}) {
  const { name, role, state, health, message, startedAt, lastRun } = container
  const { running, run } = container
  // The current run if the current state is terminated, otherwise the last finished run. If
  // neither, there is no finished run.
  const ended = run ?? lastRun
  const shown = ended ? lastLines.of(name) : undefined
  // A source is added only to things taken from somewhere other than the container status (the Pod
  // spec). The source for the status items is written on the first line.
  const items: { label: string; value: ReactNode; source?: string }[] = [
    ...(message
      ? [
          {
            label: "Message",
            value: <Message>{message}</Message>,
          },
        ]
      : []),
    ...(startedAt
      ? [
          {
            label: "Started",
            value: <Elapsed at={startedAt} />,
          },
        ]
      : []),
    ...(run
      ? [
          {
            label: "Ended",
            value: <Run run={run} />,
          },
        ]
      : []),
    ...(lastRun
      ? [
          {
            label: "Last exit",
            value: <Run run={lastRun} />,
          },
        ]
      : []),
    ...container.probes.map(({ label, settings }) => ({
      label,
      value: <p className="wrap-anywhere">{settings}</p>,
      source: "Pod spec",
    })),
  ]
  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusDot tone={health} />
        <span className="min-w-0 font-medium wrap-anywhere">
          {name}
          {ROLE[role]}
        </span>
        <span className={health === "failing" ? "text-destructive" : undefined}>
          {state}
        </span>
        <Source>container status</Source>
        {/* A running or finished container opens the current run; a waiting container opens the
            last finished run. */}
        {(running || run || lastRun) && (
          <JumpButton
            aria-label={`Open logs of ${name}`}
            onClick={() => onOpenLogs(name, !running && run === null)}
          >
            Open logs
          </JumpButton>
        )}
        {running && lastRun && (
          <JumpButton
            aria-label={`Open logs of the previous run of ${name}`}
            onClick={() => onOpenLogs(name, true)}
          >
            Open previous run logs
          </JumpButton>
        )}
        {ended && (
          <JumpButton
            aria-label={`${shown?.state === "read" ? "Hide" : "Show"} last lines of ${name}`}
            disabled={shown?.state === "reading"}
            onClick={() =>
              shown?.state === "read"
                ? lastLines.hide(name)
                : lastLines.read(name, run === null)
            }
          >
            {shown?.state === "read" ? "Hide last lines" : "Show last lines"}
          </JumpButton>
        )}
      </div>
      {items.length > 0 && (
        <dl className="mt-1 grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-4 gap-y-1 pl-4.5">
          {items.map(({ label, value, source }) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0">
                {value}
                {source && <Source>{source}</Source>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {ended && shown && (
        <RemovablePart className="mt-1.5 pl-4.5">
          <LastLogLines container={name} read={shown} times={ended.times} />
        </RemovablePart>
      )}
    </li>
  )
}

function Warnings({ warnings }: { warnings: PodWarning[] }) {
  const containers = warnings.some(({ container }) => container !== "")
  return (
    <Table rowHeight={28} scrollLabel="Warnings">
      <TableHeader>
        <TableRow>
          {/* The API server returns only the elapsed time. It cannot be recomputed later, so
              state that it is the value at read time. */}
          <TableHead>Last seen (when read)</TableHead>
          <TableHead>Reason</TableHead>
          {containers && <TableHead>Container</TableHead>}
          <TableHead>Message</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {warnings.map((warning) => (
          <TableRow key={warning.key}>
            <TableCell>{warning.lastSeen}</TableCell>
            <TableCell>{warning.reason}</TableCell>
            {containers && <TableCell>{warning.container}</TableCell>}
            <TableCell className="py-1 whitespace-normal wrap-anywhere">
              {/* With a non-wrapping field next to it, the cell shrinks to the heading width. */}
              <div className="min-w-64">{warning.message}</div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

// Section shown at the top of the overview of a Pod that is not ready. Lists only facts reported by
// Kubernetes with their sources, and does not state causes.
export function PodTroubleSection({
  trouble,
  eventsRead,
  eventsError,
  openRelated,
  lastLines,
  onOpenLogs,
  onOpenEvents,
}: PodTroubleSectionProps & { openRelated: OpenRelated }) {
  const { reason, facts, node, containers, waitingForInit, warnings } = trouble
  // Facts identical to the summary sentence are combined into the summary line.
  const summarized = facts.find(({ text }) => text === reason.summary)
  return (
    <OverviewSection
      id="why"
      title="Why this Pod is not ready"
      summary={reason.summary}
      initiallyOpen
    >
      <div className="flex flex-col gap-3">
        <div>
          <ReasonLine
            tone={reason.health}
            text={reason.summary}
            source={reason.source}
          />
          {summarized?.message && <Message>{summarized.message}</Message>}
        </div>
        {facts
          .filter((fact) => fact !== summarized)
          .map(({ text, message, source }) => (
            <div key={source + text}>
              <p>
                {text} <Source>{source}</Source>
              </p>
              {message && <Message>{message}</Message>}
            </div>
          ))}
        {node && (
          <RemovablePart>
            <FieldList
              fields={[
                {
                  label: "Node",
                  value: node,
                  target: {
                    group: "",
                    kind: "Node",
                    namespace: null,
                    name: node,
                  },
                },
              ]}
              openRelated={openRelated}
            />
          </RemovablePart>
        )}
        {containers.length > 0 && (
          <ul className="flex flex-col gap-3">
            {containers.map((container) => (
              <Container
                key={container.name}
                container={container}
                lastLines={lastLines}
                onOpenLogs={onOpenLogs}
              />
            ))}
          </ul>
        )}
        {waitingForInit.length > 0 && (
          <p className="wrap-anywhere">
            Waiting for init containers: {waitingForInit.join(", ")}{" "}
            <Source>container status</Source>
          </p>
        )}
        {eventsError && (
          <p role="alert" className="break-words text-muted-foreground">
            Events could not be read: {eventsError}
          </p>
        )}
        {!eventsRead && !eventsError && <Loading label="Loading events…" />}
        {warnings.length > 0 && (
          <RemovablePart>
            <h4 className="mb-1 flex items-baseline gap-2 font-medium">
              Warnings <Source>events of this Pod</Source>
            </h4>
            <Warnings warnings={warnings} />
            {trouble.moreWarnings > 0 && (
              <div className="mt-1.5">
                <JumpButton onClick={onOpenEvents}>
                  {trouble.moreWarnings} more in Events
                </JumpButton>
              </div>
            )}
          </RemovablePart>
        )}
        {trouble.noReason && (
          <p className="text-muted-foreground">No reason was reported</p>
        )}
      </div>
    </OverviewSection>
  )
}
