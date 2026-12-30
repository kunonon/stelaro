// Compares the cloud role designation (ServiceAccount annotations) with the setup actually applied
// to the Pod.
// The provider's webhook applies the setup only when creating the Pod. Permissions on the cloud
// side are not checked.
import { list, record, text } from "@/domain/json"

const EKS_ROLE = "eks.amazonaws.com/role-arn"
const AKS_CLIENT = "azure.workload.identity/client-id"
const AKS_LABEL = "azure.workload.identity/use"
const GKE_ACCOUNT = "iam.gke.io/gcp-service-account"

// Fields read from the ServiceAccount. Other annotations are not requested.
export const SERVICE_ACCOUNT_FIELDS: readonly string[] = [
  "metadata/uid",
  ...[EKS_ROLE, AKS_CLIENT, GKE_ACCOUNT].map(
    (key) => `metadata/annotations/${key.replace(/\//g, "~1")}`,
  ),
  "imagePullSecrets",
]

export const serviceAccountOf = (pod: unknown): string => {
  const spec = record(record(pod).spec)
  return text(spec.serviceAccountName) || text(spec.serviceAccount) || "default"
}

const CREATED_ONLY = "The setting is added only when a pod is created."

// Environment variable values. null when the value comes from elsewhere (valueFrom), undefined if
// absent.
type Values = { container: string; value: string | null }[]

// Lines listing both designation and setup. Empty if no provider has either.
// account is the ServiceAccount read. If unreadable, null, and only the setup applied to the Pod is
// shown.
export function cloudIdentityLines(pod: unknown, account: unknown): string[] {
  const { metadata, spec } = record(pod)
  const labels = record(record(metadata).labels)
  const annotations = record(record(metadata).annotations)
  const given = record(record(record(account).metadata).annotations)
  const read = account !== null
  // The webhook does not apply it to containers excluded by annotation.
  const containersFor = (skip: string) => {
    const skipped = text(annotations[skip])
      .split(/[,;]/)
      .map((name) => name.trim())
    return [
      ...list(record(spec).initContainers),
      ...list(record(spec).containers),
    ]
      .map(record)
      .filter(({ name }) => !skipped.includes(text(name)))
  }
  const valuesOf = (
    containers: Record<string, unknown>[],
    name: string,
  ): Values =>
    containers.flatMap((container) => {
      const found = list(container.env)
        .map(record)
        .find((entry) => entry.name === name)
      return found
        ? [
            {
              container: text(container.name),
              value: found.valueFrom ? null : text(found.value),
            },
          ]
        : []
    })
  const lacking = (containers: Record<string, unknown>[], values: Values) =>
    containers
      .map(({ name }) => text(name))
      .filter((name) => !values.some(({ container }) => container === name))

  const lines: string[] = []

  const eks = containersFor("eks.amazonaws.com/skip-containers")
  const role = text(given[EKS_ROLE])
  const roles = valuesOf(eks, "AWS_ROLE_ARN")
  const tokens = valuesOf(eks, "AWS_WEB_IDENTITY_TOKEN_FILE")
  if (role || roles.length > 0) {
    lines.push(
      ...(role
        ? [`EKS: the ServiceAccount names the role ${role}.`]
        : read
          ? ["EKS: the ServiceAccount names no role."]
          : []),
      ...inUse("AWS_ROLE_ARN", "role", roles, role),
    )
    if (role) {
      const missing = lacking(eks, roles)
      if (roles.length === 0) lines.push(`The pod has no role. ${CREATED_ONLY}`)
      else if (missing.length > 0)
        lines.push(`AWS_ROLE_ARN is not set in ${missing.join(", ")}.`)
      if (roles.some(({ value }) => value !== null && value !== role))
        lines.push(
          `The pod keeps the role it was created with. ${CREATED_ONLY}`,
        )
    }
    const tokenless = roles
      .map(({ container }) => container)
      .filter((name) => !tokens.some(({ container }) => container === name))
    if (tokenless.length > 0)
      lines.push(
        `AWS_WEB_IDENTITY_TOKEN_FILE is not set in ${tokenless.join(", ")}.`,
      )
  }

  const agent = valuesOf(eks, "AWS_CONTAINER_CREDENTIALS_FULL_URI")
  if (agent.length > 0)
    lines.push(
      `EKS Pod Identity is set in ${agent.map(({ container }) => container).join(", ")}. The cluster does not hold the intended role, so it can't be compared.`,
    )

  const aks = containersFor("azure.workload.identity/skip-containers")
  const client = text(given[AKS_CLIENT])
  const label = text(labels[AKS_LABEL])
  const federated = valuesOf(aks, "AZURE_FEDERATED_TOKEN_FILE")
  // With AZURE_CLIENT_ID alone, the user may have written it for another authentication.
  if (client || AKS_LABEL in labels || federated.length > 0) {
    const clients = valuesOf(aks, "AZURE_CLIENT_ID")
    lines.push(
      ...(client
        ? [`AKS: the ServiceAccount names the client ID ${client}.`]
        : read
          ? ["AKS: the ServiceAccount names no client ID."]
          : []),
    )
    if (federated.length > 0) {
      lines.push(...inUse("AZURE_CLIENT_ID", "client ID", clients, client))
      const missing = lacking(aks, federated)
      if (missing.length > 0)
        lines.push(
          `AZURE_FEDERATED_TOKEN_FILE is not set in ${missing.join(", ")}.`,
        )
      if (
        client &&
        clients.some(({ value }) => value !== null && value !== client)
      )
        lines.push(
          `The pod keeps the client ID it was created with. ${CREATED_ONLY}`,
        )
    } else
      lines.push(
        label === "true"
          ? `The pod has the label ${AKS_LABEL}: "true", but not the settings. ${CREATED_ONLY}`
          : AKS_LABEL in labels
            ? `The pod has no settings. Its label ${AKS_LABEL} is "${label}", and AKS needs "true".`
            : `The pod has no settings. It does not have the label ${AKS_LABEL}: "true", which AKS needs.`,
      )
  }

  const google = text(given[GKE_ACCOUNT])
  if (google)
    lines.push(
      `GKE: the ServiceAccount names ${google}. Whether the pod can use it can't be determined from the cluster.`,
    )

  return lines.length > 0
    ? [...lines, "Permissions in the cloud are not checked."]
    : []
}

// Lines grouping the values applied to the Pod by containers with the same value.
function inUse(
  variable: string,
  noun: string,
  values: Values,
  expected: string,
): string[] {
  const groups = new Map<string | null, string[]>()
  for (const { container, value } of values)
    groups.set(value, [...(groups.get(value) ?? []), container])
  return [...groups].map(([value, containers]) => {
    const names = containers.join(", ")
    if (value === null)
      return `In use: ${names} reads ${variable} from another source, so it is not compared.`
    return expected && value === expected
      ? `In use: the same ${noun} in ${names}.`
      : `In use: ${noun} ${value} in ${names}${expected ? ", which is different" : ""}.`
  })
}
