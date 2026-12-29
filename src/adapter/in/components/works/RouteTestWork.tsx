import { useId, useState } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import { Loading } from "@/adapter/in/components/Loading"
import { SuggestedInput } from "@/adapter/in/components/SuggestedInput"
import { TestRows } from "@/adapter/in/components/works/TestRows"
import type { RouteTestWork as Work } from "@/adapter/in/hooks/useRouteTestWork"
import { Button } from "@/adapter/in/ui/button"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { periodText } from "@/domain/certificate"
import { plural } from "@/domain/plural"
import {
  certificateNames,
  type EntryCertificate,
  trustText,
} from "@/domain/route-test"

function Certificate({ certificate }: { certificate: EntryCertificate }) {
  const { info } = certificate
  return (
    <section className="flex flex-col gap-1">
      <h4 className="font-medium">Certificate from the entry point</h4>
      <p
        className={
          certificate.problem ? "wrap-anywhere text-destructive" : undefined
        }
      >
        {trustText(certificate)}
      </p>
      {info ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 wrap-anywhere">
          <dt className="text-muted-foreground">Names</dt>
          <dd>{certificateNames(info).join(", ") || info.subject || "—"}</dd>
          <dt className="text-muted-foreground">Issuer</dt>
          <dd>{info.issuer || "—"}</dd>
          <dt className="text-muted-foreground">Validity</dt>
          <dd>{periodText(info, Date.now())}</dd>
        </dl>
      ) : (
        <p className="text-muted-foreground">
          The certificate could not be read.
        </p>
      )}
    </section>
  )
}

function Headers({ title, headers }: Omit<Work["answers"][number], "key">) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <Disclosure open={open} onOpenChange={setOpen} className="font-medium">
        {`Response headers: ${title}`}
      </Disclosure>
      {open && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-xs wrap-anywhere">
          {headers.map(({ name, value }, at) => (
            // Headers with the same name can repeat
            // biome-ignore lint/suspicious/noArrayIndexKey: the order does not change
            <div key={at} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className={value === null ? "text-muted-foreground" : ""}>
                {value ?? "Hidden"}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

// Sends a GET to one route and puts the result from the entry point next to the result sent
// directly to the Pod
export function RouteTestWork({ work }: { work: Work }) {
  const id = useId()
  const { plan, rows, sending, blocked } = work
  return (
    <section className="flex flex-col gap-4 text-sm">
      <h3 tabIndex={-1} className="sr-only">
        Test route
      </h3>
      <p className="text-muted-foreground">
        Send one GET to the entry point and one straight to a pod, and compare
        the answers. The app that receives them handles them like any other
        request. No credentials are added, and redirects are not followed.
      </p>
      <fieldset disabled={sending} className="flex flex-col gap-3">
        <div className="grid grid-cols-[auto_1fr_1fr] gap-3">
          <div className="space-y-1">
            <label htmlFor={`${id}-scheme`} className="font-medium">
              Scheme
            </label>
            <NativeSelect
              id={`${id}-scheme`}
              value={work.scheme}
              onChange={(event) =>
                work.onSchemeChange(
                  event.currentTarget.value === "https" ? "https" : "http",
                )
              }
            >
              <NativeSelectOption value="http">http</NativeSelectOption>
              <NativeSelectOption value="https">https</NativeSelectOption>
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-host`} className="font-medium">
              Host
            </label>
            <Input
              id={`${id}-host`}
              value={work.host}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => work.onHostChange(event.currentTarget.value)}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-path`} className="font-medium">
              Path
            </label>
            <Input
              id={`${id}-path`}
              value={work.path}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => work.onPathChange(event.currentTarget.value)}
            />
          </div>
        </div>
        <div className="grid grid-cols-[1fr_7rem] gap-3">
          <SuggestedInput
            id={`${id}-address`}
            label="Entry point address"
            placeholder="Not sent to an entry point"
            value={work.address}
            suggestions={work.addresses}
            onChange={work.onAddressChange}
          />
          <div className="space-y-1">
            <label htmlFor={`${id}-port`} className="font-medium">
              Port
            </label>
            <Input
              id={`${id}-port`}
              inputMode="numeric"
              value={work.port}
              autoComplete="off"
              onChange={(event) => work.onPortChange(event.currentTarget.value)}
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-pod`} className="font-medium">
            Pod
          </label>
          <NativeSelect
            id={`${id}-pod`}
            value={work.pod}
            onChange={(event) => work.onPodChange(event.currentTarget.value)}
          >
            {work.pods.map(({ key, name, port, service, ready }) => (
              <NativeSelectOption key={key} value={key}>
                {`${name}:${port} (${service}${ready ? "" : ", not ready"})`}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="">Not sent to a pod</NativeSelectOption>
          </NativeSelect>
          <p className="text-muted-foreground">
            The pod is asked over plain HTTP.
          </p>
        </div>
      </fieldset>
      {work.reading && (
        <Loading label="Reading the entry point and the pods…" />
      )}
      {work.notes.map((note) => (
        <p key={note} className="wrap-anywhere text-muted-foreground">
          {note}
        </p>
      ))}
      {rows === null && plan.length > 0 && (
        <ol
          aria-label="Requests to send"
          className="flex flex-col gap-1.5 rounded-md border px-3 py-2"
        >
          {plan.map(({ key, request, to }) => (
            <li key={key} className="wrap-anywhere">
              <code className="font-mono text-xs select-text">{request}</code>
              <span className="text-muted-foreground">{` to ${to}`}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <DisabledHint reason={blocked}>
          <Button
            disabled={blocked !== null}
            focusableWhenDisabled
            onClick={work.onSend}
          >
            {rows !== null && !sending
              ? "Send again"
              : `Send ${plural(plan.length, "request")}`}
          </Button>
        </DisabledHint>
        {sending && (
          <>
            <LeavingButton
              to="heading"
              variant="outline"
              onClick={work.onCancel}
            >
              Cancel
            </LeavingButton>
            <Loading label="Waiting for the answers…" />
          </>
        )}
      </div>
      {rows && <TestRows label="Answers" rows={rows} />}
      {work.certificate && <Certificate certificate={work.certificate} />}
      {work.answers.map(({ key, title, headers }) => (
        <Headers key={key} title={title} headers={headers} />
      ))}
    </section>
  )
}
