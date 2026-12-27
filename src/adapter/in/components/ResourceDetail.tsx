import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { AppMetrics } from "@/adapter/in/components/AppMetrics"
import { ChangeRecord } from "@/adapter/in/components/ChangeRecord"
import { DETAIL_TABS } from "@/adapter/in/components/detail-tabs"
import { Loading } from "@/adapter/in/components/Loading"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import {
  ManifestEditor,
  type ManifestEditorProps,
} from "@/adapter/in/components/ManifestEditor"
import { NodePodsTable } from "@/adapter/in/components/NodePodsTable"
import {
  NodeTerminal,
  type NodeTerminalProps,
} from "@/adapter/in/components/NodeTerminal"
import { PodFiles, type PodFilesProps } from "@/adapter/in/components/PodFiles"
import { PodPorts, type PodPortsProps } from "@/adapter/in/components/PodPorts"
import type { PodsTableProps } from "@/adapter/in/components/PodsTable"
import {
  PodTerminal,
  type PodTerminalProps,
} from "@/adapter/in/components/PodTerminal"
import { RecentWrites } from "@/adapter/in/components/RecentWrites"
import { RelatedView } from "@/adapter/in/components/RelatedView"
import {
  type OverviewNotice,
  ResourceOverviewPanel,
} from "@/adapter/in/components/ResourceOverviewPanel"
import { RunsView } from "@/adapter/in/components/RunsView"
import { AccessView } from "@/adapter/in/components/rbac/AccessView"
import { PermissionsView } from "@/adapter/in/components/rbac/PermissionsView"
import { RevisionsView } from "@/adapter/in/components/revisions/RevisionsView"
import { WorkloadEvents } from "@/adapter/in/components/WorkloadEvents"
import type { ChangeRecordView } from "@/adapter/in/hooks/useChangeRecord"
import type {
  DetailSections,
  DetailTab,
  OpenPermissions,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import type { LastLines } from "@/adapter/in/hooks/useLastLines"
import { Button } from "@/adapter/in/ui/button"
import { RefreshIcon } from "@/adapter/in/ui/icons"
import { useOverflow } from "@/adapter/in/ui/overflow"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/adapter/in/ui/tabs"
import { columnWidths } from "@/domain/columns"
import { errorText } from "@/domain/error-text"
import { type ResourceOverview, resourceEvents } from "@/domain/overview"
import type { PodTrouble } from "@/domain/pod-trouble"
import { cappedNote } from "@/domain/read-note"
import type { ResourceTable } from "@/domain/resource"
import type { Revision } from "@/domain/rollout"
import type { Label } from "@/domain/row-labels"

interface ResourceDetailProps {
  tab: DetailTab
  // Whether to move focus to the selected tab the next time the tab changes. Moving via a button in
  // the content detaches the pressed button, so App's openTab sets it.
  focusTab: RefObject<boolean>
  // Tabs to show (values of detailTabsOf).
  tabs: DetailTab[]
  loading: boolean
  // Sentence added above the reason it could not be read.
  errorNote?: string
  // Copies overview values (Pod IP, Node, UID, image).
  onCopy?: (text: string) => Promise<void>
  error: string
  // Sentence saying that what the current tab shows is still the content read before. Empty for the
  // overview, which shows it in notices.
  staleNote: string
  // When the body was last read ("14:03:12").
  lastRead?: string
  // null until read.
  overview: ResourceOverview | null
  // Notices shown at the top of the overview.
  notices: OverviewNotice[]
  // Opens a related resource pointed to by an overview value.
  openRelated: OpenRelated
  // Opens the permissions of an RBAC subject.
  openPermissions: OpenPermissions
  // Reason it is not ready, shown in the overview. null if not a Pod that is not ready.
  trouble: PodTrouble | null
  // Tail of the log of the finished run of a container that is not ready.
  lastLines: LastLines
  // Opens the log of a finished run. previous is whether it is the run that ended just before
  // (Previous run).
  onOpenLogs: (container: string, previous: boolean) => void
  onOpenPodLogs: (pod: string, container: string, previous: boolean) => void
  onOpenEvents: () => void
  // Selects the container added by Debug and opens Terminal.
  onAttach?: (container: string) => void
  // Searches all kinds for resources with the same label.
  onFindLabel?: (label: Label) => void
  // Opens a URL from an overview value after confirming.
  onOpenUrl?: (url: string) => void
  // Pod table shown in the overview or Pods tab (child Pods, or Pods placed on a Node). null for
  // kinds that do not select Pods.
  pods: PodsTableProps | null
  // Section values read by hooks.
  sections: DetailSections
  // Actions placed in the Rollout section.
  rolloutAction?: ReactNode
  // Actions placed above the child Pod table.
  podsActions?: ReactNode
  // Actions placed in the Resources section.
  resourcesAction?: ReactNode
  // Actions placed in the Storage section.
  storageActions?: ReactNode
  // Actions placed in the Volumes section.
  volumesActions?: ReactNode
  stuckActions?: ReactNode
  // Actions placed in the Used by section.
  usedByActions?: ReactNode
  // Record of changes shown at the top of the Events tab. null for kinds that are not recorded
  // (Secret).
  record: ChangeRecordView | null
  events: ResourceTable | null
  // Why events could not be read. Held in a form that follows "...: ".
  eventsError: string
  // Explanation of how events were selected. Empty if not needed.
  eventsNote: string
  // Whether the Events tab of a workload also shows those of its children.
  ownedEvents: boolean
  onOwnedEventsChange: (owned: boolean) => void
  // null unless a kind whose logs can be read (Pod, and kinds that have child Pods). away is what
  // is shown instead of the logs while following has been moved to the lower area.
  logs: (LogViewProps & { away?: ReactNode }) | null
  // Terminal (Shell, Attach, Debug). null if not a Pod.
  terminal: PodTerminalProps | null
  // Terminal tab of a Node. null if not a Node.
  nodeTerminal: NodeTerminalProps | null
  // Port forwarding and file exchange. null if not a Pod.
  ports: PodPortsProps | null
  files: PodFilesProps | null
  // Opens the screen for going back to that revision.
  onPreviewRollback?: (revision: Revision) => void
  editor: ManifestEditorProps
  onTabChange: (tab: DetailTab) => void
  onReload: () => void
}

// Content of the detail pane. Tabs switch between overview, events, logs, terminal, port
// forwarding, files, and YAML (editing).
export function ResourceDetail({
  tab,
  focusTab,
  tabs,
  loading,
  errorNote = "",
  onCopy,
  error,
  staleNote,
  lastRead,
  overview,
  notices,
  openRelated,
  openPermissions,
  trouble,
  lastLines,
  onOpenLogs,
  onOpenPodLogs,
  onOpenEvents,
  onAttach,
  onFindLabel,
  onOpenUrl,
  pods,
  sections,
  rolloutAction,
  podsActions,
  resourcesAction,
  storageActions,
  volumesActions,
  stuckActions,
  usedByActions,
  record,
  events,
  eventsError,
  eventsNote,
  ownedEvents,
  onOwnedEventsChange,
  logs,
  terminal,
  nodeTerminal,
  ports,
  files,
  onPreviewRollback = () => {},
  editor,
  onTabChange,
  onReload,
}: ResourceDetailProps) {
  // The terminal is created on first open and kept after that even when tabs are switched (so that
  // output and the connected terminal are not lost).
  const [terminalShown, setTerminalShown] = useState(tab === "terminal")
  if (tab === "terminal" && !terminalShown) setTerminalShown(true)
  const tabList = useRef<HTMLDivElement>(null)
  const [tabStrip, setTabStrip] = useState<HTMLDivElement | null>(null)
  const { left: tabsBefore, right: tabsAfter } = useOverflow(tabStrip)
  // biome-ignore lint/correctness/useExhaustiveDependencies: run only when the tab changes
  useEffect(() => {
    const selected = tabList.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    )
    // Tabs scroll horizontally when they do not fit the width, so bring the selected tab into view.
    selected?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
    if (!focusTab.current) return
    focusTab.current = false
    selected?.focus()
  }, [tab])
  // It re-renders every time a log line arrives, so sort only when events change.
  const shownEvents = useMemo(
    () => (events ? resourceEvents(events) : null),
    [events],
  )
  // Minimum width per column (in characters). Matched to the longest cell across all rows so that
  // column widths do not wobble when the rendered rows change.
  const eventWidths = useMemo(
    () => (shownEvents ? columnWidths(shownEvents, shownEvents.columns) : []),
    [shownEvents],
  )

  // Tabs that can answer without reading the body.
  const standalone = tab === "permissions" || tab === "access"

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        const next = tabs.find((entry) => entry === value)
        if (next) onTabChange(next)
      }}
      className="min-h-0 flex-1 gap-0"
    >
      <div
        ref={tabList}
        className="flex items-center gap-2 border-b px-3 py-1.5"
      >
        {/* Do not wrap; scroll horizontally. Refresh is placed outside so that it is always
            visible. The scrollbar is not shown, because it gets thicker on hover, overlaps the
            tabs, and takes the press. A fade at the edge shows that there is more, and the
            vertical wheel also scrolls (same as the row of connection tabs). The parent's
            padding (py-1.5) is included in the container so that the focus outline is not cut
            off. */}
        <div
          ref={setTabStrip}
          onWheel={(event) => {
            if (
              !event.ctrlKey &&
              Math.abs(event.deltaY) > Math.abs(event.deltaX)
            )
              event.currentTarget.scrollLeft += event.deltaY
          }}
          className={`-my-1.5 min-w-0 flex-1 scroll-px-6 overflow-x-auto py-1.5 [mask-image:linear-gradient(to_right,var(--fade-start,black),black_24px,black_calc(100%_-_24px),var(--fade-end,black))] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
            tabsBefore ? "[--fade-start:transparent]" : ""
          } ${tabsAfter ? "[--fade-end:transparent]" : ""}`}
        >
          <TabsList>
            {DETAIL_TABS.filter(({ value }) => tabs.includes(value)).map(
              ({ value, label }) => (
                <TabsTrigger key={value} value={value}>
                  {label}
                </TabsTrigger>
              ),
            )}
          </TabsList>
        </div>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Refresh"
          // The text being edited remains even on re-read (the draft holds the version it was based
          // on).
          title={lastRead && `Last read ${lastRead}`}
          disabled={loading}
          focusableWhenDisabled
          onClick={onReload}
        >
          <RefreshIcon
            className={
              loading
                ? "motion-safe:animate-spin motion-reduce:animate-pulse"
                : undefined
            }
          />
        </Button>
      </div>
      {/* Above the reason, add that it was in the list but is gone. */}
      {errorNote && (
        <p role="status" className="px-4 pt-4 text-sm break-words">
          {errorNote}
        </p>
      )}
      {error && (
        <p role="alert" className="p-4 text-sm break-words text-destructive">
          {error}
        </p>
      )}
      {staleNote && (
        <p
          role="alert"
          className="border-b px-3 py-1.5 text-sm break-words text-destructive"
        >
          {staleNote}
        </p>
      )}
      {!error && !overview && !standalone && (
        <p className="p-4 text-sm">
          <Loading />
        </p>
      )}
      {/* Answered from RBAC alone, so shown even if the body cannot be read. */}
      {sections.permissions && (
        <TabsContent value="permissions" className="min-h-0 overflow-auto p-4">
          <PermissionsView
            {...sections.permissions}
            openRelated={openRelated}
          />
        </TabsContent>
      )}
      {sections.access && (
        <TabsContent value="access" className="min-h-0 overflow-auto p-4">
          <AccessView
            {...sections.access}
            openRelated={openRelated}
            openPermissions={openPermissions}
          />
        </TabsContent>
      )}
      {overview && sections.runs && (
        <TabsContent value="runs" className="min-h-0 overflow-auto p-4">
          <RunsView {...sections.runs} openRelated={openRelated} />
        </TabsContent>
      )}
      {sections.writes && (
        <TabsContent value="writes" className="min-h-0 overflow-auto p-4">
          <RecentWrites {...sections.writes} openRelated={openRelated} />
        </TabsContent>
      )}
      {overview && (
        <>
          {sections.related && (
            <TabsContent value="related" className="min-h-0 overflow-auto p-4">
              <RelatedView {...sections.related} openRelated={openRelated} />
            </TabsContent>
          )}
          <TabsContent value="overview" className="min-h-0 overflow-auto">
            <ResourceOverviewPanel
              overview={overview}
              notices={notices}
              openRelated={openRelated}
              openPermissions={openPermissions}
              trouble={
                trouble && {
                  trouble,
                  eventsRead: events !== null,
                  eventsError,
                  lastLines,
                  onOpenEvents,
                }
              }
              pods={pods}
              sections={sections}
              rolloutAction={rolloutAction}
              podsActions={podsActions}
              resourcesAction={resourcesAction}
              storageActions={storageActions}
              volumesActions={volumesActions}
              stuckActions={stuckActions}
              usedByActions={usedByActions}
              onOpenLogs={onOpenLogs}
              onOpenPodLogs={onOpenPodLogs}
              onAttach={onAttach}
              onFindLabel={onFindLabel}
              onCopy={onCopy}
              onOpenUrl={onOpenUrl}
            />
          </TabsContent>
          {sections.allocation && pods && (
            <TabsContent
              value="pods"
              className="flex min-h-0 flex-col overflow-auto p-4"
            >
              <NodePodsTable {...pods} node={sections.allocation} />
            </TabsContent>
          )}
          <TabsContent
            value="events"
            className="flex min-h-0 flex-col overflow-auto"
          >
            {record && <ChangeRecord record={record} />}
            <div className="min-h-40 flex-1">
              {sections.events ? (
                <WorkloadEvents
                  events={sections.events}
                  owned={ownedEvents}
                  onOwnedChange={onOwnedEventsChange}
                  openRelated={openRelated}
                />
              ) : (
                <>
                  {/* Align the left edge of the text with the cells of the table below. */}
                  {eventsNote && (
                    <p className="px-2 pt-3 pb-2 text-sm text-muted-foreground">
                      {eventsNote}
                    </p>
                  )}
                  {eventsError && (
                    <p
                      role="alert"
                      className="px-2 py-3 text-sm break-words text-destructive"
                    >
                      {errorText(eventsError)}
                    </p>
                  )}
                  {!eventsError && !events && (
                    <p className="px-2 py-3 text-sm">
                      <Loading label="Loading events…" />
                    </p>
                  )}
                  {events && events.rows.length === 0 && (
                    <p className="px-2 py-3 text-sm text-muted-foreground">
                      No events
                    </p>
                  )}
                  {shownEvents && shownEvents.rows.length > 0 && (
                    <>
                      {/* When cut off at the limit, the ordering is also only within the first
                          part. */}
                      {shownEvents.truncated && (
                        <p className="px-2 pt-3 pb-2 text-sm text-muted-foreground">
                          {cappedNote("events", shownEvents.rows.length)}
                        </p>
                      )}
                      {/* Like the list, render only visible rows. Rows do not receive focus;
                          arrow keys are used to scroll the outer element. */}
                      <Table
                        rowHeight={28}
                        scrollLabel="Events"
                        aria-rowcount={shownEvents.rows.length + 1}
                      >
                        <TableHeader>
                          <TableRow aria-rowindex={1}>
                            {shownEvents.columns.map((column, at) => (
                              <TableHead
                                key={column}
                                // Add the left and right padding (px-2).
                                style={{
                                  minWidth: `calc(${eventWidths[at]}ch + 1rem)`,
                                }}
                              >
                                {column}
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <VirtualTableBody
                          count={shownEvents.rows.length}
                          rowHeight={28}
                          rowKey={(index) => shownEvents.rows[index].key}
                        >
                          {(index, rowProps) => (
                            <TableRow {...rowProps}>
                              {shownEvents.columns.map((column, at) => (
                                <TableCell key={column}>
                                  {shownEvents.rows[index].cells[at]}
                                </TableCell>
                              ))}
                            </TableRow>
                          )}
                        </VirtualTableBody>
                      </Table>
                    </>
                  )}
                </>
              )}
            </div>
          </TabsContent>
          {logs && (
            <TabsContent value="logs" className="min-h-0">
              {logs.away || <LogView {...logs} />}
            </TabsContent>
          )}
          {sections.appMetrics && (
            <TabsContent value="metrics" className="flex min-h-0 flex-col">
              <AppMetrics {...sections.appMetrics} />
            </TabsContent>
          )}
          {terminal && (
            <TabsContent value="terminal" keepMounted className="min-h-0">
              {terminalShown && <PodTerminal {...terminal} />}
            </TabsContent>
          )}
          {nodeTerminal && (
            <TabsContent value="terminal" keepMounted className="min-h-0">
              {terminalShown && <NodeTerminal {...nodeTerminal} />}
            </TabsContent>
          )}
          {/* Keep half-typed numbers and paths even when tabs are switched. */}
          {ports && (
            <TabsContent
              value="ports"
              keepMounted
              className="min-h-0 overflow-auto"
            >
              <PodPorts {...ports} />
            </TabsContent>
          )}
          {files && (
            <TabsContent
              value="files"
              keepMounted
              className="min-h-0 overflow-auto"
            >
              <PodFiles {...files} open={tab === "files"} />
            </TabsContent>
          )}
          {tabs.includes("revisions") && (
            <TabsContent
              value="revisions"
              className="flex min-h-0 flex-col overflow-auto p-4 text-sm"
            >
              <RevisionsView
                history={sections.workload?.history ?? null}
                podsError={pods?.error ?? ""}
                onPreview={onPreviewRollback}
                colorScheme={editor.colorScheme}
              />
            </TabsContent>
          )}
          {/* Keep the editor cursor and undo history even when tabs are switched. */}
          <TabsContent value="yaml" keepMounted className="min-h-0">
            <ManifestEditor {...editor} />
          </TabsContent>
        </>
      )}
    </Tabs>
  )
}
