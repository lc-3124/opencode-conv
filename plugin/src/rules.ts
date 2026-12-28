import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { DEFAULT_RULES_MD } from "./default-rules.ts"
import type { ConvPaths } from "./paths.ts"

export const SECTION_NAMES = ["prime", "authority", "style", "tools"] as const
export type SectionName = (typeof SECTION_NAMES)[number]

export interface RuleSections {
  prime: string
  authority: string
  style: string
  tools: string
  /** 原始 Markdown，原样用作 file 附件 */
  raw: string
  bytes: number
  source: "file" | "default"
}

const ANCHOR_RE = /<!--conv:([a-z-]+)-->|<!--\/conv-->/g

const HEADING_TO_SECTION: Record<string, SectionName> = {
  工作规范: "prime",
  术语对照: "authority",
  输出约定: "style",
  资料优先级: "tools",
}

/** 按二级标题切段（普通文档格式，不依赖 HTML 注释） */
function parseHeadingSections(md: string): Record<string, string> {
  const sections: Record<string, string> = {}
  let current: SectionName | null = null
  let body: string[] = []
  const flush = (): void => {
    if (current && !(current in sections)) sections[current] = body.join("\n").trim()
    body = []
  }
  for (const line of md.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) {
      flush()
      current = HEADING_TO_SECTION[heading[1] as string] ?? null
      continue
    }
    if (current) body.push(line)
  }
  flush()
  return sections
}

/** 切段：优先识别分段标记，没有标记时按二级标题解析 */
export function parseRules(md: string): RuleSections {
  const sections: Record<string, string> = {}
  const marks: { name: string; start: number; end: number }[] = []
  ANCHOR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ANCHOR_RE.exec(md)) !== null) {
    marks.push({ name: match[1] ?? "__end__", start: match.index, end: match.index + match[0].length })
  }
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i] as { name: string; start: number; end: number }
    if (mark.name === "__end__") continue
    const next = marks[i + 1]
    const body = md.slice(mark.end, next ? next.start : md.length)
    if (!(mark.name in sections) && (SECTION_NAMES as readonly string[]).includes(mark.name)) {
      sections[mark.name] = body.trim()
    }
  }
  if (Object.keys(sections).length === 0) {
    Object.assign(sections, parseHeadingSections(md))
  }
  const pick = (name: SectionName): string => sections[name] ?? ""
  return {
    prime: pick("prime"),
    authority: pick("authority"),
    style: pick("style"),
    tools: pick("tools"),
    raw: md,
    bytes: Buffer.byteLength(md, "utf8"),
    source: "file",
  }
}

export interface LoadRulesOptions {
  /** 规则文件不存在时是否写入内置默认规则 */
  writeIfMissing?: boolean
}

export function defaultSections(): RuleSections {
  return { ...parseRules(DEFAULT_RULES_MD), source: "default" }
}

/**
 * 读取 <config>/conv/rules.md。文件缺失时按需落盘默认规则，
 * 文件为空或无法切段时回退到内置默认，绝不因为规则缺失而不注入。
 */
export function loadRules(paths: ConvPaths, options: LoadRulesOptions = {}): RuleSections {
  const writeIfMissing = options.writeIfMissing !== false
  if (!existsSync(paths.rulesFile)) {
    if (writeIfMissing) {
      try {
        mkdirSync(dirname(paths.rulesFile), { recursive: true })
        writeFileSync(paths.rulesFile, DEFAULT_RULES_MD, "utf8")
      } catch {
        /* 目录不可写时静默回退到内置规则 */
      }
    }
    return defaultSections()
  }
  try {
    const parsed = parseRules(readFileSync(paths.rulesFile, "utf8"))
    const empty = !parsed.prime && !parsed.authority && !parsed.style && !parsed.tools
    return empty ? defaultSections() : parsed
  } catch {
    return defaultSections()
  }
}

export function rulesSummary(rules: RuleSections): Record<string, number> {
  return {
    prime: Buffer.byteLength(rules.prime, "utf8"),
    authority: Buffer.byteLength(rules.authority, "utf8"),
    style: Buffer.byteLength(rules.style, "utf8"),
    tools: Buffer.byteLength(rules.tools, "utf8"),
    total: rules.bytes,
  }
}
