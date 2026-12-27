import { use, useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { NodePodGrid } from "@/adapter/in/components/NodePodGrid"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import type {
  DrainConsent,
  DrainWork as Work,
} from "@/adapter/in/hooks/useDrainWork"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { LockIcon } from "@/adapter/in/ui/icons"
import { DRAIN_GROUPS, type DrainGroup, sentPods } from "@/domain/drain-plan"
import { plural } from "@/domain/plural"

const GROUPS: Record<DrainGroup, { title: string; text: string }> = {
  budget: {
    title: "PodDisruptionBudget blocks eviction now",
    text: "These wait until the budget allows a disruption. The numbers are from the time of the check.",
  },
  refused: {
    title: "Can't be evicted",
    text: "More than one PodDisruptionBudget covers each of these pods. They are not sent, so the node is not emptied.",
  },
  pinned: {
    title: "Uses a volume on this node",
    text: "The volume can't move, so a new pod that needs it can't start on another node.",
  },
  unmanaged: {
    title: "Not recreated",
    text: "No controller manages these pods. They are gone after the drain.",
  },
  emptyDir: {
    title: "Loses data",
    text: "The contents of these volumes are deleted with the pod.",
  },
  noFit: {
    title: "No other node fits",
    text: "The new pod stays Pending until a node meets its conditions. Free CPU and memory are not checked.",
  },
  undecided: {
    title: "Can't decide",
    text: "Something could not be read, so a blocker can't be ruled out.",
  },
  clear: {
    title: "No blocker found",
    text: "Nothing that was checked holds these back.",
  },
  terminating: {
    title: "Already terminating",
    text: "These were being deleted before the drain.",
  },
  stays: {
    title: "Stays on the node",
    text: "DaemonSet pods and static pods are not evicted.",
  },
}

const CONSENTS: Record<DrainConsent, (count: number) => string> = {
  emptyDir: (count) => `Lose the emptyDir data of ${plural(count, "pod")}`,
  unmanaged: (count) =>
    `Remove ${plural(count, "pod")} that no controller recreates`,
}

// The screen that shows what blocks and what is lost before emptying a Node, and starts after
// consent
export function DrainWork({
  work,
  busy,
  denied,
}: {
  work: Work
  // Why it cannot start because a heading action is sending a change
  busy: string | null
  // Why it is known that the cordon or eviction permission is missing
  denied: string | null
}) {
  const id = useId()
  const lockReason = use(LockReasonContext)
  const { table, plan, readAt, error, consents, readOnly, until } = work
  const reason = denied ?? work.blocked ?? busy
  const sent = plan ? sentPods(plan).length : 0
  const unsent = plan ? plan.evict.length - sent : 0
  const checkedAt =
    readAt === null ? "" : `Checked at ${dayTime(readAt, Date.now())}`
  return (
    <div className="flex min-h-full flex-col gap-4">
      <div className="flex flex-col gap-1">
        <p className="font-medium wrap-anywhere">{work.question}</p>
        {plan && (
          <>
            <p>
              {sent === 0
                ? "No pods can be evicted from this node."
                : `${work.cordoned ? "The node is already cordoned." : "The node is cordoned first."} Then ${plural(sent, "pod")} ${sent === 1 ? "is" : "are"} evicted one at a time, and PodDisruptionBudgets are respected.`}
              {unsent > 0 &&
                ` ${plural(unsent, "pod")} can't be evicted and ${unsent === 1 ? "stays" : "stay"} on the node.`}
              {plan.pods.length > 0 &&
                " A pod can be in more than one group below."}
            </p>
            {sent > 0 && (
              <p>
                Closing this pane does not stop the drain. If you stop it,
                switch to Read-only, or close the tab, no more evictions are
                sent and the node stays cordoned. If nothing changes for 10
                minutes while pods wait, the rest is not sent.
              </p>
            )}
            {sent > 0 && until !== null && (
              <p className="text-warning-foreground">
                {`This tab is writable until ${dayTime(until, Date.now())}. After that, the rest is not sent, and the node stays cordoned.`}
              </p>
            )}
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
      {plan && plan.notes.length > 0 && (
        <ul aria-label="Notes" className="flex flex-col gap-1">
          {plan.notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      )}
      {!plan && work.loading && (
        <Loading label="Checking pods, PodDisruptionBudgets, and volumes…" />
      )}
      {plan?.pods.length === 0 && <p>No pods on this node.</p>}
      {plan &&
        table &&
        DRAIN_GROUPS.map((group) => {
          const rows = work.rowsOf(group)
          if (rows.length === 0) return null
          const { title, text } = GROUPS[group]
          return (
            // The table becomes a region with the same name, so no name is given here
            <div key={group} className="flex flex-col gap-1.5">
              <h4 className="font-medium">
                {title}{" "}
                <span className="font-normal text-muted-foreground tabular-nums">
                  {rows.length}
                </span>
              </h4>
              <p className="text-muted-foreground">{text}</p>
              <NodePodGrid
                title={title}
                table={table}
                rows={rows}
                onOpen={work.onOpenPod}
              />
            </div>
          )
        })}
      {/* Kept at the bottom edge so that it can be pressed even when the categories are long */}
      <div className="sticky -bottom-4 z-10 -mx-4 mt-auto -mb-4 flex flex-col gap-2 border-t bg-background px-4 py-2">
        {consents.map(({ group, count, agreed }) => (
          <div key={group} className="flex items-center gap-2">
            <Checkbox
              id={`${id}-${group}`}
              checked={agreed}
              disabled={readOnly}
              onChange={(event) =>
                work.onConsent(group, event.currentTarget.checked)
              }
            />
            <label htmlFor={`${id}-${group}`}>{CONSENTS[group](count)}</label>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={work.onCancel}>
            Cancel
          </Button>
          {/* The lock mark is added only on tabs that cannot change */}
          <DisabledHint
            reason={readOnly ? lockReason : reason}
            icon={readOnly && <LockIcon className="size-3" />}
          >
            <Button
              variant="destructive"
              size="sm"
              disabled={readOnly || reason !== null}
              focusableWhenDisabled
              onClick={work.onConfirm}
            >
              {readOnly && <LockIcon />}
              {work.cordoned ? "Drain node" : "Cordon and drain node"}
            </Button>
          </DisabledHint>
          <Button
            variant="outline"
            size="sm"
            disabled={work.loading}
            focusableWhenDisabled
            onClick={work.onReadAgain}
          >
            Check again
          </Button>
          {/* The previous plan is kept together with the time it was examined */}
          {plan && work.loading && <Loading label="Checking again…" />}
          {checkedAt && (
            <span className="text-muted-foreground">{checkedAt}</span>
          )}
        </div>
      </div>
    </div>
  )
}
