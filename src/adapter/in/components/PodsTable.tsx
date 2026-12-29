import { type ReactNode, useLayoutEffect, useRef, useState } from "react"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { PodGrid, PodsStatus, TwoLines } from "@/adapter/in/components/PodGrid"
import {
  type PodColumn,
  twoLineWidth,
} from "@/adapter/in/components/pod-column"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { UsageGauge } from "@/adapter/in/components/UsageGauge"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ReplicasValue } from "@/adapter/in/hooks/useReplicas"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { type Sort, sortValue } from "@/domain/columns"
import { formatElapsed } from "@/domain/format"
import { labelColumn } from "@/domain/label-differences"
import type { ReplicaClaim, ReplicaRow } from "@/domain/ordinals"
import { cappedNote } from "@/domain/read-note"
import type { ResourceRow, ResourceTable } from "@/domain/resource"
import { differingDigests, type WorkloadPod } from "@/domain/workload-pods"

export interface PodsTableProps {
  // null until read.
  table: ResourceTable | null
  // Why it could not be read. When there is a table read before, shown with it.
  error: string
  onRetry: () => void
  // A row was selected. Replaces the view with that Pod's details.
  onOpen: (row: ResourceRow) => void
}

const ago = (at: string) => formatElapsed(Date.now() - Date.parse(at))

type Workload = NonNullable<WorkloadSections["pods"]>

// One row of the table. For a StatefulSet it is one row per ordinal, and some ordinals have no Pod.
type Line = Pick<ReplicaRow, "ordinal" | "name" | "pod" | "status" | "claims"> &
  Partial<Pick<ReplicaRow, "outside">>

const lineOf = (pod: WorkloadPod): Line => ({
  ordinal: null,
  name: pod.row.name,
  pod,
  status: pod.status,
  claims: [],
})

