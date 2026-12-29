import type { PodNode, WorkloadNode } from "@/domain/cluster-map"
import type { Forecast } from "@/domain/forecast"
import {
  conditionsHold,
  coversPorts,
  type Direction,
  type Evaluation,
  evaluate,
  externalAccess,
  externalRules,
  formatPorts,
  isolatedBy,
  noPorts,
  type Policy,
  type PolicyContext,
  type PortSet,
  passing,
  podKey,
  portsKey,
  sortPorts,
  type Undecided,
  unionPorts,
} from "@/domain/network-policy"
import { plural } from "@/domain/plural"

// How traffic changes before and after the set of NetworkPolicy changes. Only evaluate in
// network-policy.ts is used to judge; here the two results are compared and grouped into workload
// rows. Results can change only for pairs involving Pods the changed policy selects before or
// after, so only those pairs are examined.

// kept is peers that still get through after the change to Pods gaining a restriction in a
// direction for the first time. unsure is where either before or after has undecidable parts.
type Kind = "kept" | "blocked" | "allowed" | "ports" | "unsure"

interface Outcome {
  kind: Kind
  text: string
  // Differs before and after (kept includes unchanged ones too).
  changed: boolean
  // Some ports that got through before no longer do.
  narrower: boolean
  // After the change there are ports that definitely get through.
  passes: boolean
}

interface Entry extends Outcome {
  // The side the changed policy selects, and its peer.
  focus: WorkloadNode
  peer: WorkloadNode
  direction: Direction
  // A result for only some Pods of the pair.
  partial: boolean
}

interface OutsideChange {
  workload: WorkloadNode
  direction: Direction
  before: string
  after: string
  narrower: boolean
}

export interface PolicyDiff {
  // Number of Pods gaining a restriction in that direction for the first time, and the workloads
  // holding them.
  isolated: Record<Direction, { pods: number; workloads: Set<WorkloadNode> }>
  entries: Entry[]
  outside: OutsideChange[]
  // Number of workload pairs undecidable for the same reason before and after.
  undecided: number
  // Workloads the changed policy selects.
  touched: Record<Direction, WorkloadNode[]>
  workloads: readonly WorkloadNode[]
}

// A set of Pods with the same verdict.
interface PodClass {
  id: number
  pod: PodNode
  // A second Pod, to exclude pairing with itself.
  other: PodNode | null
  count: number
  touched: Record<Direction, boolean>
  // Gains a restriction in that direction for the first time.
  isolated: Record<Direction, boolean>
}

const DIRECTIONS: Direction[] = ["ingress", "egress"]

const sideKey = ({ policies, sure, possible }: Evaluation["egress"]) =>
  JSON.stringify([
    policies.length > 0,
    portsKey(sure),
    doubtKeys(possible.map(({ ports, why }) => [ports, why])),
  ])

// Undecidable ports grouped by reason, in a comparable form.
const doubtKeys = (doubts: [PortSet, Undecided][]) =>
  [...new Set(doubts.map(([, why]) => why))]
    .sort()
    .map((why) => [
      why,
      portsKey(
        unionPorts(
          doubts.flatMap(([ports, own]) => (own === why ? [ports] : [])),
        ),
      ),
    ])

const portsText = (ports: PortSet) =>
  formatPorts(ports === "all" ? ports : sortPorts(ports))

interface Passed {
  sure: PortSet
  doubts: { ports: PortSet; why: Undecided }[]
}

function passedText({ sure, doubts }: Passed): string {
  const [first] = doubts
  if (!first) return noPorts(sure) ? "blocked" : portsText(sure)
  const doubted = unionPorts(doubts.map(({ ports }) => ports))
  const reasons = [...new Set(doubts.map(({ why }) => why))].sort().join(", ")
  if (noPorts(sure)) return `cannot tell for ${portsText(doubted)} (${reasons})`
  const others = doubted === "all" ? "other ports" : portsText(doubted)
  return `${portsText(sure)}, cannot tell for ${others} (${reasons})`
}

