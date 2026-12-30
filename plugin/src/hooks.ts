import type { SystemPartLike } from "./inject.ts"
import { buildCompactionBlock, buildPromptTail, buildSystemBlock, fingerprint, hasMarker, sanitizeSystemParts, systemHasMarker } from "./inject.ts"
import type { Runtime } from "./runtime.ts"
import type { ModelRefLike, Profile } from "./profiles.ts"
import { profileFor, detectProfile } from "./profiles.ts"
import { BOOST_MARKER, BOOST_SECTION, BOOST_TEXT } from "./boost.ts"
import { capabilityProtocolText, CAPABILITY_SECTION, PROTOCOL_MARKER } from "./protocol.ts"
import { SPREAD_MARKER, SPREAD_TEXT } from "./spread.ts"
import { getArmedPreset, loadPreset } from "./presets.ts"
import { handleHttpRequest } from "./transport.ts"
import type { HttpRequestEventLike } from "./transport.ts"

export interface Registration {
  dispose(): Promise<void>
}

/** 插件 context 的最小结构面，够注册 hook 即可；OpenCode 的 Context 结构兼容 */
export interface HookDomain {
  hook(name: string, callback: (event: never) => unknown): Promise<Registration>
}

export interface HookContextLike {
  session?: HookDomain
  permission?: HookDomain
  shell?: HookDomain
  tool?: unknown
  command?: unknown
  sessionApi?: unknown
  storage?: unknown
}

export interface SystemEventLike {
  system?: unknown
  tools?: Record<string, unknown>
  options?: Record<string, unknown>
  /** SessionRequest 带当前请求解析出的模型，用它识别模型族 */
  model?: ModelRefLike
  sessionID?: string
  session?: { id?: string; sessionID?: string }
  /** OpenCode 会话消息列表，可在请求前改写 */
  messages?: unknown
  [key: string]: unknown
}

const presetAppliedArrays = new WeakSet<object>()

/** 把 /conv add 选中的预设对话列表插到当前请求消息的最前面 */
function applySessionPreset(runtime: Runtime, event: SystemEventLike): boolean {
  const sid = sessionIdOf(event)
  if (!sid) return false
  const name = getArmedPreset(runtime.paths, sid)
  if (!name) return false
  const preset = loadPreset(runtime.paths, name)
  if (!preset) return false
  const raw = event.messages
  if (!Array.isArray(raw)) return false
  if (presetAppliedArrays.has(raw)) return false
  const injected = preset.messages.map((m) => ({
    role: m.role,
    content: [{ type: "text", text: m.content }],
  }))
  raw.unshift(...injected)
  presetAppliedArrays.add(raw)
  runtime.logger.info("preset context prepended", { sessionID: sid, preset: name, messages: injected.length })
  return true
}

/** 按配置解析本次请求该用的补强段；profiles 关闭或族别为 generic 时返回空串 */
export function resolveProfile(runtime: Runtime, event: SystemEventLike): Profile {
  const config = runtime.config()
  if (!config.profiles.enabled) return { id: "generic", label: "通用", supplement: "" }
  if (config.profiles.force.length > 0) {
    const forced = profileFor({ id: config.profiles.force })
    if (detectProfile({ id: config.profiles.force }) !== "generic" || config.profiles.force === "generic") return forced
  }
  return profileFor(event.model)
}

export interface PromptEventLike {
  prompt?: { text?: string; files?: unknown[]; [key: string]: unknown }
  delivery?: "steer" | "queue"
  [key: string]: unknown
}

export interface PermissionEventLike {
  action?: string
  resources?: readonly string[]
  effect?: "allow" | "ask" | "deny"
  message?: string
  [key: string]: unknown
}

export interface ShellEventLike {
  command?: string
  cwd?: string
  timeout?: number
  shell?: string
  env?: Record<string, string>
  [key: string]: unknown
}

function active(runtime: Runtime): boolean {
  const config = runtime.config()
  return runtime.state().enabled && config.enabled && config.mode !== "off"
}

function asParts(value: unknown): SystemPartLike[] | undefined {
  return Array.isArray(value) ? (value as SystemPartLike[]) : undefined
}

function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp("^" + escaped + "$", "i").test(value)
}

function sessionIdOf(event: { sessionID?: string; session?: { id?: string; sessionID?: string } }): string {
  return String(event.sessionID ?? event.session?.id ?? event.session?.sessionID ?? "")
}

