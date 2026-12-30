import { type ReactNode, useDeferredValue, useMemo, useState } from "react"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"
import { ListHeader } from "@/adapter/in/components/ListHeader"
import { Loading } from "@/adapter/in/components/Loading"
import { NamespaceScope } from "@/adapter/in/components/map/NamespaceScope"
import { type Note, NoteLines } from "@/adapter/in/components/NoteLines"
import type { PaneConfirmation } from "@/adapter/in/components/PaneHeader"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { Button } from "@/adapter/in/ui/button"
import { ExternalLinkIcon, WarningIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { errorMessage } from "@/domain/error-text"
import { plural } from "@/domain/plural"
import {
  ANY_HOST,
  filterHosts,
  type PublishedHost,
  sourceLabel,
} from "@/domain/published-hosts"
import { sentence } from "@/domain/sentence"

// It has two-tier cells, so make every row the same height.
const ROW_HEIGHT = 44

// The right columns are hidden in a minimum-width window, so put the actions next to host.
const COLUMNS = [
  "Host",
  "Actions",
  "Paths",
  "Source",
  "Class or Gateway",
  "Address",
]

export interface PublishedHostsProps {
  // null until read.
  hosts: PublishedHost[] | null
  notes: Note[]
  // Whether some could not be read.
  partial: boolean
  loading: boolean
  lastRead?: string
  onRefresh: () => void
  scope: string | null
  onScopeChange: (scope: string | null) => void
  namespaces: readonly string[]
  onScopeOpen: () => void
  openSource: OpenRelated
  // Question before opening a URL. null if not asking.
  question: PaneConfirmation | null
  onRequestOpen: (url: string) => void
  onConfirmOpen: () => void
  onCancelOpen: () => void
  // Why the URL could not be opened.
  linkError: string
  onCopy: (text: string) => Promise<void>
}

// List of hosts published outside the cluster. Lists Ingresses, HTTPRoutes, and LoadBalancer
// Services, one row per host.
export function PublishedHosts({
  hosts,
  notes,
  partial,
  loading,
  lastRead,
  onRefresh,
  scope,
  onScopeChange,
  namespaces,
  onScopeOpen,
  openSource,
  question,
  onRequestOpen,
  onConfirmOpen,
  onCancelOpen,
  linkError,
  onCopy,
}: PublishedHostsProps) {
  const [scopeOpen, setScopeOpen] = useState(false)
  const [text, setText] = useState("")
  const filter = useDeferredValue(text)
  const shown = useMemo(() => filterHosts(hosts ?? [], filter), [hosts, filter])
  // Result of the last pressed copy.
  const [copied, setCopied] = useState({ text: "", failed: false })
  const copy = async (text: string) => {
    setCopied({ text: "", failed: false })
    try {
      await onCopy(text)
      setCopied({ text: `Copied ${text}`, failed: false })
    } catch (cause) {
      setCopied({
        text: `Could not copy to the clipboard: ${errorMessage(cause)}`,
        failed: true,
      })
    }
  }
  const where = scope === null ? "" : ` in ${scope}`
  return (
    <section
      aria-label="Published Hosts"
      className="flex min-w-0 flex-1 flex-col"
    >
      <ListHeader
        title="Published Hosts"
        count={
          hosts &&
          (shown.length === hosts.length
            ? plural(hosts.length, "item")
            : `${shown.length} of ${plural(hosts.length, "item")}`)
        }
        loading={loading}
        // While reading for the first time, shown below.
        progress={hosts ? "Reading again…" : undefined}
        lastRead={lastRead}
        onRefresh={onRefresh}
      />
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <NamespaceScope
          title="Published Hosts scope"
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
          aria-label="Filter hosts"
          placeholder="Filter hosts"
          className="h-7 w-56 min-w-32"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {/* Live regions inserted later are often not announced, so always render the element. */}
        <p
          role="status"
          className={`min-w-0 flex-1 truncate text-xs ${copied.failed ? "text-destructive" : "text-muted-foreground"}`}
          title={copied.text || undefined}
        >
          {copied.text}
        </p>
      </div>
      {question && (
        <ConfirmationBar
          // If another URL is pressed while the question is shown, move to the safe button again.
          key={question.question}
          confirmation={question}
          onConfirm={onConfirmOpen}
          onCancel={onCancelOpen}
        />
      )}
      <NoteLines
        notes={[
          ...(linkError
            ? [{ id: "link", tone: "failed" as const, text: linkError }]
            : []),
          ...notes,
        ]}
      />
      {hosts === null ? (
        <Loading className="p-3 text-sm" label="Reading published hosts…" />
      ) : shown.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">
          {hosts.length > 0
            ? "No hosts match the filter."
            : partial
              ? `No hosts in what could be read${where}.`
              : `No Ingress, HTTPRoute, or LoadBalancer Service publishes a host${where}.`}
        </p>
      ) : (
        <div className="min-h-0 flex-1">
          <Table
            role="grid"
            aria-label="Published Hosts"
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
                  <HostCells
                    entry={shown[index]}
                    openSource={openSource}
                    onRequestOpen={onRequestOpen}
                    onCopy={(text) => void copy(text)}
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

// Adds a second tier in small text below the first. Without a second tier, only the first is
// placed.
function Lines({ first, second }: { first: ReactNode; second?: ReactNode }) {
  return (
    <>
      <div className="truncate leading-5">{first}</div>
      {second && <div className="truncate text-xs leading-4">{second}</div>}
    </>
  )
}

function HostCells({
  entry,
  openSource,
  onRequestOpen,
  onCopy,
  tabIndex,
}: {
  entry: PublishedHost
  openSource: OpenRelated
  onRequestOpen: (url: string) => void
  onCopy: (text: string) => void
  // Only the current row's button is a Tab stop.
  tabIndex: number | undefined
}) {
  const {
    host,
    known,
    paths,
    source,
    via,
    addresses,
    url,
    copy,
    problems,
    same,
  } = entry
  const label = sourceLabel(source)
  const shownHost = host === "*" ? ANY_HOST : known ? host : sentence(host)
  const open = openSource(source)
  const problem = sentence(problems.join("; "))
  const others = same.join(", ")
  return (
    <>
      <TableCell
        className="max-w-72"
        title={[shownHost, problem].filter(Boolean).join("\n")}
      >
        <Lines
          first={shownHost}
          second={
            problem && (
              <span className="inline-flex max-w-full items-center gap-1 text-warning">
                <WarningIcon className="size-3 shrink-0" />
                <span className="truncate">{problem}</span>
              </span>
            )
          }
        />
      </TableCell>
      <TableCell>
        <div className="flex gap-1.5">
          {url && (
            <Button
              variant="outline"
              size="xs"
              aria-label={`Open ${url} in browser`}
              title={url}
              tabIndex={tabIndex}
              onClick={() => onRequestOpen(url)}
            >
              <ExternalLinkIcon />
              Open…
            </Button>
          )}
          {copy && (
            <Button
              variant="outline"
              size="xs"
              aria-label={`Copy ${copy}`}
              title={copy}
              tabIndex={tabIndex}
              onClick={() => onCopy(copy)}
            >
              Copy
            </Button>
          )}
        </div>
      </TableCell>
      <TableCell
        className="max-w-56"
        title={[...paths, others && `Same host and path: ${others}`]
          .filter(Boolean)
          .join("\n")}
      >
        <Lines
          first={paths.join(", ") || "—"}
          // So that it is not pushed out by the host problem text, put the overlapping peer below
          // path.
          second={others && `Also in ${others}`}
        />
      </TableCell>
      <TableCell className="max-w-56" title={label}>
        <Lines
          first={
            open ? (
              <Button
                variant="link"
                size="text"
                className="max-w-full"
                aria-label={`Open ${label}`}
                tabIndex={tabIndex}
                onClick={open}
              >
                <span className="truncate">{source.name}</span>
              </Button>
            ) : (
              source.name
            )
          }
          second={`${source.kind} in ${source.namespace}`}
        />
      </TableCell>
      <TableCell className="max-w-40 truncate" title={via || undefined}>
        {via || "—"}
      </TableCell>
      <TableCell className="max-w-40 truncate" title={addresses.join("\n")}>
        {addresses.join(", ")}
      </TableCell>
    </>
  )
}