// Compares one pair before and after. Null if unchanged with nothing undecidable. same is
// undecidable but not changed by this edit. Pairs of Pods newly restricted in a direction are
// returned as remaining peers even if unchanged.
function compare(
  from: PodClass,
  to: PodClass,
  before: PolicyContext,
  after: PolicyContext,
  afterText: string,
): Outcome | "same" | null {
  // In pairs of Pods with the same key, different Pods are used.
  const receiver = from.id === to.id ? (to.other ?? to.pod) : to.pod
  const was = evaluate(from.pod, receiver, before)
  const will = evaluate(from.pod, receiver, after)
  if (was.hostNetwork) {
    // How it applies to Pods using the Node network depends on the CNI. If neither direction is
    // selected, there is no restriction.
    const free = ({ egress, ingress }: Evaluation) =>
      egress.policies.length + ingress.policies.length === 0
    if (free(was) && free(will)) return null
    return sideKey(was.egress) === sideKey(will.egress) &&
      sideKey(was.ingress) === sideKey(will.ingress)
      ? "same"
      : {
          kind: "unsure",
          text: "host network pod",
          changed: true,
          narrower: false,
          passes: false,
        }
  }
  const old = passing(was)
  const now = passing(will)
  const unsure = old.doubts.length > 0 || now.doubts.length > 0
  const equal =
    portsKey(old.sure) === portsKey(now.sure) &&
    (!unsure ||
      JSON.stringify(
        doubtKeys(old.doubts.map(({ ports, why }) => [ports, why])),
      ) ===
        JSON.stringify(
          doubtKeys(now.doubts.map(({ ports, why }) => [ports, why])),
        ))
  const isolated = to.isolated.ingress || from.isolated.egress
  const change = `${passedText(old)} now, ${passedText(now)} ${afterText}`
  const passes = !noPorts(now.sure)
  if (unsure) {
    if (!equal)
      return {
        kind: "unsure",
        text: change,
        changed: true,
        narrower: false,
        passes,
      }
    return isolated
      ? {
          kind: passes ? "kept" : "unsure",
          text: passedText(now),
          changed: false,
          narrower: false,
          passes,
        }
      : "same"
  }
  if (!passes)
    return noPorts(old.sure)
      ? null
      : {
          kind: "blocked",
          text: portsText(old.sure),
          changed: true,
          narrower: true,
          passes,
        }
  if (noPorts(old.sure))
    return {
      kind: "allowed",
      text: portsText(now.sure),
      changed: true,
      narrower: false,
      passes,
    }
  if (equal)
    return isolated
      ? {
          kind: "kept",
          text: portsText(now.sure),
          changed: false,
          narrower: false,
          passes,
        }
      : null
  return {
    kind: isolated ? "kept" : "ports",
    text: change,
    changed: true,
    narrower: !coversPorts(now.sure, old.sure),
    passes,
  }
}

