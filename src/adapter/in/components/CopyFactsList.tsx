import type { CopyFacts } from "@/domain/debug-copy"

// List of what is dropped, kept, and shared, shown before creating.
export function CopyFactsList({ facts }: { facts: readonly CopyFacts[] }) {
  return facts.map(({ title, items }) => (
    <div key={title}>
      <h4 className="font-medium">{title}</h4>
      <ul className="list-disc pl-5">
        {items.map((item) => (
          <li key={item} className="wrap-anywhere">
            {item}
          </li>
        ))}
      </ul>
    </div>
  ))
}
