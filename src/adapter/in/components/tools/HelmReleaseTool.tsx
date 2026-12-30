import { useId, useMemo, useState } from "react"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { HelmComparisonView } from "@/adapter/in/components/tools/HelmComparisonView"
import { RevealValues } from "@/adapter/in/components/tools/RevealValues"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type {
  HelmReleaseValue,
  HelmView,
} from "@/adapter/in/hooks/useHelmRelease"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/adapter/in/ui/tabs"
import { type HelmRevision, statusTone } from "@/domain/helm-release"
import { toYaml } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import { cappedNote } from "@/domain/read-note"
import { apiGroupOf } from "@/domain/resource"
import { sentence } from "@/domain/sentence"
import type { ColorScheme } from "@/domain/settings"

const VIEWS: Record<HelmView, string> = {
  history: "History",
  resources: "Resources",
  values: "Values",
}
const VIEW_ORDER: readonly HelmView[] = ["history", "resources", "values"]

type HelmReleaseToolProps = Omit<HelmReleaseValue, "refresh"> & {
  onRefresh: () => void
  openRelated: OpenRelated
  colorScheme: ColorScheme
}

function Status({ status }: { status: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <StatusDot tone={statusTone(status)} />
      {sentence(status)}
    </span>
  )
}

const failure = (text: string) => (
  <p role="alert" className="break-words text-destructive">
    {text}
  </p>
)

