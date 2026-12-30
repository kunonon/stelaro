import { expect, it } from "vitest"
import { cloudIdentityLines } from "@/domain/cloud-identity"

const ROLE = "arn:aws:iam::111122223333:role/orders"
const OLD = "arn:aws:iam::111122223333:role/old"
const account = (annotations: object = {}) => ({ metadata: { annotations } })
const env = (values: Record<string, string>) =>
  Object.entries(values).map(([name, value]) => ({ name, value }))
const pod = (
  containers: Record<string, Record<string, string>>,
  metadata: object = {},
) => ({
  metadata,
  spec: {
    containers: Object.entries(containers).map(([name, values]) => ({
      name,
      env: env(values),
    })),
  },
})
const END = "Permissions in the cloud are not checked."
const eks = account({ "eks.amazonaws.com/role-arn": ROLE })
const irsa = (role: string) => ({
  AWS_ROLE_ARN: role,
  AWS_WEB_IDENTITY_TOKEN_FILE: "/var/run/token",
})

it("shows nothing when there is neither designation nor setup", () => {
  expect(cloudIdentityLines(pod({ app: {} }), account())).toEqual([])
  // Values the user wrote for another authentication alone are not regarded as AKS setup.
  expect(
    cloudIdentityLines(pod({ app: { AZURE_CLIENT_ID: "x" } }), account()),
  ).toEqual([])
})

it("separates IRSA applied, not applied, different, and only some containers", () => {
  expect(cloudIdentityLines(pod({ app: irsa(ROLE) }), eks)).toEqual([
    `EKS: the ServiceAccount names the role ${ROLE}.`,
    "In use: the same role in app.",
    END,
  ])
  expect(cloudIdentityLines(pod({ app: {} }), eks)).toEqual([
    `EKS: the ServiceAccount names the role ${ROLE}.`,
    "The pod has no role. The setting is added only when a pod is created.",
    END,
  ])
  expect(cloudIdentityLines(pod({ app: irsa(OLD) }), eks)).toEqual([
    `EKS: the ServiceAccount names the role ${ROLE}.`,
    `In use: role ${OLD} in app, which is different.`,
    "The pod keeps the role it was created with. The setting is added only when a pod is created.",
    END,
  ])
  expect(
    cloudIdentityLines(pod({ app: { AWS_ROLE_ARN: ROLE }, side: {} }), eks),
  ).toEqual([
    `EKS: the ServiceAccount names the role ${ROLE}.`,
    "In use: the same role in app.",
    "AWS_ROLE_ARN is not set in side.",
    "AWS_WEB_IDENTITY_TOKEN_FILE is not set in app.",
    END,
  ])
})

it("containers excluded by annotation are not counted as missing. Values from elsewhere are not compared", () => {
  const skipped = pod(
    { app: irsa(ROLE), side: {} },
    { annotations: { "eks.amazonaws.com/skip-containers": "side" } },
  )
  expect(cloudIdentityLines(skipped, eks)).not.toContain(
    "AWS_ROLE_ARN is not set in side.",
  )
  const indirect = {
    metadata: {},
    spec: {
      containers: [
        { name: "app", env: [{ name: "AWS_ROLE_ARN", valueFrom: {} }] },
      ],
    },
  }
  expect(cloudIdentityLines(indirect, eks)[1]).toBe(
    "In use: app reads AWS_ROLE_ARN from another source, so it is not compared.",
  )
})

it("when the ServiceAccount is unreadable, does not say none, and shows only the Pod setup", () => {
  expect(cloudIdentityLines(pod({ app: irsa(OLD) }), null)).toEqual([
    `In use: role ${OLD} in app.`,
    END,
  ])
  expect(cloudIdentityLines(pod({ app: irsa(OLD) }), account())[0]).toBe(
    "EKS: the ServiceAccount names no role.",
  )
})

it("EKS Pod Identity shows only the applied setup, and GKE says it cannot be decided", () => {
  expect(
    cloudIdentityLines(
      pod({ app: { AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://x" } }),
      account(),
    )[0],
  ).toBe(
    "EKS Pod Identity is set in app. The cluster does not hold the intended role, so it can't be compared.",
  )
  expect(
    cloudIdentityLines(
      pod({ app: {} }),
      account({ "iam.gke.io/gcp-service-account": "a@p.iam" }),
    ),
  ).toEqual([
    "GKE: the ServiceAccount names a@p.iam. Whether the pod can use it can't be determined from the cluster.",
    END,
  ])
})

it("AKS shows whether the Pod label is present when the setup is not applied", () => {
  const aks = account({ "azure.workload.identity/client-id": "id-1" })
  const label = (value: string) => ({
    labels: { "azure.workload.identity/use": value },
  })
  expect(cloudIdentityLines(pod({ app: {} }), aks)[1]).toBe(
    'The pod has no settings. It does not have the label azure.workload.identity/use: "true", which AKS needs.',
  )
  expect(cloudIdentityLines(pod({ app: {} }, label("false")), aks)[1]).toBe(
    'The pod has no settings. Its label azure.workload.identity/use is "false", and AKS needs "true".',
  )
  // Annotations are optional, so show it with labels only.
  expect(
    cloudIdentityLines(pod({ app: {} }, label("true")), account()),
  ).toEqual([
    "AKS: the ServiceAccount names no client ID.",
    'The pod has the label azure.workload.identity/use: "true", but not the settings. The setting is added only when a pod is created.',
    END,
  ])
  const set = pod(
    { app: { AZURE_CLIENT_ID: "id-2", AZURE_FEDERATED_TOKEN_FILE: "/x" } },
    label("true"),
  )
  expect(cloudIdentityLines(set, aks)).toEqual([
    "AKS: the ServiceAccount names the client ID id-1.",
    "In use: client ID id-2 in app, which is different.",
    "The pod keeps the client ID it was created with. The setting is added only when a pod is created.",
    END,
  ])
})
