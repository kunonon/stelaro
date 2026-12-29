import { expect, it } from "vitest"
import { podSecurityOf, securitySummary } from "@/domain/pod-security"

const pod = (spec: object) => ({ apiVersion: "v1", kind: "Pod", spec })

it("extracts tokens, Secrets and settings that could reach the node from the body alone", () => {
  const security = podSecurityOf(
    pod({
      serviceAccountName: "api",
      hostNetwork: true,
      imagePullSecrets: [{ name: "registry" }],
      volumes: [
        {
          name: "kube-api-access-x",
          projected: { sources: [{ serviceAccountToken: { path: "token" } }] },
        },
        {
          name: "vault",
          projected: {
            sources: [
              { serviceAccountToken: { path: "t", audience: "vault" } },
            ],
          },
        },
        { name: "host", hostPath: { path: "/" } },
        { name: "tls", secret: { secretName: "tls" } },
      ],
      containers: [
        {
          name: "app",
          image: "nginx",
          env: [
            { name: "PASSWORD", value: "x" },
            {
              name: "DB",
              valueFrom: { secretKeyRef: { name: "db", key: "p" } },
            },
          ],
          volumeMounts: [{ name: "kube-api-access-x" }, { name: "tls" }],
          securityContext: { privileged: true },
        },
      ],
    }),
  )
  if (!security) throw new Error("no Pod value")
  expect(security.tokens).toEqual([
    { volume: "kube-api-access-x", audience: "", containers: ["app"] },
    { volume: "vault", audience: "vault", containers: [] },
  ])
  expect(security.serviceAccount).toBe("api")
  // Pull Secrets cannot be read from containers.
  expect(security.secrets.map(({ name }) => name)).toEqual(["db", "tls"])
  // Findings about image versions and plaintext values are not included.
  expect(security.settings).toEqual([
    {
      message: "hostNetwork shares the node's network with the pod",
      where: "",
    },
    {
      message: "hostPath mounts a directory of the node into the pod",
      where: "volume host, path /",
    },
    {
      message: "Privileged containers have full access to the node",
      where: "container app",
    },
  ])
  expect(securitySummary(security)).toBe(
    "API token, 2 Secrets, 3 flagged settings",
  )
})

it("shows no summary for a Pod with nothing passed, with ServiceAccount as default", () => {
  const security = podSecurityOf(pod({ containers: [{ name: "app" }] }))
  expect(security).toEqual({
    tokens: [],
    serviceAccount: "default",
    secrets: [],
    settings: [],
  })
  expect(security && securitySummary(security)).toBe("")
})
