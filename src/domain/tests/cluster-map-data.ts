import type { ClusterMapData, MapPod } from "@/domain/cluster-map"

// Fills the required fields of ClusterMapData with empty values in domain tests.
export function data(parts: Partial<ClusterMapData>): ClusterMapData {
  return {
    namespaces: [],
    pods: [],
    workloads: [],
    services: [],
    ingresses: [],
    networkPolicies: [],
    failed: [],
    truncated: [],
    otherPolicyApis: [],
    ...parts,
  }
}

// A Pod of the map. Defaults are held only here, and per-test differences override with extra.
export function mapPod(
  namespace: string,
  name: string,
  extra: Partial<MapPod> = {},
): MapPod {
  return {
    namespace,
    name,
    uid: `Pod/${namespace}/${name}`,
    labels: {},
    owner: null,
    status: "Running",
    ready: "1/1",
    restarts: "0",
    phase: "Running",
    node: "node-1",
    ips: [],
    hostNetwork: false,
    ports: [],
    ...extra,
  }
}