// Columns for child Pods. Keep to 7 columns (more would not fit in a pane of minimum width).
function workloadColumns(
  { pods, marked, usages, usageError }: Workload,
  replicas: ReplicasValue | null,
): PodColumn<Line>[] {
  const labels = labelColumn(pods)
  // So as not to add a column, show it under the name only when it differs across Pods.
  const digests = differingDigests(pods)
  const showsClaims =
    replicas?.hasClaims === true &&
    (replicas.claimsRead || !replicas.claimsError)
  // With both PVC and label columns there would be 8 columns, so put the current run length under
  // the restart count.
  const merged = showsClaims && labels !== null
  const place = ({ pod, outside }: Line) => {
    if (!pod) return ""
    const { node, isNew, revision } = pod
    const label = revision && replicas?.revisions.get(revision)
    return [
      node || "No node",
      ...(label ? [`revision ${label}`] : []),
      ...(marked && isNew !== null ? [isNew ? "new" : "old"] : []),
      ...(outside ? ["to be removed"] : []),
      ...(digests.has(pod.row.key) ? [`${digests.get(pod.row.key)}`] : []),
    ].join(" · ")
  }
  // Put the ordinal first so that it is readable even when scrolled horizontally because of a long
  // name.
  const title = ({ ordinal, name }: Line) =>
    ordinal === null ? name : `${ordinal} · ${name}`
  const exit = ({ pod }: Line) => {
    if (!pod?.lastExit) return ""
    const { finishedAt, text } = pod.lastExit
    const elapsed = ago(finishedAt)
    return elapsed ? `${text}, ${elapsed} ago` : text
  }
  const age = ({ pod }: Line) =>
    pod?.startedAt ? ago(pod.startedAt) || "—" : "—"
  const usageOf = ({ pod }: Line) => (pod && usages?.get(pod.row.key)) ?? null
  // Sort by ratio to limits. Only when no Pod has limits, sort by amount of memory.
  const limited = pods.some((pod) => usages?.get(pod.row.key)?.ratio != null)
  const claimNames = ({ claims }: Line) =>
    claims.map(({ name }) => name).join(", ")
  const claimStates = ({ claims }: Line) => claims.map(claimState).join(", ")
  const labelsOf = ({ pod }: Line) => (pod && labels?.get(pod.row.key)) ?? "—"
  return [
    {
      name: "Name",
      cell: (line) => <TwoLines first={title(line)} second={place(line)} />,
      sortValue: ({ ordinal, name }) => (replicas ? ordinal : name),
      width: (line) => twoLineWidth(title(line), place(line)),
    },
    {
      name: "Status",
      cell: (line) => <TwoLines first={line.status} second={exit(line)} />,
      sortValue: ({ status }) => status.toLowerCase(),
      width: (line) => twoLineWidth(line.status, exit(line)),
    },
    {
      name: "Ready",
      cell: ({ pod }) => pod?.ready ?? "—",
      sortValue: ({ pod }) => (pod ? sortValue(pod.ready) : null),
      width: ({ pod }) => pod?.ready.length ?? 1,
    },
    ...(usageError
      ? []
      : [
          {
            name: "Usage",
            cell: (line: Line) => {
              const usage = usageOf(line)
              // Leave it empty until read, and do not write that there is no value (—).
              if (!usage) return usages || !line.pod ? "—" : ""
              return (
                <TwoLines
                  first={
                    <UsageGauge
                      label={`${usage.caption} of ${line.name}`}
                      cell={usage.cell}
                    />
                  }
                  second={usage.caption}
                />
              )
            },
            sortValue: (line: Line) => {
              const usage = usageOf(line)
              return (limited ? usage?.ratio : usage?.memory) ?? null
            },
            width: () => 16,
          },
        ]),
    ...(merged
      ? []
      : [
          {
            name: "Running for",
            cell: age,
            // The more recently started, the smaller.
            sortValue: ({ pod }: Line) =>
              pod?.startedAt ? -Date.parse(pod.startedAt) : null,
            width: () => 6,
          },
        ]),
    {
      name: "Restarts",
      cell: (line) =>
        merged ? (
          <TwoLines
            first={line.pod?.restarts ?? "—"}
            second={line.pod?.startedAt ? `running ${age(line)}` : ""}
          />
        ) : (
          (line.pod?.restarts ?? "—")
        ),
      sortValue: ({ pod }) => pod?.restarts ?? null,
      width: () => (merged ? 10 : 4),
    },
    ...(showsClaims
      ? [
          {
            name: "Claims",
            cell: (line: Line) => (
              <TwoLines first={claimNames(line)} second={claimStates(line)} />
            ),
            sortValue: claimStates,
            width: (line: Line) =>
              twoLineWidth(claimNames(line), claimStates(line)),
          },
        ]
      : []),
    ...(labels
      ? [
          {
            name: "Labels",
            cell: labelsOf,
            sortValue: labelsOf,
            width: (line: Line) => labelsOf(line).length,
          },
        ]
      : []),
  ]
}

const claimState = ({ status, size }: ReplicaClaim) =>
  size ? `${status} ${size}` : status

