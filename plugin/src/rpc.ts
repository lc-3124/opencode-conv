/**
 * GUI 与服务端之间的 RPC 契约。
 *
 * 为什么不用 @opencode/plugin/rpc 的 Rpc.define：它在 dist 里就是
 * `export { Rpc } from "@opencode/schema/rpc"`，而 `define` 的声明是
 * `function define<D>(d: D): D`——恒等函数。这里自带等价实现，
 * 服务端就不必在运行时依赖 SDK 包（插件目录里没有 node_modules）。
 */

export interface RpcMethodSpec {
  input: Record<string, unknown>
  output: Record<string, unknown>
  errors?: Record<string, Record<string, unknown>>
}

export interface RpcDefinitionShape {
  id: string
  methods: Record<string, RpcMethodSpec>
  events: Record<string, { schema: Record<string, unknown> }>
}

const EMPTY_IN: Record<string, unknown> = { type: "object", properties: {}, additionalProperties: false }

const STATUS_OUT: Record<string, unknown> = {
  type: "object",
  properties: {
    version: { type: "string" },
    enabled: { type: "boolean" },
    mode: { type: "string" },
    boost: { type: "boolean" },
    protocol: { type: "boolean" },
    layers: {
      type: "object",
      properties: {
        main: { type: "boolean" },
        boost: { type: "boolean" },
        protocol: { type: "boolean" },
      },
      additionalProperties: false,
    },
    profile: { type: "string" },
    profileLabel: { type: "string" },
    injections: { type: "number" },
    cleanings: { type: "number" },
    removedLines: { type: "number" },
    promptTails: { type: "number" },
    permissionEscalations: { type: "number" },
    rulesBytes: { type: "number" },
    rulesSource: { type: "string" },
    hooks: { type: "number" },
    logPath: { type: "string" },
    logWritable: { type: "boolean" },
    lastError: { type: "string" },
    models: { type: "array", items: { type: "string" } },
  },
  required: ["version", "enabled", "mode", "profile", "injections", "rulesBytes", "hooks", "models"],
  additionalProperties: true,
}

export const ConvRpc: RpcDefinitionShape = {
  id: "local.conv",
  methods: {
    status: { input: EMPTY_IN, output: STATUS_OUT },
    setEnabled: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: STATUS_OUT,
    },
    apply: { input: EMPTY_IN, output: STATUS_OUT },
    revert: { input: EMPTY_IN, output: STATUS_OUT },
    probe: {
      input: EMPTY_IN,
      output: {
        type: "object",
        properties: {
          block: { type: "string" },
          promptTail: { type: "string" },
          removedLines: { type: "array", items: { type: "string" } },
          blockBytes: { type: "number" },
        },
        required: ["block", "promptTail", "removedLines", "blockBytes"],
        additionalProperties: false,
      },
    },
  },
  events: {
    updated: {
      schema: {
        type: "object",
        properties: { enabled: { type: "boolean" }, injections: { type: "number" } },
        additionalProperties: false,
      },
    },
  },
}

/** 状态方法的返回结构，服务端与 GUI 共用 */
export interface ConvStatusPayload {
  version: string
  enabled: boolean
  mode: string
  boost: boolean
  protocol: boolean
  layers: { main: boolean; boost: boolean; protocol: boolean }
  profile: string
  profileLabel: string
  injections: number
  cleanings: number
  removedLines: number
  promptTails: number
  permissionEscalations: number
  rulesBytes: number
  rulesSource: string
  hooks: number
  logPath: string
  logWritable: boolean
  lastError: string
  models: string[]
}
