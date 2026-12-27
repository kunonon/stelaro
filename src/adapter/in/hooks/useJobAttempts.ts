import { useMemo } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { batchKindOf } from "@/domain/batch-kinds"
import { jobAttempts } from "@/domain/job-attempts"
import { podQueryOf } from "@/domain/overview"
import { workloadPods } from "@/domain/workload-pods"

// Values of the Attempts section for a Job, JobSet or PyTorchJob. Decided only from the Pods under
// it (podTable) and the object; sends no requests. null for kinds it does not apply to.
export function useJobAttempts({ object, podTable }: DetailContext) {
  return useMemo(() => {
    if (!batchKindOf(object) || !podQueryOf(object)) return null
    return {
      // null until the Pods are loaded.
      attempts:
        podTable &&
        jobAttempts(
          object,
          workloadPods(object, podTable, null, { newest: null }),
        ),
      refresh: undefined,
    }
  }, [object, podTable])
}

export type JobAttemptsSection = NonNullable<ReturnType<typeof useJobAttempts>>
