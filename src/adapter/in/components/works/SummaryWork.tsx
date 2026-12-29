import { useId } from "react"
import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import type { SummaryWork as Work } from "@/adapter/in/hooks/useSummaryWork"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { Spinner } from "@/adapter/in/ui/spinner"
import { Textarea } from "@/adapter/in/ui/textarea"
import { plural } from "@/domain/plural"
import { LOG_LINES } from "@/domain/summary"

// The screen that shows the whole summary and lets the user edit it before copying
export function SummaryWork(work: Work) {
  const id = useId()
  const { notice, write } = useCopyNotice(work.onCopy)
  const { text, edited, hidden, loading, error } = work
  return (
    <form
      className="flex h-full min-h-80 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (text !== null) write(text, "Copied")
      }}
    >
      <fieldset
        disabled={edited}
        className="flex flex-wrap items-center gap-x-4 gap-y-1"
      >
        <legend className="sr-only">Also include</legend>
        <span aria-hidden="true">Also include</span>
        <Option
          label="YAML"
          checked={work.yaml}
          disabled={edited}
          onChange={work.onYamlChange}
        />
        {work.logs !== null && (
          <Option
            label={`Last ${LOG_LINES} log lines of each container`}
            checked={work.logs}
            disabled={edited}
            onChange={work.onLogsChange}
          />
        )}
      </fieldset>
      {edited && (
        <p className="text-xs text-muted-foreground">
          You edited the text. Start over to change what it includes.
        </p>
      )}
      {/* The element is always present so that it is announced */}
      <p role="status" className="empty:sr-only">
        {loading && (
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" /> Reading…
          </span>
        )}
      </p>
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      {text !== null && (
        <>
          <label htmlFor={`${id}-text`} className="sr-only">
            Summary
          </label>
          <Textarea
            id={`${id}-text`}
            value={text}
            spellCheck={false}
            aria-describedby={`${id}-hidden`}
            className="field-sizing-fixed min-h-40 flex-1 resize-none font-mono text-xs"
            onChange={(event) => work.onEdit(event.currentTarget.value)}
          />
          <p id={`${id}-hidden`} className="text-xs">
            {hidden === 0
              ? "No values were hidden."
              : `${plural(hidden, "value")} hidden as <hidden>.`}{" "}
            <span className="text-muted-foreground">
              Not every secret can be found automatically, so read the text
              before you share it.
            </span>
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {/* Focus is not lost even when it becomes disabled while reading */}
        <Button
          type="submit"
          size="sm"
          disabled={text === null}
          focusableWhenDisabled
        >
          Copy as Markdown
        </Button>
        {edited ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={work.onStartOver}
          >
            Start over
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            focusableWhenDisabled
            onClick={work.onReadAgain}
          >
            Read again
          </Button>
        )}
        <span
          role="status"
          className={`min-w-0 text-xs wrap-anywhere ${notice?.failed ? "text-destructive" : "text-muted-foreground"}`}
        >
          {notice?.text}
        </span>
      </div>
    </form>
  )
}

function Option({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  disabled: boolean
  onChange: (on: boolean) => void
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the input is the input element Checkbox draws
    <label className="flex items-center gap-1.5">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(!checked)}
      />
      {label}
    </label>
  )
}