// One Helm release. Reads its history and comparison, whether the created resources exist, and the
// passed values. Does not change the cluster.
export function HelmReleaseTool(props: HelmReleaseToolProps) {
  const { view, onViewChange, revisions, truncated, history, selected } = props
  const { latest, content, onSelect, onRefresh } = props
  const id = useId()
  const refresh = (
    <Button
      variant="outline"
      size="sm"
      className="ml-auto"
      disabled={history.loading || content.loading}
      focusableWhenDisabled
      onClick={onRefresh}
    >
      Refresh
    </Button>
  )
  if (!selected || !latest)
    return (
      <div className="flex flex-col items-start gap-3 p-4 text-sm">
        {history.error &&
          failure(`Can't tell which revisions exist: ${history.error}`)}
        {!history.read
          ? history.loading && <Loading label="Reading revisions…" />
          : !history.error && (
              <p>
                No revision of this release is stored in Secrets here. It may
                not be installed yet, or it may be stored in ConfigMaps or SQL,
                which are not read.
              </p>
            )}
        {refresh}
      </div>
    )
  const { value } = content
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-sm">
      {history.error && failure(`Could not refresh: ${history.error}`)}
      {truncated && <p className="text-warning">{cappedNote("revisions")}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <label htmlFor={id} className="flex items-center gap-2">
          Revision
          <NativeSelect
            id={id}
            size="sm"
            value={selected.uid}
            onChange={(event) => onSelect(event.currentTarget.value)}
          >
            {revisions.map((revision) => (
              <NativeSelectOption key={revision.uid} value={revision.uid}>
                {revisionName(revision, latest)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <Status status={selected.status} />
        {value?.chart && (
          <span className="break-words">
            {`Chart ${value.chart.name} ${value.chart.version}`}
            {value.chart.appVersion &&
              `, app version ${value.chart.appVersion}`}
          </span>
        )}
        {value && content.loading && !content.revealing && (
          <Loading label="Reading again…" />
        )}
        {refresh}
      </div>
      {value?.description && (
        <p className="break-words text-muted-foreground">{value.description}</p>
      )}
      {content.error &&
        failure(
          `Could not read revision ${selected.revision}: ${content.error}`,
        )}
      {content.problem &&
        failure(
          `Could not read what is in revision ${selected.revision}: ${content.problem}.`,
        )}
      {!value && content.loading && <Loading label="Reading the revision…" />}
      <Tabs
        value={view}
        onValueChange={(next) => {
          const found = VIEW_ORDER.find((view) => view === next)
          if (found) onViewChange(found)
        }}
        className="flex-1 gap-3"
      >
        <TabsList>
          {VIEW_ORDER.map((view) => (
            <TabsTrigger key={view} value={view}>
              {VIEWS[view]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="history" className="flex flex-col gap-4">
          <History {...props} latest={latest} />
        </TabsContent>
        <TabsContent value="resources" className="flex flex-col gap-2">
          <Resources {...props} isLatest={selected === latest} />
        </TabsContent>
        <TabsContent value="values" className="flex flex-col gap-2">
          <Values {...props} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

const revisionName = ({ uid, revision }: HelmRevision, latest: HelmRevision) =>
  uid === latest.uid ? `${revision} (latest)` : String(revision)

function History({
  revisions,
  latest,
  comparison,
  colorScheme,
}: HelmReleaseToolProps & { latest: HelmRevision }) {
  return (
    <>
      <div className="shrink-0">
        <SectionTable
          label="Revisions"
          columns={[
            {
              name: "Revision",
              cell: (revision) => revisionName(revision, latest),
            },
            {
              name: "Status",
              cell: ({ status }) => <Status status={status} />,
            },
            {
              name: "Updated",
              cell: ({ updatedAt }) => <Elapsed at={updatedAt} />,
            },
          ]}
          rows={revisions}
          rowKey={({ uid }) => uid}
        />
      </div>
      {revisions.length > 1 ? (
        <Compare
          revisions={revisions}
          latest={latest}
          comparison={comparison}
          colorScheme={colorScheme}
        />
      ) : (
        <p className="text-muted-foreground">No earlier revision is kept.</p>
      )}
    </>
  )
}

function Compare({
  revisions,
  latest,
  comparison,
  colorScheme,
}: {
  revisions: readonly HelmRevision[]
  latest: HelmRevision
  comparison: HelmReleaseValue["comparison"]
  colorScheme: ColorScheme
}) {
  const id = useId()
  const [picked, setPicked] = useState<{ from?: string; to?: string }>({})
  const find = (uid: string | undefined) =>
    revisions.find((revision) => revision.uid === uid)
  const { pair } = comparison
  // Keeps the compared pair selected when switching tabs and back
  const to = find(picked.to) ?? find(pair?.to.uid) ?? latest
  const from =
    find(picked.from) ??
    find(pair?.from.uid) ??
    revisions.find(({ revision }) => revision < to.revision) ??
    to
  // The lower number goes first regardless of selection order
  const [before, after] = from.revision <= to.revision ? [from, to] : [to, from]
  const select = (
    label: string,
    side: "from" | "to",
    { uid }: HelmRevision,
  ) => (
    <>
      <label htmlFor={`${id}-${side}`}>{label}</label>
      <NativeSelect
        id={`${id}-${side}`}
        size="sm"
        aria-label={`${label} revision`}
        value={uid}
        onChange={(event) => {
          setPicked({
            from: from.uid,
            to: to.uid,
            [side]: event.currentTarget.value,
          })
          comparison.onClear()
        }}
      >
        {revisions.map((revision) => (
          <NativeSelectOption key={revision.uid} value={revision.uid}>
            {revisionName(revision, latest)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </>
  )
  return (
    <section aria-label="Compare revisions" className="flex flex-col gap-2">
      <h3 className="font-semibold">Compare revisions</h3>
      <p className="text-muted-foreground">
        Compares what Helm rendered, not what is in the cluster now.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {select("Compare", "from", from)}
        {select("with", "to", to)}
        <Button
          variant="outline"
          size="sm"
          disabled={before === after || comparison.loading}
          focusableWhenDisabled
          onClick={() => comparison.onCompare(before, after)}
        >
          Compare
        </Button>
        {before === after && (
          <span role="status" className="text-muted-foreground">
            Select two different revisions.
          </span>
        )}
      </div>
      {pair && (
        <HelmComparisonView
          {...comparison}
          beforeLabel={`Revision ${revisionName(pair.from, latest)}`}
          afterLabel={`Revision ${revisionName(pair.to, latest)}`}
          colorScheme={colorScheme}
        />
      )}
    </section>
  )
}

function Resources({
  content: { value },
  existence,
  isLatest,
  refOf,
  openRelated,
}: HelmReleaseToolProps & { isLatest: boolean }) {
  if (!value) return null
  const { resources, unparsed, namespace } = value
  const rows = resources.map((resource, at) => ({
    at,
    resource,
    ref: refOf(resource, namespace),
  }))
  const stateOf = ({ at, resource, ref }: (typeof rows)[number]) => {
    if (resource.hook) return `Hook: ${resource.hook.join(", ") || "no event"}`
    if (!isLatest) return "—"
    if (!ref) return "Can't check: the cluster does not list this kind"
    const check = existence.checks?.get(at)
    switch (check?.state) {
      case "found":
        return "Exists"
      case "missing":
        return "Missing"
      case "unknown":
        return `Can't check: ${existence.brief(check.reason)}`
      default:
        return existence.loading ? "Checking…" : "Not checked"
    }
  }
  const hooks = resources.filter(({ hook }) => hook).length
  const checkable = rows.filter(
    ({ resource, ref }) => ref && !resource.hook,
  ).length
  const { checks } = existence
  const missing = rows.filter(
    ({ at }) => checks?.get(at)?.state === "missing",
  ).length
  // Includes those whose kind is unknown and could not be checked
  const unknown = rows.filter(
    ({ at, resource, ref }) =>
      !resource.hook && (!ref || checks?.get(at)?.state === "unknown"),
  ).length
  const summary = [
    missing > 0 &&
      `${plural(missing, "resource")} of this revision ${missing === 1 ? "is" : "are"} missing from the cluster.`,
    unknown > 0 && `${plural(unknown, "resource")} could not be checked.`,
  ].filter(Boolean)
  return (
    <>
      {isLatest && existence.loading && (
        <Loading
          label="Checking resources in the cluster…"
          progress={existence.progress}
        />
      )}
      <p role="status">
        {isLatest
          ? checks &&
            (summary.join(" ") ||
              (checks.size > 0 && "No checked resource is missing."))
          : "Only the resources of the latest revision are checked in the cluster."}
      </p>
      {isLatest && hooks > 0 && (
        <p className="text-muted-foreground">
          {`${plural(hooks, "hook")} ${hooks === 1 ? "is" : "are"} not checked, because Helm usually deletes them after they run.`}
        </p>
      )}
      {isLatest && existence.checks && existence.checks.size < checkable && (
        <p className="text-warning">
          {`Only the first ${existence.checks.size} of ${plural(checkable, "resource")} were checked.`}
        </p>
      )}
      <Unparsed count={unparsed} />
      {rows.length === 0 ? (
        unparsed === 0 && <p>This revision has no resources.</p>
      ) : (
        <SectionTable
          label="Resources"
          columns={[
            {
              name: "Kind",
              cell: ({ resource }) => resource.kind,
              sortValue: ({ resource }) => resource.kind,
            },
            {
              name: "Name",
              wrap: "wide",
              cell: ({ resource, ref }) =>
                ref ? (
                  <RelatedLink
                    target={{
                      group: apiGroupOf(resource.apiVersion),
                      kind: resource.kind,
                      namespace: ref.namespace,
                      name: resource.name,
                    }}
                    openRelated={openRelated}
                  >
                    {resource.name}
                  </RelatedLink>
                ) : (
                  resource.name || "—"
                ),
              sortValue: ({ resource }) => resource.name,
            },
            {
              name: "Namespace",
              cell: ({ resource, ref }) =>
                (ref ? ref.namespace : resource.namespace) ?? "—",
            },
            { name: "In the cluster", wrap: "narrow", cell: stateOf },
          ]}
          rows={rows}
          rowKey={({ at }) => String(at)}
        />
      )}
    </>
  )
}

function Unparsed({ count }: { count: number }) {
  return (
    count > 0 && (
      <p className="text-warning">
        {`${plural(count, "document")} in the manifest could not be read, so some resources may not be listed.`}
      </p>
    )
  )
}

function Values({ content }: HelmReleaseToolProps) {
  const { value, revealed } = content
  const text = useMemo(
    () => (value?.values ? toYaml(value.values) : ""),
    [value],
  )
  if (!value && !revealed) return null
  return (
    <>
      <p className="text-muted-foreground">
        Only the values that were set for this release. Chart defaults are not
        included.
      </p>
      {value && !text ? (
        <p>No values were set for this revision.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <RevealValues {...content} />
            {!revealed && !content.revealing && (
              <span className="text-muted-foreground">
                All values are hidden, because any of them can be a secret.
              </span>
            )}
          </div>
          {text && (
            <pre className="border p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text">
              {text}
            </pre>
          )}
        </>
      )}
    </>
  )
}
