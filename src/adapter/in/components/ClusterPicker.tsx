import { type FormEvent, useEffect, useId, useRef, useState } from "react"
import { AuthOutput } from "@/adapter/in/components/AuthOutput"
import { ClusterCombobox } from "@/adapter/in/components/ClusterCombobox"
import { ConnectFailureNotice } from "@/adapter/in/components/ConnectFailureNotice"
import { WslSource } from "@/adapter/in/components/WslSource"
import type { PickerMode } from "@/adapter/in/hooks/useClusterPicker"
import type { LinkQuestion } from "@/adapter/in/hooks/useLinkQuestion"
import type { WslState } from "@/adapter/in/hooks/useWslDistributions"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Spinner } from "@/adapter/in/ui/spinner"
import { Textarea } from "@/adapter/in/ui/textarea"
import { certificateWarning, periodText } from "@/domain/certificate"
import type { FolderContexts } from "@/domain/cluster"
import {
  awsCommand,
  type ClusterChoice,
  overlapText,
} from "@/domain/cluster-choices"
import type { CommandOutput, ConnectFailure } from "@/domain/connect-failure"
import { plural } from "@/domain/plural"
import type { ConnectionTarget } from "@/domain/tabs"

interface ClusterPickerProps {
  mode: PickerMode
  // Chosen file or folder. Empty if none.
  path: string
  choices: ClusterChoice[]
  // Files of the read folder that did not become candidates.
  files: FolderContexts | null
  // Recently connected targets, newest first.
  recent: readonly ConnectionTarget[]
  // Places searched when there was no file at the standard path.
  missing: string | null
  // Paths listed in KUBECONFIG that were skipped because they did not exist.
  skipped: string[]
  // ID of the selected candidate.
  selected: string
  // AWS profile field. null for connections that cannot choose.
  aws: AwsProfiles | null
  loading: boolean
  connecting: boolean
  error: string
  // Connection failure. Shows the stage and guidance.
  failure: ConnectFailure | null
  // Text the authentication command wrote to standard error while connecting.
  output: CommandOutput
  link: LinkQuestion
  now: number
  // Waiting for the API server to become reachable.
  waiting: boolean
  // Whether this is a failure that might connect if waited until reachable.
  canWait: boolean
  // Reason the previous launch's connection was not connected automatically. Empty if none.
  restoreNotice: string
  wsl: WslState
  // Chosen WSL distribution. Empty if none.
  distribution: string
  // Namespace to show first after connecting, passed from a launch from the terminal.
  launchNamespace: string | null
  onModeChange: (mode: PickerMode) => void
  onPickFile: () => void
  onPickFolder: () => void
  onLoadText: (text: string) => void
  onDistribution: (distribution: string) => void
  onSelect: (id: string) => void
  onRecent: (target: ConnectionTarget) => void
  onAwsProfile: (name: string | null) => void
  // Started typing in the connection field.
  onSearch: () => void
  onConnect: () => void
  // Wait until it becomes reachable, then connect.
  onWait: () => void
  // Stop connecting or waiting to become reachable.
  onCancel: () => void
}

interface AwsProfiles {
  // Selected profile.
  profile: string | null
  // Names in the local configuration. null if not read yet.
  names: string[] | null
  error: string
}

const MODES: { value: PickerMode; label: string }[] = [
  { value: "default", label: "Default path" },
  { value: "file", label: "File" },
  { value: "folder", label: "Folder" },
  { value: "text", label: "Pasted text" },
  { value: "wsl", label: "WSL" },
]

