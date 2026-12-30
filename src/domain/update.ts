// Where updates are checked. Same as the Rust side that sends the request (updates.rs).
export const RELEASE_HOST = "api.github.com"
export const RELEASE_REPOSITORY = "kunonon/stelaro"
// The distribution page. URLs written in the response are not used.
export const RELEASE_PAGE = `https://github.com/${RELEASE_REPOSITORY}/releases`

// The result of the check at startup. When reopened soon after, the previous check's result.
export interface StartupCheck {
  // When it was checked (UNIX milliseconds).
  checkedAt: number
  // null if unreadable, with the reason in error.
  release: LatestRelease | null
  error: string | null
}

// The latest published version.
export interface LatestRelease {
  tag: string
  publishedAt: string | null
  // Changes. The text as written (not parsed as HTML or Markdown).
  notes: string | null
  // Whether newer than the current version. unknown if not comparable as versions.
  order: "newer" | "equal" | "older" | "unknown"
}
