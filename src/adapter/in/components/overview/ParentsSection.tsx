import { CrossNamespaceRefs } from "@/adapter/in/components/overview/CrossNamespaceRefs"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type {
  GatewayStatus,
  ParentsValue,
} from "@/adapter/in/hooks/useGatewayStatus"
import { Button } from "@/adapter/in/ui/button"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { type GatewayCondition, parentLabel } from "@/domain/gateway-api"

type Row = ParentsValue["rows"][number]

function State({ condition }: { condition: GatewayCondition | null }) {
  if (condition === null) return "—"
  if (condition.status !== "False") return condition.status
  return (
    <span className="inline-flex items-center gap-1.5 text-destructive">
      <StatusDot tone="failing" />
      False
    </span>
  )
}

// Which listener of which parent accepted the Gateway API Route
export function ParentsSection({
  rows,
  namespace,
  problem,
  note,
  refs,
  trace,
  test,
  openRelated,
}: ParentsValue & {
  trace: GatewayStatus["trace"]
  test: GatewayStatus["test"]
  openRelated: OpenRelated
}) {
  return (
    <OverviewSection
      id="parents"
      title="Parents"
      summary={String(rows.length)}
      problem={problem}
      initiallyOpen
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground">
          This route has no parent, so nothing sends traffic to it.
        </p>
      ) : (
        <SectionTable
          label="Parents"
          columns={[
            {
              name: "Parent",
              wrap: "wide",
              cell: ({ ref }: Row) => (
                <RelatedLink target={ref} openRelated={openRelated}>
                  {parentLabel(ref, namespace)}
                </RelatedLink>
              ),
            },
            {
              name: "Listener",
              cell: ({ ref: { section, port } }) =>
                [section, port !== null && `port ${port}`]
                  .filter(Boolean)
                  .join(", ") || "Any",
            },
            {
              name: "Accepted",
              cell: ({ accepted }) => <State condition={accepted} />,
            },
            {
              name: "ResolvedRefs",
              cell: ({ resolvedRefs }) => <State condition={resolvedRefs} />,
            },
            {
              name: "Reason",
              wrap: "wide",
              cell: ({ reasons }) =>
                reasons.length === 0
                  ? "—"
                  : reasons.map((reason) => <p key={reason}>{reason}</p>),
            },
            // Not shown for Routes whose host cannot be narrowed to one, or for Routes that are not
            // HTTPRoutes
            ...(rows.some(({ target }) => target)
              ? [
                  {
                    name: "Trace",
                    cell: ({ target, ref }: Row) =>
                      target && (
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label={`Trace ${target.host}${target.path} through ${parentLabel(ref, namespace)}`}
                          onClick={() => trace(target)}
                        >
                          Trace…
                        </Button>
                      ),
                  },
                  {
                    name: "Test",
                    cell: ({ target, ref }: Row) =>
                      target && (
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label={`Test ${target.host}${target.path} through ${parentLabel(ref, namespace)}`}
                          onClick={() => test(target, ref)}
                        >
                          Test…
                        </Button>
                      ),
                  },
                ]
              : []),
          ]}
          rows={rows}
          rowKey={(_, index) => String(index)}
        />
      )}
      {note && rows.length > 0 && (
        <p className="mt-1.5 text-muted-foreground">{note}</p>
      )}
      <CrossNamespaceRefs refs={refs} openRelated={openRelated} />
    </OverviewSection>
  )
}
