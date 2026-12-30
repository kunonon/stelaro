import { useState } from "react"
import { daySeconds } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { NamespaceScope } from "@/adapter/in/components/map/NamespaceScope"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import type {
  AccessRow,
  MyAccess,
  PodActionRow,
} from "@/adapter/in/hooks/useMyAccess"
import { Button } from "@/adapter/in/ui/button"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import type { AccessAnswer, AccessQuestion, PodActionId } from "@/domain/access"
import { errorText } from "@/domain/error-text"

const ANSWERS: Record<AccessAnswer, string> = {
  allowed: "Yes",
  some: "Some names",
  denied: "No",
  unknown: "Can't determine",
}

// This table is for finding what you can do, so what you cannot do is dimmed. The meaning is
// conveyed by text.
function Answer({ answer }: { answer: AccessAnswer }) {
  return (
    <span className={answer === "allowed" ? "" : "text-muted-foreground"}>
      {ANSWERS[answer]}
    </span>
  )
}

const VERB_LABELS = {
  list: "List",
  create: "Create",
  update: "Update",
  delete: "Delete",
} as const
const VERBS = Object.keys(VERB_LABELS) as (keyof typeof VERB_LABELS)[]

const POD_ACTION_LABELS: Record<PodActionId, string> = {
  logs: "Logs",
  shell: "Shell",
  attach: "Attach",
  portForward: "Port forward",
  debug: "Debug: add a container",
  debugCopy: "Debug: copy the pod",
}

const POD_COLUMNS: SectionColumn<PodActionRow>[] = [
  { name: "Action", cell: ({ id }) => POD_ACTION_LABELS[id] },
  {
    name: "Allowed",
    cell: ({ answer, asking }) =>
      asking ? (
        <span className="text-muted-foreground">Checking…</span>
      ) : (
        <Answer answer={answer} />
      ),
  },
  {
    name: "Permission",
    cell: ({ needs, note }) => (
      <div className="min-w-64 text-muted-foreground">
        {needs}
        {note && <div className="text-xs">{note}</div>}
      </div>
    ),
    wrap: "wide",
  },
]

function KindTable({
  label,
  rows,
  onCheck,
}: {
  label: string
  rows: AccessRow[]
  onCheck: (questions: readonly AccessQuestion[]) => void
}) {
  const columns: SectionColumn<AccessRow>[] = [
    {
      name: "Kind",
      cell: ({ label, group }) => (
        // In a narrow pane, group moves to a lower line so that the 4 answers are visible without
        // scrolling sideways
        <div className="min-w-28">
          {label}
          {group && (
            <span className="block text-muted-foreground @lg:inline">
              {" "}
              {group}
            </span>
          )}
        </div>
      ),
      wrap: "narrow",
    },
    ...VERBS.map((verb) => ({
      name: VERB_LABELS[verb],
      cell: ({ answers }: AccessRow) => <Answer answer={answers[verb]} />,
    })),
    // On clusters decided by rules alone, there is nothing to ask
    ...(rows.some(({ undecided }) => undecided.length > 0)
      ? [
          {
            name: "Check",
            cell: ({ label, group, undecided, asking }: AccessRow) =>
              undecided.length > 0 ? (
                // The button stays after the press, keeping focus
                <Button
                  variant="outline"
                  size="xs"
                  // Tell apart kinds with the same name by group, as in the table
                  aria-label={[asking ? "Checking" : "Check", label, group]
                    .filter(Boolean)
                    .join(" ")}
                  disabled={asking}
                  focusableWhenDisabled
                  onClick={() => onCheck(undecided)}
                >
                  {asking ? "Checking…" : "Check"}
                </Button>
              ) : (
                ""
              ),
          },
        ]
      : []),
  ]
  return (
    <div className="@container">
      <SectionTable
        label={label}
        columns={columns}
        rows={rows}
        rowKey={({ key }) => key}
      />
    </div>
  )
}

// For one scope: whether it is being read, why it could not be read, and whether there are
// undecided answers
function ScopeNotes({
  loading,
  ready,
  error,
  incomplete,
  checkError,
}: Pick<
  MyAccess["inside"],
  "loading" | "ready" | "error" | "incomplete" | "checkError"
>) {
  return (
    <>
      {loading && (
        <Loading
          label={ready ? "Reading again…" : "Reading your permissions…"}
        />
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {`Could not read your permissions: ${errorText(error)}`}
        </p>
      )}
      {incomplete && (
        <p className="text-warning">
          {error
            ? "Use Check to ask about one kind."
            : "This cluster cannot list all of your permissions. Use Check to ask about one kind."}
        </p>
      )}
      {checkError && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {`Could not check: ${errorText(checkError)}`}
        </p>
      )}
    </>
  )
}

// The table of what you can do
export function MyAccessTool({
  access,
  namespaces,
  onNamespacesNeeded,
}: {
  access: MyAccess
  // Selectable namespaces. A user who cannot list types a name to choose.
  namespaces: readonly string[]
  onNamespacesNeeded: () => void
}) {
  const [picking, setPicking] = useState(false)
  const { namespace, inside, cluster } = access
  const where = namespace === null ? "all namespaces" : `namespace ${namespace}`
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-4 text-sm">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <NamespaceScope
            title="My Access scope"
            scope={namespace}
            namespaces={namespaces}
            open={picking}
            onOpenChange={(open) => {
              if (open) onNamespacesNeeded()
              setPicking(open)
            }}
            onChange={access.setNamespace}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={inside.loading}
            focusableWhenDisabled
            onClick={access.refresh}
          >
            Refresh
          </Button>
          {inside.readAt !== null && (
            <span className="ml-auto text-xs text-muted-foreground">
              Read at {daySeconds(inside.readAt, Date.now())}
            </span>
          )}
        </div>
        <p className="text-muted-foreground">
          Admission policies and quotas can still refuse an allowed operation.
        </p>
        <ScopeNotes {...inside} />
      </div>
      {inside.ready && (
        <>
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">Pod actions</h3>
            <SectionTable
              label={`Pod actions in ${where}`}
              columns={POD_COLUMNS}
              rows={access.pods}
              rowKey={({ id }) => id}
            />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">{`Kinds in ${where}`}</h3>
            <KindTable
              label={`Kinds in ${where}`}
              rows={access.rows}
              onCheck={inside.check}
            />
          </section>
        </>
      )}
      <section className="flex flex-col gap-2">
        <Disclosure
          open={cluster.open}
          className="font-semibold"
          onOpenChange={cluster.setOpen}
        >
          Cluster-wide kinds
        </Disclosure>
        {cluster.open && (
          <>
            {/* For All namespaces, these are the same rules, so the notice is already above */}
            {namespace !== null && <ScopeNotes {...cluster} />}
            {cluster.ready && (
              <KindTable
                label="Cluster-wide kinds"
                rows={cluster.rows}
                onCheck={cluster.check}
              />
            )}
          </>
        )}
      </section>
    </div>
  )
}
