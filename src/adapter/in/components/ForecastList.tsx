import { Loading } from "@/adapter/in/components/Loading"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import type { Forecast } from "@/domain/forecast"

const TONES: Record<Forecast["tone"], string> = {
  warning: "text-warning",
  effect: "",
  note: "text-muted-foreground",
}

// Number of evidence lines listed for one forecast without opening.
const LINES = 40

// Content of the forecast of what saving will cause. Lists the evidence below the conclusion.
export function ForecastList({
  items,
  label = "Effects of saving",
}: {
  items: Forecast[]
  label?: string
}) {
  return (
    <ul aria-label={label} className="space-y-1">
      {items.map((item) => (
        <li key={item.id}>
          {item.reading ? (
            <Loading label={item.text} />
          ) : (
            <p className={TONES[item.tone]}>
              {item.tone === "warning" && "Warning: "}
              {item.text}
            </p>
          )}
          {item.details.length > 0 && (
            <LimitedList
              items={item.details}
              limit={LINES}
              noun="line"
              of={item.text}
              className="pl-3 wrap-anywhere text-muted-foreground"
              render={(detail) => <li key={detail}>{detail}</li>}
            />
          )}
        </li>
      ))}
    </ul>
  )
}
