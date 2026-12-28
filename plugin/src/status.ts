import type { Runtime } from "./runtime.ts"
import type { ConvStatusPayload } from "./rpc.ts"
import { listProfiles } from "./profiles.ts"
import { rulesSummary } from "./rules.ts"

export const PLUGIN_VERSION = "1.9.4"

/** 工具、RPC、命令三处共用的状态载荷，保证面板与 conv_status 看到的是同一份数据 */
export function statusPayload(runtime: Runtime, hookCount: number): ConvStatusPayload {
  const state = runtime.state()
  const config = runtime.config()
  const rules = runtime.rules()
  const summary = rulesSummary(rules)
  return {
    version: PLUGIN_VERSION,
    enabled: state.enabled,
    mode: config.mode,
    boost: config.boost,
    protocol: config.protocol,
    layers: config.layers,
    profile: config.profiles.force || "auto",
    profileLabel: config.profiles.enabled ? "按模型自动识别" : "已关闭",
    injections: state.injections,
    cleanings: state.cleanings,
    removedLines: state.removedLines,
    promptTails: state.promptTails,
    permissionEscalations: state.permissionEscalations,
    rulesBytes: summary.total,
    rulesSource: runtime.rulesSource(),
    hooks: hookCount,
    logPath: runtime.logger.path,
    logWritable: runtime.logger.writable(),
    lastError: state.lastError,
    models: listProfiles().map((profile) => profile.label),
  }
}
