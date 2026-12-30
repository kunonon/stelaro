import { CopyButton } from "@/adapter/in/components/CopyButton"
import { OpenLink } from "@/adapter/in/components/OpenLink"
import type { ValueCopy, ValueLink } from "@/domain/overview"

// The link that opens an external page and the copy button, placed beside a value. Without the open
// function or the copy function, the corresponding one is not shown.
export function ValueActions({
  links,
  copy,
  onOpenUrl,
  onCopy,
}: {
  links?: readonly ValueLink[]
  copy?: ValueCopy
  // Opens the URL after checking it
  onOpenUrl?: (url: string) => void
  onCopy?: (text: string) => Promise<void>
}) {
  return (
    <>
      {onOpenUrl &&
        links?.map(({ label, name, url }) => (
          <span key={label} className="ml-2">
            <OpenLink label={name} title={url} open={() => onOpenUrl(url)}>
              {label}
            </OpenLink>
          </span>
        ))}
      {copy && onCopy && (
        <CopyButton label={copy.label} text={copy.text} onCopy={onCopy} />
      )}
    </>
  )
}
