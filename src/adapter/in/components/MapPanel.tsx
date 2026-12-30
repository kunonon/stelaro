import type * as React from "react"
import { useEffect, useMemo, useRef } from "react"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import { localTime } from "@/adapter/in/components/date-time"
import { AccessIcon } from "@/adapter/in/components/map/AccessIcon"
import {
  type AccessEntry,
  AccessList,
} from "@/adapter/in/components/map/AccessList"
import type { KnownMarks } from "@/adapter/in/components/map/known-marks"
import { MapLink, PolicyLink } from "@/adapter/in/components/map/MapLink"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"
import { SharedServices } from "@/adapter/in/components/map/SharedServices"
import type { MapTrace } from "@/adapter/in/components/map-trace"
import { OpenLink } from "@/adapter/in/components/OpenLink"
import { ValueActions } from "@/adapter/in/components/ValueActions"
import { Button } from "@/adapter/in/ui/button"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BanIcon,
  CloseIcon,
  GitOpsIcon,
  HelpIcon,
  ShieldIcon,
  WarningIcon,
} from "@/adapter/in/ui/icons"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import {
  type ApplicationNode,
  type ApplicationSource,
  appliedRevision,
  appSetOf,
  destinationLabel,
  type ManagedResource,
  operationText,
  projectOf,
  type RevisionAt,
  revisionCopy,
  revisionLinks,
  shortRevision,
  sourceName,
} from "@/domain/argo-cd"
import { dnsReach, NODE_DNS_NOTE } from "@/domain/cluster-dns"
import {
  type AccessPair,
  applicationOf,
  type ClusterMapModel,
  type EdgeDirection,
  type MapSelection,
  type MapSubject,
  refOf,
} from "@/domain/cluster-map"
import type { CreateStart } from "@/domain/create-start"
import { workloadId } from "@/domain/failure-watch"
import { hasCommitPages } from "@/domain/git-link"
import { wholeUrl, withoutCredentials } from "@/domain/link"
import {
  type AccessState,
  type Direction,
  externalAccess,
  isolatedBy,
  isSelected,
} from "@/domain/network-policy"
import { plural } from "@/domain/plural"
import type { ResourceRef } from "@/domain/resource"
import { sentence } from "@/domain/sentence"
import { serviceInputs, serviceReach } from "@/domain/service-reach"
import { sharedServices } from "@/domain/service-workloads"

interface MapPanelProps {
  model: ClusterMapModel
  subject: MapSubject
  // Reachability with the selected target. null when it cannot be shown (NetworkPolicy was not
  // fully read).
  access: Map<string, AccessPair> | null
  onSelect: (selection: MapSelection) => void
  onOpen: (target: ResourceRef) => void
  // Opens policy drafts in the add-resource pane. If not passed, no draft is offered.
  onDraft?: (start: CreateStart) => void
  onShowNamespace: (namespace: string) => void
  // Shows the NetworkPolicy list of that namespace.
  onShowPolicies: (namespace: string) => void
  onClose: () => void
  // When a reachability peer is hovered (or focused), and when it is left (null). The map draws the
  // arrows to that peer emphasized.
  onTrace: (trace: MapTrace | null) => void
  // The selection is not on the current map (hidden by the filter, or its card disappeared in By
  // application), so no arrows can be drawn.
  offMap?: boolean
  // Button that keeps only related peers (map/RelatedControl.tsx).
  related?: React.ReactNode
  // Marks of known failures.
  known?: KnownMarks
}

// Limit on the number of items listed. Beyond it, only the count is shown.
const MAX_LISTED = 40

// The frame and width are held by map/MapSidePanel.tsx. The content is recreated on every
// reselection, so the scroll region is here.
const PANEL = "flex min-h-0 flex-1 flex-col overflow-y-auto"

