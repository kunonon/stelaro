import { Elapsed } from "@/adapter/in/components/Elapsed"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { StageState, Stages } from "@/domain/stages"

// Dots always come with a word, so that color alone does not convey the state
const STATES = {
  done: { word: "Done", tone: "ok" },
  waiting: { word: "Waiting", tone: "progressing" },
  failed: { word: "Failed", tone: "failing" },
  unknown: { word: "Can't tell", tone: "idle" },
  unreached: { word: "Not reached", tone: "idle" },
} as const satisfies Record<StageState, unknown>

// Words reworded per screen. Omitted states keep the words of STATES.
type StageWords = Partial<Record<StageState, string>>

function State({ state, words }: { state: StageState; words?: StageWords }) {
  return (
    <>
      <StatusDot tone={STATES[state].tone} />
      <span className="text-muted-foreground">
        {words?.[state] ?? STATES[state].word}
      </span>
    </>
  )
}

// Lists stages in order (Issuance, Scrape path, Trace, Rollout Steps). The stopped stage (or the
// current one) is made prominent with a line and a word.
export function StageList({
  label,
  stages,
  stuck,
  mark = "Stops here",
  openRelated,
  words,
}: Stages & {
  // The word added to the stuck stage
  mark?: string
  // The list name used for screen readers
  label: string
  openRelated: OpenRelated
  words?: StageWords
}) {
  return (
    <ol aria-label={label} className="flex flex-col gap-2">
      {stages.map((stage) => (
        <li
          key={stage.id}
          aria-current={stage.id === stuck ? "step" : undefined}
          className={`border-l-2 pl-2 ${stage.id === stuck ? "border-foreground" : "border-transparent"}`}
        >
          <div className="flex flex-wrap items-center gap-x-2">
            <span className="font-semibold">{stage.title}</span>
            <State state={stage.state} words={words} />
            {stage.id === stuck && (
              <span className="font-semibold">{mark}</span>
            )}
          </div>
          {stage.text && <p className="break-words">{stage.text}</p>}
          {stage.items.length > 0 && (
            <ul className="flex flex-col gap-1.5 pl-3">
              {stage.items.map((item) => (
                <li key={item.key}>
                  <div className="flex flex-wrap items-center gap-x-2 break-words">
                    {/* Buttons do not shrink, so wrap them so that long names wrap */}
                    <span className="min-w-0">
                      {item.target ? (
                        <RelatedLink
                          target={item.target}
                          openRelated={openRelated}
                        >
                          {item.label}
                        </RelatedLink>
                      ) : (
                        item.label
                      )}
                    </span>
                    <State state={item.state} words={words} />
                  </div>
                  {item.text && <p className="break-words">{item.text}</p>}
                  {item.reasons.map((reason) => (
                    <p key={reason} className="break-words">
                      {reason}
                    </p>
                  ))}
                  <Elapsed at={item.since} verb={item.verb} />
                </li>
              ))}
            </ul>
          )}
          {stage.notes.map((note) => (
            <p key={note} className="break-words text-muted-foreground">
              {note}
            </p>
          ))}
        </li>
      ))}
    </ol>
  )
}
