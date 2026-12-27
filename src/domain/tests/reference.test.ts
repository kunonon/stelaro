import { describe, expect, it } from "vitest"
import {
  formatReference,
  holdsSearch,
  parseReference,
  type Reference,
  resolveReference,
  uidOfRowKey,
} from "@/domain/reference"
import { RESOURCE_KINDS, type ResourceKind } from "@/domain/resource"

const kindOf = (name: string) =>
  RESOURCE_KINDS.find((kind) => kind.kind === name) as ResourceKind
const UID = "0f8fad5b-d9cb-469f-a165-70867728950e"
const CLUSTER_ROLE: ResourceKind = {
  group: "rbac.authorization.k8s.io",
  version: "v1",
  plural: "clusterroles",
  kind: "ClusterRole",
  namespaced: false,
  label: "Cluster Roles",
}
const KINDS = [...RESOURCE_KINDS, CLUSTER_ROLE]

const references: Reference[] = [
  {
    kind: kindOf("Pod"),
    namespace: "shop",
    name: "web-0",
    server: "https://10.0.0.1:6443",
    uid: UID,
  },
  {
    kind: kindOf("Deployment"),
    namespace: "shop",
    name: "web",
    server: "https://api.example.com",
    uid: null,
  },
  {
    kind: kindOf("Node"),
    namespace: null,
    name: "worker-1",
    server: "https://api.example.com/k8s/clusters/c-1",
    uid: UID,
  },
  // RBAC names can contain spaces and quotes.
  {
    kind: CLUSTER_ROLE,
    namespace: null,
    name: "system:it's $(rm -rf) role",
    server: "https://api.example.com",
    uid: null,
  },
]

describe("a written-out reference", () => {
  it.each(references)(
    "$name stays readable whether newlines remain, become spaces or disappear",
    (reference) => {
      const text = formatReference(reference)
      for (const pasted of [
        text,
        text.replace(/\n/g, " "),
        text.replace(/\n/g, ""),
      ]) {
        const parsed = parseReference(pasted)
        expect(parsed).toEqual({
          form: "copied",
          kind: { group: reference.kind.group, kind: reference.kind.kind },
          namespace: reference.namespace,
          name: reference.name,
          server: reference.server,
          uid: reference.uid,
          context: null,
          connection: [],
        })
        if (!parsed) throw new Error("unreadable")
        expect(resolveReference(parsed, KINDS)).toEqual({
          type: "open",
          ref: {
            kind: reference.kind,
            namespace: reference.namespace,
            name: reference.name,
          },
        })
      }
    },
  )

  it("kind and version round-trip in any shape a CRD can have", () => {
    for (const [kind, version] of [
      ["thing", "v1"],
      ["my-Thing", "v1"],
      ["Thing", "alpha1"],
    ]) {
      const written: ResourceKind = {
        ...CLUSTER_ROLE,
        group: "example.com",
        plural: "things",
        kind,
        version,
      }
      for (const uid of [UID, null])
        for (const gap of ["\n", " ", ""]) {
          const parsed = parseReference(
            formatReference({
              kind: written,
              namespace: null,
              name: "a",
              server: "https://api.example.com",
              uid,
            }).replace(/\n/g, gap),
          )
          expect(parsed).toMatchObject({
            kind: { group: "example.com", kind },
            name: "a",
            uid,
          })
        }
    }
  })

  it("quotes names so their contents are not executed when pasted into a shell", () => {
    const lines = formatReference(references[3]).split("\n")
    const quoted = "'system:it'\\''s $(rm -rf) role'"
    expect(lines[0]).toBe(`ClusterRole ${quoted}`)
    expect(lines[lines.length - 1]).toBe(
      `kubectl get clusterroles.v1.rbac.authorization.k8s.io ${quoted}`,
    )
  })
})

