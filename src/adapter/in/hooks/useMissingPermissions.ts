import { use, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { MissingPermissionsContext } from "@/adapter/in/hooks/operations-context"
import {
  type Progress,
  READ_CONCURRENCY,
  settleLimited,
} from "@/adapter/in/hooks/read-scoped"
import type { ConnectedCluster } from "@/adapter/in/hooks/useConnectedTabs"
import {
  type AccessAnswer,
  type AccessQuestion,
  allOf,
  createNeed,
  decisionAnswer,
} from "@/domain/access"
import { errorMessage } from "@/domain/error-text"
import {
  type MissingPermission,
  missingPermissions,
  type Settled,
  settleWorked,
} from "@/domain/missing-permissions"
import type { Operation } from "@/domain/operation"
import { subjectOf } from "@/domain/rbac"
import { roleRequest } from "@/domain/role-request"
import type { ClusterApi } from "@/port/cluster-api"

// Collects missing permissions from the log. Success records are pushed out before 403 records, so
// a fix is remembered when found. There is only one for the whole App (OperationsProvider).
export function useMissingFrom(operations: readonly Operation[]) {
  const [settled, setSettled] = useState<Settled>(new Map())
  const worked = useMemo(
    () => settleWorked(settled, operations),
    [settled, operations],
  )
  if (worked !== settled) setSettled(worked)
  const found = useMemo(
    () => missingPermissions(operations, worked),
    [operations, worked],
  )
  // The log arrives on every request, so returns the same value as before if the contents are the
  // same.
  const [missing, setMissing] = useState(found)
  if (JSON.stringify(found) !== JSON.stringify(missing)) setMissing(found)
  const settle = useCallback(
    (allowed: readonly MissingPermission[]) =>
      setSettled(
        (known) =>
          new Map([
            ...known,
            ...allowed.flatMap(({ requests }) =>
              Object.entries(requests).filter(
                ([key, id]) => id > (known.get(key) ?? -1),
              ),
            ),
          ]),
      ),
    [],
  )
  return useMemo(() => ({ missing, settle }), [missing, settle])
}

// Result of checking one entry.
interface Checked {
  answer: AccessAnswer
  // Those still not allowed. For operations that connect to a Pod, there can be two, get and
  // create.
  denied: AccessQuestion[]
  // Reason it cannot be determined. Empty if none.
  reason: string
}

export interface MissingEntry extends Checked {
  permission: MissingPermission
  checking: boolean
  selected: boolean
}

const CLOSED = "The tab for this connection was closed."

async function checkOne(
  api: Pick<ClusterApi, "reviewAccess">,
  { connectionId, question, names, named }: MissingPermission,
  version: ConnectedCluster["version"],
  stale: () => boolean,
): Promise<Checked> {
  const create = createNeed(question, version)
  const questions = [question, ...(create ? [create] : [])]
  let reason = ""
  const answers: AccessAnswer[] = []
  const denied: AccessQuestion[] = []
  const ask = async (asked: AccessQuestion): Promise<AccessAnswer> => {
    try {
      const outcome = await api.reviewAccess(connectionId, asked)
      if (outcome.kind === "read") {
        if (!outcome.allowed) reason ||= outcome.evaluationError
        return decisionAnswer(outcome)
      }
      reason ||= outcome.error
    } catch (cause) {
      reason ||= errorMessage(cause)
    }
    return "unknown"
  }
  const put = (asked: AccessQuestion, answer: AccessAnswer) => {
    answers.push(answer)
    if (answer === "denied") denied.push(asked)
  }
  for (const asked of questions) {
    const answer = await ask(asked)
    if (answer !== "denied" || !named || asked.name !== undefined) {
      put(asked, answer)
      continue
    }
    // It is not allowed for every name. It may be allowed for specific names, so asks about the
    // refused names one at a time.
    for (const name of names) {
      if (stale()) break
      const one = { ...asked, name }
      put(one, await ask(one))
    }
  }
  return {
    answer: allOf(answers),
    denied,
    reason: allOf(answers) === "unknown" ? reason : "",
  }
}

// Tool pane "Missing Permissions". When opened and when clicked, checks the current access one at a
// time. Access and username are always asked on the connection that was refused (answers of another
// cluster or another user are not mixed in).
export function useMissingPermissions(
  api: Pick<ClusterApi, "reviewAccess" | "whoAmI">,
  connections: readonly ConnectedCluster[],
) {
  const { missing, settle } = use(MissingPermissionsContext)
  const [asked, setAsked] = useState(missing)
  const [checked, setChecked] = useState<ReadonlyMap<string, Checked>>(
    new Map(),
  )
  // Username per connection. The reason if it could not be read.
  const [users, setUsers] = useState<
    ReadonlyMap<string, { name: string; error: string }>
  >(new Map())
  // What the user selected or deselected. If neither, chosen below decides.
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  )
  const [checking, setChecking] = useState(false)
  // Number of operations checked.
  const [progress, setProgress] = useState<Progress | null>(null)
  const round = useRef(0)

  const readUser = async (connectionId: string) => {
    try {
      const outcome = await api.whoAmI(connectionId)
      if (outcome.kind === "refused") return { name: "", error: outcome.error }
      return outcome.supported
        ? { name: outcome.username, error: "" }
        : { name: "", error: "this API server cannot report it" }
    } catch (cause) {
      return { name: "", error: errorMessage(cause) }
    }
  }

  const check = async () => {
    const current = ++round.current
    const groups = missing
    setAsked(groups)
    setChecked(new Map())
    setUsers(new Map())
    setChecking(true)
    const connected = new Map(connections.map((tab) => [tab.connectionId, tab]))
    const results = await settleLimited(
      groups.map((permission) => async (): Promise<[string, Checked]> => {
        const tab = connected.get(permission.connectionId)
        const result: Checked = tab
          ? await checkOne(
              api,
              permission,
              tab.version,
              () => current !== round.current,
            )
          : { answer: "unknown", denied: [], reason: CLOSED }
        // Shows each one as it comes, without making the rest wait.
        if (current === round.current)
          setChecked((before) => new Map([...before, [permission.key, result]]))
        return [permission.key, result]
      }),
      () => current !== round.current,
      READ_CONCURRENCY,
      (progress) => current === round.current && setProgress(progress),
    )
    if (current !== round.current) return
    const answers = new Map(
      results.flatMap((result) =>
        result?.status === "fulfilled" ? [result.value] : [],
      ),
    )
    settle(groups.filter(({ key }) => answers.get(key)?.answer === "allowed"))
    // The username is needed only for connections for which request text is built.
    const wanted = [
      ...new Set(
        groups
          .filter(({ key }) => answers.get(key)?.answer === "denied")
          .map(({ connectionId }) => connectionId),
      ),
    ]
    const names = await Promise.all(wanted.map(readUser))
    if (current !== round.current) return
    setUsers(new Map(wanted.map((id, at) => [id, names[at]])))
    setChecking(false)
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: checks only once when opened
  useEffect(() => {
    void check()
    return () => {
      round.current += 1
    }
  }, [])

  // Reconnect can change the user, so when a listed connection is reconnected, access and username
  // are checked again.
  const counts = useRef(connections)
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks at whether the count advanced only when connection information changes
  useEffect(() => {
    const before = counts.current
    counts.current = connections
    const countIn = (tabs: readonly ConnectedCluster[], id: string) =>
      tabs.find(({ connectionId }) => connectionId === id)?.reconnects ?? 0
    if (
      asked.some(
        ({ connectionId: id }) =>
          countIn(connections, id) > countIn(before, id),
      )
    )
      void check()
  }, [connections])

  // Grouped by connection. The name is the title of the open tab.
  const clusters = [
    ...new Set(asked.map(({ connectionId }) => connectionId)),
  ].map((connectionId) => {
    const permissions = asked.filter(
      (permission) => permission.connectionId === connectionId,
    )
    const [{ context, server }] = permissions
    // A search across all kinds gets dozens of lists refused at once. In the log they cannot be
    // told apart from lists the user opened, so when there are two or more, they are shown
    // unselected and only the needed ones are requested.
    const only =
      !checking &&
      permissions.filter(({ key }) => checked.get(key)?.answer === "denied")
        .length === 1
    const entries = permissions.map((permission): MissingEntry => {
      const result = checked.get(permission.key)
      return {
        permission,
        checking: !result,
        answer: result?.answer ?? "unknown",
        denied: result?.denied ?? [],
        reason: result?.reason ?? "",
        selected:
          result?.answer === "denied" && (choices.get(permission.key) ?? only),
      }
    })
    const selected = entries.filter((entry) => entry.selected)
    const user = users.get(connectionId)
    return {
      connectionId,
      title:
        connections.find((tab) => tab.connectionId === connectionId)?.name ??
        context,
      server,
      entries,
      userError: user?.error ?? "",
      // null if nothing is selected or the username has not been read.
      yaml:
        selected.length === 0 || !user
          ? null
          : roleRequest(
              selected.flatMap(({ denied }) => denied),
              subjectOf({ kind: "User", name: user.name }, null),
              server,
            ),
    }
  })
  const known = new Set(asked.map(({ key }) => key))
  return {
    clusters,
    checking,
    progress,
    // Newly refused after checking.
    added: missing.filter(({ key }) => !known.has(key)).length,
    choose: (keys: readonly string[], selected: boolean) =>
      setChoices(
        (before) =>
          new Map([...before, ...keys.map((key) => [key, selected] as const)]),
      ),
    check: () => void check(),
  }
}

export type MissingPermissions = ReturnType<typeof useMissingPermissions>