// Table of a workload's child Pods in the overview. Pods placed on a Node are shown by the Pods tab
// (NodePodsTable). Selecting a row replaces the view with that Pod's details. Row colors follow the
// same rule as the Pod list. For a StatefulSet, one row per ordinal, with its
// PersistentVolumeClaim.
export function PodsTable({
  title,
  workload,
  replicas = null,
  actions,
  openRelated,
  zones = null,
  table,
  error,
  onRetry,
  onOpen,
}: PodsTableProps & {
  title: string
  // Sentence with the Ready count per zone (domain/zones.ts). null if not shown.
  zones?: string | null
  // Child Pods. null if not read yet.
  workload: WorkloadSections["pods"]
  // Rows per StatefulSet ordinal. null for other kinds.
  replicas?: ReplicasValue | null
  // Actions placed above the table.
  actions?: ReactNode
  openRelated?: OpenRelated
}) {
  // Kept even when a re-read replaces the table.
  const [sort, setSort] = useState<Sort | null>(null)
  const lines = replicas?.rows ?? workload?.pods.map(lineOf)
  const count = workload
    ? `${workload.pods.length.toLocaleString("en-US")}${table?.truncated ? "+" : ""}`
    : undefined
  return (
    <OverviewSection
      id="pods"
      title={title}
      count={count}
      // The reason is shown inside. Even when closed, keep in the heading that it could not be
      // read.
      problem={
        error ? (table ? "Could not refresh" : "Could not read") : undefined
      }
      initiallyOpen
    >
      <PodsStatus table={table} error={error} onRetry={onRetry} />
      {replicas?.notes.map((note) => (
        <p key={note} className="mb-1.5 wrap-anywhere">
          {note}
        </p>
      ))}
      {actions && <Actions>{actions}</Actions>}
      {workload && <Notes {...workload} />}
      {replicas?.claimsError && (
        <p className="mb-1.5 wrap-anywhere text-muted-foreground">
          {replicas.claimsRead
            ? "Could not refresh volume claims"
            : "Volume claims are not shown"}
          : {replicas.claimsError}
        </p>
      )}
      {replicas?.claimsTruncated && (
        <p className="mb-1.5 text-muted-foreground">
          {cappedNote("volume claims")}
        </p>
      )}
      {zones && <p className="mb-1.5 wrap-anywhere">{zones}</p>}
      {lines?.length === 0 && <p className="text-muted-foreground">No pods</p>}
      {table && workload && lines && (
        <PodGrid
          title={title}
          table={table}
          onOpen={onOpen}
          rows={lines}
          columns={workloadColumns(workload, replicas)}
          rowOf={({ pod }) => pod?.row ?? null}
          keyOf={({ pod, name }) => pod?.row.key ?? `missing ${name}`}
          sort={sort}
          onSort={setSort}
        />
      )}
      {replicas && replicas.leftover.length > 0 && (
        <div className="mt-3">
          <h4 className="mb-1 font-medium">Claims without a replica</h4>
          <p className="mb-1.5 text-muted-foreground">
            {replicas.range
              ? `Current replicas: ${replicas.range}.`
              : "This StatefulSet has no replicas now."}
          </p>
          <SectionTable
            label="Claims without a replica"
            columns={[
              {
                name: "Claim",
                cell: ({ name }: ReplicaClaim) => (
                  <RelatedLink
                    target={{
                      group: "",
                      kind: "PersistentVolumeClaim",
                      namespace: replicas.namespace,
                      name,
                    }}
                    openRelated={openRelated}
                  >
                    {name}
                  </RelatedLink>
                ),
              },
              { name: "Status", cell: ({ status }) => status },
              { name: "Capacity", cell: ({ size }) => size || "—" },
            ]}
            rows={replicas.leftover}
            rowKey={({ name }) => name}
          />
        </div>
      )}
    </OverviewSection>
  )
}

// Actions above the table. When the pressed action finishes and its button disappears, move focus
// to the first remaining button.
function Actions({ children }: { children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null)
  const held = area.current?.contains(document.activeElement) ?? false
  useLayoutEffect(() => {
    const focused = document.activeElement
    if (held && (focused === null || focused === document.body))
      area.current?.querySelector("button")?.focus()
  })
  return (
    <div ref={area} className="mb-1.5 flex flex-wrap gap-2">
      {children}
    </div>
  )
}

// Sentences above the table: what failing Pods have in common, differing digests, and what was not
// counted.
function Notes({ notes, others, unresolved, usageError }: Workload) {
  const lines = [
    ...notes,
    ...(unresolved > 0
      ? [
          `The controller of ${unresolved === 1 ? "1 pod" : `${unresolved} pods`} could not be determined.`,
        ]
      : []),
    ...(others > 0
      ? [
          `${others === 1 ? "1 more pod matches" : `${others} more pods match`} the selector but ${others === 1 ? "is" : "are"} not controlled by this resource.`,
        ]
      : []),
    ...(usageError ? [`Usage is not available: ${usageError}`] : []),
  ]
  return lines.map((line, at) => (
    <p
      key={line}
      className={`mb-1.5 wrap-anywhere ${at < notes.length ? "" : "text-muted-foreground"}`}
    >
      {line}
    </p>
  ))
}
