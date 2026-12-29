import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { FluxChainValue } from "@/adapter/in/hooks/useFluxChain"
import { Button } from "@/adapter/in/ui/button"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { type FluxNode, type FluxState, fluxKey } from "@/domain/flux-chain"

const STATES = {
  ready: { word: "Ready", tone: "ok" },
  failed: { word: "Failed", tone: "failing" },
  waiting: { word: "Waiting", tone: "progressing" },
  progressing: { word: "In progress", tone: "progressing" },
  suspended: { word: "Suspended", tone: "done" },
  missing: { word: "Not found", tone: "failing" },
  unknown: { word: "Cannot determine", tone: "idle" },
} as const satisfies Record<FluxState, unknown>

const ROLES: Record<FluxNode["role"], string> = {
  source: "Source",
  chart: "Helm chart",
  dependency: "Depends on",
  self: "This resource",
}

// Upstreams are shown as a nested list. The source that is stopped is made prominent with a line
// and "Blocked here".
function Node({
  node,
  openRelated,
}: {
  node: FluxNode
  openRelated: OpenRelated
}) {
  const { role, ref, state, blocked, reason, message, note, repeated } = node
  const name =
    role === "self"
      ? `${ref.kind}/${ref.name}`
      : `${ref.kind}/${ref.namespace}/${ref.name}`
  return (
    <li>
      <div
        className={`border-l-2 pl-2 ${blocked ? "border-foreground" : "border-transparent"}`}
      >
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="font-semibold">{ROLES[role]}</span>
          {/* Buttons do not shrink, so wrap them so that long names wrap */}
          <span className="min-w-0 break-words">
            {role === "self" ? (
              name
            ) : (
              <RelatedLink
                target={ref}
                openRelated={openRelated}
                label={`Open ${name}`}
              >
                {name}
              </RelatedLink>
            )}
          </span>
          <StatusDot tone={STATES[state].tone} />
          <span className="text-muted-foreground">{STATES[state].word}</span>
          {blocked && <span className="font-semibold">Blocked here</span>}
        </div>
        {state !== "ready" && (reason || message) && (
          <p className="break-words">
            {[reason, message].filter(Boolean).join(": ")}
          </p>
        )}
        {note && <p className="break-words text-muted-foreground">{note}</p>}
        {repeated && (
          <p className="text-muted-foreground">
            What it waits for is listed above.
          </p>
        )}
      </div>
      <Nodes nodes={node.children} openRelated={openRelated} />
    </li>
  )
}

function Nodes({
  nodes,
  openRelated,
  label,
}: {
  nodes: readonly FluxNode[]
  openRelated: OpenRelated
  label?: string
}) {
  return (
    nodes.length > 0 && (
      <ul
        aria-label={label}
        className={`flex flex-col gap-1.5 ${label ? "" : "mt-1.5 pl-5"}`}
      >
        {nodes.map((node) => (
          <Node
            key={`${node.role} ${fluxKey(node.ref)}`}
            node={node}
            openRelated={openRelated}
          />
        ))}
      </ul>
    )
  )
}

// Where a Flux Kustomization or HelmRelease is stopped
export function FluxSection({
  chain,
  release,
  loading,
  readAt,
  error,
  openRelated,
}: Omit<FluxChainValue, "refresh"> & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="flux"
      title="Flux"
      readAt={readAt}
      error={error}
      initiallyOpen
    >
      {!chain ? (
        loading && <Loading label="Reading Flux resources…" />
      ) : (
        // Listed from upstream, with the opened resource last
        <Nodes
          label="Flux"
          nodes={[...chain.children, { ...chain, children: [] }]}
          openRelated={openRelated}
        />
      )}
      {release &&
        ("reason" in release ? (
          <p className="mt-2 break-words text-muted-foreground">
            {release.reason}
          </p>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={release.open}
          >
            Open Helm release
          </Button>
        ))}
    </OverviewSection>
  )
}
