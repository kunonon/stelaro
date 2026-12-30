import type { ClusterApi } from "@/port/cluster-api"

// The watch that should not be called in tests that return only lists without a cursor
export const noWatch: ClusterApi["watchResources"] = async () => {
  throw "watchResources is not faked"
}
