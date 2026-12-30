import { useId } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RoleRequest } from "@/adapter/in/components/RoleRequest"
import { GrantedBy } from "@/adapter/in/components/rbac/GrantedBy"
import type { ForbiddenWork as Work } from "@/adapter/in/hooks/useForbiddenWork"
import { Button } from "@/adapter/in/ui/button"
import { Textarea } from "@/adapter/in/ui/textarea"
import { type AccessAnswer, accessResource } from "@/domain/access"
import { errorText } from "@/domain/error-text"
import type { ForbiddenMessage } from "@/domain/forbidden"
import { plural } from "@/domain/plural"
import {
  bindingLabel,
  type Mismatch,
  type NearRule,
  namesText,
  resourcesText,
  scopeText,
  subjectLabel,
} from "@/domain/rbac"

const MISMATCHES: Record<Mismatch, string> = {
  resource: "resource",
  group: "API group",
  namespace: "namespace",
  name: "name",
  verb: "verb",
}

const VERDICTS: Record<AccessAnswer, string> = {
  allowed: "Allowed now",
  some: "Can't determine",
  denied: "Not allowed now",
  unknown: "Can't determine",
}

function Fields({ message }: { message: ForbiddenMessage }) {
  const { subject, question } = message
  const fields = [
    ["Who", subjectLabel(subject)],
    ["Verb", question.verb],
    ["Resource", accessResource({ ...question, group: "" })],
    ["API group", question.group || "core"],
    ["Name", question.name ?? ""],
    ["Scope", scopeText(question.namespace)],
  ].filter(([, value]) => value !== "")
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
      {fields.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// Shows the missing rules and near-miss Roles from the app's Forbidden text
export function ForbiddenWork({
  text,
  onTextChange,
  onExplain,
  unreadable,
  parsed,
  loading,
  review,
  yaml,
  openRelated,
  onCopy,
}: Work & { onCopy: (text: string) => Promise<void> }) {
  const id = useId()
  const columns: SectionColumn<NearRule>[] = [
    {
      name: "Granted by",
      cell: ({ binding, subject }) => (
        <GrantedBy
          binding={binding}
          via={subject.kind === "Group" ? subjectLabel(subject) : undefined}
          openRelated={openRelated}
        />
      ),
      wrap: "narrow",
    },
    {
      name: "Closest rule",
      cell: ({ rule, binding }) => (
        <div className="min-w-56">
          {rule.verbs.join(", ")} {resourcesText(rule)}
          <div className="text-muted-foreground">
            {[
              scopeText(binding.namespace),
              rule.resourceNames.length > 0 && `only ${namesText(rule)}`,
            ]
              .filter(Boolean)
              .join(", ")}
          </div>
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Does not match",
      cell: ({ mismatches }) => (
        <div className="min-w-28">
          {mismatches.length === 0
            ? "Nothing. This rule allows it."
            : mismatches.map((at) => MISMATCHES[at]).join(", ")}
        </div>
      ),
      wrap: "narrow",
    },
  ]
  return (
    <div className="flex flex-col gap-5 text-sm">
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          onExplain()
        }}
      >
        <label htmlFor={id}>Forbidden message from an application</label>
        <Textarea
          id={id}
          value={text}
          rows={4}
          spellCheck={false}
          placeholder={
            'pods is forbidden: User "…" cannot list resource "pods" in API group "" in the namespace "…"'
          }
          className="max-h-40 font-mono text-xs"
          onChange={(event) => onTextChange(event.currentTarget.value)}
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={text.trim() === "" || loading}
          focusableWhenDisabled
        >
          Explain
        </Button>
        <p role="status" className="empty:sr-only">
          {unreadable &&
            "This is not a Forbidden message that names a user, a verb, a resource, and a scope. Nothing was checked."}
        </p>
      </form>
      {parsed && (
        <>
          <Fields message={parsed} />
          {parsed.more && (
            <p className="text-muted-foreground">
              The text has more than one Forbidden message. Only the first is
              explained.
            </p>
          )}
          {loading && !review && <Loading label="Checking permissions…" />}
        </>
      )}
      {/* A live region inserted later is often not announced, so the element is always present */}
      <div role="status" className="empty:sr-only">
        {parsed && review && (
          <>
            <p className="font-medium">{VERDICTS[review.decision.answer]}</p>
            {review.decision.reason && (
              <p className="wrap-anywhere text-muted-foreground">
                {errorText(review.decision.reason)}
              </p>
            )}
          </>
        )}
      </div>
      {parsed && review && (
        <>
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">Closest roles</h3>
            {review.gaps.map((gap) => (
              <p key={gap} className="wrap-anywhere text-warning">
                {gap}
              </p>
            ))}
            {review.near.length > 0 ? (
              <SectionTable
                label="Closest roles"
                columns={columns}
                rows={review.near}
                rowKey={(_, index) => String(index)}
              />
            ) : (
              <p>
                {`No role bound to ${subjectLabel(parsed.subject)} comes close to this request${review.gaps.length > 0 ? " in what could be read" : ""}.`}
              </p>
            )}
            {review.more > 0 && (
              <p className="text-muted-foreground">
                {`${plural(review.more, "more binding")} with less similar rules ${review.more === 1 ? "is" : "are"} not shown.`}
              </p>
            )}
            {review.unresolved.map(({ binding, note }) => (
              <p
                key={`${binding.namespace}/${binding.kind}/${binding.name}`}
                className="wrap-anywhere text-warning"
              >
                {`${bindingLabel(binding)} (${scopeText(binding.namespace)}) refers to ${bindingLabel(binding.role)}. ${note}`}
              </p>
            ))}
          </section>
          {yaml && (
            <section className="flex flex-col gap-2">
              <h3 className="font-semibold">Missing rule</h3>
              <RoleRequest label="Missing rule" yaml={yaml} onCopy={onCopy} />
            </section>
          )}
        </>
      )}
    </div>
  )
}
