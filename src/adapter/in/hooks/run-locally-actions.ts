import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { podSpecOf } from "@/domain/references"
import type { ResourceKind } from "@/domain/resource"

export const RUN_LOCALLY = "runLocally"

const KINDS = [
  "apps/Deployment",
  "apps/StatefulSet",
  "apps/DaemonSet",
  "batch/Job",
  "batch/CronJob",
]

export const runsLocally = ({ group, kind }: ResourceKind) =>
  KINDS.includes(`${group}/${kind}`)

// Opens the screen listing environment variables and forwards for running a workload locally
export function runLocallyActions({
  target,
  object,
  openWork,
}: DetailActionContext): DetailAction[] {
  if (!runsLocally(target.kind)) return []
  return [
    {
      id: RUN_LOCALLY,
      label: "Run locally…",
      group: "inspect",
      primary: false,
      changes: false,
      disabled:
        podSpecOf(object) === null
          ? "This resource has not been read yet"
          : null,
      select: () => openWork(RUN_LOCALLY),
    },
  ]
}