// Computes the difference before and after. Heavy when there are many pairs, so it is a generator
// that lets the caller yield to the UI midway. changed is the changed policy (namespace/name),
// afterText is the words for after the change (after saving).
export function* policyDiff(
  workloads: readonly WorkloadNode[],
  before: PolicyContext,
  after: PolicyContext,
  changed: readonly string[],
  afterText: string,
): Generator<undefined, PolicyDiff> {
  const policies = [before, after].flatMap((context) =>
    [...context.policies].flatMap(([namespace, own]) =>
      own
        .filter(({ name }) => changed.includes(name))
        .map((policy): [string, Policy] => [namespace, policy]),
    ),
  )
  // An ipBlock present only before or only after also splits results, so Pods are split by both
  // ranges.
  const ipBlocks = [...before.ipBlocks, ...after.ipBlocks]
  const ids = new Map<string, number>()
  const classes = new Map<WorkloadNode, PodClass[]>()
  const isolated: PolicyDiff["isolated"] = {
    ingress: { pods: 0, workloads: new Set() },
    egress: { pods: 0, workloads: new Set() },
  }
  for (const workload of workloads) {
    const own = new Map<string, PodClass>()
    for (const pod of workload.live) {
      const key = podKey(pod, ipBlocks)
      let found = own.get(key)
      if (!found) {
        const id = ids.get(key) ?? ids.size
        ids.set(key, id)
        const selects = (direction: Direction) =>
          policies.some(
            ([namespace, policy]) =>
              namespace === pod.namespace &&
              policy[direction] !== null &&
              conditionsHold(policy.selector, pod.labels),
          )
        const isolates = (direction: Direction) =>
          isolatedBy(direction, pod, before).length === 0 &&
          isolatedBy(direction, pod, after).length > 0
        found = {
          id,
          pod,
          other: null,
          count: 0,
          touched: { ingress: selects("ingress"), egress: selects("egress") },
          isolated: {
            ingress: isolates("ingress"),
            egress: isolates("egress"),
          },
        }
        own.set(key, found)
      }
      found.count += 1
      if (pod !== found.pod) found.other ??= pod
      for (const direction of DIRECTIONS)
        if (found.isolated[direction]) {
          isolated[direction].pods += 1
          isolated[direction].workloads.add(workload)
        }
    }
    classes.set(workload, [...own.values()])
  }
  const live = workloads.filter(({ live }) => live.length > 0)
  const touchedIn = (direction: Direction) =>
    live.filter((workload) =>
      classes.get(workload)?.some(({ touched }) => touched[direction]),
    )
  const touched = {
    ingress: touchedIn("ingress"),
    egress: touchedIn("egress"),
  }

  const entries: Entry[] = []
  let undecided = 0
  const outcomes = new Map<number, Outcome | "same" | null>()
  const visit = (
    from: WorkloadNode,
    to: WorkloadNode,
    direction: Direction,
  ) => {
    const found = new Map<string, { outcome: Outcome; pairs: number }>()
    let pairs = 0
    let same = false
    for (const sender of classes.get(from) ?? []) {
      for (const receiver of classes.get(to) ?? []) {
        // Traffic to itself is not counted.
        if (from === to && sender === receiver && sender.count === 1) continue
        pairs += 1
        if (!receiver.touched.ingress && !sender.touched.egress) continue
        const key = sender.id * ids.size + receiver.id
        let outcome = outcomes.get(key)
        if (outcome === undefined) {
          outcome = compare(sender, receiver, before, after, afterText)
          outcomes.set(key, outcome)
        }
        if (outcome === "same") same = true
        else if (outcome) {
          const id = `${outcome.kind} ${outcome.text}`
          const held = found.get(id) ?? { outcome, pairs: 0 }
          held.pairs += 1
          found.set(id, held)
        }
      }
    }
    if (same) undecided += 1
    for (const { outcome, pairs: matched } of found.values())
      entries.push({
        ...outcome,
        focus: direction === "ingress" ? to : from,
        peer: direction === "ingress" ? from : to,
        direction,
        partial: matched < pairs,
      })
  }
  const receivers = new Set(touched.ingress)
  for (const to of touched.ingress)
    for (const from of live) {
      visit(from, to, "ingress")
      yield
    }
  for (const from of touched.egress)
    for (const to of live) {
      // Pairs with both sides selected were examined in the receiving side's row.
      if (receivers.has(to)) continue
      visit(from, to, "egress")
      yield
    }

  const outside = DIRECTIONS.flatMap((direction) =>
    touched[direction].flatMap((workload) =>
      (classes.get(workload) ?? []).flatMap(({ pod, touched }) => {
        if (!touched[direction]) return []
        const was = externalRules(direction, pod, before)
        const will = externalRules(direction, pod, after)
        if (
          // Not being selected equals having a rule that restricts nothing. For Pods using the Node
          // network, being selected makes a difference.
          (!pod.hostNetwork || was.selected === will.selected) &&
          JSON.stringify(was.rules) === JSON.stringify(will.rules)
        )
          return []
        const text = (context: PolicyContext) =>
          externalAccess(direction, [pod], context)[0] ?? ""
        return [
          {
            workload,
            direction,
            before: text(before),
            after: text(after),
            narrower:
              will.rules !== "any" &&
              (was.rules === "any" ||
                was.rules.some((rule) => !will.rules.includes(rule))),
          },
        ]
      }),
    ),
  )
  return { isolated, entries, outside, undecided, touched, workloads: live }
}