// How to read the map. Shown on the right while nothing is selected. With argoCd, also shows how to
// read the Argo CD marks.
export function MapLegend({ argoCd = false }: { argoCd?: boolean }) {
  const items: [React.ReactNode, string][] = [
    [<StatusDot key="ok" tone="ok" />, "Pod running and ready"],
    [<StatusDot key="wait" tone="progressing" />, "Pod starting or not ready"],
    [<StatusDot key="bad" tone="failing" />, "Pod failing"],
    [<StatusDot key="done" tone="done" />, "Pod completed"],
    [<StatusDot key="idle" tone="idle" />, "No pods"],
    [<ShieldIcon key="np" className="size-3" />, "Selected by a NetworkPolicy"],
  ]
  const marks: [React.ReactNode, string][] = [
    [
      <ArrowRightIcon key="out" className="size-3 text-flow-out" />,
      "The selection can reach it (a policy allows it)",
    ],
    [
      <ArrowLeftIcon key="in" className="size-3 text-flow-in" />,
      "It can reach the selection (a policy allows it)",
    ],
    [
      <ArrowRightIcon key="open" className="size-3 text-muted-foreground/60" />,
      "Not restricted on either side",
    ],
    [
      <WarningIcon key="some" className="size-3 text-warning" />,
      "Allowed for some pods only",
    ],
    [<BanIcon key="no" className="size-3 text-destructive/80" />, "Blocked"],
    [<HelpIcon key="q" className="size-3 text-warning" />, "Cannot tell"],
  ]
  const list = (entries: [React.ReactNode, string][]) => (
    <ul className="flex flex-col gap-1.5">
      {entries.map(([mark, label]) => (
        <li key={label} className="flex items-center gap-2 text-xs">
          <span className="flex w-4 shrink-0 justify-center">{mark}</span>
          {label}
        </li>
      ))}
    </ul>
  )
  return (
    <div className={PANEL}>
      <header className="border-b px-3 py-2">
        <h3 className="font-semibold">Legend</h3>
      </header>
      <Section title="Rows">{list(items)}</Section>
      <Section title="After you select something">
        {list(marks)}
        <Muted>
          Lines are drawn only where a NetworkPolicy allows the traffic.
          Reachability comes from the manifests, not from observed traffic.
        </Muted>
      </Section>
      {argoCd && (
        <Section title="Argo CD">
          {list([
            [
              <GitOpsIcon
                key="synced"
                className="size-3 text-muted-foreground"
              />,
              "Managed by an Argo CD application",
            ],
            [
              <GitOpsIcon key="out" className="size-3 text-warning" />,
              "Out of sync with Git",
            ],
            [
              <GitOpsIcon key="prune" className="size-3 text-destructive" />,
              "Removed from Git, will be pruned",
            ],
          ])}
          <Muted>
            Select an application to see what it manages. Resources are linked
            through the application status, so only resources in this cluster
            are marked.
          </Muted>
        </Section>
      )}
    </div>
  )
}

