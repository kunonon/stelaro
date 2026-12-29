import { use, useId, useRef, useState } from "react"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"
import { useContainerChoice } from "@/adapter/in/components/container-choice"
import {
  containerLabel,
  missingDefaultNote,
} from "@/adapter/in/components/container-label"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { FolderBrowser } from "@/adapter/in/components/FolderBrowser"
import { WaitedSeconds } from "@/adapter/in/components/Loading"
import { NoteLines } from "@/adapter/in/components/NoteLines"
import type { PaneConfirmation } from "@/adapter/in/components/PaneHeader"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import { transferText } from "@/adapter/in/components/transfer-text"
import type {
  TransferState,
  UploadQuestion,
} from "@/adapter/in/hooks/transfer-run"
import type { FolderBrowser as FolderBrowse } from "@/adapter/in/hooks/useFolderBrowser"
import { Button } from "@/adapter/in/ui/button"
import { DownloadIcon, LockIcon, UploadIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Spinner } from "@/adapter/in/ui/spinner"
import { changeQuestion } from "@/domain/change-question"
import { shownName } from "@/domain/container-folder"
import type { PodContainer } from "@/domain/overview"
import type { PodMount } from "@/domain/pod-mounts"
import type { UploadOwner } from "@/port/cluster-api"

export interface PodFilesProps {
  // Default container named by the annotation.
  defaultContainer?: string
  // Whether this tab is shown. It is not removed while hidden, so this is used to decide when to
  // fix the selection.
  open?: boolean
  // Target Pod and connection name. Shown in the overwrite question.
  pod: { name: string; namespace: string; connection: string }
  containers: PodContainer[]
  readOnly: boolean
  // Reason when permission is known to be missing. Both sending and receiving use exec. null if
  // none.
  denied?: string | null
  // Note about permission that may prevent connecting. Empty if none.
  accessNote?: string
  transfer: TransferState
  // Screen for walking the container's folders. Browse… is not shown without it.
  browser?: FolderBrowse
  // Mount points of that container.
  mounts?: (container: string) => readonly PodMount[]
  // If folder is true, choose one folder to send; if false, files (several allowed). owner is what
  // to do with the ownership of the placed files.
  onUpload: (
    container: string,
    destination: string,
    folder: boolean,
    owner: UploadOwner,
  ) => void
  onDownload: (container: string, source: string) => void
  // Answered that it may be sent, after being asked because the destination has the same name.
  onConfirmUpload: () => void
  // Cancel. While asking whether it may be sent, go back without sending anything.
  onCancel: () => void
  // Shows what was downloaded in the OS file manager.
  onReveal: () => void
}

// Number of names listed. Matches Rust's warning (SKIPPED_NAMES in transfer.rs).
const SHOWN_NAMES = 5

// Builds the question and button label asking whether it may be sent, from the result of checking
// the destination.
function uploadConfirmation(
  check: UploadQuestion,
  pod: PodFilesProps["pod"],
): PaneConfirmation {
  const question = changeQuestion({ action: "Upload to", kind: "pod", ...pod })
  if (!check.checked)
    return {
      question: `${question} Could not check ${shownName(check.destination)} for items with the same names because the container has no ls. Uploading overwrites files with the same names.`,
      cancel: "Cancel",
      confirm: "Upload",
    }
  const more = check.existing.length - SHOWN_NAMES
  const names = `${check.existing.slice(0, SHOWN_NAMES).join(", ")}${
    more > 0 ? `, and ${more} more` : ""
  }`
  return {
    question: `${question} Already in ${shownName(check.destination)}: ${names}. Uploading overwrites files with the same names (other files in existing folders are kept).`,
    cancel: "Cancel",
    confirm: "Overwrite",
  }
}

// Whether it contains characters indistinguishable in the field (newlines, leading or trailing
// whitespace).
const isUnclear = (path: string) => shownName(path) !== path.trim()

// Shows a path indistinguishable in the field in a distinguishable form.
function ExactPath({ id, path }: { id: string; path: string }) {
  if (!isUnclear(path)) return null
  return (
    <p id={id} className="text-muted-foreground">
      Exact path:{" "}
      <span className="font-mono whitespace-pre-wrap wrap-anywhere">
        "{shownName(path)}"
      </span>
    </p>
  )
}

