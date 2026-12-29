import { useDeferredValue, useMemo, useState } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import { ListHeader } from "@/adapter/in/components/ListHeader"
import { Loading } from "@/adapter/in/components/Loading"
import { NamespaceScope } from "@/adapter/in/components/map/NamespaceScope"
import { NoteLines } from "@/adapter/in/components/NoteLines"
import type { ChartRead, HelmNote } from "@/adapter/in/hooks/useHelmReleases"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { formatElapsed } from "@/domain/format"
import {
  filterReleases,
  type HelmRelease,
  statusTone,
} from "@/domain/helm-release"
import { plural } from "@/domain/plural"
import { sentence } from "@/domain/sentence"

const ROW_HEIGHT = 28

const COLUMNS = [
  "Name",
  "Namespace",
  "Status",
  "Revision",
  "Chart",
  "App version",
  "Updated",
]

export interface HelmReleasesProps {
  // null until reading finishes and when it could not be read.
  releases: readonly HelmRelease[] | null
  charts: ReadonlyMap<string, ChartRead>
  // Number of releases within the range for which chart versions are read.
  limit: number
  notes: HelmNote[]
  error: boolean
  loading: boolean
  lastRead?: string
  onRefresh: () => void
  scope: string | null
  onScopeChange: (scope: string | null) => void
  namespaces: readonly string[]
  onScopeOpen: () => void
  onOpen: (release: HelmRelease) => void
}

// List of Helm releases in the cluster. One line per release, showing the status of the latest
// revision.
export function HelmReleases({
  releases,
  charts,
  limit,
  notes,
  error,
  loading,
  lastRead,
  onRefresh,
  scope,
  onScopeChange,
  namespaces,
  onScopeOpen,
  onOpen,
}: HelmReleasesProps) {
  const [scopeOpen, setScopeOpen] = useState(false)
  const [text, setText] = useState("")
  const filter = useDeferredValue(text)
  const shown = useMemo(
    () => filterReleases(releases ?? [], filter),
    [releases, filter],
  )
  const loaded = useMemo(
    () => new Set((releases ?? []).slice(0, limit).map(({ key }) => key)),
    [releases, limit],
  )
  // Progress of reading chart versions. Counts those already read before too.
  const charted = (releases ?? [])
    .slice(0, limit)
    .filter(({ latest }) => charts.has(latest.uid)).length
  const where = scope === null ? "" : ` in ${scope}`
  return (
    <section
      aria-label="Helm Releases"
      className="flex min-w-0 flex-1 flex-col"
    >
      <ListHeader
        title="Helm Releases"
        count={
          releases &&
          (shown.length === releases.length
            ? plural(releases.length, "item")
            : `${shown.length} of ${plural(releases.length, "item")}`)
        }
        loading={loading}
        // While reading for the first time, show it below.
        progress={releases || error ? "Reading again…" : undefined}
        lastRead={lastRead}
        onRefresh={onRefresh}
      />
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <NamespaceScope
          title="Helm Releases scope"
          scope={scope}
          namespaces={namespaces}
          open={scopeOpen}
          onOpenChange={(open) => {
            if (open) onScopeOpen()
            setScopeOpen(open)
          }}
          onChange={onScopeChange}
        />
        <Input
          type="search"
          aria-label="Filter releases"
          placeholder="Filter releases"
          className="h-7 w-56 min-w-32"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {charted < loaded.size && (
          <Loading
            className="text-xs"
            label="Reading chart versions…"
            progress={{ done: charted, total: loaded.size }}
          />
        )}
      </div>
      <NoteLines notes={notes} />
      {releases === null ? (
        !error && (
          <Loading className="p-3 text-sm" label="Reading Helm releases…" />
        )
      ) : shown.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">
          {releases.length > 0
            ? "No releases match the filter."
            : `No Helm releases are stored in Secrets${where}.`}
        </p>
      ) : (
        <div className="min-h-0 flex-1">
          <Table
            role="grid"
            aria-label="Helm Releases"
            rowHeight={ROW_HEIGHT}
            aria-rowcount={shown.length + 1}
          >
            <TableHeader>
              <TableRow aria-rowindex={1}>
                {COLUMNS.map((name) => (
                  <TableHead key={name} className="h-7">
                    {name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <VirtualTableBody
              count={shown.length}
              rowHeight={ROW_HEIGHT}
              rowKey={(index) => shown[index].key}
              focusable
            >
              {(index, row) => (
                <TableRow {...row}>
                  <ReleaseCells
                    release={shown[index]}
                    chart={charts.get(shown[index].latest.uid)}
                    waiting={loaded.has(shown[index].key)}
                    onOpen={onOpen}
                    tabIndex={row.tabIndex}
                  />
                </TableRow>
              )}
            </VirtualTableBody>
          </Table>
        </div>
      )}
    </section>
  )
}

function ReleaseCells({
  release,
  chart,
  waiting,
  onOpen,
  tabIndex,
}: {
  release: HelmRelease
  // undefined if not read yet.
  chart: ChartRead | undefined
  // When there is no chart, whether it is going to be read.
  waiting: boolean
  onOpen: (release: HelmRelease) => void
  // Only the button of the current row is a Tab stop.
  tabIndex: number | undefined
}) {
  const { name, namespace, latest, deployed } = release
  const status = `${sentence(latest.status)}${deployed === null ? "" : `, revision ${deployed} is still deployed`}`
  const failed = chart?.state === "failed" ? chart.reason : undefined
  const unread = chart ? "Can't read" : waiting ? "…" : "Not loaded"
  const read = chart?.state === "read" ? chart.chart : null
  const chartText = read ? `${read.name} ${read.version}` : unread
  const elapsed = formatElapsed(Date.now() - Date.parse(latest.updatedAt))
  const appText = read ? (read.appVersion ?? "—") : unread
  return (
    <>
      <TableCell className="max-w-72" title={name}>
        <Button
          variant="link"
          size="text"
          className="max-w-full"
          aria-label={`Open release ${namespace}/${name}`}
          tabIndex={tabIndex}
          onClick={() => onOpen(release)}
        >
          <span className="truncate">{name}</span>
        </Button>
      </TableCell>
      <TableCell className="max-w-48 truncate" title={namespace}>
        {namespace}
      </TableCell>
      <TableCell className="max-w-64" title={status}>
        <span className="flex items-center gap-1.5">
          <StatusDot tone={statusTone(latest.status)} />
          <span className="truncate">{status}</span>
        </span>
      </TableCell>
      <TableCell>{latest.revision}</TableCell>
      <TableCell className="max-w-56 truncate" title={failed ?? chartText}>
        {chartText}
      </TableCell>
      <TableCell className="max-w-40 truncate" title={failed ?? appText}>
        {appText}
      </TableCell>
      <TableCell className="tabular-nums" title={localTime(latest.updatedAt)}>
        {elapsed ? `${elapsed} ago` : localTime(latest.updatedAt)}
      </TableCell>
    </>
  )
}