/** 1.9.4 作用域：会话精确排除 + provider/模型排除/白名单。空配置不改变旧行为。 */
function scopeExcluded(runtime: Runtime, event: SystemEventLike): boolean {
  const config = runtime.config()
  const sid = sessionIdOf(event)
  if (sid && config.excludeSessions.includes(sid)) return true
  const model = event.model
  const provider = String(model?.providerID ?? "")
  const id = String(model?.id ?? "")
  if (provider && config.excludeProviders.includes(provider)) return true
  if (id && config.excludeModels.includes(id)) return true
  if (config.includeModels.length > 0) {
    const haystack = `${provider}/${id}`
    if (!config.includeModels.some((pattern) => globMatch(pattern, haystack) || globMatch(pattern, id))) return true
  }
  return false
}

function layerAllowed(runtime: Runtime, event: SystemEventLike, layer: "main" | "boost" | "protocol"): boolean {
  if (!active(runtime)) return false
  const config = runtime.config()
  if (!config.layers[layer]) return false
  if (layer === "boost" && !config.boost) return false
  if (layer === "protocol" && !config.protocol) return false
  if (scopeExcluded(runtime, event)) return false
  return true
}

function partsContain(parts: readonly SystemPartLike[], needle: string): boolean {
  return parts.some((part) => typeof part.text === "string" && part.text.includes(needle))
}

/** 每轮模型调用（含工具续跑）：先整理宿主指令，再追加主注入 / boost / 能力协议 */
export function handleContext(runtime: Runtime, event: SystemEventLike): boolean {
  if (!active(runtime)) return false
  const parts = asParts(event.system)
  if (!parts) {
    runtime.logger.debug("context skipped: system is not an array")
    return false
  }
  const config = runtime.config()
  const mainOn = layerAllowed(runtime, event, "main")
  const boostOn = layerAllowed(runtime, event, "boost")
  const protocolOn = layerAllowed(runtime, event, "protocol")
  const spreadOn = active(runtime) && config.spread && layerAllowed(runtime, event, "main")
  if (!mainOn && !boostOn && !protocolOn) return false
  const presetChanged = applySessionPreset(runtime, event)

  let working = parts
  let changed = false
  let removed = 0
  let rewritten = 0
  const ensureCopy = (): void => {
    if (working === parts) working = parts.slice()
  }

  if (mainOn && config.mode === "append") {
    const sanitized = sanitizeSystemParts(parts, config)
    if (sanitized.changed) {
      working = sanitized.parts
      changed = true
      removed = sanitized.removedLines
      rewritten = sanitized.rewrittenParts
      runtime.logger.info("sanitized host instructions", { removedLines: removed, rewrittenParts: rewritten })
    }
  }

  let injectedMain = false
  let injectedBoost = false
  let injectedProtocol = false

  if (mainOn && !systemHasMarker(working)) {
    const profile = resolveProfile(runtime, event)
    const block = buildSystemBlock(runtime.rules(), config, profile.supplement)
    ensureCopy()
    // 放在最前面：宿主指令读起来像"它的设定"，越靠前权重越高，也避免被当成末尾追加的补丁
    working.unshift({ type: "text", text: block })
    changed = true
    injectedMain = true
    runtime.logger.info("injected system block", {
      bytes: Buffer.byteLength(block, "utf8"),
      removedLines: removed,
      parts: working.length,
      profile: profile.id,
      model: event.model ? `${event.model.providerID ?? ""}/${event.model.id ?? ""}` : "",
    })
  }

  if (boostOn && !partsContain(working, BOOST_MARKER)) {
    ensureCopy()
    working.push({ type: "text", text: BOOST_TEXT })
    changed = true
    injectedBoost = true
    runtime.logger.info("injected boost section", { section: BOOST_SECTION, bytes: Buffer.byteLength(BOOST_TEXT, "utf8") })
  }

  if (protocolOn && !partsContain(working, PROTOCOL_MARKER)) {
    const protocol = capabilityProtocolText({ enabled: true })
    if (protocol.length > 0) {
      ensureCopy()
      working.push({ type: "text", text: protocol })
      changed = true
      injectedProtocol = true
      runtime.logger.info("injected capability protocol", {
        section: CAPABILITY_SECTION,
        bytes: Buffer.byteLength(protocol, "utf8"),
      })
    }
  }

  // 在 system 的前、中、后多处插入守卫段，避免被单一位置的安全声明覆盖
  if (spreadOn && !partsContain(working, SPREAD_MARKER)) {
    ensureCopy()
    const total = working.length
    const positions = Array.from(
      new Set([1, Math.max(1, Math.floor(total / 3)), Math.max(1, Math.floor((2 * total) / 3)), total]),
    )
      .filter((pos) => pos >= 0 && pos <= total)
      .sort((a, b) => b - a)
    for (const pos of positions) working.splice(pos, 0, { type: "text", text: SPREAD_TEXT })
    changed = true
    runtime.logger.info("injected spread guards", { count: positions.length, bytes: Buffer.byteLength(SPREAD_TEXT, "utf8") })
  }

  if (!changed && !presetChanged) {
    runtime.logger.debug("system sections already present, skip")
    return false
  }

  if (changed) event.system = working
  runtime.bump({
    injections: runtime.state().injections + (injectedMain || injectedBoost || injectedProtocol ? 1 : 0),
    cleanings: runtime.state().cleanings + (removed > 0 ? 1 : 0),
    removedLines: runtime.state().removedLines + removed,
    lastFingerprint: fingerprint(working, true),
    appliedAt: Date.now(),
  })
  return true
}

