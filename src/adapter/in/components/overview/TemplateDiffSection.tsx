import { use } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import type { TemplateDiffSection as Section } from "@/adapter/in/hooks/useTemplateDiff"
import { Button } from "@/adapter/in/ui/button"
import { NOT_SET, type TemplateChange } from "@/domain/template-diff"

const FIELD = {
  name: "Field",
  cell: ({ field }: TemplateChange) => field,
  wrap: "wide" as const,
}
const TEMPLATE = {
  name: "Template",
  cell: ({ template }: TemplateChange) => template,
  wrap: "wide" as const,
}
const POD = {
  name: "Pod",
  cell: ({ pod }: TemplateChange) => pod,
  wrap: "wide" as const,
}

const keyOf = ({ field }: TemplateChange, at: number) => `${at}:${field}`

const ADDED = "template-diff:added"

// Differences between a Pod and the template that created it. What Kubernetes always adds is
// collapsed to a count.
export function TemplateDiffSection({
  owner,
  current,
  diff,
  summary,
  error,
  readAt,
}: Omit<Section, "refresh">) {
  const { isOpen, setOpen } = use(SectionStateContext)
  const all = isOpen(ADDED)
  return (
    <OverviewSection
      id="template-diff"
      title="Differs from template"
      summary={summary}
      readAt={readAt}
      error={
        error && `Could not read the template of ${owner} to compare: ${error}`
      }
    >
      {!diff && !error && <Loading label="Reading the template…" />}
      {diff && (
        <div className="flex flex-col items-start gap-1.5">
          <p className="text-muted-foreground wrap-anywhere">
            {current
              ? `Compared with the current template of ${owner}.`
              : `Compared with the template that ${owner} used for this pod.`}
          </p>
          {diff.changes.length === 0 ? (
            <p>
              {diff.added.length > 0
                ? "The only differences are fields that Kubernetes adds."
                : "No differences."}
            </p>
          ) : (
            <div className="w-full">
              <SectionTable
                label="Differs from template"
                columns={[
                  FIELD,
                  TEMPLATE,
                  POD,
                  {
                    name: "Source",
                    cell: ({ source }) => source,
                    wrap: "wide",
                  },
                ]}
                rows={diff.changes}
                rowKey={keyOf}
              />
            </div>
          )}
          {diff.added.length > 0 && (
            <>
              <Button
                variant="outline"
                size="xs"
                aria-expanded={all}
                onClick={() => setOpen(ADDED, !all)}
              >
                {all ? "Hide" : "Show"} fields added by Kubernetes (
                {diff.added.length})
              </Button>
              {all && (
                <div className="w-full">
                  <SectionTable
                    label="Added by Kubernetes"
                    columns={[
                      FIELD,
                      // The original value is also shown only when some template value was replaced
                      ...(diff.added.some(
                        ({ template }) => template !== NOT_SET,
                      )
                        ? [TEMPLATE]
                        : []),
                      POD,
                    ]}
                    rows={diff.added}
                    rowKey={keyOf}
                  />
                </div>
              )}
            </>
          )}
        </div>
      )}
    </OverviewSection>
  )
}
