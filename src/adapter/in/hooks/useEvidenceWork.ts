import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import type { Evidence } from "@/adapter/in/hooks/useEvidence"
import { isSameKind, POD_KIND, refLabel } from "@/domain/resource"

export interface EvidenceWork extends DetailWorkFrame {
  evidence: Evidence
  // "Pod/web-0"
  label: string
  isPod: boolean
}

// The work screen that shows what goes into the investigation evidence before starting the export
export function useEvidenceWork({
  evidence,
  target,
}: DetailWorkContext): EvidenceWork | null {
  if (!evidence.offered) return null
  return {
    title: "Save evidence",
    dirty: false,
    discard: () => {},
    evidence,
    label: refLabel(target),
    isPod: isSameKind(target.kind, POD_KIND),
  }
}
