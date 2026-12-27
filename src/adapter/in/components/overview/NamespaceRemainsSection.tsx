import { localTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { NamespaceRemainsValue } from "@/adapter/in/hooks/useNamespaceRemains"
import { formatElapsed } from "@/domain/format"
import type { RemainingObject } from "@/domain/namespace-remains"
import { cappedNote, unreadNote } from "@/domain/read-note"

type Row = RemainingObject & {
  key: string
  kind: string
  group: string
}

// The resources remaining in a Namespace being deleted, listed with their finalizers, the manager
// that wrote them and the time since deletion started.
// There is no operation to remove finalizers.
export function NamespaceRemainsSection({
  openRelated,
  ...view
}: Omit<NamespaceRemainsValue, "refresh"> & { openRelated: OpenRelated }) {
  const rows: Row[] = view.kinds.flatMap(({ kind, group, result }) =>
    (result?.objects ?? []).map((object) => ({
      ...object,
      key: `${group}/${kind?.kind}/${object.name}`,
      kind: kind?.kind ?? "",
      group,
    })),
  )
  const columns: SectionColumn<Row>[] = [
    { name: "Kind", cell: ({ kind }) => kind, sortValue: ({ kind }) => kind },
    {
      name: "Name",
      cell: ({ kind, group, name }) => (
        <RelatedLink
          target={{ group, kind, namespace: view.namespace, name }}
          openRelated={openRelated}
        >
          {name}
        </RelatedLink>
      ),
      sortValue: ({ name }) => name,
      wrap: "wide",
    },
    {
      name: "Finalizers",
      cell: ({ finalizers }) =>
        finalizers.length === 0
          ? "None"
          : finalizers.map((finalizer) => (
              <div key={finalizer} className="break-all">
                {finalizer}
              </div>
            )),
      wrap: "wide",
    },
    {
      name: "Written by",
      cell: ({ writtenBy }) =>
        writtenBy.length === 0
          ? "—"
          : writtenBy.map((manager, at) => (
              // The same manager can write two finalizers, so they are told apart by position
              // biome-ignore lint/suspicious/noArrayIndexKey: same order as finalizers, never reordered
              <div key={at} className="min-w-44 break-all">
                {manager}
              </div>
            )),
      wrap: "narrow",
    },
    {
      name: "Deleting for",
      cell: ({ since }) =>
        since === null ? (
          "Not deleted yet"
        ) : (
          <span title={localTime(new Date(since).toISOString())}>
            {formatElapsed(Math.max(0, Date.now() - since)) || "0s"}
          </span>
        ),
      sortValue: ({ since }) => since,
    },
  ]
  return (
    <OverviewSection
      id="remains"
      title="What is still here"
      initiallyOpen
      readAt={view.readAt}
    >
      <div className="flex flex-col gap-1.5">
        {!view.reported && (
          <p>The namespace controller has not reported what remains yet.</p>
        )}
        {view.reported &&
          view.messages.length === 0 &&
          view.kinds.length === 0 && <p>Nothing is reported as remaining.</p>}
        {view.kindsError && view.kinds.some(({ kind }) => !kind) && (
          <p className="break-words text-destructive">
            {unreadNote("the kinds of this cluster", view.kindsError)}
          </p>
        )}
        {view.messages.map((message) => (
          <p key={message} className="break-words text-muted-foreground">
            {message}
          </p>
        ))}
        {view.kinds.map(({ id, kind, result, secret, resource, count }) => {
          const name = kind?.label ?? id
          if (!kind)
            return view.kindsError ? null : (
              <p key={id} className="break-words">
                {view.kindsUnread
                  ? `Waiting for the kinds of this cluster to read ${resource}…`
                  : `No kind for ${id} was found in this cluster, so its ${count} remaining cannot be listed.`}
              </p>
            )
          if (result?.error)
            return (
              <p key={id} className="break-words text-destructive">
                {unreadNote(name, result.error)}
              </p>
            )
          if (result?.truncated) return <p key={id}>{cappedNote(name)}</p>
          if (secret && !result)
            return (
              <p key={id}>
                {count} {count === 1 ? "Secret is" : "Secrets are"} remaining.
                Secrets are read only when you ask.
              </p>
            )
          return null
        })}
        {view.includeSecrets && (
          <div>
            <JumpButton onClick={view.includeSecrets}>
              Include Secrets
            </JumpButton>
          </div>
        )}
        {view.reading && <Loading label="Reading what is left…" />}
        {rows.length > 0 && (
          <>
            <SectionTable
              label="What is still here"
              columns={columns}
              rows={rows}
              rowKey={({ key }) => key}
            />
            <p className="text-muted-foreground">
              The manager that wrote a finalizer can differ from the controller
              that removes it.
            </p>
          </>
        )}
      </div>
    </OverviewSection>
  )
}
