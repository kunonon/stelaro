import { useId } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { RoleRequest } from "@/adapter/in/components/RoleRequest"
import type {
  MissingEntry,
  MissingPermissions,
} from "@/adapter/in/hooks/useMissingPermissions"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { questionText } from "@/domain/access"
import { errorText } from "@/domain/error-text"
import { plural } from "@/domain/plural"

// Number of target names listed
const SHOWN_NAMES = 3

const namesText = (names: readonly string[]) =>
  [
    ...names.slice(0, SHOWN_NAMES),
    ...(names.length > SHOWN_NAMES
      ? [`${names.length - SHOWN_NAMES} more`]
      : []),
  ].join(", ")

// One rejected operation. For operations connecting to a Pod, only create may be missing.
function Permission({ entry }: { entry: MissingEntry }) {
  const { permission, denied, reason } = entry
  const { question, count } = permission
  // When checked per name, the same operation appears once per name
  const lines = new Set(
    (denied.length > 0 ? denied : [question]).map(questionText),
  )
  // If only some names are allowed, show only the names still not allowed
  const refused = new Set(denied.flatMap(({ name }) => name ?? []))
  const names = refused.size > 0 ? [...refused] : permission.names
  return (
    <span className="min-w-0 wrap-anywhere">
      {[...lines].map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
      <span className="block text-xs text-muted-foreground">
        {[
          names.length > 0 && `For ${namesText(names)}`,
          `refused ${count === 1 ? "once" : `${count} times`}`,
          reason && errorText(reason),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </span>
  )
}

function Group({
  title,
  note,
  entries,
  onChoose,
}: {
  title: string
  note?: string
  entries: readonly MissingEntry[]
  // Passed only for selectable ones
  onChoose?: (keys: readonly string[], selected: boolean) => void
}) {
  const id = useId()
  if (entries.length === 0) return null
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={id} className="font-medium">
          {title}
        </h4>
        {onChoose &&
          entries.length > 1 &&
          [true, false].map((selected) => (
            <Button
              key={String(selected)}
              variant="outline"
              size="xs"
              disabled={entries.every((entry) => entry.selected === selected)}
              focusableWhenDisabled
              onClick={() =>
                onChoose(
                  entries.map(({ permission }) => permission.key),
                  selected,
                )
              }
            >
              {selected ? "Select all" : "Clear"}
            </Button>
          ))}
      </div>
      {note && <p className="text-muted-foreground">{note}</p>}
      <ul className="flex flex-col gap-2">
        {entries.map((entry) => {
          const { key } = entry.permission
          return (
            <li key={key}>
              {onChoose ? (
                // biome-ignore lint/a11y/noLabelWithoutControl: the input is the input element Checkbox draws
                <label className="flex items-start gap-2">
                  <Checkbox
                    className="mt-0.5"
                    checked={entry.selected}
                    onChange={() => onChoose([key], !entry.selected)}
                  />
                  <Permission entry={entry} />
                </label>
              ) : (
                <Permission entry={entry} />
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// Groups rejected operations per connection and, from those still not allowed, builds the text to
// hand to an administrator
export function MissingPermissionsTool({
  clusters,
  checking,
  progress,
  added,
  choose,
  check,
  onCopy,
}: MissingPermissions & { onCopy: (text: string) => Promise<void> }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4 text-sm">
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground">
          Requests in the Operation Log that were refused with 403 Forbidden.
          Each one is checked again with the connection that sent it.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={checking}
            focusableWhenDisabled
            onClick={check}
          >
            Check again
          </Button>
          <p role="status" className="text-muted-foreground">
            {checking ? (
              <Loading label="Checking…" progress={progress} />
            ) : (
              added > 0 &&
              `${plural(added, "more permission")} ${added === 1 ? "was" : "were"} refused after this check. Select Check again.`
            )}
          </p>
        </div>
      </div>
      {clusters.length === 0 && <p>No refused requests are in the log.</p>}
      {clusters.map((cluster) => {
        const of = (wanted: MissingEntry["answer"]) =>
          cluster.entries.filter(
            ({ answer, checking }) => !checking && answer === wanted,
          )
        return (
          <section
            key={cluster.connectionId}
            aria-label={cluster.title}
            className="flex flex-col gap-4"
          >
            <div>
              <h3 className="font-semibold wrap-anywhere">{cluster.title}</h3>
              <p className="text-xs wrap-anywhere text-muted-foreground">
                {cluster.server}
              </p>
            </div>
            <Group
              title="Checking"
              entries={cluster.entries.filter(({ checking }) => checking)}
            />
            <Group
              title="Still not allowed"
              entries={of("denied")}
              onChoose={choose}
            />
            {of("denied").length > 0 &&
              !cluster.entries.some(({ selected }) => selected) && (
                <p>Select a permission to build the request.</p>
              )}
            {cluster.yaml && (
              <>
                {cluster.userError && (
                  <p className="wrap-anywhere text-warning">
                    {`Your user name is blank because it could not be read: ${errorText(cluster.userError)}`}
                  </p>
                )}
                <RoleRequest
                  label={`Access request for ${cluster.title}`}
                  yaml={cluster.yaml}
                  onCopy={onCopy}
                />
              </>
            )}
            <Group
              title="Can't determine"
              entries={[...of("unknown"), ...of("some")]}
            />
            <Group
              title="Allowed now"
              note="If these are still refused, something other than permissions refuses them, such as an admission policy."
              entries={of("allowed")}
            />
          </section>
        )
      })}
    </div>
  )
}
