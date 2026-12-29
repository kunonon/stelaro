// The app's environment. The shape is the same as Rust's about.rs.
export interface AppReport {
  version: string
  // null if unreadable.
  os: string | null
  webview: string | null
  crash:
    | { state: "none" }
    // at is null if it could not be read.
    | { state: "recorded"; at: string | null; path: string }
    | { state: "unread"; reason: string }
}

// The lines to paste into a bug report. The lines shown on screen are the same, so the whole text
// can be seen before copying.
// File locations (which include the user name), the sentence of why it was unreadable and the crash
// message are not included.
export function reportLines({
  version,
  os,
  webview,
  crash,
}: AppReport): { label: string; value: string }[] {
  const unknown = "Could not be read"
  return [
    { label: "stelaro", value: version },
    { label: "OS", value: os ?? unknown },
    { label: "WebView", value: webview ?? unknown },
    {
      label: "Last recorded crash",
      value:
        crash.state === "recorded"
          ? (crash.at ?? "Recorded, time unknown")
          : crash.state === "none"
            ? "None recorded"
            : unknown,
    },
  ]
}

export const reportText = (report: AppReport): string =>
  reportLines(report)
    .map(({ label, value }) => `${label}: ${value}`)
    .join("\n")
