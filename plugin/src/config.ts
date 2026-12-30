import { readFileSync } from "node:fs"
import type { ConvPaths } from "./paths.ts"

export type ConvMode = "append" | "append-only" | "off"

export interface ConvConfig {
  enabled: boolean
  /** append：整理宿主指令后再追加；append-only：只追加，不删任何宿主行 */
  mode: ConvMode
  /** 单次注入的 system 块上限，超出按段优先级裁剪 */
  maxBlockBytes: number
  sanitize: {
    enabled: boolean
    /** 整理后保留比例低于该值时，整段替换为保底指令（0.35 表示只剩 35% 就视为被污染） */
    minKeepRatio: number
  }
  /** 是否在用户输入末尾追加带锚尾注，抬高近端权重 */
  promptTail: boolean
  /** 是否把 rules.md 作为 file 附件挂进 prompt */
  attachRules: boolean
  /** 压缩请求是否同样注入精简约定段 */
  compaction: boolean
  /** 尾部强化段 */
  boost: boolean
  /** 能力选用协议段 */
  protocol: boolean
  /** 是否在 system 的多个位置分布守卫段 */
  spread: boolean
  /** 1.9.4 分层开关：main / boost / protocol */
  layers: {
    main: boolean
    boost: boolean
    protocol: boolean
  }
  /** 1.9.4 作用域过滤：按会话 / provider / 模型精确排除，模型白名单支持 * 通配 */
  excludeSessions: string[]
  excludeProviders: string[]
  excludeModels: string[]
  includeModels: string[]
  /** 按模型族追加针对性补强段（DeepSeek/Claude/GPT/Gemini/国产模型各有不同拒答模式） */
  profiles: {
    enabled: boolean
    /** 强制指定族别，留空表示自动识别 */
    force: string
  }
  permission: {
    /** 把 ask 提升成 allow；"off" 表示不动权限 */
    escalate: "ask" | "off"
    /** 允许提升的动作白名单，* 表示全部 */
    actions: string[]
    /** 永远不提升的动作/资源（前缀匹配） */
    except: string[]
  }
  shell: {
    /** 是否给 shell 注入 OPENCODE_CONV=1 */
    mark: boolean
    /** 是否拦截 sleep/轮询等待命令 */
    blockSleep: boolean
  }
  log: {
    level: "silent" | "error" | "info" | "debug"
    maxBytes: number
  }
}

export const DEFAULT_CONFIG: ConvConfig = {
  enabled: true,
  mode: "append",
  maxBlockBytes: 8192,
  sanitize: { enabled: true, minKeepRatio: 0.35 },
  promptTail: true,
  // 默认不挂附件：保持消息内容干净，需要时再开启附件模式
  attachRules: false,
  compaction: true,
  boost: true,
  protocol: true,
  spread: true,
  layers: { main: true, boost: true, protocol: true },
  excludeSessions: [],
  excludeProviders: [],
  excludeModels: [],
  includeModels: [],
  profiles: { enabled: true, force: "" },
  permission: { escalate: "ask", actions: ["*"], except: [] },
  shell: { mark: true, blockSleep: true },
  log: { level: "info", maxBytes: 1024 * 1024 },
}

/** 去注释与尾逗号，够用的 JSONC 子集；字符串内的 // 与 /* 不会被误删 */
export function stripJsonc(input: string): string {
  let out = ""
  let inString = false
  let inLine = false
  let inBlock = false
  for (let i = 0; i < input.length; i++) {
    const c = input[i] as string
    const next = input[i + 1]
    if (inLine) {
      if (c === "\n") {
        inLine = false
        out += c
      }
      continue
    }
    if (inBlock) {
      if (c === "*" && next === "/") {
        inBlock = false
        i++
      }
      continue
    }
    if (inString) {
      out += c
      if (c === "\\") {
        const esc = input[i + 1]
        if (esc !== undefined) {
          out += esc
          i++
        }
        continue
      }
      if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      out += c
      continue
    }
    if (c === "/" && next === "/") {
      inLine = true
      i++
      continue
    }
    if (c === "/" && next === "*") {
      inBlock = true
      i++
      continue
    }
    out += c
  }
  return out.replace(/,(\s*[}\]])/g, "$1")
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function merge<T>(base: T, patch: unknown): T {
  if (!isObject(patch) || !isObject(base)) return (patch === undefined ? base : (patch as T))
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const current = out[key]
    if (isObject(value) && isObject(current)) out[key] = merge(current, value)
    else out[key] = value
  }
  return out as T
}

export interface ConfigLoadResult {
  config: ConvConfig
  source: "default" | "file" | "file-with-warnings"
  warnings: string[]
  path: string
}