// Cluster picker shown in a new tab. It has no side effects and itself holds only the text being
// pasted, the text last loaded, and the half-typed text of the connection field.
export function ClusterPicker({
  mode,
  path,
  choices: found,
  files,
  recent,
  missing,
  skipped,
  selected,
  aws,
  loading,
  connecting,
  error,
  failure,
  output,
  link,
  now,
  waiting,
  canWait,
  restoreNotice,
  wsl,
  distribution,
  launchNamespace,
  onModeChange,
  onPickFile,
  onPickFolder,
  onLoadText,
  onDistribution,
  onSelect,
  onRecent,
  onAwsProfile,
  onSearch,
  onConnect,
  onWait,
  onCancel,
}: ClusterPickerProps) {
  const connectButton = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  // Connect when reachable also turns into Cancel and disappears when pressed, so move focus to
  // Cancel.
  useEffect(() => {
    if (waiting) cancelButton.current?.focus()
  }, [waiting])
  const [text, setText] = useState("")
  const [loadedText, setLoadedText] = useState<string | null>(null)
  // Text being typed in the connection field. null if not typing.
  const [query, setQuery] = useState<string | null>(null)
  const clusterId = useId()
  const awsId = useId()
  const searchingId = useId()
  const overlapsId = useId()
  const textId = useId()
  const wslId = useId()
  // While the paste field differs from the loaded text, do not allow connecting with kubeconfig
  // candidates that differ from the visible text.
  const unloaded = mode === "text" && text !== loadedText
  const choices = unloaded ? [] : found
  const kept = choices.find((choice) => choice.id === selected) ?? null
  // While half-typed text remains, the selected connection is not visible in the field, so treat it
  // as not selected.
  const searching = query !== null
  const context = searching ? null : (kept?.context ?? null)
  const profile = aws?.profile ?? null
  const command =
    context?.command && profile !== null
      ? awsCommand(profile, context.command)
      : context?.command
  const certificate = context?.certificate ?? null
  const expiry = certificateWarning(certificate, now)
  const canConnect = context !== null && !loading && !connecting

  // Cancel disappears while holding focus, both when pressed and when it ends due to failure and so
  // on. In that case, move focus after Connect becomes enabled (after the kubeconfig re-read, if it
  // is re-read).
  const leaving = useRef(false)
  useEffect(() => {
    if (connecting || waiting || !canConnect || !leaving.current) return
    leaving.current = false
    // If the user moved to another field while waiting for the re-read, do not steal focus.
    const button = connectButton.current
    if (!button?.form?.contains(document.activeElement)) button?.focus()
  }, [connecting, waiting, canConnect])

  const changeMode = (next: PickerMode) => {
    setQuery(null)
    if (next !== mode) {
      setText("")
      setLoadedText(null)
    }
    onModeChange(next)
  }

  // Switching the source does not keep the text used to search the previous candidates.
  const pickSource = (open: () => void) => () => {
    setQuery(null)
    open()
  }

  const loadText = () => {
    setQuery(null)
    setLoadedText(text)
    onLoadText(text)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (canConnect) onConnect()
  }

  const placeholder = loading
    ? "Loading…"
    : mode === "file" && !path
      ? "Choose a file first"
      : unloaded
        ? "Paste a kubeconfig and press Load"
        : mode === "folder" && !path
          ? "Choose a folder first"
          : mode === "wsl" && !distribution
            ? "Choose a distribution first"
            : choices.length === 0
              ? "No clusters found"
              : "Type to filter, then choose a cluster"

  return (
    <form
      onSubmit={submit}
      className="mx-auto flex w-full max-w-xl flex-col gap-4 p-8"
    >
      <h1 className="font-heading text-xl font-semibold">Select a cluster</h1>

      <fieldset className="flex flex-col gap-2" disabled={connecting}>
        <legend className="mb-2 text-sm font-medium">Kubeconfig source</legend>
        <div className="flex flex-wrap gap-2">
          {MODES.map((entry) => (
            <Button
              key={entry.value}
              type="button"
              size="sm"
              variant={mode === entry.value ? "secondary" : "outline"}
              aria-pressed={mode === entry.value}
              disabled={entry.value === "wsl" && wsl.available !== true}
              aria-describedby={entry.value === "wsl" ? wslId : undefined}
              onClick={() => changeMode(entry.value)}
            >
              {entry.label}
            </Button>
          ))}
        </div>
        <p id={wslId} className="text-xs text-muted-foreground empty:hidden">
          {wsl.available === false && "WSL is only available on Windows."}
        </p>

        {mode === "wsl" && (
          <WslSource
            wsl={wsl}
            chosen={distribution}
            reading={loading}
            onChoose={(name) => pickSource(() => onDistribution(name))()}
          />
        )}

        {mode === "file" && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={pickSource(onPickFile)}
            >
              Choose file…
            </Button>
            <span className="min-w-0 truncate text-sm text-muted-foreground">
              {path || "No file chosen"}
            </span>
          </div>
        )}

        {mode === "folder" && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={pickSource(onPickFolder)}
            >
              Choose folder…
            </Button>
            <span className="min-w-0 truncate text-sm text-muted-foreground">
              {path || "No folder chosen"}
            </span>
          </div>
        )}
        {/* Live regions inserted later are often not announced, so always render the element. */}
        <p
          role="status"
          className="text-sm wrap-anywhere text-muted-foreground empty:sr-only"
        >
          {files && folderCounts(files)}
        </p>
        {files && files.failed.length > 0 && (
          <ul
            aria-label="Files that could not be read"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
            tabIndex={0}
            className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-sm text-sm wrap-anywhere text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {files.failed.map(({ name, reason }) => (
              <li key={name}>
                <span className="text-foreground">{name}</span>: {reason}
              </li>
            ))}
          </ul>
        )}

        {mode === "text" && (
          <div className="flex flex-col items-start gap-2">
            <label htmlFor={textId} className="sr-only">
              Kubeconfig contents
            </label>
            <Textarea
              id={textId}
              className="max-h-48 font-mono text-xs md:text-xs"
              placeholder="Paste the contents of a kubeconfig"
              spellCheck={false}
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={text.trim() === ""}
              onClick={loadText}
            >
              Load
            </Button>
          </div>
        )}
      </fieldset>

      <div className="flex flex-col gap-2">
        <label htmlFor={clusterId} className="text-sm font-medium">
          Cluster
        </label>
        <ClusterCombobox
          id={clusterId}
          choices={choices}
          recent={recent}
          chosen={kept}
          query={query}
          placeholder={placeholder}
          disabled={connecting || (choices.length === 0 && recent.length === 0)}
          describedBy={`${searchingId} ${overlapsId}`}
          onQueryChange={(next) => {
            if (query === null && next !== null) onSearch()
            setQuery(next)
          }}
          onSelect={onSelect}
          onRecent={onRecent}
        />
        <p
          id={searchingId}
          className="text-sm wrap-anywhere text-muted-foreground empty:hidden"
        >
          {searching
            ? kept
              ? `Choose a cluster from the list, or press Escape to go back to ${kept.context.name}.`
              : "Choose a cluster from the list."
            : [context?.server, kept?.file && `in ${kept.file}`]
                .filter(Boolean)
                .join(" ")}
        </p>
        {/* Announced as the description of the field. */}
        <div id={overlapsId} className="flex flex-col gap-2 empty:hidden">
          {context?.overlaps?.map((overlap) => (
            <p
              key={`${overlap.kind}/${overlap.name}`}
              className="text-sm wrap-anywhere text-warning"
            >
              {overlapText(overlap)}
            </p>
          ))}
        </div>
        {launchNamespace && !searching && (
          <p className="text-sm wrap-anywhere text-muted-foreground">
            {`Opens in the namespace ${launchNamespace}, given on the command line.`}
          </p>
        )}
        {(mode === "default" || (mode === "wsl" && distribution)) &&
          !loading &&
          !error &&
          found.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {missing
                ? `No kubeconfig was found at ${missing}. Choose a kubeconfig with File or Pasted text.`
                : "The kubeconfig has no contexts. Choose another kubeconfig with File or Pasted text."}
            </p>
          )}
        {/* Show it even with 0 candidates, so that a mistyped path can be noticed (the reason
            for 0 may be a typo). */}
        {skipped.length > 0 && (
          <p className="text-sm break-all text-muted-foreground">
            Skipped paths in KUBECONFIG that do not exist: {skipped.join(", ")}
          </p>
        )}
        {context && aws && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={awsId} className="text-sm font-medium">
              AWS profile
            </label>
            <NativeSelect
              id={awsId}
              className="w-full"
              value={profile ?? ""}
              disabled={connecting}
              onChange={(event) =>
                onAwsProfile(event.currentTarget.value || null)
              }
            >
              <NativeSelectOption value="">
                Not set (use the AWS default)
              </NativeSelectOption>
              {/* Show that the saved name is selected even if it is not in the local
                  configuration. */}
              {[
                ...(profile !== null && !aws.names?.includes(profile)
                  ? [profile]
                  : []),
                ...(aws.names ?? []),
              ].map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {aws.error ? (
              <p className="text-sm wrap-anywhere text-muted-foreground">
                Could not read the AWS profiles: {aws.error}
              </p>
            ) : (
              aws.names !== null &&
              (profile !== null && !aws.names.includes(profile) ? (
                <p className="text-sm wrap-anywhere text-warning">
                  The AWS profile "{profile}" is not in your AWS config files.
                </p>
              ) : (
                aws.names.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    No profiles were found in your AWS config files.
                  </p>
                )
              ))
            )}
          </div>
        )}
        {command && (
          <p className="text-sm text-muted-foreground">
            Connecting runs this command from the kubeconfig:
            <code className="mt-1 block font-mono text-xs wrap-anywhere text-foreground">
              {command}
            </code>
            {command.includes("***") && (
              <span className="mt-1 block">
                Values of options that look like secrets are shown as ***.
              </span>
            )}
          </p>
        )}
        {certificate !== null && (
          <p className="text-sm wrap-anywhere text-muted-foreground">
            Client certificate:{" "}
            <span
              className={
                expiry === null
                  ? "text-foreground"
                  : expiry.expired
                    ? "text-destructive"
                    : "text-warning"
              }
            >
              {certificate.kind === "read"
                ? periodText(certificate, now)
                : certificate.reason}
            </span>
          </p>
        )}
      </div>

      {/* It is a notice, not a failure, so show it in the normal text color. */}
      {restoreNotice && (
        <p role="status" className="text-sm break-words">
          {restoreNotice}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm break-words text-destructive">
          {error}
        </p>
      )}

      {failure && (
        <ConnectFailureNotice
          failure={failure}
          certificate={certificate}
          now={now}
          link={link}
        />
      )}

      {/* Live regions inserted later are often not announced, so always render the element. */}
      <p role="status" className="text-sm empty:sr-only">
        {waiting
          ? `Waiting for the API server to become reachable.${command ? " The auth command does not run until then." : ""}`
          : ""}
      </p>

      <div className="flex flex-wrap gap-2">
        {/* Keep focus so that it can be retried while connecting and while re-reading after a
            failure. */}
        <Button
          ref={connectButton}
          type="submit"
          disabled={!canConnect}
          focusableWhenDisabled={connecting || loading}
        >
          {connecting ? (
            <>
              <Spinner className="size-3.5" />
              Connecting…
            </>
          ) : (
            "Connect"
          )}
        </Button>
        {/* An exec command may not finish until login completes, so allow stopping the wait. */}
        {canWait && !connecting && !waiting && (
          <Button
            type="button"
            variant="outline"
            // What is waited on is the failed connection, so do not let it start while other text
            // is typed in the field.
            disabled={unloaded || searching}
            onClick={onWait}
          >
            Connect when reachable
          </Button>
        )}
        {(connecting || waiting) && (
          <Button
            ref={cancelButton}
            type="button"
            variant="outline"
            onFocus={() => {
              leaving.current = true
            }}
            onBlur={() => {
              leaving.current = false
            }}
            onClick={() => {
              // Some environments do not give the button focus when pressed (macOS WebKit).
              leaving.current = true
              onCancel()
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      {/* Show below the buttons so that Cancel does not move as the text grows. */}
      {connecting && <AuthOutput {...output} link={link} />}
    </form>
  )
}

// Count sentence for a read folder. Unreadable files are listed separately with names and reasons;
// the rest get counts only.
function folderCounts({ files, others, unchecked }: FolderContexts): string {
  const counts = [
    `${plural(files.length, "kubeconfig file")} found`,
    others > 0 && `${plural(others, "other file")} skipped`,
    unchecked > 0 &&
      `${plural(unchecked, "more file")} not checked because the folder has too many`,
  ].filter(Boolean)
  return `${counts.join(", ")}.`
}
