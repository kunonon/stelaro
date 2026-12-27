import type { KindDefinitions } from "@/domain/schema"

const ref = (name: string) => ({
  $ref: `#/components/schemas/${name}`,
})

const identity = {
  apiVersion: { type: "string" },
  kind: { type: "string" },
  metadata: { allOf: [ref("ObjectMeta")], default: {} },
}

const shared = {
  ObjectMeta: {
    type: "object",
    properties: {
      name: { type: "string", description: "Name of the object." },
      namespace: { type: "string" },
      labels: {
        type: "object",
        additionalProperties: { type: "string", default: "" },
      },
      annotations: { type: "object", additionalProperties: { type: "string" } },
      creationTimestamp: { allOf: [ref("Time")] },
      resourceVersion: { type: "string" },
    },
  },
  Time: { type: "string", format: "date-time" },
  IntOrString: {
    format: "int-or-string",
    oneOf: [{ type: "integer" }, { type: "string" }],
  },
  Quantity: { oneOf: [{ type: "string" }, { type: "number" }] },
}

// Copies how the definitions k3s returns at /openapi/v3/apis/apps/v1 are written ($ref wrapped in
// allOf, quantities and IntOrString with oneOf).
export const DEPLOYMENT: KindDefinitions = {
  root: "Deployment",
  definitions: {
    ...shared,
    Deployment: {
      type: "object",
      required: ["spec"],
      properties: {
        ...identity,
        spec: { default: {}, allOf: [ref("DeploymentSpec")] },
        status: { allOf: [ref("DeploymentStatus")] },
      },
    },
    DeploymentStatus: {
      type: "object",
      properties: { replicas: { type: "integer" } },
    },
    DeploymentSpec: {
      type: "object",
      required: ["selector", "template"],
      properties: {
        replicas: {
          type: "integer",
          format: "int32",
          description: "Number of desired pods.",
        },
        paused: { type: "boolean" },
        selector: {
          type: "object",
          properties: {
            matchLabels: {
              type: "object",
              additionalProperties: { type: "string" },
            },
          },
        },
        template: { default: {}, allOf: [ref("PodTemplate")] },
      },
    },
    PodTemplate: {
      type: "object",
      properties: {
        metadata: { allOf: [ref("ObjectMeta")] },
        spec: { allOf: [ref("PodSpec")] },
      },
    },
    PodSpec: {
      type: "object",
      required: ["containers"],
      properties: {
        containers: { type: "array", items: { allOf: [ref("Container")] } },
        restartPolicy: {
          type: "string",
          enum: ["Always", "Never", "OnFailure"],
        },
      },
    },
    Container: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", default: "" },
        image: { type: "string", description: "Container image name." },
        args: { type: "array", items: { type: "string" } },
        ports: { type: "array", items: { allOf: [ref("Port")] } },
        limits: {
          type: "object",
          additionalProperties: ref("Quantity"),
        },
      },
    },
    Port: {
      type: "object",
      required: ["containerPort"],
      properties: {
        containerPort: { type: "integer" },
        target: { allOf: [ref("IntOrString")] },
        protocol: { type: "string", default: "TCP", enum: ["SCTP", "TCP"] },
      },
    },
  },
}

// A test CRD with required fields, choices and nested arrays.
export const WIDGET: KindDefinitions = {
  root: "Widget",
  definitions: {
    ...shared,
    Widget: {
      type: "object",
      properties: {
        ...identity,
        spec: {
          type: "object",
          required: ["mode", "parts", "size", "host", "retries"],
          properties: {
            mode: { type: "string", enum: ["Fast", "Safe"] },
            size: { type: "integer" },
            host: { type: "string" },
            retries: { type: "integer", default: 3 },
            port: { "x-kubernetes-int-or-string": true },
            raw: {
              type: "object",
              "x-kubernetes-preserve-unknown-fields": true,
            },
            // oneOf on a field with a type only adds conditions.
            either: {
              type: "object",
              properties: { a: { type: "string" }, b: { type: "string" } },
              oneOf: [{ required: ["a"] }, { required: ["b"] }],
            },
            pod: { type: "object", "x-kubernetes-embedded-resource": true },
            parts: {
              type: "array",
              items: {
                type: "object",
                required: ["name", "tags"],
                properties: {
                  name: { type: "string" },
                  tags: { type: "array", items: { type: "string" } },
                  weight: { type: "number", nullable: true },
                },
              },
            },
          },
        },
        status: { type: "object", properties: { phase: { type: "string" } } },
      },
    },
  },
}
