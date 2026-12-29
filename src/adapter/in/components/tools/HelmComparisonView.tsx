import { useMemo, useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { TemplateDiff } from "@/adapter/in/components/revisions/TemplateDiff"
import { RevealValues } from "@/adapter/in/components/tools/RevealValues"
import type { HelmReleaseValue } from "@/adapter/in/hooks/useHelmRelease"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { fieldChanges } from "@/domain/field-changes"
import {
  changeKindOf,
  type HelmChange,
  type HelmResource,
  type ResourceChangeKind,
} from "@/domain/helm-release"
import { toYaml } from "@/domain/manifest"
import { plural } from "@/domain/plural"
import type { ColorScheme } from "@/domain/settings"

const WORDS: Record<Exclude<ResourceChangeKind, "labels" | "same">, string> = {
  changed: "Changed",
  added: "Added",
  removed: "Removed",
}
const ORDER = ["changed", "added", "removed"] as const

const yamlOf = (value: unknown) =>
  (value ?? null) === null ? "" : toYaml(value, { sortKeys: true })

interface Sides {
  beforeLabel: string
  afterLabel: string
  colorScheme: ColorScheme
}

// namespace is shown only when written in the manifest (whether an object omitting it is a
// namespaced kind is unknown)
const nameOf = ({ kind, namespace, name }: HelmResource) =>
  `${kind} ${namespace ? `${namespace}/` : ""}${name}`

// One resource (or values). Pressing it shows the diff.
function Row({
  title,
  before,
  after,
  ...sides
}: Sides & { title: string; before: unknown; after: unknown }) {
  const [open, setOpen] = useState(false)
  return (
    <li>
      <Disclosure open={open} onOpenChange={setOpen}>
        <span className="break-words">{title}</span>
      </Disclosure>
      {open && (
        <div className="mt-1 flex flex-col">
          <TemplateDiff
            before={yamlOf(before)}
            after={yamlOf(after)}
            {...sides}
          />
        </div>
      )}
    </li>
  )
}

function Rows({
  changes,
  ...sides
}: Sides & { changes: readonly HelmChange[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {changes.map(({ resource, before, after }, at) => (
        <Row
          // The same object may be written twice
          // biome-ignore lint/suspicious/noArrayIndexKey: the order of one comparison result does not change
          key={`${at} ${resource.apiVersion} ${nameOf(resource)}`}
          title={nameOf(resource)}
          before={before}
          after={after}
          {...sides}
        />
      ))}
    </ul>
  )
}

// The difference between two revisions. It compares what Helm created with each other, not with the
// current cluster state.
export function HelmComparisonView({
  value,
  problem,
  error,
  loading,
  revealed,
  revealing,
  onReveal,
  onHide,
  ...sides
}: Omit<
  HelmReleaseValue["comparison"],
  "pair" | "onCompare" | "onClear" | "refresh" | "retry" | "hidden"
> &
  Sides) {
  const [labelsOpen, setLabelsOpen] = useState(false)
  const groups = useMemo(() => {
    const groups = new Map<ResourceChangeKind, HelmChange[]>()
    for (const change of value?.changes ?? []) {
      const kind = changeKindOf(change)
      groups.set(kind, [...(groups.get(kind) ?? []), change])
    }
    return groups
  }, [value])
  const labels = groups.get("labels") ?? []
  const changedValues = useMemo(() => {
    if (!value) return 0
    const [before, after] = value.values
    // null in values specifies removing a chart default, so it is not treated the same as an absent
    // item
    return (
      fieldChanges(before, after).length ||
      (yamlOf(before) === yamlOf(after) ? 0 : 1)
    )
  }, [value])
  if (!value)
    return (
      <div className="flex flex-col gap-2">
        {(error || problem) && (
          <p role="alert" className="break-words text-destructive">
            {`Could not compare the revisions: ${error || `${problem}.`}`}
          </p>
        )}
        {loading && <Loading label="Comparing revisions…" />}
      </div>
    )
  const unparsed = value.unparsed[0] + value.unparsed[1]
  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="break-words text-destructive">
          {`Could not refresh the comparison: ${error}`}
        </p>
      )}
      <p role="status">
        {[
          `${plural(changedValues, "value")} changed`,
          ...ORDER.map(
            (kind) =>
              `${plural(groups.get(kind)?.length ?? 0, "resource")} ${WORDS[kind].toLowerCase()}`,
          ),
          `${value.unchanged + (groups.get("same")?.length ?? 0)} unchanged`,
        ].join(", ")}
      </p>
      {unparsed > 0 && (
        <p className="text-warning">
          {`${plural(unparsed, "document")} in the manifests could not be read, so a resource can be missing here or shown as added or removed by mistake.`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <RevealValues {...{ revealed, revealing, onReveal, onHide }} />
        {loading && !revealing && <Loading label="Comparing again…" />}
      </div>
      {problem && (
        <p role="alert" className="break-words text-destructive">
          {`Could not reveal the values: ${problem}.`}
        </p>
      )}
      {!revealed && (
        <p className="text-muted-foreground">
          All Helm values, Secret data, and text that looks like a secret are
          hidden. Other text is shown as it is.
        </p>
      )}
      <section aria-label="Changed values" className="flex flex-col gap-1">
        <h4 className="font-semibold">Values</h4>
        {changedValues > 0 ? (
          <ul>
            <Row
              title="Values set for the release"
              before={value.values[0]}
              after={value.values[1]}
              {...sides}
            />
          </ul>
        ) : (
          <p>The values are the same.</p>
        )}
      </section>
      {ORDER.map((kind) => {
        const changes = groups.get(kind)
        return (
          changes && (
            <section
              key={kind}
              aria-label={`${WORDS[kind]} resources`}
              className="flex flex-col gap-1"
            >
              <h4 className="font-semibold">{WORDS[kind]}</h4>
              <Rows changes={changes} {...sides} />
            </section>
          )
        )
      })}
      {labels.length > 0 && (
        <div className="flex flex-col gap-1">
          <Disclosure open={labelsOpen} onOpenChange={setLabelsOpen}>
            {`${plural(labels.length, "resource")} changed only in version labels`}
          </Disclosure>
          {labelsOpen && (
            <div className="pl-3">
              <Rows changes={labels} {...sides} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
