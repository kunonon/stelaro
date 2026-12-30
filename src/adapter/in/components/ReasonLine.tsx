import { Elapsed } from "@/adapter/in/components/Elapsed"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { Health } from "@/domain/cluster-map"

// One line of reason. Lists a dot (state), the reason sentence, the source, and the time it
// happened. Writes only facts reported by Kubernetes.
export function ReasonLine({
  tone,
  text,
  source,
  at,
}: {
  tone: Health
  text: string
  // Where the text was taken from (container status and so on).
  source: string
  // API time. Not shown if absent.
  at?: string
}) {
  return (
    <div>
      <p className="flex items-center gap-2 font-medium">
        <StatusDot tone={tone} />
        <span className="min-w-0 wrap-anywhere">
          {text}{" "}
          <span className="text-xs font-normal text-muted-foreground">
            from {source}
          </span>
        </span>
      </p>
      {at && (
        <div className="pl-4.5">
          <Elapsed at={at} />
        </div>
      )}
    </div>
  )
}
