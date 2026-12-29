import type { ChangeOutcome, RequestBatch } from "@/domain/change"
import type { ConnectionCheck } from "@/domain/connection-test"
import type { RunOutcome } from "@/domain/container-run"
import type { RouteOutcome, RouteRequest, RouteVia } from "@/domain/route-test"
import type { RunTarget } from "@/port/cluster-api"

// Requests that actually send to check, and relays to hosts reachable from the cluster.
export interface ConnectionTestApi {
  // Tries name resolution or a TCP connection once from inside the container. Refused while
  // readonly and outside the write scope. Setting signal stops it inside the container too before
  // returning the result.
  testConnection(
    connectionId: string,
    target: RunTarget,
    check: ConnectionCheck,
    batch: RequestBatch,
    signal: AbortSignal,
  ): Promise<RunOutcome>
  // Sends one GET to a route. It changes nothing, so usable while readonly. context is the
  // connection name written in records. Returns null if canceled.
  testRoute(
    connectionId: string,
    context: string,
    request: RouteRequest,
    via: RouteVia,
    signal: AbortSignal,
  ): Promise<RouteOutcome | null>
  // Creates a relay Job (domain/relay.ts) and registers it for deletion on disconnect, on switching
  // to Read-only and on app exit. holdId is the registration ID. If creation succeeded but it is
  // null, it was stopped during creation and the implementation already deleted it. Delete with
  // deleteObject, then call releaseTemporaryPod.
  createRelay(
    connectionId: string,
    manifest: unknown,
  ): Promise<{ outcome: ChangeOutcome; holdId: number | null }>
}
