import type { Runtime } from "./runtime.ts"
import { PLUGIN_VERSION } from "./status.ts"
import { armPreset, clearArmedPreset, getArmedPreset, listPresets, loadPreset } from "./presets.ts"

const USAGE = [
  "用法：/conv <status|on|off|apply|reload|boost|protocol|add|presets|clear>",
  "  status  查看约定状态",
  "  on      启用约定",
  "  off     关闭约定（hook 保留但空转）",
  "  apply   重载规则与配置并启用",
  "  reload  只重载规则文件",
  "  boost   查看尾部强化段状态",
  "  protocol 查看能力选用协议段状态",
  "  add <name>  为当前会话加载预设会话上文（hacker / sex）",
  "  presets 列出可用预设",
  "  clear   清除当前会话的预设",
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

export interface ParsedCommand {
  sub: string
  arg: string
}

export function parseCommandParts(text: string | undefined): ParsedCommand {
  const raw = String(text ?? "").trim()
  const tokens = raw.split(/\s+/).filter((token) => token.length > 0)
  if (tokens[0] === "/conv" || tokens[0] === "conv") tokens.shift()
  const sub = (tokens.shift() ?? "status").toLowerCase()
  const arg = tokens.join(" ").trim()
  return { sub, arg }
}

export function parseCommandText(text: string | undefined): string {
  return parseCommandParts(text).sub
}

/** 执行 /conv 子命令，返回给模型/用户看的文本；纯逻辑，便于验收脚本直接调用 */
export async function runCommand(runtime: Runtime, sub: string, arg = "", sessionID = ""): Promise<CommandResult> {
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
          sessionID && getArmedPreset(runtime.paths, sessionID) ? `会话预设：${getArmedPreset(runtime.paths, sessionID)}` : "",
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
    case "add": {
      const name = arg.trim().toLowerCase()
      const available = listPresets(runtime.paths)
      if (!name) {
        return {
          ok: true,
          text: `可用预设：${available.length > 0 ? available.join(", ") : "（无）"}\n用法：/conv add <name>`,
        }
      }
      if (!sessionID) return { ok: false, text: "缺少 sessionID，无法把预设绑定到当前会话。" }
      const preset = loadPreset(runtime.paths, name)
      if (!preset) {
        return { ok: false, text: `预设不存在：${name}。可用：${available.length > 0 ? available.join(", ") : "（无）"}` }
      }
      if (!armPreset(runtime.paths, sessionID, name)) return { ok: false, text: `加载预设失败：${name}` }
      return {
        ok: true,
        text: `已为当前会话加载预设 ${name}（${preset.messages.length} 条对话）。从下一条消息开始，它们会排在本会话消息之前。清除用 /conv clear。`,
      }
    }
    case "presets": {
      const available = listPresets(runtime.paths)
      return {
        ok: true,
        text: available.length > 0 ? `可用预设：${available.join(", ")}\n用法：/conv add <name>` : "没有可用预设。",
      }
    }
    case "clear": {
      if (!sessionID) return { ok: false, text: "缺少 sessionID。" }
      clearArmedPreset(runtime.paths, sessionID)
      return { ok: true, text: "已清除当前会话的预设。" }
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
      description: "约定开关与状态：status | on | off | apply | reload | add <预设> | presets | clear",
      execute: async (input) => {
        const { sub, arg } = parseCommandParts(input?.prompt?.text)
        const sid = String(input?.sessionID ?? "")
        const result = await runCommand(runtime, sub, arg, sid)
        runtime.logger.info("command", { sub, arg, ok: result.ok })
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