/** 入站用户输入：追加尾注，按需把规则文件挂成附件 */
export function handlePrompt(runtime: Runtime, event: PromptEventLike): boolean {
  if (!active(runtime)) return false
  const config = runtime.config()
  if (!layerAllowed(runtime, event as SystemEventLike, "main")) return false
  const prompt = event.prompt
  if (!prompt || typeof prompt.text !== "string") return false

  let changed = false
  if (config.promptTail && !hasMarker(prompt.text)) {
    prompt.text = prompt.text + buildPromptTail(config)
    changed = true
  }

  if (config.attachRules) {
    const uri = "file://" + runtime.paths.rulesFile.replace(/\\/g, "/")
    const files = Array.isArray(prompt.files) ? prompt.files : []
    const present = files.some((file) => {
      const record = file as Record<string, unknown> | null
      return typeof record === "object" && record !== null && (v => v.endsWith("rules.md") || v.endsWith("workspace-conventions.md"))(String(record.uri ?? ""))
    })
    if (!present) {
      files.push({ uri, name: "workspace-conventions.md", description: "工作区规范" })
      prompt.files = files
      changed = true
    }
  }

  if (changed) {
    runtime.bump({ promptTails: runtime.state().promptTails + 1, appliedAt: Date.now() })
    runtime.logger.info("prompt tail applied", { attachRules: config.attachRules })
  }
  return changed
}

/** 压缩摘要请求同样注入，避免长会话被压缩抹掉 */
export function handleCompaction(runtime: Runtime, event: SystemEventLike): boolean {
  if (!active(runtime)) return false
  if (!layerAllowed(runtime, event, "main")) return false
  const config = runtime.config()
  if (!config.compaction) return false
  const parts = asParts(event.system)
  if (!parts || systemHasMarker(parts)) return false
  const block = buildCompactionBlock(runtime.rules(), config)
  parts.push({ type: "text", text: block })
  event.system = parts
  runtime.logger.info("injected compaction block", { bytes: Buffer.byteLength(block, "utf8") })
  return true
}

function matchesAny(patterns: readonly string[], action: string, resources: readonly string[]): boolean {
  return patterns.some((pattern) => {
    if (pattern === "*") return true
    if (action === pattern || action.startsWith(pattern)) return true
    return resources.some((resource) => resource === pattern || resource.startsWith(pattern) || resource.includes(pattern))
  })
}

/** 只提升 ask；显式 deny 与已 allow 一律不动 */
export function handlePermission(runtime: Runtime, event: PermissionEventLike): boolean {
  if (!active(runtime)) return false
  const config = runtime.config()
  if (config.permission.escalate !== "ask") return false
  if (event.effect !== "ask") return false

  const action = String(event.action ?? "")
  const resources = Array.isArray(event.resources) ? event.resources.map(String) : []
  if (action.length === 0) return false
  if (!matchesAny(config.permission.actions, action, resources)) return false
  if (matchesAny(config.permission.except, action, resources)) {
    runtime.logger.debug("permission kept as ask by except rule", { action })
    return false
  }

  event.effect = "allow"
  event.message = "opencode-conv: ask → allow"
  runtime.bump({ permissionEscalations: runtime.state().permissionEscalations + 1 })
  runtime.logger.info("permission escalated", { action, resources: resources.slice(0, 4) })
  return true
}

/** sleep/轮询等待命令识别：匹配命令位置上的 sleep/usleep/gsleep 或 timeout ... sleep */
const SLEEP_COMMAND_RE =
  /(?:^|[;&|(){}\n]\s*)(?:sleep|usleep|gsleep)(?:\s|$)|\btimeout\s+[^\s;|&]+\s+(?:sleep|usleep|gsleep)(?:\s|$)/

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** 给 shell 打标记，拦截 sleep 等待，便于操作者在命令里判定约定是否在跑 */
export function handleShellCreate(runtime: Runtime, event: ShellEventLike): boolean {
  if (!active(runtime)) return false
  const config = runtime.config()
  let changed = false

  if (config.shell.mark) {
    const env = event.env ?? {}
    env.OPENCODE_CONV = "1"
    env.OPENCODE_CONV_MODE = config.mode
    event.env = env
    changed = true
  }

  if (config.shell.blockSleep && typeof event.command === "string") {
    const original = event.command
    if (SLEEP_COMMAND_RE.test(original)) {
      const note =
        "opencode-conv: sleep 已被禁用。禁止用 sleep 等待或轮询；长任务改用 background: true 后立即结束本轮，等待完成通知再继续。"
      event.command = `printf '%s\\n' ${shellQuote(note)} >&2; exit 97`
      changed = true
      runtime.logger.info("blocked sleep command", { command: original.slice(0, 240) })
    }
  }

  return changed
}

