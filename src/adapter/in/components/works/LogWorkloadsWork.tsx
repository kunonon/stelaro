import { useId, useRef, useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { LogWorkloadsWorkValue } from "@/adapter/in/hooks/useLogWorkloadsWork"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { plural } from "@/domain/plural"

// The value of the container select meaning all. A container name cannot contain :.
const ALL = "all:"

// Chooses the workloads to follow together in Logs. Added ones are listed above, selectable ones
// below. Choosing takes effect immediately.
export function LogWorkloadsWork({
  max,
  added,
  namespace,
  namespaces,
  namespacesError,
  onNamespaceChange,
  workloads,
  loading,
  failures,
  limits,
  onAdd,
  onRemove,
  onContainerChange,
}: LogWorkloadsWorkValue) {
  const id = useId()
  const [filter, setFilter] = useState("")
  const [typed, setTyped] = useState(namespace)
  // The rows of added and removed items disappear along with the pressed button. Move focus to the
  // filter field so selection can continue.
  const filterInput = useRef<HTMLInputElement>(null)
  const wanted = filter.trim().toLowerCase()
  const shown =
    workloads?.filter(({ name }) => name.toLowerCase().includes(wanted)) ?? []
  const full = added.length >= max
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <section aria-labelledby={`${id}-added`} className="flex flex-col gap-2">
        <h4 id={`${id}-added`} className="font-medium">
          Also following
        </h4>
        {added.length === 0 ? (
          <p className="text-muted-foreground">
            Nothing yet. Add up to {max} workloads to read their logs together
            with this one.
          </p>
        ) : (
          <ul className="flex flex-col divide-y border-y">
            {added.map((workload) => (
              <li key={workload.key} className="flex flex-col gap-1 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 grow basis-48 wrap-anywhere">
                    {workload.name}{" "}
                    <span className="text-muted-foreground">
                      {workload.kind} in {workload.namespace}
                    </span>
                  </span>
                  <NativeSelect
                    size="sm"
                    aria-label={`Container of ${workload.kind} ${workload.name} in ${workload.namespace}`}
                    value={workload.container ?? ALL}
                    onChange={(event) => {
                      const { value } = event.currentTarget
                      onContainerChange(
                        workload.key,
                        value === ALL ? null : value,
                      )
                    }}
                  >
                    <NativeSelectOption value={ALL}>
                      All containers
                    </NativeSelectOption>
                    {[
                      ...new Set([
                        ...workload.containers,
                        ...(workload.container ? [workload.container] : []),
                      ]),
                    ].map((name) => (
                      <NativeSelectOption key={name} value={name}>
                        {name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Remove ${workload.kind} ${workload.name} in ${workload.namespace}`}
                    onClick={() => {
                      onRemove(workload.key)
                      filterInput.current?.focus()
                    }}
                  >
                    Remove
                  </Button>
                </div>
                {workload.error && (
                  <p role="alert" className="wrap-anywhere text-destructive">
                    Could not read its pods: {workload.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby={`${id}-choose`} className="flex flex-col gap-2">
        <h4 id={`${id}-choose`} className="font-medium">
          Choose workloads
        </h4>
        <div className="flex flex-wrap items-center gap-2">
          {namespaces === null ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (typed.trim() !== "") onNamespaceChange(typed.trim())
              }}
            >
              <Input
                aria-label="Namespace"
                className="h-7 w-48"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
              <Button type="submit" size="sm" variant="outline">
                Show workloads
              </Button>
            </form>
          ) : (
            <NativeSelect
              size="sm"
              aria-label="Namespace"
              value={namespace}
              onChange={(event) => onNamespaceChange(event.currentTarget.value)}
            >
              {[...new Set([namespace, ...namespaces])].sort().map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
          <Input
            ref={filterInput}
            aria-label="Filter by name"
            placeholder="Filter by name"
            className="h-7 w-56"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {workloads && (
            <span role="status" className="text-muted-foreground">
              {plural(shown.length, "workload")}
            </span>
          )}
        </div>
        {namespaces === null && namespacesError && (
          <p className="wrap-anywhere text-muted-foreground">
            Namespaces could not be listed, so type a name. {namespacesError}
          </p>
        )}
        {failures.map((failure) => (
          <p
            key={failure}
            role="alert"
            className="wrap-anywhere text-destructive"
          >
            {failure}
          </p>
        ))}
        {limits.map((limit) => (
          <p key={limit} role="status" className="text-muted-foreground">
            {limit}
          </p>
        ))}
        {full && (
          <p role="status">
            {max} workloads are added, which is the most that can be followed
            together. Remove one to add another.
          </p>
        )}
        {workloads === null ? (
          loading && <Loading label="Loading workloads…" />
        ) : shown.length === 0 ? (
          failures.length === 0 && (
            <p className="text-muted-foreground">
              {workloads.length === 0
                ? "No other workloads in this namespace."
                : "No workloads match the filter."}
            </p>
          )
        ) : (
          <ul className="flex flex-col divide-y border-y">
            {shown.map((workload) => (
              <li key={workload.key} className="flex items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {workload.name}{" "}
                  <span className="text-muted-foreground">{workload.kind}</span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Add ${workload.kind} ${workload.name}`}
                  disabled={full}
                  onClick={() => {
                    onAdd(workload)
                    filterInput.current?.focus()
                  }}
                >
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
