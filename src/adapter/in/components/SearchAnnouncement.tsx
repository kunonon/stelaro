import { useEffect, useState } from "react"

// Wait time since the text last changed before the result count is announced (ms). Do not announce
// on every character.
const SUMMARY_DELAY_MS = 500

// Announced sentence for search results. It is emptied whenever the text changes, and written only
// once, with the sentence at the point where SUMMARY_DELAY_MS has passed since the last change and
// the summary is no longer null. It is not rewritten until the text next changes (not announced
// even if the count changes on a background re-read). Right after opening, nothing is announced
// until the text changes. The caller always renders the announcing region (such as role="status").
export function SearchAnnouncement({
  text,
  summary,
  hint,
}: {
  text: string
  // Summary of the results. null while the results have not caught up with the text, and when not
  // announcing.
  summary: string | null
  // Hint. If present, follows the summary.
  hint: string | null
}) {
  const [announcement, setAnnouncement] = useState("")
  // typing is while waiting for typing to stop, quiet is while stopped and waiting for the summary.
  // null is not waiting.
  const [summaryDue, setSummaryDue] = useState<"typing" | "quiet" | null>(null)
  const [seenText, setSeenText] = useState(text)
  // Compare before rendering. If compared in an effect, the render where the text changed would
  // still see the previous text's quiet state and write the announcement.
  if (seenText !== text) {
    setSeenText(text)
    setSummaryDue("typing")
    setAnnouncement("")
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: wait again when the text changes
  useEffect(() => {
    if (summaryDue !== "typing") return
    const timer = setTimeout(() => setSummaryDue("quiet"), SUMMARY_DELAY_MS)
    return () => clearTimeout(timer)
  }, [summaryDue, text])
  useEffect(() => {
    if (summaryDue !== "quiet" || summary === null) return
    setAnnouncement(hint === null ? summary : `${summary}. ${hint}`)
    setSummaryDue(null)
  }, [summaryDue, summary, hint])
  return announcement
}
