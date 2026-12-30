import { FieldList } from "@/adapter/in/components/FieldList"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { ValueActions } from "@/adapter/in/components/ValueActions"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type {
  OverviewCell,
  OverviewSection as Section,
} from "@/domain/overview"

interface Actions {
  openRelated: OpenRelated
  onOpenUrl?: (url: string) => void
  onCopy?: (text: string) => Promise<void>
}

function Cell({
  value,
  openRelated,
  onOpenUrl,
  onCopy,
}: Actions & { value: OverviewCell }) {
  if (typeof value === "string") return value
  const parts = "text" in value ? [value] : value
  return parts.map(({ text, below, target, logs, links, copy }, at) => {
    const openLogs = target && logs ? openRelated(target, "logs") : null
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: rows with the same text can occur, and they are not reordered
      <div key={at}>
        {target ? (
          <RelatedLink target={target} openRelated={openRelated}>
            {text}
          </RelatedLink>
        ) : (
          text
        )}
        <ValueActions
          links={links}
          copy={copy}
          onOpenUrl={onOpenUrl}
          onCopy={onCopy}
        />
        {below && <div className="text-muted-foreground">{below}</div>}
        {openLogs && (
          <JumpButton aria-label={`Open logs of ${text}`} onClick={openLogs}>
            Open logs
          </JumpButton>
        )}
      </div>
    )
  })
}

// A per-kind group (Argo CD kinds). Shows fields and tables with the same look as other groups.
export function KindSection({
  title,
  fields,
  table,
  notes,
  closed,
  ...actions
}: Section & Actions) {
  return (
    <OverviewSection
      id={`kind:${title}`}
      title={title}
      summary={table && String(table.rows.length)}
      initiallyOpen={!closed}
    >
      {fields.length > 0 && <FieldList fields={fields} {...actions} />}
      {table && (
        <div className={fields.length > 0 ? "mt-1.5" : undefined}>
          <SectionTable
            label={title}
            columns={table.columns.map((name, at) => ({
              name,
              cell: (row: OverviewCell[]) => (
                <Cell value={row[at]} {...actions} />
              ),
              wrap: name === "Message" ? "wide" : "narrow",
            }))}
            rows={table.rows}
            // Rows with the same name can occur. The table is rebuilt on every re-read.
            rowKey={(_, index) => String(index)}
          />
        </div>
      )}
      {notes?.map((note) => (
        <p key={note} className="mt-1.5 text-xs text-muted-foreground">
          {note}
        </p>
      ))}
    </OverviewSection>
  )
}