// Computes to the end without yielding midway.
export function runToEnd<T>(steps: Generator<unknown, T>): T {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value as T
  }
}

const nameOf = ({ namespace, name }: WorkloadNode) => `${namespace}/${name}`
const namesText = (workloads: WorkloadNode[]) =>
  [...new Set(workloads.map(({ name }) => name))].join(", ")
const byName = (a: WorkloadNode, b: WorkloadNode) =>
  nameOf(a).localeCompare(nameOf(b))

const groupBy = <T>(items: readonly T[], keyOf: (item: T) => string): T[][] => {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const own = groups.get(key)
    if (own) own.push(item)
    else groups.set(key, [item])
  }
  return [...groups.values()]
}

// If the change is the same for all workloads of the peer namespace, one line, and if the same for
// all on the selected side, those are merged too. Merged lines still write every name (so that a
// missed peer does not hide inside a merged line). Lines are not cut either; the UI folds long
// lists.
function linesOf(diff: PolicyDiff, entries: Entry[]): string[] {
  const own = new Map(
    groupBy(diff.workloads, ({ namespace }) => namespace).map((group) => [
      group[0].namespace,
      group,
    ]),
  )
  interface Row {
    focus: WorkloadNode
    direction: Direction
    peer: string
    // Peer names of a merged line. Empty if not merged.
    names: WorkloadNode[]
    text: string
    order: string
  }
  const rows = groupBy(entries, ({ focus, direction, text, partial, peer }) =>
    JSON.stringify([focus.key, direction, text, partial, peer.namespace]),
  ).flatMap((group): Row[] => {
    const [{ focus, direction, text, partial, peer }] = group
    const all = own.get(peer.namespace) ?? []
    const others = all.filter((workload) => workload !== focus)
    const peers = group.map((entry) => entry.peer)
    const label =
      partial || peers.length < 2
        ? null
        : peers.length === all.length
          ? `${peer.namespace} (all ${all.length} workloads`
          : peers.length === others.length && !peers.includes(focus)
            ? `${peer.namespace} (all ${others.length} other workloads`
            : null
    const note = partial ? " (some pods only)" : ""
    return label
      ? [
          {
            focus,
            direction,
            peer: label,
            names: [...peers].sort(byName),
            text,
            order: peer.namespace,
          },
        ]
      : peers.map((workload) => ({
          focus,
          direction,
          peer: nameOf(workload),
          names: [],
          text: `${text}${note}`,
          order: nameOf(workload),
        }))
  })
  const merged = groupBy(rows, ({ direction, peer, text }) =>
    JSON.stringify([direction, peer, text]),
  ).flatMap((group) => {
    const [first] = group
    const focuses = group.map(({ focus }) => focus)
    const { namespace } = first.focus
    const whole =
      focuses.length > 1 &&
      focuses.length === (own.get(namespace)?.length ?? 0) &&
      focuses.every((focus) => focus.namespace === namespace)
    const peer = (names: WorkloadNode[]) =>
      names.length > 0 ? `${first.peer}: ${namesText(names)})` : first.peer
    const line = (focus: string, peer: string) =>
      `${first.direction === "ingress" ? `${peer} to ${focus}` : `${focus} to ${peer}`}: ${first.text}`
    const sameNames = group.every(
      ({ names }) => namesText(names) === namesText(first.names),
    )
    return whole
      ? [
          {
            order: first.order,
            line: line(
              `${namespace} (all ${focuses.length} workloads: ${namesText([...focuses].sort(byName))})`,
              // "All others" differ in names per selected side. The names are listed on the
              // selected side.
              sameNames ? peer(first.names) : `${first.peer})`,
            ),
          },
        ]
      : group.map(({ focus, names, order }) => ({
          order,
          line: line(nameOf(focus), peer(names)),
        }))
  })
  return [
    ...new Set(
      merged
        .sort(
          (a, b) =>
            a.order.localeCompare(b.order) || a.line.localeCompare(b.line),
        )
        .map(({ line }) => line),
    ),
  ]
}

