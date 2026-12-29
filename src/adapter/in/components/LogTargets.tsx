import { useId, useRef, useState } from "react"
import { containerLabel } from "@/adapter/in/components/container-label"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Popover } from "@/adapter/in/ui/popover"

// Selector values that are not names. : cannot be used in Pod and container names, so they do not
// collide.
const ADD_WORKLOADS = "add:"
const ALL_CONTAINERS = "all:"
const SOME_CONTAINERS = "some:"
const CHOOSE_CONTAINERS = "choose:"

export interface PodChoice {
  // null until loaded.
  pods: string[] | null
  // Selected Pod, or a revisions value. If empty, show the child Pods together (All pods).
  pod: string
  // Options grouped by revision. Empty if there is one revision.
  revisions?: readonly { value: string; label: string }[]
  // Leader Pods and the names of the Leases that decide them (listed if two or more).
  leaders?: ReadonlyMap<string, string>
  // Why the Lease that decides the leader could not be read.
  leaderError?: string
  // Why the Pod list could not be read.
  error: string
  onChange: (pod: string) => void
}

// Selection of several containers.
export interface ContainerSet {
  // all means all; an array means the selected ones. null if only one is selected.
  value: "all" | readonly string[] | null
  // Passes one or more.
  onChange: (names: readonly string[]) => void
}

// Selector of the Pod and container whose log is followed.
export function LogTargets({
  podChoice,
  containers,
  ephemeralContainers,
  container,
  defaultContainer,
  containerSet,
  onContainerChange,
  onEditWorkloads,
}: {
  // null for the log of a Pod itself.
  podChoice: PodChoice | null
  containers: readonly string[]
  ephemeralContainers: readonly string[]
  container: string
  defaultContainer: string
  containerSet?: ContainerSet
  onContainerChange: (container: string) => void
  // Opens the screen for choosing workloads to follow together.
  onEditWorkloads?: () => void
}) {
  const podId = useId()
  const containerId = useId()
  const [choosing, setChoosing] = useState(false)
  const field = useRef<HTMLDivElement>(null)
  const several = containerSet?.value ?? null
  const checked =
    several === "all" ? containers : (several ?? (container ? [container] : []))
  const labelOf = (name: string) =>
    containerLabel(name, {
      ephemeral: ephemeralContainers.includes(name),
      isDefault: name === defaultContainer,
    })
  return (
    <>
      {/* Even without Pods, keep the entry point for adding other workloads. */}
      {podChoice && (podChoice.pods?.length || onEditWorkloads) && (
        <div className="flex max-w-full items-center gap-2">
          <label htmlFor={podId} className="text-sm text-muted-foreground">
            Pod
          </label>
          <NativeSelect
            id={podId}
            size="sm"
            className="max-w-80 min-w-0"
            value={podChoice.pod}
            onChange={(event) => {
              const { value } = event.currentTarget
              if (value === ADD_WORKLOADS) onEditWorkloads?.()
              else podChoice.onChange(value)
            }}
          >
            <NativeSelectOption value="">All pods</NativeSelectOption>
            {podChoice.revisions?.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
            {podChoice.pods?.map((name) => {
              const lease = podChoice.leaders?.get(name)
              return (
                <NativeSelectOption key={name} value={name}>
                  {lease ? `${name} (leader, ${lease})` : name}
                </NativeSelectOption>
              )
            })}
            {onEditWorkloads && (
              <NativeSelectOption value={ADD_WORKLOADS}>
                Add workloads…
              </NativeSelectOption>
            )}
          </NativeSelect>
        </div>
      )}
      {containers.length > 1 && (
        <div ref={field} className="flex max-w-full items-center gap-2">
          <label
            htmlFor={containerId}
            className="text-sm text-muted-foreground"
          >
            Container
          </label>
          <NativeSelect
            id={containerId}
            size="sm"
            className="max-w-72 min-w-0"
            value={
              several === "all"
                ? ALL_CONTAINERS
                : several
                  ? SOME_CONTAINERS
                  : container
            }
            onChange={(event) => {
              const { value } = event.currentTarget
              if (value === ALL_CONTAINERS) containerSet?.onChange(containers)
              else if (value === CHOOSE_CONTAINERS) setChoosing(true)
              else if (value !== SOME_CONTAINERS) onContainerChange(value)
            }}
          >
            {containerSet && (
              <NativeSelectOption value={ALL_CONTAINERS}>
                All containers
              </NativeSelectOption>
            )}
            {several !== null && several !== "all" && (
              <NativeSelectOption value={SOME_CONTAINERS}>
                {several.length} of {containers.length} containers
              </NativeSelectOption>
            )}
            {containers.map((name) => (
              <NativeSelectOption key={name} value={name}>
                {labelOf(name)}
              </NativeSelectOption>
            ))}
            {containerSet && containers.length > 2 && (
              <NativeSelectOption value={CHOOSE_CONTAINERS}>
                Choose containers…
              </NativeSelectOption>
            )}
          </NativeSelect>
          {containerSet && (
            <Popover
              label="Containers to follow"
              align="start"
              open={choosing}
              onOpenChange={setChoosing}
              // It is opened from a selector, so there is no opening button. Return to the selector
              // only when focus was lost (so as not to steal it from an outside input pressed to
              // close it).
              onClosed={() => {
                if (document.activeElement === document.body)
                  field.current?.querySelector("select")?.focus()
              }}
              anchor={field}
            >
              {containers.map((name) => {
                const on = checked.includes(name)
                return (
                  <div key={name} className="flex items-center gap-2">
                    <Checkbox
                      id={`${containerId}-${name}`}
                      checked={on}
                      // Do not allow a state where nothing is read.
                      disabled={on && checked.length === 1}
                      onChange={() =>
                        containerSet.onChange(
                          containers.filter(
                            (other) =>
                              checked.includes(other) !== (other === name),
                          ),
                        )
                      }
                    />
                    <label
                      htmlFor={`${containerId}-${name}`}
                      className="min-w-0 wrap-anywhere"
                    >
                      {labelOf(name)}
                    </label>
                  </div>
                )
              })}
            </Popover>
          )}
        </div>
      )}
    </>
  )
}
