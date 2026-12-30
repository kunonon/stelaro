import { Loading } from "@/adapter/in/components/Loading"
import type { HelmReleaseValue } from "@/adapter/in/hooks/useHelmRelease"
import { Button } from "@/adapter/in/ui/button"

// The button that shows masked values. Reading takes a while for large releases, so until they
// arrive it shows that it is waiting and does not switch to Hide values.
export function RevealValues({
  revealed,
  revealing,
  onReveal,
  onHide,
}: Pick<
  HelmReleaseValue["content"],
  "revealed" | "revealing" | "onReveal" | "onHide"
>) {
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={revealing}
        focusableWhenDisabled
        onClick={revealed ? onHide : onReveal}
      >
        {revealed ? "Hide values" : "Reveal values"}
      </Button>
      {revealing && <Loading label="Revealing values…" />}
    </>
  )
}
