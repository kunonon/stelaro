import { type ReactNode, useEffect, useId, useRef, useState } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import type { MergeSide, MergeView } from "@/adapter/in/hooks/useManifestEditor"
import { Button } from "@/adapter/in/ui/button"
import { CheckIcon } from "@/adapter/in/ui/icons"
import { decodeBase64, readText } from "@/domain/base64"
import { toYaml } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import { isLastApplied, type MergeItem } from "@/domain/three-way"

// Decodes Secret values so that they can be compared with the plain text typed into the Data table.
// Values not readable as text stay base64.
function decoded(value: unknown): unknown {
  const bytes = typeof value === "string" ? decodeBase64(value) : null
  return (bytes && readText(bytes)) ?? value
}

const KEEP_TEXT = "Keep my text as it is"

// The choose buttons. The chosen side is indicated by pressed state and a mark, not only color.
const SIDES: { side: MergeSide; label: string }[] = [
  { side: "mine", label: "Keep mine" },
  { side: "theirs", label: "Take theirs" },
]

// The merge screen for a save conflict. The user chooses only the fields both changed, and fields
// only the other side changed are taken in.
// It only puts them into the body; it does not save.
export function ManifestMerge({ merge }: { merge: MergeView }) {
  const { both, theirs, mine, unlisted, choices, blocked } = merge
  const { onReveal, onHide, secret } = merge
  const hidden = onReveal !== null
  const toggle = onReveal ?? onHide
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  const reason =
    blocked ||
    (choices.size < both.length
      ? "Choose a version for each conflict first"
      : null)
  const deleting = theirs.some(({ path }) => path[1] === "deletionTimestamp")
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <h3
          ref={title}
          tabIndex={-1}
          className="mr-auto text-sm font-medium outline-none"
        >
          {both.length === 0 ? "No conflicts" : plural(both.length, "conflict")}
          {theirs.length > 0 &&
            `, ${plural(theirs.length, "change")} on the server`}
        </h3>
        <Button variant="outline" size="sm" onClick={merge.onClose}>
          Back to editing
        </Button>
        <DisabledHint reason={reason}>
          <Button
            size="sm"
            disabled={reason !== null}
            focusableWhenDisabled
            onClick={merge.onMerge}
          >
            Merge into editor
          </Button>
        </DisabledHint>
      </div>
      <section
        aria-label="Changes to merge"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
        tabIndex={0}
        className="min-h-0 flex-1 space-y-4 overflow-auto px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <p>
          {merge.refused && "Not saved. "}
          This resource changed after you started editing.{" "}
          {theirs.length > 0
            ? "Merging adds the server changes to your text and keeps your edits."
            : unlisted &&
              both.length === 0 &&
              "Only status and other fields that controllers write changed on the server. Your edits do not conflict."}
        </p>
        {deleting && (
          <p role="alert" className="text-warning">
            Warning: deletion of this resource has started.
          </p>
        )}
        {blocked && (
          <div className="space-y-2">
            <p role="alert" className="text-destructive">
              {blocked}
            </p>
            <p>
              You can keep your text and check it yourself. Your text then
              replaces the latest version, including the changes listed below.
            </p>
            <Button variant="outline" size="sm" onClick={merge.onKeepText}>
              {KEEP_TEXT}
            </Button>
          </div>
        )}
        {toggle && (
          <div className="flex items-center gap-2">
            <p>
              {hidden
                ? "Secret values are hidden."
                : "Secret values are shown, decoded if they are text."}
            </p>
            <Button variant="outline" size="sm" onClick={toggle}>
              {hidden ? "Reveal" : "Hide values"}
            </Button>
          </div>
        )}
        <Group title="Both changed" items={both}>
          {(item) => (
            <>
              <Values
                item={item}
                hidden={hidden}
                secret={secret}
                values={[
                  ["When opened", item.base],
                  ["Mine", item.mine],
                  ["Latest", item.theirs],
                ]}
              />
              {/* When choosing a whole sequence, the removed elements cannot be read off the
                  long value, so write them by name */}
              {SIDES.map(
                ({ side, label }) =>
                  item.removes &&
                  item.removes[side].length > 0 && (
                    <p key={side}>
                      {label} removes: {item.removes[side].join(", ")}
                    </p>
                  ),
              )}
              <div className="flex gap-2">
                {SIDES.map(({ side, label }) => {
                  const pressed = choices.get(item.key) === side
                  return (
                    <Button
                      key={side}
                      variant="outline"
                      size="sm"
                      aria-pressed={pressed}
                      aria-label={`${label}: ${item.label}`}
                      onClick={() => merge.onChoose(item, side)}
                    >
                      {pressed && <CheckIcon />}
                      {label}
                    </Button>
                  )
                })}
              </div>
            </>
          )}
        </Group>
        <Group title="Changed on the server" items={theirs}>
          {(item) => (
            <Values
              item={item}
              hidden={hidden}
              secret={secret}
              values={[
                ["When opened", item.base],
                ["Latest", item.theirs],
              ]}
            />
          )}
        </Group>
        <Group title="Your edits" items={mine}>
          {(item) => (
            <Values
              item={item}
              hidden={hidden}
              secret={secret}
              values={[
                ["When opened", item.base],
                ["Mine", item.mine],
              ]}
            />
          )}
        </Group>
      </section>
    </div>
  )
}

