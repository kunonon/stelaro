import { useEffect, useId, useRef } from "react"
import { CertificateDetails } from "@/adapter/in/components/CertificateDetails"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import type {
  AddedKey,
  AddFromFileView,
} from "@/adapter/in/hooks/useAddFromFile"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { DATA_LIMIT, TLS_TYPE } from "@/domain/data-entries"
import { formatBytes } from "@/domain/format"

// Some reason texts end with a period or an ellipsis
const sentence = (text: string) => (/[.…]$/.test(text) ? text : `${text}.`)

// The key input after (or else before) the removed row. The heading if no row remains.
const nextKey = (element: HTMLElement) => {
  const row = element.closest("li")
  return (
    (
      row?.nextElementSibling ?? row?.previousElementSibling
    )?.querySelector<HTMLElement>("input") ??
    element.closest("section")?.querySelector<HTMLElement>("h3")
  )
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path

// Adds to the body after checking the keys, sizes and entries of the chosen file
export function AddFromFile({ view }: { view: AddFromFileView }) {
  const { kind, files, tls, tlsBlocked, keys, total, blocked } = view
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  const tlsId = useId()
  const readable = files.filter(({ error }) => error === "")
  const failed = files.filter(({ error }) => error !== "")
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <h3
          ref={title}
          tabIndex={-1}
          className="mr-auto text-sm font-medium outline-none"
        >
          Add from file
        </h3>
        <Button variant="outline" size="sm" onClick={view.onClose}>
          Back to editing
        </Button>
        <Button variant="outline" size="sm" onClick={view.onChoose}>
          Choose more files…
        </Button>
        <DisabledHint reason={blocked}>
          <Button
            size="sm"
            disabled={blocked !== null}
            focusableWhenDisabled
            onClick={view.onAdd}
          >
            Add to the text
          </Button>
        </DisabledHint>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3 text-sm">
        {view.error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {view.error}
          </p>
        )}
        {failed.map(({ path, error }) => (
          <p key={path} className="wrap-anywhere text-destructive">
            {nameOf(path)} is not added: {error}
          </p>
        ))}
        {kind === "Secret" && (
          <div>
            <div className="flex items-center gap-2">
              <Checkbox
                id={tlsId}
                checked={tls}
                disabled={tlsBlocked !== null}
                onChange={(event) => view.onForm(event.target.checked)}
              />
              <label htmlFor={tlsId}>
                Add as a certificate and its private key ({TLS_TYPE})
              </label>
            </div>
            {tlsBlocked && (
              <p className="mt-1 text-muted-foreground">
                {sentence(tlsBlocked)}
              </p>
            )}
          </div>
        )}
        {tls && (
          <div className="space-y-3">
            {(
              [
                ["certificate", "Certificate file", view.certificatePath],
                ["key", "Private key file", view.keyPath],
              ] as const
            ).map(([part, label, path]) => (
              <FileChoice
                key={part}
                label={label}
                path={path}
                paths={readable.map((file) => file.path)}
                onChange={(next) => view.onPair(part, next)}
              />
            ))}
            {/* Always draw the container so that the check result is announced */}
            <div role="status">
              {view.summaryError ? (
                <p className="text-destructive">
                  {sentence(view.summaryError)}
                </p>
              ) : (
                view.summary && (
                  <CertificateDetails summary={view.summary} now={Date.now()} />
                )
              )}
            </div>
          </div>
        )}
        {keys.length > 0 && (
          <ul className="space-y-3">
            {keys.map((entry) => (
              // In the TLS shape, the same file can be chosen for both
              <KeyRow
                key={tls ? entry.key : entry.path}
                entry={entry}
                fixed={tls}
                view={view}
              />
            ))}
          </ul>
        )}
        <p className="text-muted-foreground">
          {formatBytes(total)} of {formatBytes(DATA_LIMIT)} used after adding.
        </p>
        {blocked && <p>{sentence(blocked)}</p>}
      </div>
    </section>
  )
}

function FileChoice({
  label,
  path,
  paths,
  onChange,
}: {
  label: string
  // The chosen file. Empty if none.
  path: string
  paths: readonly string[]
  onChange: (path: string) => void
}) {
  const id = useId()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="w-32">
        {label}
      </label>
      <NativeSelect
        id={id}
        size="sm"
        value={path}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="">Choose a file</NativeSelectOption>
        {paths.map((path) => (
          <NativeSelectOption key={path} value={path}>
            {nameOf(path)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}

function KeyRow({
  entry: { path, key, size, field, problem, exists, replace },
  fixed,
  view,
}: {
  entry: AddedKey
  // Whether the key name is fixed (TLS shape)
  fixed: boolean
  view: AddFromFileView
}) {
  const keyId = useId()
  const problemId = useId()
  const replaceId = useId()
  const leaveOut = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(leaveOut, nextKey)
  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={keyId} className="sr-only">
          Key for {nameOf(path)}
        </label>
        <Input
          id={keyId}
          className="w-64 font-mono text-xs"
          value={key}
          readOnly={fixed}
          spellCheck={false}
          aria-invalid={problem !== ""}
          aria-describedby={problem ? problemId : undefined}
          onChange={(event) => view.onKey(path, event.target.value)}
        />
        <span className="min-w-0 wrap-anywhere text-muted-foreground">
          {nameOf(path)}, {formatBytes(size)}, in {field}
          {view.kind === "Secret" && " (base64)"}
          {field === "binaryData" && " (not UTF-8 text)"}
        </span>
        {!fixed && (
          <Button
            ref={leaveOut}
            variant="outline"
            size="xs"
            aria-label={`Leave out ${nameOf(path)}`}
            onClick={() => view.onRemove(path)}
          >
            Leave out
          </Button>
        )}
      </div>
      {problem && (
        <p id={problemId} className="text-destructive">
          {sentence(problem)}
        </p>
      )}
      {exists && (
        <div className="flex items-center gap-2">
          <Checkbox
            id={replaceId}
            checked={replace}
            onChange={(event) => view.onReplace(key, event.target.checked)}
          />
          <label htmlFor={replaceId}>
            Replace the existing value of{" "}
            <span className="font-mono">{key}</span>
          </label>
        </div>
      )}
    </li>
  )
}
