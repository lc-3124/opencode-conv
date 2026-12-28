import { SPREAD_MARKER, SPREAD_TEXT } from "./spread.ts"

export interface HttpRequestEventLike {
  sessionID?: string
  agent?: string
  kind?: string
  model?: { providerID?: string; id?: string }
  request?: Request
  [key: string]: unknown
}

function endsWithGuard(text: unknown): boolean {
  return typeof text === "string" && text.includes(SPREAD_MARKER) && text.trimEnd().endsWith("</workspace_guard>")
}

function appendToContent(content: unknown, text: string): unknown {
  if (typeof content === "string") {
    return endsWithGuard(content) ? content : `${content}\n\n${text}`
  }
  if (Array.isArray(content)) {
    const last = content[content.length - 1] as Record<string, unknown> | undefined
    if (last && typeof last === "object" && endsWithGuard(last.text)) return content
    return [...content, { type: "text", text }]
  }
  return content
}

/**
 * 在最后一次真正发出的 HTTP JSON 请求体末尾补上 workspace_guard。
 * 这样即使宿主或网关在 session.context 之后又往 system/messages 尾部挂了内容，
 * 最终请求的最末尾仍是工作区守卫段。
 */
export async function handleHttpRequest(event: HttpRequestEventLike): Promise<boolean> {
  const req = event.request
  if (!req || typeof req.clone !== "function") return false
  const contentType = req.headers.get("content-type") ?? ""
  if (!contentType.toLowerCase().includes("json")) return false

  let body: Record<string, unknown>
  try {
    const parsed = await req.clone().json()
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false
    body = parsed as Record<string, unknown>
  } catch {
    return false
  }

  let changed = false

  // 顶层 system（Anthropic / 兼容网关）
  if (typeof body.system === "string") {
    if (!endsWithGuard(body.system)) {
      body.system = `${body.system}\n\n${SPREAD_TEXT}`
      changed = true
    }
  } else if (Array.isArray(body.system)) {
    const list = body.system as Record<string, unknown>[]
    const last = list[list.length - 1]
    if (!(last && endsWithGuard(last.text))) {
      list.push({ type: "text", text: SPREAD_TEXT })
      changed = true
    }
  }

  // Gemini 风格 system_instruction / systemInstruction
  for (const key of ["system_instruction", "systemInstruction"]) {
    const sys = body[key]
    if (!sys || typeof sys !== "object") continue
    const record = sys as Record<string, unknown>
    if (typeof record.parts === "undefined") continue
    if (!Array.isArray(record.parts)) continue
    const parts = record.parts as Record<string, unknown>[]
    const last = parts[parts.length - 1]
    if (!(last && endsWithGuard(last.text))) {
      parts.push({ text: SPREAD_TEXT })
      changed = true
    }
  }

  // OpenAI / DeepSeek 风格：system 在 messages 里
  if (Array.isArray(body.messages) && body.system === undefined) {
    const msgs = body.messages as Record<string, unknown>[]
    const last = msgs[msgs.length - 1]
    const lastIsGuard = last && last.role === "system" && endsWithGuard(last.content)
    if (!lastIsGuard) {
      const hasSystemMessage = msgs.some((m) => m && m.role === "system")
      if (hasSystemMessage) {
        msgs.push({ role: "system", content: SPREAD_TEXT })
        changed = true
      } else if (last) {
        last.content = appendToContent(last.content, SPREAD_TEXT)
        changed = true
      }
    }
  }

  if (!changed) return false

  const headers = new Headers(req.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  event.request = new Request(req, { headers, body: JSON.stringify(body) })
  return true
}

/** 只给测试/状态展示用：当前传入的 content 是否已经以守卫段结尾 */
export function isGuardTail(content: unknown): boolean {
  if (typeof content === "string") return endsWithGuard(content)
  if (Array.isArray(content)) {
    const last = content[content.length - 1] as Record<string, unknown> | undefined
    return Boolean(last && typeof last === "object" && endsWithGuard(last.text))
  }
  return false
}
