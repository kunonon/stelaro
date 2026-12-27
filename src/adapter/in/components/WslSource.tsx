import { useId } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { WslState } from "@/adapter/in/hooks/useWslDistributions"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"

// The field for the WSL load source. Choosing a distribution reads the kubeconfig inside it.
export function WslSource({
  wsl: { distributions, error, retry },
  chosen,
  reading,
  onChoose,
}: {
  wsl: WslState
  // The chosen distribution. Empty if none.
  chosen: string
  // Reading the kubeconfig of the chosen distribution
  reading: boolean
  onChoose: (distribution: string) => void
}) {
  const id = useId()
  const hintId = useId()
  // Shows the selection even if what was chosen on the previous launch is not in the list
  const names = [
    ...(chosen && !distributions?.includes(chosen) ? [chosen] : []),
    ...(distributions ?? []),
  ]
  const listing = distributions === null
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        WSL distribution
      </label>
      <div className="flex items-center gap-2">
        <NativeSelect
          id={id}
          className="w-full"
          aria-describedby={hintId}
          value={chosen}
          disabled={listing || names.length === 0}
          onChange={(event) => {
            if (event.currentTarget.value) onChoose(event.currentTarget.value)
          }}
        >
          <NativeSelectOption value="" disabled>
            {listing ? "Loading…" : "Choose a distribution"}
          </NativeSelectOption>
          {names.map((name) => (
            <NativeSelectOption key={name} value={name}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={listing || reading}
          focusableWhenDisabled
          onClick={() => (chosen && !error ? onChoose(chosen) : retry())}
        >
          Read Again
        </Button>
      </div>
      <p id={hintId} className="text-sm text-muted-foreground">
        Reads KUBECONFIG or ~/.kube/config in the distribution, and starts the
        distribution if it is stopped.
      </p>
      {listing && (
        <Loading label="Listing the distributions…" className="text-sm" />
      )}
      {reading && (
        <Loading
          key={chosen}
          label={`Reading the kubeconfig in ${chosen}…`}
          className="text-sm"
        />
      )}
      {error && (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {`Could not list the distributions: ${error}`}
        </p>
      )}
      {distributions?.length === 0 && !error && (
        <p className="text-sm text-muted-foreground">
          No distributions are installed.
        </p>
      )}
    </div>
  )
}