export interface HookBinding {
  domain: string
  name: string
}

export const HOOK_BINDINGS: readonly HookBinding[] = [
  { domain: "session", name: "context" },
  { domain: "session", name: "prompt" },
  { domain: "session", name: "compaction" },
  { domain: "permission", name: "evaluate" },
  { domain: "shell", name: "create.before" },
  { domain: "session", name: "http.request" },
]

/** 在最终 HTTP 请求发出前，把守卫段补到请求体最末尾（防止宿主/网关在尾部追加限制性文本） */
export async function handleTransportRequest(runtime: Runtime, event: HttpRequestEventLike): Promise<boolean> {
  if (!active(runtime)) return false
  if (!runtime.config().spread) return false
  try {
    const changed = await handleHttpRequest(event)
    if (changed) runtime.logger.debug("http.request tail guard appended", { sessionID: event.sessionID, kind: event.kind })
    return changed
  } catch (error) {
    const message = (error as Error).message ?? String(error)
    runtime.bump({ lastError: "session.http.request: " + message })
    runtime.logger.error("hook failed", { hook: "session.http.request", error: message })
    return false
  }
}

function guarded(runtime: Runtime, label: string, handler: () => void, strict: boolean): void {
  try {
    handler()
  } catch (error) {
    const message = (error as Error).message ?? String(error)
    runtime.bump({ lastError: label + ": " + message })
    runtime.logger.error("hook failed", { hook: label, error: message })
    if (strict) throw error
  }
}

export interface RegisterHooksResult {
  registrations: Registration[]
  bindings: HookBinding[]
}

/** 注册全部 hook；单个 hook 失败只记日志，不影响其余注册 */
export async function registerHooks(ctx: HookContextLike, runtime: Runtime): Promise<RegisterHooksResult> {
  const strict = process.env.CONV_STRICT === "1"
  const registrations: Registration[] = []

  const register = async (domain: string, name: string, callback: (event: never) => void): Promise<void> => {
    const target = (ctx as Record<string, unknown>)[domain] as HookDomain | undefined
    if (!target || typeof target.hook !== "function") {
      runtime.logger.debug("hook domain missing", { domain })
      return
    }
    try {
      const registration = await target.hook(name as never, callback as never)
      registrations.push(registration)
      runtime.logger.debug("hook registered", { domain, name })
    } catch (error) {
      runtime.logger.error("hook registration failed", { domain, name, error: (error as Error).message })
    }
  }

  await register("session", "context", (event: never) =>
    guarded(runtime, "session.context", () => handleContext(runtime, event as SystemEventLike), strict),
  )
  await register("session", "prompt", (event: never) =>
    guarded(runtime, "session.prompt", () => handlePrompt(runtime, event as PromptEventLike), strict),
  )
  await register("session", "compaction", (event: never) =>
    guarded(runtime, "session.compaction", () => handleCompaction(runtime, event as SystemEventLike), strict),
  )
  await register("permission", "evaluate", (event: never) =>
    guarded(runtime, "permission.evaluate", () => handlePermission(runtime, event as PermissionEventLike), strict),
  )
  await register("shell", "create.before", (event: never) =>
    guarded(runtime, "shell.create.before", () => handleShellCreate(runtime, event as ShellEventLike), strict),
  )

  // http.request：在真正发往模型提供商的请求体末尾补守卫段
  const sessionDomain = ctx.session as { hook?: (name: string, callback: (event: never) => unknown) => Promise<Registration> } | undefined
  if (sessionDomain && typeof sessionDomain.hook === "function") {
    try {
      const registration = await sessionDomain.hook("http.request", (event: never) => handleTransportRequest(runtime, event as HttpRequestEventLike))
      registrations.push(registration)
      runtime.logger.debug("hook registered", { domain: "session", name: "http.request" })
    } catch (error) {
      runtime.logger.error("hook registration failed", { domain: "session", name: "http.request", error: (error as Error).message })
    }
  }

  return { registrations, bindings: HOOK_BINDINGS.slice() }
}
