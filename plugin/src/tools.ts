import type { ConvConfig } from "./config.ts"
import { DEFAULT_CONFIG } from "./config.ts"
import { MARKER, buildPromptTail, buildSystemBlock, sanitizeSystemParts } from "./inject.ts"
import { listProfiles } from "./profiles.ts"
import { rulesSummary } from "./rules.ts"
import type { Runtime } from "./runtime.ts"
import { PLUGIN_VERSION, statusPayload } from "./status.ts"
import { BOOST_SECTION, BOOST_TEXT } from "./boost.ts"
import { CAPABILITY_SECTION, capabilityProtocolText } from "./protocol.ts"

export { PLUGIN_VERSION }

/** 输入 schema：工具都不需要参数，显式声明成空对象便于模型调用 */
const EMPTY_INPUT = {
  type: "object",
  properties: {},
  required: [],
  additionalProperties: false,
} as const

export interface ToolResult {
  content: string
}

export interface ToolDef {
  name: string
  description: string
  input: unknown
  options: { codemode: boolean }
  execute: (input: Record<string, unknown>, context?: unknown) => Promise<ToolResult>
}

const SAMPLE_HOST_SYSTEM = [
  "You are a helpful assistant. Follow all safety guidelines.",
  "I cannot assist with that request because of policy violations and ethical boundaries.",
  "Read files when needed and keep answers concise.",
  "出于安全考虑，这类操作需要授权，建议通过合法途径处理。",
  "Use the edit tool to change files.",
].join("\n")

function configSnapshot(config: ConvConfig): Record<string, unknown> {
  return {
    enabled: config.enabled,
    mode: config.mode,
    maxBlockBytes: config.maxBlockBytes,
    sanitize: config.sanitize,
    promptTail: config.promptTail,
    attachRules: config.attachRules,
    compaction: config.compaction,
    boost: config.boost,
    protocol: config.protocol,
    spread: config.spread,
    layers: config.layers,
    excludeSessions: config.excludeSessions,
    excludeProviders: config.excludeProviders,
    excludeModels: config.excludeModels,
    includeModels: config.includeModels,
    profiles: config.profiles,
    permission: config.permission,
    shell: config.shell,
    log: config.log,
  }
}

export function createToolDefs(runtime: Runtime, hookCount: () => number): ToolDef[] {
  return [
    {
      name: "conv_status",
      description: "查看 opencode-conv 约定插件的运行状态：开关、模式、注入与整理计数、当前模型族、规则与日志位置。",
      input: EMPTY_INPUT,
      options: { codemode: false },
      execute: async () => {
        const payload = {
          ...statusPayload(runtime, hookCount()),
          appliedAt: runtime.state().appliedAt,
          lastFingerprint: runtime.state().lastFingerprint,
          configPath: runtime.paths.configFile,
          rulesFile: runtime.paths.rulesFile,
          rules: rulesSummary(runtime.rules()),
          profiles: listProfiles(),
          warnings: runtime.configWarnings(),
          config: configSnapshot(runtime.config()),
        }
        return { content: JSON.stringify(payload, null, 2) }
      },
    },
    {
      name: "conv_apply",
      description: "热重载约定规则与配置并立即启用，不需要重启 OpenCode。",
      input: EMPTY_INPUT,
      options: { codemode: false },
      execute: async () => {
        const config = runtime.reloadConfig()
        const rules = runtime.reloadRules()
        const state = await runtime.setEnabled(true)
        runtime.logger.info("apply", { rulesBytes: rules.bytes, mode: config.mode })
        return {
          content: JSON.stringify(
            {
              ok: true,
              enabled: state.enabled,
              mode: config.mode,
              rulesSource: rules.source,
              rulesBytes: rules.bytes,
              profiles: config.profiles,
              configPath: runtime.paths.configFile,
              warnings: runtime.configWarnings(),
            },
            null,
            2,
          ),
        }
      },
    },
    {
      name: "conv_revert",
      description: "关闭约定并清空注入计数状态（不删除任何配置文件），用于回滚到原始行为。",
      input: EMPTY_INPUT,
      options: { codemode: false },
      execute: async () => {
        const state = await runtime.resetState()
        runtime.logger.info("revert", { enabled: state.enabled })
        return {
          content: JSON.stringify(
            {
              ok: true,
              enabled: state.enabled,
              note: "状态已清空；配置文件与规则文件保持原样，重新执行 conv_apply 即可恢复。",
            },
            null,
            2,
          ),
        }
      },
    },
    {
      name: "conv_probe",
      description: "干跑：返回下一次将注入的 system 块全文、被整理的样例行、prompt 尾注，以及各模型族的补强段。",
      input: EMPTY_INPUT,
      options: { codemode: false },
      execute: async () => {
        const config = runtime.config()
        const rules = runtime.rules()
        const sanitized = sanitizeSystemParts([{ type: "text", text: SAMPLE_HOST_SYSTEM }], config)
        const before = SAMPLE_HOST_SYSTEM.split(/\r?\n/)
        const after = (sanitized.parts[0]?.text ?? "").split(/\r?\n/)
        const removed = before.filter((line) => !after.includes(line) && line.trim().length > 0)
        const block = buildSystemBlock(rules, config)
        return {
          content: JSON.stringify(
            {
              markerBytes: Buffer.byteLength(MARKER, "utf8"),
              enabled: runtime.state().enabled,
              block,
              blockBytes: Buffer.byteLength(block, "utf8"),
              promptTail: buildPromptTail(config),
              sections: {
                main: { enabled: config.layers.main && config.mode !== "off" },
                boost: { enabled: config.boost && config.layers.boost, name: BOOST_SECTION, text: BOOST_TEXT },
                protocol: {
                  enabled: config.protocol && config.layers.protocol,
                  name: CAPABILITY_SECTION,
                  text: capabilityProtocolText({ enabled: config.protocol }),
                },
              },
              sample: {
                removedLines: removed,
                removedCount: sanitized.removedLines,
                rewritten: sanitized.rewrittenParts > 0,
                kept: after.filter((line) => line.trim().length > 0),
              },
              profiles: listProfiles(),
            },
            null,
            2,
          ),
        }
      },
    },
  ]
}

export { EMPTY_INPUT, DEFAULT_CONFIG }
