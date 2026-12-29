import type { ReactNode } from "react"
import { LinkedLine } from "@/adapter/in/components/LinkedLine"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { ValueActions } from "@/adapter/in/components/ValueActions"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { OverviewField } from "@/domain/overview"

// Lays out field names and values in two columns.
export function FieldList({
  fields,
  openRelated,
  actionOf,
  onOpenUrl,
  onCopy,
}: {
  fields: OverviewField[]
  openRelated?: OpenRelated
  // Button placed to the right of a value.
  actionOf?: (field: OverviewField) => ReactNode
  // Used by value links and by the copy button next to a value.
  onOpenUrl?: (url: string) => void
  onCopy?: (text: string) => Promise<void>
}) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-4 gap-y-1">
      {fields.map((field, at) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: items with the same label can appear (spec.type and type). Items are recreated on every re-read and not reordered
          key={`${at}:${field.label}`}
          className="contents"
        >
          <dt className="text-muted-foreground">{field.label}</dt>
          <dd className="min-w-0 break-words">
            {field.lines ? (
              field.lines.map((line, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines with the same text can appear and are not reordered
                <div key={at}>
                  <LinkedLine
                    line={line}
                    openRelated={openRelated}
                    onOpenUrl={onOpenUrl}
                  />
                </div>
              ))
            ) : field.target ? (
              <RelatedLink target={field.target} openRelated={openRelated}>
                {field.value}
              </RelatedLink>
            ) : (
              field.value
            )}
            <ValueActions
              links={field.links}
              copy={field.copy}
              onOpenUrl={onOpenUrl}
              onCopy={onCopy}
            />
            {actionOf?.(field)}
          </dd>
        </div>
      ))}
    </dl>
  )
}
