import { StageList } from "@/adapter/in/components/overview/StageList"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { Stages } from "@/domain/stages"

// The stages traced through the configuration. So that they are not mistaken for the result of
// actual traffic, the UI always adds that "OK" refers to the configuration only.
export function TraceStages({
  label,
  stages,
  stuck,
  openRelated,
}: Stages & { label: string; openRelated: OpenRelated }) {
  return (
    <StageList
      label={label}
      stages={stages}
      stuck={stuck}
      openRelated={openRelated}
      words={{
        done: "OK",
        waiting: "Not ready",
        failed: "Broken",
        unknown: "Cannot tell",
        unreached: "Not checked",
      }}
    />
  )
}