function Group({
  title,
  items,
  children,
}: {
  title: string
  items: MergeItem[]
  children: (item: MergeItem) => ReactNode
}) {
  const id = useId()
  if (items.length === 0) return null
  return (
    <section aria-labelledby={id}>
      <h4 id={id} className="font-medium">
        {title}
      </h4>
      <ul className="divide-y">
        {items.map((item) => (
          <li key={item.key} className="space-y-1.5 py-2">
            <p className="font-mono text-xs wrap-anywhere">{item.label}</p>
            {children(item)}
            {item.order && <p>Both sides added items here. Check the order.</p>}
          </li>
        ))}
      </ul>
    </section>
  )
}

// Puts the values per version side by side. The last-applied annotation is long and may contain
// Secret values, so only the fact that it changed is written.
function Values({
  item,
  hidden,
  secret,
  values,
}: {
  item: MergeItem
  // Whether it is a Secret
  secret: boolean
  // Whether Secret values are masked. Only the names of changed keys are shown.
  hidden: boolean
  values: [label: string, value: unknown][]
}) {
  if (isLastApplied(item))
    return (
      <p className="text-muted-foreground">
        The value is not shown because it may contain secrets.
      </p>
    )
  if (hidden && item.path[0] === "data")
    return <p className="text-muted-foreground">Value hidden</p>
  return (
    <dl
      className={`grid gap-x-4 gap-y-1 text-xs ${values.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}
    >
      {values.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd>
            <Value
              name={`${item.label}, ${label}`}
              value={secret && item.path[0] === "data" ? decoded(value) : value}
            />
          </dd>
        </div>
      ))}
    </dl>
  )
}

// Number of lines of a collapsed value, and the character count at which a long single-line value
// is collapsed
const SHOWN_LINES = 3
const SHOWN_CHARACTERS = 160

// Values are shown in the same notation as the body (so that the string "5" and the number 5 are
// distinguishable).
// name says which field and version the value is, so that the "Show all" buttons on the same screen
// can be told apart by ear.
function Value({ name, value }: { name: string; value: unknown }) {
  const [opened, setOpened] = useState(false)
  if (value === undefined)
    return <span className="text-muted-foreground">(not set)</span>
  const text = toYaml(value).trimEnd()
  const long =
    text.split("\n").length > SHOWN_LINES || text.length > SHOWN_CHARACTERS
  const toggle = opened ? "Show less" : "Show all"
  return (
    <>
      <pre
        className={`font-mono whitespace-pre-wrap wrap-anywhere ${long && !opened ? "line-clamp-3" : ""}`}
      >
        {text}
      </pre>
      {long && (
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={opened}
          aria-label={`${toggle}: ${name}`}
          onClick={() => setOpened(!opened)}
        >
          {toggle}
        </Button>
      )}
    </>
  )
}
