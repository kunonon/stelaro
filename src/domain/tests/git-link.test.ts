import { expect, it } from "vitest"
import { commitUrl, folderUrl, hasCommitPages } from "@/domain/git-link"

const SHA = "53e28ff20cc530b9ada2173fbbd64d48338583ba"
const COMMIT = `https://github.com/org/repo/commit/${SHA}`

it("builds commit page URLs from https, ssh and scp forms of github.com and gitlab.com", () => {
  for (const repo of [
    "https://github.com/org/repo",
    "https://github.com/org/repo.git",
    "https://token@github.com/org/repo.git/",
    "ssh://git@github.com/org/repo.git",
    "git@github.com:org/repo.git",
  ])
    expect(commitUrl(repo, SHA), repo).toBe(COMMIT)
  expect(commitUrl("git@gitlab.com:group/sub/repo.git", SHA)).toBe(
    `https://gitlab.com/group/sub/repo/-/commit/${SHA}`,
  )
})

it("does not build from other hosts, lookalike hosts or values that are not commit IDs", () => {
  for (const repo of [
    "https://github.com.evil.example/org/repo",
    "https://evil.example/github.com/org/repo",
    "https://git.internal/org/repo",
    "https://github.com:8443/org/repo",
    "oci://github.com/org/repo",
    "https://github.com/org",
    "https://github.com/org/repo/extra",
    "https://github.com/org/..",
  ])
    expect(commitUrl(repo, SHA), repo).toBeNull()
  // Branch names, tags and chart versions have no commit page.
  for (const revision of ["HEAD", "v1.2.3", "25.0.0", "53e28ff", `${SHA}/x`])
    expect(commitUrl("https://github.com/org/repo", revision)).toBeNull()
  expect(hasCommitPages("git@github.com:org/repo.git")).toBe(true)
  expect(hasCommitPages("https://charts.example/org/repo")).toBe(false)
})

it("encodes folder URLs segment by segment, and does not build ones containing ..", () => {
  const repo = "https://github.com/org/repo"
  expect(folderUrl(repo, SHA, "apps/a b#?")).toBe(
    `https://github.com/org/repo/tree/${SHA}/apps/a%20b%23%3F`,
  )
  expect(folderUrl(repo, SHA, "./apps/")).toBe(
    `https://github.com/org/repo/tree/${SHA}/apps`,
  )
  expect(folderUrl(repo, SHA, "")).toBeNull()
  expect(folderUrl(repo, SHA, "../../other")).toBeNull()
})
