import { useEffect, useLayoutEffect, useRef } from "react"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"
import type { LinkQuestion } from "@/adapter/in/hooks/useLinkQuestion"
import { AnsiText } from "@/adapter/in/ui/ansi-text"
import { Button } from "@/adapter/in/ui/button"
import { splitLinks } from "@/domain/link"

// Text the authentication command wrote to standard error. While waiting, it is appended in arrival
// order; after failure, the last few lines are shown. Live regions inserted later are often not
// announced, so it is rendered invisibly before the text arrives. The text can be selected and
// copied. http and https URLs are opened in the browser after confirmation.
export function AuthOutput({
  text,
  dropped = 0,
  link,
}: {
  text: string
  // Number of lines discarded before text.
  dropped?: number
  link: LinkQuestion
}) {
  // Scroll to the end so that new lines are visible. Do not scroll while the user is reading back.
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the text grows
  useLayoutEffect(() => {
    if (box.current && following.current)
      box.current.scrollTop = box.current.scrollHeight
  }, [text])
  // When the whole text disappears, also withdraw the unanswered question and the reason something
  // could not be opened. If left, the text of the next attempt shows those for the previous URL.
  // The reason can also arrive after it has disappeared, so withdraw it when rendering starts too.
  const { cancel } = link
  const drop = useRef(cancel)
  useEffect(() => {
    drop.current = cancel
  })
  useEffect(() => {
    drop.current()
    return () => drop.current()
  }, [])
  const empty = text.trim() === ""
  const lines = empty
    ? []
    : text
        .replace(/\s+$/, "")
        .split(/\r?\n/)
        // For progress that rewrites the same line, show only the last state.
        .map((line) => line.slice(line.lastIndexOf("\r") + 1))
  return (
    <div className={empty ? "sr-only" : "flex min-w-0 flex-col gap-1.5"}>
      <div
        ref={box}
        role="log"
        aria-label="Output of the auth command"
        // Make long text scrollable with the keyboard.
        tabIndex={empty ? undefined : 0}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          following.current = scrollHeight - scrollTop - clientHeight < 8
        }}
        className="max-h-48 overflow-auto rounded-md border bg-background p-2 font-mono text-xs whitespace-pre-wrap text-foreground outline-none select-text wrap-anywhere focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {lines.map((line, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: it is a running number that includes discarded lines, so it does not change per line
          <div key={dropped + at} className="min-h-lh">
            {splitLinks(line).map((part, index) =>
              part.link ? (
                <Button
                  // biome-ignore lint/suspicious/noArrayIndexKey: the split is determined by the line text alone
                  key={index}
                  variant="link"
                  size="text"
                  className="inline text-xs"
                  onClick={() => link.request(part.text)}
                >
                  {part.text}
                </Button>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: the split is determined by the line text alone
                <AnsiText key={index} text={part.text} />
              ),
            )}
          </div>
        ))}
      </div>
      {link.question !== null && (
        <ConfirmationBar
          confirmation={link.question}
          onConfirm={link.confirm}
          onCancel={link.cancel}
        />
      )}
      {link.notice !== "" && (
        <p role="alert" className="text-sm break-words text-destructive">
          {link.notice}
        </p>
      )}
    </div>
  )
}