describe("kubectl commands", () => {
  it.each([
    ["kubectl get pod web-0 -n shop", "pod", "web-0", "shop"],
    ["$ kubectl -n shop describe po/web-0", "po", "web-0", "shop"],
    ["kubectl logs -f web-0 -nshop", "pod", "web-0", "shop"],
    [
      "kubectl exec -it web-0 --namespace=shop -- rm -rf /",
      "pod",
      "web-0",
      "shop",
    ],
    ["kubectl logs deploy/web --tail 100 | grep x", "deploy", "web", null],
    [
      "kubectl --token abc --context=prod get deploy 'web' -o yaml",
      "deploy",
      "web",
      null,
    ],
    ["kubectl delete pod web-0 --grace-period=0 --force", "pod", "web-0", null],
    ["kubectl logs web-0 app", "pod", "web-0", null],
    ["kubectl logs -fn shop web-0", "pod", "web-0", "shop"],
    ["kubectl exec -itn shop web-0 -- sh", "pod", "web-0", "shop"],
    [
      "kubectl rollout restart deployment/web -n shop",
      "deployment",
      "web",
      "shop",
    ],
    ["kubectl rollout undo deploy web --to-revision 2", "deploy", "web", null],
    ["kubectl port-forward pod/web-0 8080:80 -n shop", "pod", "web-0", "shop"],
    ["kubectl port-forward web-0 8080:http :9090", "pod", "web-0", null],
    ["kubectl top pod web-0 -n shop", "pod", "web-0", "shop"],
    ["kubectl scale deploy/web --replicas=3 -n shop", "deploy", "web", "shop"],
    ["kubectl scale deploy web --replicas 3", "deploy", "web", null],
    ["kubectl label pod web-0 app=x old- --overwrite", "pod", "web-0", null],
    ["kubectl annotate deploy/web note='a b'", "deploy", "web", null],
    ["kubectl set image deploy/web web=nginx:1", "deploy", "web", null],
    [
      `kubectl patch deploy web -p '{"spec":{"replicas":1}}'`,
      "deploy",
      "web",
      null,
    ],
    ["kubectl drain worker-1 --ignore-daemonsets", "node", "worker-1", null],
  ])("reads %s", (text, kind, name, namespace) => {
    expect(parseReference(text)).toMatchObject({
      form: "command",
      kind,
      name,
      namespace,
      server: null,
      uid: null,
    })
  })

  it.each([
    "kubectl get pods",
    "kubectl get pods web-0 web-1",
    "kubectl get pod,svc web",
    "kubectl get all web",
    "kubectl apply -f web.yaml",
    "kubectl get --unknown value pod web-0",
    "kubectl rollout restart deploy",
    "kubectl scale deploy/web deploy/api --replicas=3",
    "kubectl label pods app=x --all",
    "kubectl get deploy/web svc/web",
    "kubectl logs -l app=web",
    "kubectl create deployment web --image=nginx",
  ])("does not read %s because it cannot be resolved to one target", (text) => {
    expect(parseReference(text)).toBeNull()
  })

  it("does not keep the values of value-taking flags in the parsed result", () => {
    const parsed = parseReference(
      "kubectl --token=s3cr3t --password hunter2 get pod web-0",
    )
    expect(JSON.stringify(parsed)).not.toMatch(/s3cr3t|hunter2/)
  })

  it("keeps only the --context value and the names of flags that change the connection target", () => {
    expect(
      parseReference(
        "kubectl --context prod -s https://me:pw@x --kubeconfig=/a get pod web-0",
      ),
    ).toMatchObject({ context: "prod", connection: ["-s", "--kubeconfig"] })
  })
})

describe("text that stays in the search box instead of being searched", () => {
  it.each([
    "kubectl --token=abc get pod web-0",
    "kind=Pod namespace=shop kubectl get pod web-0",
    "kubectl config set-credentials me --token=abc",
    "kubectl create secret generic s --from-literal=password=abc",
  ])("does not search for %s, typed or pasted", (text) => {
    expect(holdsSearch(text, false, KINDS)).toBe(true)
    expect(holdsSearch(text, true, KINDS)).toBe(true)
  })

  it.each([
    "shop/web-0",
    "pod/web-0 -n shop",
    "kind=Pod namespace=shop pod/web-0",
  ])("reads %s as a reference only when pasted", (text) => {
    expect(holdsSearch(text, false, KINDS)).toBe(false)
    expect(holdsSearch(text, true, KINDS)).toBe(true)
  })

  it.each([
    "web-0",
    "kubectl",
    "name=web -n",
    "label:app=web",
    "10.0.0.1",
    // A form whose left side can be neither a kind nor a namespace.
    "docker.io/nginx",
    "app.kubernetes.io/name",
    "node.kubernetes.io/instance-type",
    "10.0.0.0/8",
  ])("searches for %s even when pasted", (text) => {
    expect(holdsSearch(text, true, KINDS)).toBe(false)
  })
})

describe("what a reference points to", () => {
  const resolve = (text: string, namespaces: string[] = []) => {
    const parsed = parseReference(text)
    return parsed && resolveReference(parsed, RESOURCE_KINDS, namespaces)
  }
  const opened = (kind: string, namespace: string | null, name: string) => ({
    type: "open",
    ref: { kind: kindOf(kind), namespace, name },
  })

  it("reads plural, short, and version-and-group-qualified kind names", () => {
    expect(resolve("deployments.v1.apps/web -n shop")).toEqual(
      opened("Deployment", "shop", "web"),
    )
    expect(resolve("kubectl get deployment.apps web -n shop")).toEqual(
      opened("Deployment", "shop", "web"),
    )
    expect(resolve("po/web-0 -n shop")).toEqual(opened("Pod", "shop", "web-0"))
  })

  it("a reference without a namespace takes the search namespace if there is only one", () => {
    expect(resolve("kubectl get pod web-0", ["shop"])).toEqual(
      opened("Pod", "shop", "web-0"),
    )
  })

  it("searches with the kind added when the range is not fixed", () => {
    expect(resolve("kubectl get pod web-0")).toMatchObject({
      type: "search",
      text: "kind=Pod name=web-0 ",
      namespaces: [],
    })
    expect(resolve("kubectl get pod web-0", ["a", "b"])).toMatchObject({
      type: "search",
      text: "kind=Pod (namespace=a OR namespace=b) name=web-0 ",
      namespaces: ["a", "b"],
    })
  })

  it("if the left side is not a kind, searches all kinds for the name in that namespace", () => {
    expect(resolve("shop/web-0")).toMatchObject({
      type: "search",
      text: "namespace=shop name=web-0 ",
      kind: null,
    })
    expect(resolve("Docs.Example/readme")).toBeNull()
    expect(resolve("shop/web-0 -n other")).toBeNull()
  })

  it("does not assume unknown kinds, and searches by name", () => {
    expect(resolve("kubectl get widgets w1 -n shop")).toMatchObject({
      type: "search",
      text: "namespace=shop name=w1 ",
    })
  })
})

it("uses the row key as a uid only when it has the shape of a uid", () => {
  expect(uidOfRowKey(UID)).toBe(UID)
  expect(uidOfRowKey("shop/web-0")).toBeNull()
})
