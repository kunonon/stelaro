import { invoke } from "@tauri-apps/api/core"
import { attempt } from "@/adapter/out/tauri-attempt"
import type { ConnectionTestApi } from "@/port/connection-test-api"

// Implementation of the methods that actually send to check, and that create a relay.
// TauriClusterApi uses it as its own methods.
export const connectionTestApi: ConnectionTestApi = {
  testConnection: (
    connectionId,
    { namespace, pod, uid, container },
    check,
    batch,
    signal,
  ) =>
    attempt(signal, (runId) =>
      invoke("test_connection", {
        connectionId,
        runId,
        namespace,
        pod,
        uid,
        container,
        check,
        batch,
      }),
    ),
  testRoute: (connectionId, context, request, via, signal) =>
    attempt(signal, (runId) =>
      invoke("test_route", {
        connectionId,
        context,
        runId,
        request,
        via,
      }),
    ),
  createRelay: (connectionId, manifest) =>
    invoke("create_relay", { connectionId, manifest }),
}
