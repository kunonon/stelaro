// APIService (apiregistration.k8s.io/v1). What serves an API group, and the Available Condition.
import { isRecord, list, record, text } from "@/domain/json"
import type { ResourceKind } from "@/domain/resource"

export const API_SERVICE_KIND: ResourceKind = {
  group: "apiregistration.k8s.io",
  version: "v1",
  plural: "apiservices",
  kind: "APIService",
  namespaced: false,
  label: "APIServices",
}

// The name is <version>.<group>. core has no group and is "v1.".
export function apiServiceName(groupVersion: string): string {
  const [version, group = ""] = groupVersion.split("/").reverse()
  return `${version}.${group}`
}

export interface ApiService {
  // The Service behind. If absent, the API server itself or a CRD serves it (not an aggregated
  // API).
  service: { namespace: string; name: string; port: number } | null
  // null if there is no Condition.
  available: {
    status: string
    reason: string
    message: string
    since: string
  } | null
}

export function apiServiceOf(object: unknown): ApiService {
  const service = record(record(object).spec).service
  const found = list(record(record(object).status).conditions)
    .map(record)
    .find(({ type }) => type === "Available")
  return {
    service: isRecord(service)
      ? {
          namespace: text(service.namespace),
          name: text(service.name),
          port: typeof service.port === "number" ? service.port : 443,
        }
      : null,
    available: found
      ? {
          status: text(found.status),
          reason: text(found.reason),
          message: text(found.message),
          since: text(found.lastTransitionTime),
        }
      : null,
  }
}
