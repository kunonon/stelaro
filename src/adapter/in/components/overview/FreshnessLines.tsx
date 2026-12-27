import type { FreshnessLine } from "@/domain/config-freshness"

// The result of comparing startup with the last write. Times only show a possibility, so it is bold
// rather than colored as a failure.
export function FreshnessLines({ lines }: { lines: readonly FreshnessLine[] }) {
  return lines.map(({ text, stale }) => (
    <div
      key={text}
      className={stale ? "font-semibold" : "text-muted-foreground"}
    >
      {text}
    </div>
  ))
}
