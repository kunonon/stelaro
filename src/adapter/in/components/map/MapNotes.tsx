import { useRef } from "react"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { ENTER } from "@/adapter/in/components/map/map-motion"
import { Button } from "@/adapter/in/ui/button"
import { GitOpsIcon } from "@/adapter/in/ui/icons"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { ApplicationNode } from "@/domain/argo-cd"
import {
  type ClusterMapData,
  type ClusterMapModel,
  readGaps,
  type WorkloadNode,
} from "@/domain/cluster-map"
import { sharedCauses } from "@/domain/map-shared-causes"
import { plural } from "@/domain/plural"
import { notAllowedNote } from "@/domain/read-note"
import { LIST_LIMIT } from "@/domain/resource"

// The overall summary and cautions shown above the map: the range read, failure counts, kinds that
// could not be read, kinds cut off, and the assumptions of reachability
export function MapNotes({
  data,
  model,
  known = [],
  onChooseNamespace,
  onShowIdentity,
  onShowCauses,
}: {
  data: ClusterMapData
  model: ClusterMapModel
  // Failures marked as known. Counted separately from other failures.
  known?: readonly WorkloadNode[]
  // Opens the scope selection
  onChooseNamespace: () => void
  // Shows the identity used for the connection
  onShowIdentity?: () => void
  // Shows common causes (What they share) in the right panel
  onShowCauses: () => void
}) {
  const { policyGaps, scope } = model
  const { unread, refused, refusedArgoCd, refusedGateway, partial, capped } =
    readGaps(data)
  // Pods whose owning ReplicaSet could not be fully read are grouped in a ReplicaSet row rather
  // than a Deployment row.
  // Appended to the end of the line that mentions ReplicaSet (a mid-way failure or a cut-off at the
  // limit).
  const replicaSetNote = (kinds: string[]) =>
    kinds.includes("ReplicaSet") &&
    ". Some pods may appear under their ReplicaSet instead of their Deployment."
  const policies = model.policyCount
  const workloads = model.namespaces.flatMap((entry) => entry.workloads)
  const countOf = (health: string) =>
    workloads.filter(
      (workload) => workload.health === health && !known.includes(workload),
    ).length
  const unknown = (kind: string) =>
    data.failed.some((failure) => failure.kind === kind && !failure.partial)
  // Placed beside cautions that narrowing to one is likely to resolve. If already narrowed, it
  // cannot be narrowed further.
  const choose = scope === null && (
    <Button
      variant="outline"
      size="xs"
      className="ml-2 align-baseline"
      onClick={onChooseNamespace}
    >
      Choose a namespace
    </Button>
  )
  const counts = useRef<HTMLSpanElement>(null)
  const causesButton = useRef<HTMLButtonElement>(null)
  const shared = sharedCauses(model) !== null
  // The button is removed when a refresh reduces the number of workloads with problems
  useFocusFallback(causesButton, shared, counts)
  return (
    <div
      className={`flex flex-col gap-1 border-b px-3 py-2 text-xs text-muted-foreground ${ENTER}`}
    >
      <p className="flex flex-wrap items-center gap-x-3 text-sm">
        <span
          ref={counts}
          tabIndex={-1}
          className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {scope === null
            ? plural(model.namespaces.length, "namespace")
            : `Namespace ${scope}`}{" "}
          · {plural(workloads.length, "workload")}
        </span>
        {countOf("failing") > 0 && (
          <span className="flex items-center gap-1 text-destructive">
            <StatusDot tone="failing" />
            {countOf("failing")} failing
          </span>
        )}
        {known.length > 0 && <span>{known.length} known</span>}
        {countOf("progressing") > 0 && (
          <span className="flex items-center gap-1">
            <StatusDot tone="progressing" />
            {countOf("progressing")} not ready
          </span>
        )}
        {shared && (
          <Button
            ref={causesButton}
            variant="outline"
            size="xs"
            onClick={onShowCauses}
          >
            What they share
          </Button>
        )}
        {/* When not a single Application list could be read, no number is shown so it is not
            mistaken for 0 (the caution below reports it).
            When partially read, the number read is shown, as when cut off at the limit. */}
        {model.argoCd && !unknown("Application") && (
          <ArgoSummary applications={model.argoCd.applications} />
        )}
      </p>
      {unread.length > 0 && (
        <p role="alert" className="break-words text-destructive">
          Could not read:{" "}
          {unread
            .map((failure) => `${failure.kind} (${failure.reason})`)
            .join(", ")}
        </p>
      )}
      {refused.length > 0 && (
        // Lacking permission is not a failure waiting to be fixed, so it is not red. The full
        // reason can be read on hover and in the Operation Log.
        <p
          className="break-words"
          title={refused
            .map(({ kind, reason }) => `${kind}: ${reason}`)
            .join("\n")}
        >
          {notAllowedNote(refused.map(({ kind }) => kind))} The cluster said:{" "}
          {refused[0].reason}
          {refused.some(({ kind }) => kind === "Pod") && choose}
          {onShowIdentity && (
            <Button
              variant="outline"
              size="xs"
              className="ml-2 align-baseline"
              onClick={onShowIdentity}
            >
              Connection Details…
            </Button>
          )}
        </p>
      )}
      {partial.length > 0 && (
        // A failure while reading the rest is shown on a separate line with the reason, so that it
        // is not confused with there being many items
        <p role="alert" className="break-words text-destructive">
          Reading stopped partway, only part is on the map:{" "}
          {partial
            .map((failure) => `${failure.kind} (${failure.reason})`)
            .join(", ")}
          {replicaSetNote(partial.map((failure) => failure.kind))}
        </p>
      )}
      {capped.length > 0 && (
        <p role="alert">
          Not all could be read (at most {LIST_LIMIT.toLocaleString("en-US")} of
          each kind), only part is on the map: {capped.join(", ")}
          {replicaSetNote(capped)}
          {choose}
        </p>
      )}
      <p>
        {policyGaps.length > 0
          ? `Reachability is not shown because not all of these could be read: ${policyGaps.join(", ")}.`
          : policies === 0
            ? scope === null
              ? "This cluster has no NetworkPolicy, so no NetworkPolicy restricts traffic between pods."
              : `Namespace ${scope} has no NetworkPolicy, so no NetworkPolicy restricts traffic between its pods.`
            : `Reachability is derived from ${plural(policies, "NetworkPolicy manifest")}. It holds only if the network plugin of the cluster enforces NetworkPolicy.`}
        {policyGaps.length === 0 &&
          data.truncated.includes("Pod") &&
          " Not all pods are on the map, so reachability covers only the pods shown."}
        {data.otherPolicyApis.length > 0 &&
          ` Other policy APIs exist and are not evaluated: ${data.otherPolicyApis.join(", ")}.`}
        {data.failed.some((failure) => failure.kind === "API groups") &&
          " Whether other policy APIs exist could not be checked."}
        {policyGaps.length === 0 &&
          " Select a namespace, a workload or a pod to see what it can reach."}
      </p>
      {scope !== null && (
        <p>
          Only {scope} is loaded. Pods and policies in other namespaces are
          unknown, so traffic to and from them is not evaluated.
        </p>
      )}
      {scope !== null && (model.argoCd || refusedArgoCd.length > 0) && (
        // Applications are often placed in another namespace. Do not let the absence of a mark read
        // as "not managed".
        <p>
          {refusedArgoCd.includes("Application") ||
          refusedArgoCd.includes("Argo CD")
            ? `Argo CD applications are not shown, because this account cannot list them in ${scope}.`
            : `Argo CD applications outside ${scope} are not loaded, so sync marks may be missing.${
                refusedArgoCd.length > 0
                  ? ` This account cannot list ${refusedArgoCd.join(", ")} in ${scope}.`
                  : ""
              }`}
        </p>
      )}
      {scope !== null && refusedGateway.length > 0 && (
        <p>
          {refusedGateway.includes("Gateway API")
            ? `Gateway API routes are not shown, because this account cannot check for them in ${scope}.`
            : `This account cannot list ${refusedGateway.join(", ")} in ${scope}, so routes may be missing.`}
        </p>
      )}
      {data.gatewayApiOutdated && (
        <p>
          The cluster does not serve Gateway API v1, so routes are not shown.
        </p>
      )}
    </div>
  )
}

// The number of Argo CD Applications, and of those out of sync and Degraded.
// failing above the map counts only workloads, so Degraded Applications are reported here.
function ArgoSummary({ applications }: { applications: ApplicationNode[] }) {
  const outOfSync = applications.filter(
    (app) => app.sync === "OutOfSync",
  ).length
  const degraded = applications.filter(
    (app) => app.argoHealth === "Degraded",
  ).length
  return (
    <span className="flex items-center gap-1">
      <GitOpsIcon className="size-3.5" />
      {plural(applications.length, "Argo CD application")}
      {outOfSync > 0 && (
        <span className="text-warning">({outOfSync} out of sync)</span>
      )}
      {degraded > 0 && (
        <span className="text-destructive">({degraded} degraded)</span>
      )}
    </span>
  )
}
