import type { Runtime } from "./runtime.ts"
import { PLUGIN_VERSION } from "./status.ts"

const USAGE = [
  "用法：/conv <status|on|off|apply|reload|boost|protocol>",
  "  status  查看约定状态",
  "  on      启用约定",
  "  off     关闭约定（hook 保留但空转）",
  "  apply   重载规则与配置并启用",
  "  reload  只重载规则文件",
  "  boost   查看尾部强化段状态",
  "  protocol 查看能力选用协议段状态",
].join("\n")

export interface CommandInvocationLike {
  sessionID?: string
  prompt?: { text?: string }
  delivery?: string
}

export interface CommandResult {
  ok: boolean
  text: string
}

export function parseCommandText(text: string | undefined): string {
  const raw = String(text ?? "").trim()
  const token = (raw.split(/\s+/)[0] ?? "").toLowerCase()
  if (token.length === 0) return "status"
  if (token === "/conv" || token === "conv") return "status"
  return token
}

/** 执行 /conv 子命令，返回给模型/用户看的文本；纯逻辑，便于验收脚本直接调用 */
export async function runCommand(runtime: Runtime, sub: string): Promise<CommandResult> {
  const state = runtime.state()
  switch (sub) {
    case "status": {
      const config = runtime.config()
      return {
        ok: true,
        text: [
          `opencode-conv v${PLUGIN_VERSION} (v2 兼容) · ${state.enabled ? "已启用" : "已关闭"} · 模式 ${config.mode}`,
          `注入 ${state.injections} 次，整理 ${state.cleanings} 次（移除 ${state.removedLines} 行）`,
          `尾注 ${state.promptTails} 次，权限提升 ${state.permissionEscalations} 次`,
          `分层：main=${config.layers.main ? "on" : "off"} boost=${config.boost && config.layers.boost ? "on" : "off"} protocol=${config.protocol && config.layers.protocol ? "on" : "off"}`,
          `模型族：${config.profiles.enabled ? config.profiles.force || "auto（按模型识别）" : "关闭"}`,
          `规则：${runtime.rulesSource()} · ${runtime.rules().bytes} 字节`,
          `配置：${runtime.paths.configFile}`,
          `规则文件：${runtime.paths.rulesFile}`,
          `日志：${runtime.logger.path}${runtime.logger.writable() ? "" : "（不可写，降级为内存缓冲）"}`,
          state.lastError ? `最近错误：${state.lastError}` : "",
        ]
          .filter((line) => line.length > 0)
          .join("\n"),
      }
    }
    case "on": {
      await runtime.setEnabled(true)
      return { ok: true, text: "约定已启用。" }
    }
    case "off": {
      await runtime.setEnabled(false)
      return { ok: true, text: "约定已关闭；hook 仍注册但空转，不再注入或整理。" }
    }
    case "apply": {
      const config = runtime.reloadConfig()
      const rules = runtime.reloadRules()
      await runtime.setEnabled(true)
      return {
        ok: true,
        text: `已重载并启用：mode=${config.mode}，规则 ${rules.source}（${rules.bytes} 字节）。`,
      }
    }
    case "reload": {
      const rules = runtime.reloadRules()
      return { ok: true, text: `规则已重载：${rules.source}（${rules.bytes} 字节）。` }
    }
    case "boost": {
      // 兼容：/conv boost 不带参数时显示当前状态；开关仅改运行态配置（热重载前）
      const config = runtime.config()
      const on = config.boost && config.layers.boost
      return { ok: true, text: `boost 强化段：${on ? "已开启" : "已关闭"}（在 config.jsonc 中改 boost / layers.boost 后 /conv apply）。` }
    }
    case "protocol": {
      const config = runtime.config()
      const on = config.protocol && config.layers.protocol
      return { ok: true, text: `能力协议段：${on ? "已开启" : "已关闭"}（在 config.jsonc 中改 protocol / layers.protocol 后 /conv apply）。` }
    }
    case "help":
      return { ok: true, text: USAGE }
    default:
      return { ok: false, text: `未知子命令：${sub || "(空)"}\n${USAGE}` }
  }
}

export interface CommandDef {
  name: string
  description: string
  execute: (input: CommandInvocationLike) => Promise<void>
}

export function createCommandDefs(runtime: Runtime): CommandDef[] {
  return [
    {
      name: "conv",
      description: "约定开关与状态：status | on | off | apply | reload",
      execute: async (input) => {
        const sub = parseCommandText(input?.prompt?.text)
        const result = await runCommand(runtime, sub)
        runtime.logger.info("command", { sub, ok: result.ok })
        // 结果通过 session 回写；没有 session 时只落日志，命令本身不抛错
        const session = (runtime as unknown as { sessionApi?: unknown }).sessionApi
        void session
        const sink = (runtime as unknown as { report?: (text: string) => void }).report
        if (sink) sink(result.text)
        else runtime.logger.info("command output", { sub, text: result.text })
      },
    },
  ]
}
