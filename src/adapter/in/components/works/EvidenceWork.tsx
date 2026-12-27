import { useEffect, useRef } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { EvidenceWork as Work } from "@/adapter/in/hooks/useEvidenceWork"
import { Button } from "@/adapter/in/ui/button"
import { formatBytes } from "@/domain/format"

// The screen that shows, before starting, what will be exported and that logs may contain secrets.
// Progress and results also appear here.
export function EvidenceWork({ evidence, label, isPod }: Work) {
  const { status, failures } = evidence
  const running = status === "running"
  const start = useRef<HTMLButtonElement>(null)
  // Cancel is removed when the export finishes. If focus went with it, move it to the start button.
  useEffect(() => {
    if (!running) return
    return () => {
      if (document.activeElement === document.body) start.current?.focus()
    }
  }, [running])
  return (
    <div className="max-w-xl space-y-4">
      <div className="space-y-2">
        <p className="wrap-anywhere">
          This saves the current state of {label} as text files in a new folder:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            {isPod
              ? "The YAML of the pod"
              : "The YAML of this resource and its pods"}
          </li>
          <li>
            {isPod
              ? "Its events"
              : "Its events, and the events of its pods and other resources it owns"}
          </li>
          <li>
            The logs of every container, and of its previous run if it restarted
          </li>
          <li>
            contents.txt, which lists the files and what could not be read
          </li>
        </ul>
        <p>
          Environment variable values and values that look secret are hidden.
          Logs are saved as they are and may contain secrets, so check them
          before you share the folder.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          ref={start}
          size="sm"
          disabled={running}
          focusableWhenDisabled
          onClick={evidence.save}
        >
          Choose folder and save…
        </Button>
        {running && (
          <Button variant="outline" size="sm" onClick={evidence.cancel}>
            Cancel
          </Button>
        )}
      </div>
      {/* The element is always present so that it is announced */}
      <div role="status" className="space-y-2">
        {running && (
          <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <Loading
              label={
                evidence.logs === null
                  ? "Reading the YAML and events…"
                  : evidence.logs.total > 0
                    ? "Saving the logs…"
                    : "Saving the files…"
              }
              progress={evidence.logs?.total ? evidence.logs : null}
            />
            {evidence.bytes > 0 && (
              // Do not announce every time one arrives
              <span aria-hidden="true">{formatBytes(evidence.bytes)}</span>
            )}
          </p>
        )}
        {status === "cancelled" && <p>Cancelled. Nothing was saved.</p>}
        {status === "failed" && (
          <p className="wrap-anywhere text-destructive">
            Could not save the evidence: {evidence.error}
          </p>
        )}
        {status === "done" && (
          <p className="wrap-anywhere">
            Saved to {evidence.path}{" "}
            <Button variant="link" size="text" onClick={evidence.reveal}>
              Show in folder
            </Button>
          </p>
        )}
      </div>
      {status === "done" && failures.length > 0 && (
        <div>
          <h4 className="font-medium">Missing or cut off</h4>
          <ul className="list-disc pl-5 text-xs">
            {failures.map((failure) => (
              <li key={failure} className="wrap-anywhere">
                {failure}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
