import { expect, it } from "vitest"
import {
  coversRepository,
  pullCoverage,
  repositoryOf,
} from "@/domain/pull-registries"
import type { Check, ReferenceRow } from "@/domain/references"

it.each([
  ["nginx", "docker.io/library/nginx"],
  ["nginx:1.27", "docker.io/library/nginx"],
  ["team/app@sha256:abc", "docker.io/team/app"],
  ["docker.io/nginx", "docker.io/library/nginx"],
  ["index.docker.io/team/app", "docker.io/team/app"],
  ["localhost/app:1", "localhost/app"],
  ["reg.example.com:5000/team/app:1", "reg.example.com:5000/team/app"],
  ["reg:5000/app", "reg:5000/app"],
])("%s is pulled from %s", (image, repository) => {
  expect(repositoryOf(image)).toBe(repository)
})

it.each([
  // Host.
  ["ghcr.io", "ghcr.io/team/app", true],
  ["ghcr.io/", "ghcr.io/team/app", true],
  ["quay.io", "ghcr.io/team/app", false],
  // Docker Hub aliases.
  ["index.docker.io/v1/", "docker.io/library/nginx", true],
  ["index.docker.io", "docker.io/library/nginx", true],
  ["docker.io", "docker.io/library/nginx", true],
  ["index.docker.io/team", "docker.io/team/app", false],
  ["registry-1.docker.io", "docker.io/library/nginx", false],
  ["index.docker.io/v1/", "ghcr.io/team/app", false],
  // Port.
  ["reg.example.com:5000", "reg.example.com:5000/app", true],
  ["reg.example.com", "reg.example.com:5000/app", false],
  ["reg.example.com:5000", "reg.example.com/app", false],
  // Path is a string prefix match.
  ["reg.example.com/team", "reg.example.com/team/app", true],
  ["reg.example.com/team", "reg.example.com/team-b/app", true],
  ["reg.example.com/other", "reg.example.com/team/app", false],
  ["reg.example.com/v2/team", "reg.example.com/team/app", true],
  // * only within one label.
  ["*.example.com", "reg.example.com/app", true],
  ["reg*.example.com", "reg2.example.com/app", true],
  ["*.example.com", "a.b.example.com/app", false],
  ["*.example.com", "example.com/app", false],
  ["regxexample.com", "reg.example.com/app", false],
])("%s against %s gives %s", (entry, repository, covers) => {
  expect(coversRepository(entry, repository)).toBe(covers)
})

const pull = (name: string, podsOnly = false): ReferenceRow => ({
  kind: "Secret",
  name,
  podsOnly,
  uses: [
    {
      kind: "Secret",
      name,
      key: null,
      optional: false,
      delivery: "pull",
      container: null,
      where: "imagePullSecrets",
      via: null,
    },
  ],
})
const secret = (
  registries: string[] | null,
  type = "kubernetes.io/dockerconfigjson",
): Check => ({ state: "found", object: { type }, registries })
const coverage = (checks: Record<string, Check>, images = ["ghcr.io/a/b:1"]) =>
  pullCoverage(
    {
      kind: "Deployment",
      spec: {
        template: {
          spec: { containers: images.map((image) => ({ name: image, image })) },
        },
      },
    },
    Object.keys(checks).map((name) => pull(name)),
    ({ name }) => checks[name],
  )

it("notes matching Secrets, and lists images in none without saying they cannot be pulled", () => {
  const { notes, summary } = coverage({ reg: secret(["ghcr.io"]) }, [
    "ghcr.io/a/b:1",
    "nginx",
  ])
  expect(notes.get("Secret/reg")).toBe("Has an entry for ghcr.io/a/b")
  expect(summary).toEqual([
    "The image pull secrets have no entry for docker.io/library/nginx. The image can still be pulled if it is public or if the node has its own credentials.",
  ])
})

it("decides nothing with unreadable Secrets, writing nothing before checking", () => {
  const forbidden: Check = { state: "unknown", reason: "forbidden" }
  expect(
    coverage({ a: secret(["quay.io"]), b: forbidden, c: secret(null) }).summary,
  ).toEqual([
    "Can't tell if the image pull secrets have an entry for ghcr.io/a/b. Could not read the registries in Secret/b, Secret/c.",
  ])
  // If other Secrets have an entry, unreadable ones do not matter.
  expect(coverage({ a: secret(["ghcr.io"]), b: forbidden }).summary).toEqual([])
  expect(coverage({ a: { state: "unchecked" } }).summary).toEqual([])
  expect(coverage({}).summary).toEqual([])
})

it("does not count Secrets of types the kubelet does not use, even with entries", () => {
  const { notes, summary } = coverage({ a: secret(["ghcr.io"], "Opaque") })
  expect(notes.get("Secret/a")).toBe(
    "Not used to pull images: the type is Opaque",
  )
  expect(summary).toHaveLength(1)
})
