// Turns a string from outside (terminal output, annotation values and so on) into a full URL that
// may be opened in the browser. Null if it cannot be opened. Lets only http and https through and
// removes the user name and password (they are neither passed to the browser nor shown; they are
// also used to disguise the destination, as in "https://github.com@evil.example/"). The returned
// value is normalized to the standard URL form (ASCII characters only, internationalized domain
// names in xn-- form). The confirmation text shows this value and this value is opened, so nothing
// other than what was shown is opened.
export function webUrl(text: string): string | null {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  url.username = ""
  url.password = ""
  return url.href
}

// Splits a sentence into http and https URLs and the rest. Joined back together they form the
// original sentence. Sentence-ending punctuation and closing brackets are not included in the URL.
export function splitLinks(text: string): { text: string; link: boolean }[] {
  const parts: { text: string; link: boolean }[] = []
  const push = (part: string, link: boolean) => {
    if (part !== "") parts.push({ text: part, link })
  }
  let from = 0
  // Ends at control characters (such as the ESC of color codes), quotes and angle brackets.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: to end at ESC
  for (const match of text.matchAll(/https?:\/\/[^\s\x00-\x1f"'<>`]+/gi)) {
    const url = match[0].replace(/[.,;:!?)\]}]+$/, "")
    push(text.slice(from, match.index), false)
    push(url, webUrl(url) !== null)
    from = match.index + url.length
  }
  push(text.slice(from), false)
  return parts
}

// Returns a URL to open only when the whole of a value such as an annotation is an http or https
// URL. URLs that are part of a sentence are not picked up.
export function wholeUrl(value: string): string | null {
  const whole = value.trim()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: values containing control characters are not treated as URLs
  return /^https?:\/\/[^\s\x00-\x1f"<>`]+$/i.test(whole) ? webUrl(whole) : null
}

// Removes credentials from URLs shown in the UI or copied. The password is removed in any form, the
// user name for http and https (the git@ of ssh is not a credential). The git@host:path form is not
// a URL, so it is returned unchanged.
export function withoutCredentials(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return value
  }
  const web = url.protocol === "http:" || url.protocol === "https:"
  if (!url.password && !(web && url.username)) return value
  if (web) url.username = ""
  url.password = ""
  return url.href
}