// Turns the difference into forecasts. First restrictions and remaining peers come first, blocking
// after (with the first policy, blocking is almost all peers and would bury the remaining ones).
// afterText is the same words as in policyDiff.
export function diffForecasts(diff: PolicyDiff, afterText: string): Forecast[] {
  const of = (kind: Kind) => diff.entries.filter((entry) => entry.kind === kind)
  const item = (
    id: string,
    tone: Forecast["tone"],
    text: string,
    details: string[] = [],
  ): Forecast => ({ id: `reach:${id}`, group: "traffic", tone, text, details })
  const kept = of("kept")
  const section = (
    kind: Kind,
    label: string,
    tone: Forecast["tone"],
  ): Forecast[] => {
    const entries = of(kind)
    return entries.length === 0
      ? []
      : [
          item(
            kind,
            tone,
            `${label} (${plural(entries.length, "workload pair")})`,
            linesOf(diff, entries),
          ),
        ]
  }
  const isolation = DIRECTIONS.flatMap((direction) => {
    const { pods: count, workloads } = diff.isolated[direction]
    if (count === 0) return []
    const into = direction === "ingress"
    // When only undecidable peers remain, says neither that they reach nor that they do not.
    const remaining = diff.entries.filter(
      ({ kind, focus, peer, direction }) => {
        const [receives, sends] =
          direction === "ingress" ? [focus, peer] : [peer, focus]
        return kind !== "blocked" && workloads.has(into ? receives : sends)
      },
    )
    const reach = remaining.some(({ passes }) => passes)
      ? into
        ? "only the peers below can reach them"
        : "they can reach only the peers below"
      : remaining.length > 0
        ? into
          ? "no other pod that was read is sure to reach them"
          : "they are not sure to reach any other pod that was read"
        : into
          ? "no other pod that was read can reach them"
          : "they can reach no other pod that was read"
    return [
      item(
        `isolated-${direction}`,
        "warning",
        `No policy restricts ${into ? "inbound" : "outbound"} traffic of ${plural(count, "pod")} now. ${afterText.charAt(0).toUpperCase()}${afterText.slice(1)}, ${reach}.`,
      ),
    ]
  })
  const outside = groupBy(diff.outside, ({ direction, before, after }) =>
    JSON.stringify([direction, before, after]),
  )
  const changes =
    diff.entries.filter(({ changed }) => changed).length + diff.outside.length
  return [
    ...isolation,
    ...section(
      "kept",
      "Still allowed",
      kept.some(({ narrower }) => narrower) ? "warning" : "effect",
    ),
    ...section("blocked", "Newly blocked", "warning"),
    ...section("allowed", "Newly allowed", "effect"),
    ...section(
      "ports",
      "Ports change",
      of("ports").some(({ narrower }) => narrower) ? "warning" : "effect",
    ),
    ...section("unsure", "Cannot tell", "note"),
    ...(outside.length === 0
      ? []
      : [
          item(
            "outside",
            diff.outside.some(({ narrower }) => narrower)
              ? "warning"
              : "effect",
            "Traffic with addresses outside the cluster changes",
            [
              // With many lines the later ones are folded, so cautions come first.
              ...(diff.outside.some(({ direction }) => direction === "egress")
                ? [
                    "The API server is often not one of the pods, so a change to traffic with it may show only here.",
                  ]
                : []),
              ...new Set(
                outside.map((group) => {
                  const [{ direction, before, after }] = group
                  const names = [
                    ...new Set(
                      group
                        .map(({ workload }) => workload)
                        .sort(byName)
                        .map(nameOf),
                    ),
                  ].join(", ")
                  return `${direction === "ingress" ? "Inbound to" : "Outbound from"} ${names}: ${before} now, ${after} ${afterText}`
                }),
              ),
            ],
          ),
        ]),
    ...(changes === 0
      ? [
          item(
            "none",
            "note",
            "No changes found between the pods that were read. This is not a guarantee.",
          ),
        ]
      : []),
    ...(diff.undecided > 0
      ? [
          item(
            "undecided",
            "note",
            `${plural(diff.undecided, "workload pair")} cannot be evaluated before or after, and this does not affect them.`,
          ),
        ]
      : []),
  ]
}