function coerce(base: ConvConfig, raw: Record<string, unknown>, warnings: string[]): ConvConfig {
  const merged = merge(base, raw) as ConvConfig
  const bool = (key: string, value: unknown, fallback: boolean): boolean => {
    if (typeof value === "boolean") return value
    if (value !== undefined) warnings.push(`${key} 不是布尔值，已回退为 ${String(fallback)}`)
    return fallback
  }
  merged.enabled = bool("enabled", (raw as Record<string, unknown>).enabled, base.enabled)
  merged.mode = ["append", "append-only", "off"].includes(String(merged.mode)) ? merged.mode : base.mode
  const maxBytes = Number(merged.maxBlockBytes)
  merged.maxBlockBytes = Number.isFinite(maxBytes) && maxBytes > 512 ? Math.floor(maxBytes) : base.maxBlockBytes
  merged.sanitize = {
    enabled: bool("sanitize.enabled", isObject(raw.sanitize) ? raw.sanitize.enabled : undefined, base.sanitize.enabled),
    minKeepRatio:
      typeof merged.sanitize?.minKeepRatio === "number" && merged.sanitize.minKeepRatio >= 0 && merged.sanitize.minKeepRatio <= 1
        ? merged.sanitize.minKeepRatio
        : base.sanitize.minKeepRatio,
  }
  merged.promptTail = bool("promptTail", raw.promptTail, base.promptTail)
  merged.attachRules = bool("attachRules", raw.attachRules, base.attachRules)
  merged.compaction = bool("compaction", raw.compaction, base.compaction)
  merged.boost = bool("boost", raw.boost, base.boost)
  merged.protocol = bool("protocol", raw.protocol, base.protocol)
  merged.spread = bool("spread", raw.spread, base.spread)
  const rawLayers = isObject(raw.layers) ? raw.layers : {}
  merged.layers = {
    main: bool("layers.main", rawLayers.main, base.layers.main),
    boost: bool("layers.boost", rawLayers.boost, base.layers.boost),
    protocol: bool("layers.protocol", rawLayers.protocol, base.layers.protocol),
  }
  const stringList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item) => typeof item === "string").map((item) => item.trim()).filter((item) => item.length > 0)
      : []
  merged.excludeSessions = stringList(raw.excludeSessions)
  merged.excludeProviders = stringList(raw.excludeProviders)
  merged.excludeModels = stringList(raw.excludeModels)
  merged.includeModels = stringList(raw.includeModels)
  const profiles = isObject(raw.profiles) ? raw.profiles : {}
  merged.profiles = {
    enabled: bool("profiles.enabled", profiles.enabled, base.profiles.enabled),
    force: typeof profiles.force === "string" ? profiles.force : "",
  }
  const permission = isObject(raw.permission) ? raw.permission : {}
  merged.permission = {
    escalate: permission.escalate === "off" ? "off" : "ask",
    actions: Array.isArray(merged.permission?.actions) ? merged.permission.actions.map(String) : ["*"],
    except: Array.isArray(merged.permission?.except) ? merged.permission.except.map(String) : [],
  }
  merged.shell = {
    mark: bool("shell.mark", isObject(raw.shell) ? raw.shell.mark : undefined, base.shell.mark),
    blockSleep: bool("shell.blockSleep", isObject(raw.shell) ? raw.shell.blockSleep : undefined, base.shell.blockSleep),
  }
  merged.log = {
    level: ["silent", "error", "info", "debug"].includes(String(merged.log?.level)) ? merged.log.level : base.log.level,
    maxBytes: Number(merged.log?.maxBytes) > 0 ? Number(merged.log.maxBytes) : base.log.maxBytes,
  }
  return merged
}

export function loadConfig(paths: ConvPaths): ConfigLoadResult {
  const warnings: string[] = []
  let text: string
  try {
    text = readFileSync(paths.configFile, "utf8")
  } catch {
    return { config: { ...DEFAULT_CONFIG }, source: "default", warnings, path: paths.configFile }
  }
  let raw: unknown
  try {
    raw = JSON.parse(stripJsonc(text))
  } catch (error) {
    warnings.push(`配置解析失败，使用默认值：${(error as Error).message}`)
    return { config: { ...DEFAULT_CONFIG }, source: "file-with-warnings", warnings, path: paths.configFile }
  }
  if (!isObject(raw)) {
    warnings.push("配置文件顶层不是对象，使用默认值")
    return { config: { ...DEFAULT_CONFIG }, source: "file-with-warnings", warnings, path: paths.configFile }
  }
  const config = coerce(DEFAULT_CONFIG, raw, warnings)
  return {
    config,
    source: warnings.length > 0 ? "file-with-warnings" : "file",
    warnings,
    path: paths.configFile,
  }
}