// Exchanges files with a Pod container. Sending changes the cluster, so it cannot be pressed while
// readonly. Downloading is possible while readonly.
export function PodFiles({
  pod,
  containers,
  defaultContainer = "",
  open = true,
  readOnly,
  denied = null,
  accessNote = "",
  transfer,
  browser,
  mounts = () => [],
  onUpload,
  onDownload,
  onConfirmUpload,
  onCancel,
  onReveal,
}: PodFilesProps) {
  const containerId = useId()
  const destinationId = useId()
  const ownerId = useId()
  const ownerHintId = useId()
  const sourceId = useId()
  const lockReason = use(LockReasonContext)
  const {
    name: container,
    missing: defaultMissing,
    choose,
  } = useContainerChoice(
    containers.map((entry) => entry.name),
    defaultContainer,
    open,
  )
  const [destination, setDestination] = useState("/tmp")
  // Owner of placed files. Held only for the pane's lifetime so that it can be chosen on each
  // start, and not saved in the settings.
  const [owner, setOwner] = useState<UploadOwner>("container")
  const [source, setSource] = useState("")
  // Path chosen with Browse…. Until the field is edited, leading and trailing whitespace and
  // newlines are part of the name, so send it as is.
  const [browsed, setBrowsed] = useState({ upload: "", download: "" })
  const uploadPath =
    destination === browsed.upload ? destination : destination.trim()
  const downloadPath = source === browsed.download ? source : source.trim()
  const browseUpload = useRef<HTMLButtonElement>(null)
  const browseDownload = useRef<HTMLButtonElement>(null)
  const running = transfer.status === "running"
  // While asking whether it may be sent, do not allow changing what is sent or the destination, and
  // do not start other transfers.
  const confirming = transfer.status === "confirming" && transfer.check !== null
  const text = transferText(transfer, destination)
  const failed = transfer.status === "failed"
  // What to report after finishing (things skipped during download, and so on).
  const warning = transfer.status === "done" ? transfer.warning : null

  return (
    <div className="flex flex-col gap-4 p-4 text-sm">
      <p className="text-muted-foreground">
        Files are copied with tar inside the container, like kubectl cp, so the
        container needs tar. Upload overwrites files with the same name in the
        destination folder.
      </p>
      {accessNote && <p className="text-muted-foreground">{accessNote}</p>}
      <div className="flex items-center gap-2">
        <label htmlFor={containerId} className="text-muted-foreground">
          Container
        </label>
        <NativeSelect
          id={containerId}
          size="sm"
          value={container}
          disabled={running || confirming}
          onChange={(event) => {
            choose(event.currentTarget.value)
            // Do not let the previous container's folder be chosen.
            browser?.close()
          }}
        >
          {containers.map((entry) => (
            <NativeSelectOption key={entry.name} value={entry.name}>
              {containerLabel(entry.name, {
                ...entry,
                isDefault: entry.name === defaultContainer,
              })}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {defaultMissing && (
        <NoteLines
          notes={[
            {
              id: "default",
              tone: "muted",
              text: missingDefaultNote(defaultContainer, container),
            },
          ]}
        />
      )}
      <section className="flex flex-col gap-2">
        <h3 className="font-medium">Upload</h3>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={destinationId} className="text-muted-foreground">
            To folder
          </label>
          <Input
            id={destinationId}
            aria-describedby={
              isUnclear(uploadPath) ? `${destinationId}-exact` : undefined
            }
            className="h-7 w-56 font-mono"
            value={destination}
            disabled={confirming}
            onChange={(event) => setDestination(event.target.value)}
          />
          {browser && (
            <DisabledHint reason={denied}>
              <Button
                ref={browseUpload}
                variant="outline"
                size="sm"
                disabled={denied !== null || !container || confirming}
                focusableWhenDisabled={denied !== null}
                aria-expanded={browser?.state?.purpose === "upload"}
                aria-label="Browse folders for the upload destination"
                onClick={() => browser?.start("upload", container)}
              >
                Browse…
              </Button>
            </DisabledHint>
          )}
          {(
            [
              ["Choose files…", false],
              ["Choose folder…", true],
            ] as const
          ).map(([label, folder]) => (
            <DisabledHint
              key={label}
              reason={readOnly ? lockReason : denied}
              icon={readOnly && <LockIcon className="size-3" />}
            >
              <Button
                variant="outline"
                size="sm"
                disabled={
                  readOnly ||
                  denied !== null ||
                  running ||
                  confirming ||
                  !container ||
                  !uploadPath
                }
                focusableWhenDisabled={readOnly || denied !== null}
                onClick={() => onUpload(container, uploadPath, folder, owner)}
              >
                {readOnly ? <LockIcon /> : <UploadIcon />}
                {label}
              </Button>
            </DisabledHint>
          ))}
        </div>
        <ExactPath id={`${destinationId}-exact`} path={uploadPath} />
        {browser?.state?.purpose === "upload" && (
          <FolderBrowser
            browser={browser}
            mounts={mounts(container)}
            onClose={() => {
              browseUpload.current?.focus()
              browser.close()
            }}
            onChoose={(path) => {
              setDestination(path)
              setBrowsed({ ...browsed, upload: path })
              browser.close()
              document.getElementById(destinationId)?.focus()
            }}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={ownerId} className="text-muted-foreground">
            Owner
          </label>
          <NativeSelect
            id={ownerId}
            size="sm"
            value={owner}
            disabled={readOnly || running || confirming}
            aria-describedby={ownerHintId}
            onChange={(event) =>
              setOwner(event.currentTarget.value as UploadOwner)
            }
          >
            <NativeSelectOption value="container">
              Container user
            </NativeSelectOption>
            <NativeSelectOption value="archive">
              Same as this computer (like kubectl cp)
            </NativeSelectOption>
          </NativeSelect>
        </div>
        <p id={ownerHintId} className="text-muted-foreground">
          Owner only changes when tar runs as root in the container. "Same as
          this computer" keeps your uid and gid (0:0 on Windows) and can change
          the owner of existing folders with the same name.
        </p>
        {/* Ask whether it may be sent only when the destination has the same name (also when it
            could not be checked). On switching to readonly, App withdraws the question. */}
        {confirming && transfer.check && (
          <ConfirmationBar
            confirmation={uploadConfirmation(transfer.check, pod)}
            onConfirm={onConfirmUpload}
            onCancel={onCancel}
          />
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="font-medium">Download</h3>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (container && downloadPath && denied === null)
              onDownload(container, downloadPath)
          }}
        >
          <label htmlFor={sourceId} className="text-muted-foreground">
            Path in the container
          </label>
          <Input
            id={sourceId}
            aria-describedby={
              isUnclear(downloadPath) ? `${sourceId}-exact` : undefined
            }
            className="h-7 w-56 font-mono"
            placeholder="/var/log/app.log"
            value={source}
            onChange={(event) => setSource(event.target.value)}
          />
          {browser && (
            <DisabledHint reason={denied}>
              <Button
                ref={browseDownload}
                variant="outline"
                size="sm"
                disabled={denied !== null || !container}
                focusableWhenDisabled={denied !== null}
                aria-expanded={browser?.state?.purpose === "download"}
                aria-label="Browse folders for the download source"
                onClick={() => browser?.start("download", container)}
              >
                Browse…
              </Button>
            </DisabledHint>
          )}
          <DisabledHint reason={denied}>
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={
                denied !== null ||
                running ||
                confirming ||
                !container ||
                !downloadPath
              }
              focusableWhenDisabled={denied !== null}
            >
              <DownloadIcon />
              Download…
            </Button>
          </DisabledHint>
        </form>
        <ExactPath id={`${sourceId}-exact`} path={downloadPath} />
        {browser?.state?.purpose === "download" && (
          <FolderBrowser
            browser={browser}
            mounts={mounts(container)}
            onClose={() => {
              browseDownload.current?.focus()
              browser.close()
            }}
            onChoose={(path) => {
              setSource(path)
              setBrowsed({ ...browsed, download: path })
              browser.close()
              document.getElementById(sourceId)?.focus()
            }}
          />
        )}
      </section>
      {/* Place the announcement region before the text appears. Progress that changes every 100
          ms is not announced; only that it started is conveyed. */}
      <div className={text ? "flex flex-wrap items-center gap-2" : "sr-only"}>
        <p
          role="status"
          className={
            running || failed ? "sr-only" : "break-words text-muted-foreground"
          }
        >
          {running
            ? `${transfer.direction === "upload" ? "Upload" : "Download"} started`
            : failed
              ? null
              : text}
          {/* The warning is shown on the line below. Announce it only once, together with the
              completion sentence. */}
          {warning && <span className="sr-only"> {warning}</span>}
        </p>
        {running && (
          <p
            aria-hidden="true"
            className="flex items-center gap-2 text-muted-foreground"
          >
            <Spinner className="size-3.5" />
            <span className="tabular-nums">{text}</span>
            <WaitedSeconds since={transfer.startedAt} />
          </p>
        )}
        {failed && (
          <p
            role="alert"
            className="whitespace-pre-line break-words text-destructive"
          >
            {text}
          </p>
        )}
        {running && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
        {transfer.status === "done" &&
          transfer.direction === "download" &&
          transfer.path && (
            <Button variant="outline" size="sm" onClick={onReveal}>
              Show in folder
            </Button>
          )}
      </div>
      {warning && (
        // When there are several things to report, Rust puts each on one line joined by newlines.
        // Show each on a separate line.
        <p
          aria-hidden="true"
          className="whitespace-pre-line break-words text-warning"
        >
          {warning}
        </p>
      )}
      {/* Reason when the reveal operation failed after finishing. */}
      {transfer.status === "done" && transfer.error && (
        <p role="alert" className="break-words text-destructive">
          {transfer.error}
        </p>
      )}
    </div>
  )
}
