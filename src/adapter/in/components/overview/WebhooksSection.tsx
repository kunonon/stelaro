import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { useWebhooks, WebhookLine } from "@/adapter/in/hooks/useWebhooks"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { errorText } from "@/domain/error-text"
import { plural } from "@/domain/plural"

type Webhooks = NonNullable<ReturnType<typeof useWebhooks>>

// A target whose Node is unknown gets no name shown
const nodesText = (nodes: readonly string[]): string => {
  const names = [...new Set(nodes.filter((node) => node !== ""))].sort()
  return names.length > 0 ? `on ${names.join(", ")}` : ""
}

// The Ready count or that it cannot be determined goes on the first line, Nodes on the second. The
// reason it cannot be determined is long and tends to be the same text per webhook, so it appears
// once below the table.
function readyText(
  { hook, backend }: WebhookLine,
  loading: boolean,
): [string, string] {
  if (!hook.service) return ["Can't determine", ""]
  if (!backend) return [loading ? "Reading…" : "Not read", ""]
  if (backend.state === "missing") return ["Service not found", ""]
  if (backend.state === "no-port")
    return [`No port ${hook.service.port}`, "on the Service"]
  if (backend.ready === null) return ["Can't determine", ""]
  return [`${backend.ready} ready`, nodesText(backend.nodes)]
}

// Per webhook: failure policy, targets, callee and the conditions that cause trouble when it goes
// down
export function WebhooksSection({
  lines,
  readAt,
  loading,
  error,
  openRelated,
}: Webhooks & { openRelated: OpenRelated }) {
  const reasons = new Set(
    lines.flatMap(({ backend }) =>
      backend && backend.ready === null && backend.reason
        ? [backend.reason]
        : [],
    ),
  )
  const warned = lines.filter(({ warnings }) => warnings.length > 0).length
  return (
    <OverviewSection
      id="webhooks"
      title="Webhooks"
      summary={plural(lines.length, "webhook")}
      problem={warned > 0 ? `${warned} with warnings` : ""}
      readAt={readAt}
      error={error ? errorText(error) : undefined}
      initiallyOpen
    >
      {loading && <Loading />}
      {lines.map(({ hook, warnings, unsure }) =>
        warnings.length + unsure.length > 0 ? (
          <div key={hook.name} className="mb-1.5">
            <p className="wrap-anywhere font-semibold">{hook.name}</p>
            {warnings.map((warning) => (
              <p key={warning} className="flex items-center gap-1.5">
                <StatusDot tone="failing" />
                <span className="text-destructive">{warning}</span>
              </p>
            ))}
            {unsure.map((note) => (
              <p key={note} className="text-muted-foreground">
                {note}
              </p>
            ))}
          </div>
        ) : null,
      )}
      <SectionTable
        label="Webhooks"
        columns={[
          {
            name: "Name",
            wrap: "wide",
            cell: ({ hook }: WebhookLine) => hook.name,
          },
          {
            name: "Applies to",
            wrap: "wide",
            cell: ({ hook }: WebhookLine) => (
              <>
                {[...hook.appliesTo, ...hook.selectorNotes].map((text) => (
                  <p key={text}>{text}</p>
                ))}
                {hook.matchConditions.length > 0 && (
                  <p>Match conditions: {hook.matchConditions.join(", ")}</p>
                )}
              </>
            ),
          },
          {
            name: "On failure",
            cell: ({ hook }: WebhookLine) => hook.failurePolicy,
          },
          {
            name: "Timeout",
            cell: ({ hook }: WebhookLine) => `${hook.timeoutSeconds}s`,
          },
          {
            name: "Backend",
            wrap: "wide",
            cell: ({ hook }: WebhookLine) => {
              if (!hook.service) return hook.url || "Not set"
              const { namespace, name, port, path } = hook.service
              return (
                <>
                  <RelatedLink
                    target={{ group: "", kind: "Service", namespace, name }}
                    openRelated={openRelated}
                  >
                    {`${namespace}/${name}:${port}`}
                  </RelatedLink>
                  {path && (
                    <span className="text-muted-foreground"> {path}</span>
                  )}
                </>
              )
            },
          },
          {
            name: "Ready",
            wrap: "narrow",
            cell: (line: WebhookLine) => {
              const [count, detail] = readyText(line, loading)
              return (
                <>
                  <p className="whitespace-nowrap">{count}</p>
                  {detail && <p>{detail}</p>}
                </>
              )
            },
          },
        ]}
        rows={lines}
        rowKey={({ hook }, at) => `${at}:${hook.name}`}
      />
      {[...reasons].map((reason) => (
        <p key={reason} className="mt-1.5 wrap-anywhere text-muted-foreground">
          Ready can't be determined: {reason}
        </p>
      ))}
    </OverviewSection>
  )
}