// Description of an Argo CD Application. Shows sync and health, sources, destination, project, and
// managed resources.
export function ApplicationPanel({
  model,
  application,
  related,
  onSelect,
  onOpen,
  onClose,
  onOpenUrl,
  onCopy,
  onOpenArgoCd,
  readingArgoCd = false,
  onLeave,
}: {
  model: ClusterMapModel
  application: ApplicationNode
  // This panel was removed (something else was selected). Withdraw what is being read and the
  // question.
  onLeave?: () => void
  // Opens a URL after confirming it. If not passed, the URL is shown as plain text.
  onOpenUrl?: (url: string) => void
  onCopy?: (text: string) => Promise<void>
  // Looks up the URL of the Argo CD UI and opens it.
  onOpenArgoCd?: (application: ApplicationNode) => void
  // Whether that URL is being read.
  readingArgoCd?: boolean
  // Button that keeps only related items (map/RelatedControl.tsx).
  related?: React.ReactNode
  onSelect: (selection: MapSelection) => void
  onOpen: (target: ResourceRef) => void
  onClose: () => void
}) {
  const leave = useRef(onLeave)
  leave.current = onLeave
  useEffect(() => () => leave.current?.(), [])
  const argoCd = model.argoCd
  const target = refOf("Application", application.namespace, application.name)
  const project = argoCd ? projectOf(argoCd, application) : null
  const appSet = argoCd ? appSetOf(argoCd, application) : null
  const parent = application.parent
    ? applicationOf(model, application.parent)
    : null
  const children = application.children
    .map((key) => applicationOf(model, key))
    .filter((child): child is ApplicationNode => child !== null)
  // With multiple sources, show the compared revision per source (the same rule as the Sources
  // table in the detail pane). When the numbers do not match, show them joined under Sync so as not
  // to mix them up.
  const revisionPerSource =
    application.sources.length > 1 &&
    application.compared.length === application.sources.length
  // When the latest sync has not succeeded, and on dry run, that revision was not necessarily
  // applied.
  const applied = appliedRevision(application.operation)
  // When listing revisions of multiple sources, adds which source each belongs to.
  const sourceNote = (entry: RevisionAt, all: readonly RevisionAt[]) => {
    const name = all.length > 1 ? sourceName(entry) : ""
    return name && ` (${name})`
  }
  // suffix is output as a continuation of the value, before links and buttons.
  const revision = (
    entry: RevisionAt,
    suffix = "",
    links = revisionLinks(entry),
  ) => {
    return (
      <>
        {shortRevision(entry.revision)}
        {suffix}
        <ValueActions
          links={links}
          // When a commit page can be built, do not place a copy button (the width is narrow).
          copy={links.length > 0 ? undefined : revisionCopy(entry.revision)}
          onOpenUrl={onOpenUrl}
          onCopy={onCopy}
        />
      </>
    )
  }
  // Link only when the source at comparison time is the same as the current spec (after changing
  // the source, it differs until the next comparison finishes).
  const comparedOf = (source: ApplicationSource, index: number) => {
    const entry = application.compared[index]
    const same = entry.repoURL === source.repoURL && entry.path === source.path
    return revision(entry, "", same ? undefined : [])
  }
  // Select it if it is a row (workload) on the map; otherwise open it in the detail pane.
  const workloadOf = (
    group: string,
    kind: string,
    namespace: string,
    name: string,
  ) =>
    model.namespaces
      .find((entry) => entry.name === namespace)
      ?.workloads.find(
        (workload) =>
          workload.group === group &&
          workload.kind === kind &&
          workload.name === name,
      ) ?? null
  // The list shows only the head, so put rows to be removed (Prune), out-of-sync rows, and
  // unhealthy rows first.
  const rank = (resource: ManagedResource) =>
    resource.prune
      ? 0
      : resource.sync === "OutOfSync"
        ? 1
        : resource.argoHealth === "Degraded" ||
            resource.argoHealth === "Missing"
          ? 2
          : 3
  const resources = application.resources
    .filter(
      (resource) =>
        !(resource.group === "argoproj.io" && resource.kind === "Application"),
    )
    .sort((a, b) => rank(a) - rank(b))
  const outOfSync = resources.filter(
    (resource) => resource.sync === "OutOfSync",
  ).length
  return (
    <div className={PANEL}>
      <header className="flex items-start gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          {/* Target to move focus to after reselection. Not a Tab stop. */}
          <h3
            tabIndex={-1}
            className="-mx-1 rounded-sm px-1 flex items-center gap-1.5 font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
          >
            <GitOpsIcon className="size-3.5 shrink-0" />
            <span className="truncate">{application.name}</span>
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            Application in {application.namespace}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Clear selection"
          onClick={onClose}
        >
          <CloseIcon />
        </Button>
      </header>
      <div className="flex flex-wrap gap-2 px-3 py-2">
        {target && (
          <Button variant="outline" size="sm" onClick={() => onOpen(target)}>
            Open details
          </Button>
        )}
        {onOpenArgoCd && (
          <Button
            variant="outline"
            size="sm"
            // Keep focus from being lost from the pressed button.
            focusableWhenDisabled
            disabled={readingArgoCd}
            onClick={() => onOpenArgoCd(application)}
          >
            Open in Argo CD
          </Button>
        )}
        {parent && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onSelect({ type: "application", key: parent.key })}
          >
            Select parent {parent.name}
          </Button>
        )}
        <p
          role="status"
          className={
            readingArgoCd ? "w-full text-xs text-muted-foreground" : "sr-only"
          }
        >
          {readingArgoCd && "Reading argocd-cm…"}
        </p>
      </div>
      {related}
      <Section title="Status">
        <p>Sync: {application.sync || "Unknown"}</p>
        {!revisionPerSource &&
          application.compared.map((entry, index) => (
            <p
              // biome-ignore lint/suspicious/noArrayIndexKey: a list whose order does not change
              key={index}
              className="break-words"
            >
              Compared revision:{" "}
              {revision(entry, sourceNote(entry, application.compared))}
            </p>
          ))}
        {application.synced.map((entry, index) => (
          <p
            // biome-ignore lint/suspicious/noArrayIndexKey: a list whose order does not change
            key={index}
            className="break-words"
          >
            {applied ? "Last sync revision: " : "Attempted revision: "}
            {revision(
              entry,
              `${sourceNote(entry, application.synced)}${
                applied ? "" : ` (${operationText(application.operation)})`
              }`,
            )}
          </p>
        ))}
        <p className="flex items-center gap-1.5">
          <StatusDot tone={application.health} />
          Health: {application.argoHealth || "Unknown"}
        </p>
        {application.message && <Muted>{application.message}</Muted>}
        <p>
          {application.autoSync
            ? `Automated sync${
                application.autoSync.prune || application.autoSync.selfHeal
                  ? ` (${[
                      application.autoSync.prune && "prune",
                      application.autoSync.selfHeal && "self-heal",
                    ]
                      .filter(Boolean)
                      .join(", ")})`
                  : ""
              }`
            : "Manual sync"}
        </p>
        {application.operation && (
          <p className="break-words">
            Last operation: {operationText(application.operation)}
            {application.operation.finishedAt &&
              ` at ${localTime(application.operation.finishedAt)}`}
            {application.operation.message &&
              ` (${application.operation.message})`}
          </p>
        )}
      </Section>
      {application.conditions.length > 0 && (
        <Section title="Conditions">
          <ul className="flex flex-col gap-1">
            {application.conditions.map((condition, index) => (
              <li
                // Add the position so that keys do not collide even when conditions with the same
                // type and message appear.
                // biome-ignore lint/suspicious/noArrayIndexKey: a list whose order does not change
                key={`${condition.type}/${condition.message}/${index}`}
                className="break-words text-xs"
              >
                <span className="font-medium">{condition.type}</span>
                {condition.message && `: ${condition.message}`}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Source">
        {application.sources.length === 0 && <Muted>No source</Muted>}
        <ul className="flex flex-col gap-1">
          {application.sources.map((source, index) => (
            <li
              // The same repository may be used by several sources, so include the path and
              // revision too.
              key={`${source.repoURL}/${source.path}/${source.chart}/${source.targetRevision}/${source.ref}`}
              className="break-words text-xs"
            >
              {withoutCredentials(source.repoURL)}
              {onCopy && !hasCommitPages(source.repoURL) && source.repoURL && (
                <CopyButton
                  label={`Copy repository URL${
                    application.sources.length > 1
                      ? ` of ${sourceName(source)}`
                      : ""
                  }`}
                  text={withoutCredentials(source.repoURL)}
                  onCopy={onCopy}
                />
              )}
              {(source.chart || source.path || source.ref) && (
                <span className="block text-muted-foreground">
                  {/* A ref-only source produces no manifests and supplies values files to other
                      sources. */}
                  {[
                    source.chart ? `Chart ${source.chart}` : source.path,
                    source.ref && `Ref ${source.ref}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  {source.targetRevision && ` @ ${source.targetRevision}`}
                </span>
              )}
              {revisionPerSource && (
                <span className="block text-muted-foreground">
                  Compared revision: {comparedOf(source, index)}
                </span>
              )}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Destination">
        <p className="break-words">
          {destinationLabel(application) || "Unknown"}
        </p>
        {!application.local && (
          <Muted>
            Deployed to another cluster. Its resources are not on this map.
          </Muted>
        )}
      </Section>
      {(application.project || project) && (
        <Section title="Project">
          <p>{application.project || "default"}</p>
          {project?.description && <Muted>{project.description}</Muted>}
          {project && project.destinations.length > 0 && (
            <Muted>
              Allowed destinations:{" "}
              {project.destinations
                .map(
                  (entry) =>
                    `${entry.name || entry.server || "*"} / ${entry.namespace || "*"}`,
                )
                .join(", ")}
            </Muted>
          )}
          {project?.syncWindows.map((window) => (
            <div
              key={`${window.kind}/${window.schedule}/${window.timeZone}/${window.duration}/${window.applications.join(",")}`}
            >
              <Muted>
                Sync window: {window.kind} {window.schedule} for{" "}
                {window.duration}
                {window.manualSync && " (manual sync allowed)"}
              </Muted>
              <Muted>
                Time zone: {window.timeZone}
                {syncWindowScope(window)}
              </Muted>
            </div>
          ))}
        </Section>
      )}
      {application.appSet && (
        <Section title="ApplicationSet">
          <p>{application.appSet}</p>
          {appSet && appSet.generators.length > 0 && (
            <Muted>Generators: {appSet.generators.join(", ")}</Muted>
          )}
          {appSet?.conditions
            .filter((condition) => condition.status === "True")
            .map((condition) =>
              // Color conditions that express failure so that they can be told apart from those
              // that express health (such as ResourcesUpToDate).
              condition.problem ? (
                <p
                  key={condition.type}
                  className="break-words text-xs text-destructive"
                >
                  {condition.type}
                  {condition.message && `: ${condition.message}`}
                </p>
              ) : (
                <Muted key={condition.type}>
                  {condition.type}
                  {condition.message && `: ${condition.message}`}
                </Muted>
              ),
            )}
        </Section>
      )}
      {children.length > 0 && (
        <Section title={`Applications (${children.length})`}>
          <ul>
            {children.map((child) => (
              <li key={child.key}>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 w-full justify-start gap-1.5 px-1 font-normal"
                  onClick={() =>
                    onSelect({ type: "application", key: child.key })
                  }
                >
                  <StatusDot tone={child.health} />
                  <span className="truncate">{child.name}</span>
                  <span className="ml-auto shrink-0 text-muted-foreground">
                    {child.sync || "Unknown"}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section
        title={`Resources (${resources.length}${outOfSync > 0 ? `, ${outOfSync} out of sync` : ""})`}
      >
        {resources.length === 0 && <Muted>No resources</Muted>}
        <ul>
          {resources.slice(0, MAX_LISTED).map((resource) => {
            // Open only kinds whose group also matches. CRDs with the same kind name (such as
            // Knative's Service) cannot be opened.
            const found = refOf(
              resource.kind,
              resource.namespace,
              resource.name,
              resource.group,
            )
            // Resources of an Application deploying to another cluster are not in this cluster, so
            // do not open them.
            const ref = application.local ? found : null
            // Map rows have a group from the owner reference, so owners that are CRDs not in the
            // list (such as Rollout) can also be selected.
            const workload = application.local
              ? workloadOf(
                  resource.group,
                  resource.kind,
                  resource.namespace,
                  resource.name,
                )
              : null
            // For a kind not in the list, add the group so that it can be told apart from kinds
            // with the same name.
            const kind =
              found || !resource.group
                ? resource.kind
                : `${resource.kind} (${resource.group})`
            const label = `${kind} ${resource.namespace ? `${resource.namespace}/` : ""}${resource.name}`
            const state = [
              resource.sync,
              resource.argoHealth,
              resource.prune && "will be pruned",
            ]
              .filter(Boolean)
              .join(", ")
            return (
              <li
                key={`${resource.group}/${resource.kind}/${resource.namespace}/${resource.name}`}
              >
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-auto min-h-6 w-full justify-start gap-1.5 px-1 py-0.5 text-left font-normal whitespace-normal"
                  disabled={!workload && !ref}
                  title={state}
                  onClick={() =>
                    workload
                      ? onSelect({ type: "workload", key: workload.key })
                      : ref && onOpen(ref)
                  }
                >
                  <span className="min-w-0 flex-1 break-all">{label}</span>
                  {/* A non-pressable row shows no title, so also put the health in the body. */}
                  {resource.argoHealth && (
                    <span className="shrink-0 text-muted-foreground">
                      {resource.argoHealth}
                    </span>
                  )}
                  <SyncLabel sync={resource.sync} prune={resource.prune} />
                </Button>
              </li>
            )
          })}
        </ul>
        <More count={resources.length - MAX_LISTED} />
        {resources.length > 0 &&
          resources.every((resource) => resource.argoHealth === "") && (
            <Muted>
              Health is not reported per resource by this application.
            </Muted>
          )}
      </Section>
      {application.externalURLs.length > 0 && (
        <Section title="URLs">
          <ul>
            {application.externalURLs.map((url) => {
              const whole = wholeUrl(url)
              return (
                <li key={url} className="break-all text-xs">
                  {whole && onOpenUrl ? (
                    <OpenLink
                      label={`Open ${whole}`}
                      title={whole}
                      open={() => onOpenUrl(whole)}
                    >
                      {url}
                    </OpenLink>
                  ) : (
                    url
                  )}
                </li>
              )
            })}
          </ul>
        </Section>
      )}
    </div>
  )
}

// Description of the target selected on the map. Shows state, Pods, exposing Services, and
// reachability derived from NetworkPolicies.
export function MapPanel({
  model,
  subject,
  access,
  onSelect,
  onOpen,
  onDraft,
  onShowNamespace,
  onShowPolicies,
  onClose,
  onTrace,
  offMap = false,
  related,
  known,
}: MapPanelProps) {
  const { workload } = subject
  const isKnown =
    workload !== null && known?.ids.has(workloadId(workload)) === true
  const target = refOf(
    subject.kind,
    subject.namespace,
    subject.name,
    subject.group,
  )
  const isPod = subject.selection.type === "pod"
  const shared = sharedServices(model, subject)
  const policies =
    model.namespaces.find(({ name }) => name === subject.namespace)?.policies
      .length ?? 0
  return (
    <div className={PANEL}>
      <header className="flex items-start gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          {/* Target to move focus to after reselection. Not a Tab stop. */}
          <h3
            tabIndex={-1}
            className="-mx-1 rounded-sm px-1 truncate font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
          >
            {subject.name}
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            {subject.kind}
            {subject.kind !== "Namespace" && ` in ${subject.namespace}`}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Clear selection"
          onClick={onClose}
        >
          <CloseIcon />
        </Button>
      </header>
      {/* Show why no arrows are drawn, so that they do not appear to have silently vanished. */}
      {offMap && (
        <p className="px-3 pt-2 text-xs text-muted-foreground">
          Not shown on the map in this view, so arrows are not drawn.
        </p>
      )}
      <div className="flex flex-wrap gap-2 px-3 py-2">
        {/* Kinds not in the list (CRD controllers) cannot be opened in the detail pane. */}
        {target && subject.kind !== "Namespace" && (
          <Button variant="outline" size="sm" onClick={() => onOpen(target)}>
            Open details
          </Button>
        )}
        {subject.kind === "Namespace" && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onShowNamespace(subject.name)}
          >
            Show resources
          </Button>
        )}
        {/* The namespace card may not exist in the By application arrangement. The list can also
            be reached from the selection. */}
        {policies > 0 && (
          <PanelButton
            variant="ghost"
            size="sm"
            title={`Show NetworkPolicies in ${subject.namespace}`}
            onClick={() => onShowPolicies(subject.namespace)}
          >
            Policies ({policies})
          </PanelButton>
        )}
        {!isPod &&
          workload &&
          known &&
          (isKnown || workload.health === "failing") && (
            <PanelButton
              variant="outline"
              size="sm"
              title={
                isKnown
                  ? "Count it as a failure again"
                  : "Problems only hides it and Watch This Cluster does not notify you about it. The mark is removed after it has been ready for 10 minutes."
              }
              onClick={() =>
                isKnown ? known.unmark(workload) : known.mark(workload)
              }
            >
              {isKnown ? "Remove known mark" : "Mark as known"}
            </PanelButton>
          )}
        {isPod && workload && workload.kind !== "Pod" && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onSelect({ type: "workload", key: workload.key })}
          >
            Select {workload.kind} {workload.name}
          </Button>
        )}
      </div>
      {related}
      {workload && !isPod && (
        <Section title="Status">
          <p className="flex items-center gap-1.5">
            <StatusDot tone={workload.health} />
            {workload.summary}
          </p>
        </Section>
      )}
      {/* Make the managing Application selectable. */}
      {workload && !isPod && workload.argo.length > 0 && (
        <Section title="Argo CD">
          <ul>
            {workload.argo.map((mark) => (
              <li key={mark.app}>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 w-full justify-start gap-1.5 px-1 font-normal"
                  title={`Select application ${mark.name}`}
                  onClick={() =>
                    onSelect({ type: "application", key: mark.app })
                  }
                >
                  <GitOpsIcon className="size-3 shrink-0" />
                  <span className="truncate">{mark.name}</span>
                  <SyncLabel
                    sync={mark.sync}
                    prune={mark.prune}
                    className="ml-auto"
                  />
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {workload && !isPod && workload.autoscalers.length > 0 && (
        <Section
          title={[
            "Autoscaler",
            [
              ...new Set(
                workload.autoscalers.flatMap(({ warning }) => warning || []),
              ),
            ].join(", "),
          ]
            .filter(Boolean)
            .join(": ")}
        >
          <ul className="flex flex-col gap-1">
            {workload.autoscalers.map(
              ({ name, replicas, warning, heading }) => (
                <li key={name} className="text-xs wrap-anywhere">
                  <MapLink
                    kind="HorizontalPodAutoscaler"
                    namespace={workload.namespace}
                    name={name}
                    onOpen={onOpen}
                  />
                  <p>{replicas}</p>
                  {warning ? <PathWarning note={heading} /> : <p>{heading}</p>}
                </li>
              ),
            )}
          </ul>
        </Section>
      )}
      <Section title={`Pods (${subject.pods.length})`}>
        {subject.pods.length === 0 && <Muted>No pods</Muted>}
        <ul>
          {subject.pods.slice(0, MAX_LISTED).map((pod) => (
            <li key={pod.uid}>
              <Button
                variant="ghost"
                size="xs"
                className="h-6 w-full justify-start gap-1.5 px-1 font-normal"
                aria-pressed={
                  subject.selection.type === "pod" &&
                  subject.selection.uid === pod.uid
                }
                title={`${pod.status}, ${pod.ready} ready, ${pod.restarts} restarts${pod.node ? `, on ${pod.node}` : ""}`}
                onClick={() => onSelect({ type: "pod", uid: pod.uid })}
              >
                <StatusDot tone={pod.health} />
                <span className="truncate">{pod.name}</span>
                {/* The button of the selected Pod has a darker background and faint text does
                    not reach 4.5:1, so use foreground. */}
                <span className="ml-auto shrink-0 text-muted-foreground group-aria-pressed/button:text-foreground">
                  {pod.status} {pod.ready}
                </span>
              </Button>
            </li>
          ))}
        </ul>
        <More count={subject.pods.length - MAX_LISTED} />
      </Section>
      {/* When a Pod is selected, as with reachability, show only the Services that select that
          Pod. */}
      {subject.services.length > 0 && (
        <Section title="Exposed by">
          <ul className="flex flex-col gap-1">
            {subject.services.map((service) => (
              <li key={service.key} className="text-xs break-words">
                Service {service.name} ({service.type}
                {service.ports && `, ${service.ports}`})
                <PathWarning note={service.note} />
                {service.ingresses.map((ingress) => (
                  <span key={ingress.name} className="block pl-3 text-xs">
                    Ingress {ingress.name}: {ingress.hosts.join(", ")}
                    <PathWarning note={ingress.note} />
                  </span>
                ))}
                {service.routes.map((route) => (
                  <span
                    key={route.key}
                    className="block pl-3 text-xs wrap-anywhere"
                  >
                    {route.kind}{" "}
                    <MapLink
                      kind={route.kind}
                      namespace={route.namespace}
                      name={route.name}
                      onOpen={onOpen}
                    >
                      {route.namespace === service.namespace
                        ? route.name
                        : `${route.namespace}/${route.name}`}
                    </MapLink>
                    : {route.hostText}
                    {route.parents.length > 0 &&
                      ` via ${route.parents.join(", ")}`}
                    <PathWarning note={route.note} />
                  </span>
                ))}
              </li>
            ))}
          </ul>
          {model.gatewayApi && model.scope !== null && (
            <Muted>Routes in other namespaces are not loaded.</Muted>
          )}
        </Section>
      )}
      {shared.length > 0 && (
        <Section title="Selected workloads">
          <SharedServices
            services={shared}
            selection={subject.selection}
            onSelect={onSelect}
          />
        </Section>
      )}
      <Reachability
        model={model}
        subject={subject}
        access={access}
        onSelect={onSelect}
        onTrace={onTrace}
        onOpen={onOpen}
        onDraft={onDraft}
      />
    </div>
  )
}

// Sentence saying it does not get through somewhere along the path. Not rendered if none.
function PathWarning({ note }: { note: string }) {
  return (
    note && (
      <span className="flex gap-1 text-warning">
        <WarningIcon className="mt-0.5 size-3 shrink-0" />
        {sentence(note)}
      </span>
    )
  )
}

function Section({
  title,
  children,
}: {
  title: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-1 border-t px-3 py-2">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {title}
      </h4>
      {children}
    </section>
  )
}

// Sync status. Colored with Prune taking priority over sync.
function SyncLabel({
  sync,
  prune,
  className = "",
}: {
  sync: string
  prune: boolean
  className?: string
}) {
  return (
    <span
      data-sync={prune ? "prune" : sync}
      className={`${className} shrink-0 text-muted-foreground data-[sync=OutOfSync]:text-warning data-[sync=prune]:text-destructive`}
    >
      {prune ? "Prune" : sync}
    </span>
  )
}

// Lists what the window applies to, only those that are specified.
function syncWindowScope(window: {
  applications: string[]
  namespaces: string[]
  clusters: string[]
}): string {
  const entries: [string, string[]][] = [
    ["Applications", window.applications],
    ["Namespaces", window.namespaces],
    ["Clusters", window.clusters],
  ]
  const parts = entries.flatMap(([label, values]) =>
    values.length > 0 ? [`${label} ${values.join(", ")}`] : [],
  )
  return parts.length > 0 ? `. Applies to ${parts.join("; ")}` : ""
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

function More({ count }: { count: number }) {
  return count > 0 ? <Muted>and {count} more</Muted> : null
}

// Reachability derived from NetworkPolicies. Shown split into outbound and inbound directions.
function Reachability({
  model,
  subject,
  access,
  onSelect,
  onTrace,
  onOpen,
  onDraft,
}: {
  model: ClusterMapModel
  subject: MapSubject
  access: Map<string, AccessPair> | null
  onSelect: (selection: MapSelection) => void
  onTrace: (trace: MapTrace | null) => void
  onOpen: (target: ResourceRef) => void
  onDraft?: (start: CreateStart) => void
}) {
  const { policy } = model
  // Computed separately from reachability, because the Service ports and dnsPolicy are not in the
  // reuse key (accessInputs).
  const dns = useMemo(() => dnsReach(model, subject), [model, subject])
  // access arrives as the same object as before while the inputs (accessInputs) are the same. The
  // only other thing that determines the result is the Services of the selection.
  const services = serviceInputs(model, subject)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the result depends only on the inputs of access and services. It is heavy with many Pods, so do not recompute when a re-read changes only the Pod status text
  const reach = useMemo(() => serviceReach(model, subject), [access, services])
  if (policy === null || access === null) {
    return (
      <Section title="Reachability">
        <Muted>
          Not shown, because not all of these could be read:{" "}
          {model.policyGaps.join(", ")}.
        </Muted>
      </Section>
    )
  }
  if (subject.live.length === 0) {
    return (
      <Section title="Reachability">
        <Muted>
          No running pods. Reachability is evaluated for running pods only.
        </Muted>
      </Section>
    )
  }
  // With only Pods using the node network and selected by a policy, nothing can be determined for
  // any peer, so say it once for all. If not selected, they are unrestricted regardless of the CNI,
  // so leave it to the rest of the rendering, as for map rows.
  if (
    subject.live.every((pod) => pod.hostNetwork) &&
    subject.live.some((pod) =>
      (["egress", "ingress"] as const).some((direction) =>
        isSelected(direction, pod, policy),
      ),
    )
  ) {
    return (
      <Section title="Reachability">
        <Muted>
          Not evaluated for host network pods. Whether NetworkPolicy applies to
          them depends on the network plugin.
        </Muted>
      </Section>
    )
  }
  const selectedBy = (direction: Direction) => [
    ...new Set(
      subject.live.flatMap((pod) => isolatedBy(direction, pod, policy)),
    ),
  ]
  // Also list the workload containing the selection (traffic with other Pods of the same workload).
  // With only one Pod there is no peer, so there is no result and it is not listed.
  const workloads = model.namespaces.flatMap((namespace) => namespace.workloads)
  const directions = [
    {
      key: "out",
      title: "Outbound: what this can reach",
      policies: selectedBy("egress"),
      external: externalAccess("egress", subject.live, policy),
    },
    {
      key: "in",
      title: "Inbound: what can reach this",
      policies: selectedBy("ingress"),
      external: externalAccess("ingress", subject.live, policy),
    },
  ] as const
  const found = (direction: EdgeDirection) =>
    workloads.flatMap((workload): AccessEntry[] => {
      const entry = access.get(workload.key)?.[direction]
      return entry
        ? [
            {
              workload,
              self: workload === subject.workload,
              access: entry,
              ports:
                direction === "in" ? reach.lines.get(workload.key) : undefined,
            },
          ]
        : []
    })
  // Peers to which arrows are drawn on the map (the policy allows some of it). If any, show that
  // hovering emphasizes the arrows.
  const traceable = (["out", "in"] as const).some((direction) =>
    found(direction).some(
      ({ access }) =>
        access.state === "allowed" ||
        (access.state === "partial" && access.byPolicy),
    ),
  )
  return (
    <>
      {/* When a namespace is selected, results differ per Pod and cannot be read, so do not show
          it. */}
      {dns && subject.workload && (
        <Section
          title={dns.summary ? `Cluster DNS: ${dns.summary}` : "Cluster DNS"}
        >
          <div className="flex flex-col gap-0.5 text-xs wrap-anywhere">
            {dns.service && <p>{dns.service}</p>}
            {dns.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          {dns.caution && <Muted>{NODE_DNS_NOTE}</Muted>}
        </Section>
      )}
      {directions.map(({ key, title, policies, external }, index) => {
        const entries = found(key)
        const withState = (state: AccessState) =>
          entries.filter((entry) => entry.access.state === state)
        const peer = {
          direction: key,
          live: subject.live,
          policy,
          draft:
            onDraft && subject.workload
              ? { model, workload: subject.workload, onDraft }
              : null,
          onSelect,
          onTrace,
          onOpen,
        }
        return (
          <Section
            key={key}
            title={
              <>
                <AccessIcon direction={key} access={{ state: "allowed" }} />
                {title}
              </>
            }
          >
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs">
              {/* Put each value on its own line and keep names from wrapping at a - in the
                  middle. */}
              <dt className="text-muted-foreground">Restricted by</dt>
              <dd className="flex min-w-0 flex-col break-words">
                {policies.length === 0
                  ? "no NetworkPolicy"
                  : policies.map((name) => (
                      <span key={name}>
                        <PolicyLink policy={name} onOpen={onOpen} />
                      </span>
                    ))}
              </dd>
              <dt className="text-muted-foreground">Outside the cluster</dt>
              <dd className="flex min-w-0 flex-col break-words">
                {external.map((entry) => (
                  <span key={entry}>{entry}</span>
                ))}
              </dd>
              {/* Map that read only one namespace. Neither the peer Pods nor the policies are
                  known, so say neither allowed nor blocked. */}
              {model.scope !== null && (
                <>
                  <dt className="text-muted-foreground">Other namespaces</dt>
                  <dd>not loaded</dd>
                </>
              )}
            </dl>
            {index === 0 && traceable && (
              <Muted>Point at a peer to highlight its arrow on the map.</Muted>
            )}
            {key === "in" && (
              <>
                {reach.warnings.map((warning) => (
                  <p key={warning} className="flex gap-1.5 text-xs">
                    <WarningIcon className="mt-0.5 size-3 shrink-0 text-warning" />
                    <span className="min-w-0 wrap-anywhere">{warning}</span>
                  </p>
                ))}
                {reach.lines.size > 0 && (
                  <Muted>
                    Service ports are checked as the pod port they forward to.
                    Some network plugins check the Service port instead, before
                    it is translated.
                  </Muted>
                )}
                {reach.unsure.map((name) => (
                  <Muted key={name}>
                    Service {name} has no selector: cannot tell whether it
                    forwards here
                  </Muted>
                ))}
              </>
            )}
            <AccessList
              title="Allowed by policy"
              entries={withState("allowed")}
              {...peer}
            />
            <AccessList
              title="Allowed for some pods only"
              entries={withState("partial")}
              {...peer}
            />
            <AccessList
              title="Cannot tell"
              entries={withState("unknown")}
              {...peer}
            />
            {/* Blocked ones can be numerous, so keep them collapsed. The reason also appears in
                the marks on map rows. */}
            <AccessList
              title="Blocked"
              entries={withState("blocked")}
              collapsed
              {...peer}
            />
            {withState("open").length > 0 && (
              <Muted>
                Not restricted on either side:{" "}
                {plural(withState("open").length, "workload")}
              </Muted>
            )}
          </Section>
        )
      })}
    </>
  )
}
