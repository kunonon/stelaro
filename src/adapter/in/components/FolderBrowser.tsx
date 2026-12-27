import { useEffect, useRef } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { FolderBrowser as Browser } from "@/adapter/in/hooks/useFolderBrowser"
import { Button } from "@/adapter/in/ui/button"
import {
  canOpen,
  type FolderEntry,
  foldersFirst,
  mayBeReplaced,
  parentOf,
  pathIn,
  shownName,
} from "@/domain/container-folder"
import { formatBytes } from "@/domain/format"
import type { PodMount } from "@/domain/pod-mounts"

const NO_LS =
  "This container has no ls, so its folders cannot be listed. Type the path instead. Download and Upload also need tar."

const KINDS: Record<FolderEntry["kind"], string> = {
  folder: "Folder",
  file: "File",
  link: "Link",
  other: "Other",
}

// Walks the container's folders to choose a destination or something to download. The first screen
// lists the mount points read from the Pod definition.
export function FolderBrowser({
  browser,
  mounts,
  onChoose,
  onClose,
}: {
  browser: Browser
  mounts: readonly PodMount[]
  onClose: () => void
  onChoose: (path: string) => void
}) {
  const { state, open, start } = browser
  const heading = useRef<HTMLParagraphElement>(null)
  const place = state?.path ?? ""
  // The pressed row is removed when it changes to the next folder.
  // biome-ignore lint/correctness/useExhaustiveDependencies: check when the opened folder changes
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus()
  }, [place])
  if (state === null) return null
  const { path, folder, loading, error, purpose, container } = state
  const parent = path === null ? null : parentOf(path)
  const upload = purpose === "upload"
  const listed = folder?.kind === "listed" ? folder : null
  const entries = listed ? foldersFirst(listed.entries) : []
  const shown = path === null ? "" : shownName(path)
  // An unreadable location cannot be chosen. Non-folders can be chosen only when downloading.
  const canChoose =
    listed !== null ||
    folder?.kind === "noLs" ||
    (folder?.kind === "notDirectory" && !upload)
  return (
    <section
      aria-label={`Folders in ${container}`}
      className="flex max-w-3xl flex-col rounded-md border"
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <p
          ref={heading}
          tabIndex={-1}
          className="min-w-40 flex-1 font-mono text-xs break-all outline-none"
        >
          {path === null ? `Mounted volumes in ${container}` : shown}
        </p>
        {path !== null && (
          <>
            <Button
              variant="outline"
              size="xs"
              onClick={() => start(purpose, container)}
            >
              Volumes
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={parent === null}
              focusableWhenDisabled
              onClick={() => parent !== null && void open(parent)}
            >
              Up
            </Button>
            {canChoose && (
              <Button size="xs" onClick={() => onChoose(path)}>
                {upload
                  ? "Use this folder"
                  : folder?.kind === "notDirectory"
                    ? "Select this item"
                    : "Select this folder"}
              </Button>
            )}
          </>
        )}
        <Button variant="ghost" size="xs" onClick={onClose}>
          Close
        </Button>
      </div>
      {path === null && (
        <ul aria-label="Starting folders" className="max-h-72 overflow-y-auto">
          {mounts.map((mount) => (
            <Row
              key={mount.path}
              name={mount.path}
              detail={[
                mount.volume,
                mount.subPath && `subPath ${mount.subPath}`,
                mount.readOnly && "read-only",
              ]
                .filter(Boolean)
                .join(", ")}
              onOpen={() => void open(mount.path)}
            />
          ))}
          <Row
            name="/"
            detail="File system of the container"
            onOpen={() => void open("/")}
          />
        </ul>
      )}
      {loading && (
        <div className="px-3 py-2">
          <Loading label="Listing the folder…" />
        </div>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 break-words text-destructive">
          {`Could not list ${shown}: ${error}`}
        </p>
      )}
      {folder?.kind === "noLs" && (
        <p role="status" className="px-3 py-2">
          {NO_LS}
        </p>
      )}
      {folder?.kind === "notDirectory" && (
        <p role="status" className="px-3 py-2">
          {upload
            ? "This is not a folder, so files cannot be uploaded into it."
            : "This is not a folder. If it is a link, downloading it copies the link itself, not what it points to."}
        </p>
      )}
      {listed && (
        <>
          <Notes
            notes={[
              listed.note && `Some items could not be read: ${listed.note}`,
              listed.truncated &&
                `Only the first ${listed.entries.length.toLocaleString("en-US")} items are listed. Type the path if the item is not here.`,
              listed.namesOnly &&
                "The ls in this container uses a format that could not be read, so only names are listed.",
              mayBeReplaced(listed.entries) &&
                "Names with ? may differ from the real names, because some versions of ls replace characters they cannot show.",
              listed.entries.some(({ exact }) => !exact) &&
                "Names that are not valid UTF-8 cannot be selected.",
              !upload &&
                listed.entries.some(({ kind }) => kind === "link") &&
                "Downloading a link copies the link itself, not what it points to.",
            ]}
          />
          {entries.length === 0 ? (
            <p role="status" className="px-3 py-2 text-muted-foreground">
              This folder is empty
            </p>
          ) : (
            <ul aria-label="Items" className="max-h-72 overflow-y-auto">
              {entries.map((entry, at) => (
                <Row
                  // biome-ignore lint/suspicious/noArrayIndexKey: names containing replaced characters can be identical
                  key={`${at}/${entry.name}`}
                  name={shownName(entry.name)}
                  detail={[
                    // When only names were read, the types of things other than folders are
                    // unknown.
                    entry.kind !== "other" || !listed.namesOnly
                      ? KINDS[entry.kind]
                      : "",
                    entry.target !== null && `to ${shownName(entry.target)}`,
                    entry.size !== null && formatBytes(entry.size),
                    entry.modified,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  onOpen={
                    canOpen(entry)
                      ? () => void open(pathIn(path ?? "/", entry.name))
                      : undefined
                  }
                  onSelect={
                    !upload && entry.exact
                      ? () => onChoose(pathIn(path ?? "/", entry.name))
                      : undefined
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

function Notes({ notes }: { notes: readonly (string | false | null)[] }) {
  const shown = notes.filter((note): note is string => Boolean(note))
  return shown.length === 0 ? null : (
    <div className="space-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground">
      {shown.map((note) => (
        <p key={note} className="break-words whitespace-pre-line">
          {note}
        </p>
      ))}
    </div>
  )
}

function Row({
  name,
  detail,
  onOpen,
  onSelect,
}: {
  name: string
  detail: string
  onOpen?: () => void
  onSelect?: () => void
}) {
  return (
    <li className="flex items-center gap-2 border-b px-3 py-1 last:border-b-0">
      <div className="min-w-0 flex-1">
        {onOpen ? (
          <Button
            variant="link"
            size="text"
            className="max-w-full justify-start font-mono text-xs whitespace-pre-wrap wrap-anywhere"
            onClick={onOpen}
          >
            {name}
          </Button>
        ) : (
          <span className="font-mono text-xs whitespace-pre-wrap wrap-anywhere">
            {name}
          </span>
        )}
        <p className="text-xs wrap-anywhere text-muted-foreground">{detail}</p>
      </div>
      {onSelect && (
        <Button
          variant="outline"
          size="xs"
          aria-label={`Select ${name}`}
          onClick={onSelect}
        >
          Select
        </Button>
      )}
    </li>
  )
}
