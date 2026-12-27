import { OpenLink } from "@/adapter/in/components/OpenLink"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { LinkedText } from "@/domain/resource"

// One line of which only part is a link.
export function LinkedLine({
  line,
  openRelated,
  onOpenUrl,
}: {
  line: LinkedText
  openRelated?: OpenRelated
  // Opens a URL after confirming it. If not passed, the URL is shown as plain text.
  onOpenUrl?: (url: string) => void
}) {
  return line.map(({ text, target, muted, url }, at) =>
    url && onOpenUrl ? (
      <OpenLink
        // biome-ignore lint/suspicious/noArrayIndexKey: the same URL can appear more than once and is not reordered
        key={at}
        label={`Open ${url}`}
        title={url}
        open={() => onOpenUrl(url)}
      >
        {text}
      </OpenLink>
    ) : target ? (
      <RelatedLink
        key={`${target.group}/${target.kind}/${target.namespace}/${target.name}`}
        target={target}
        openRelated={openRelated}
      >
        {text}
      </RelatedLink>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: identical separator text repeats and is not reordered
      <span key={at} className={muted ? "text-muted-foreground" : undefined}>
        {text}
      </span>
    ),
  )
}
