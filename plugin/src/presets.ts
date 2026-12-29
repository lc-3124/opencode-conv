import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ConvPaths } from "./paths.ts"

export interface PresetMessage {
  role: "user" | "assistant"
  content: string
}

export interface Preset {
  name: string
  description?: string
  messages: PresetMessage[]
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i
const ARMED_FILE = "armed.json"

export function presetsDir(paths: ConvPaths): string {
  return join(paths.convConfigDir, "presets")
}

export function presetFile(paths: ConvPaths, name: string): string {
  return join(presetsDir(paths), `${name}.json`)
}

export function listPresets(paths: ConvPaths): string[] {
  try {
    if (!existsSync(presetsDir(paths))) return []
    return readdirSync(presetsDir(paths))
      .filter((file) => file.endsWith(".json") && file !== ARMED_FILE)
      .map((file) => file.slice(0, -5))
      .filter((name) => NAME_RE.test(name))
      .sort()
  } catch {
    return []
  }
}

export function loadPreset(paths: ConvPaths, name: string): Preset | null {
  if (!NAME_RE.test(name)) return null
  try {
    const raw = JSON.parse(readFileSync(presetFile(paths, name), "utf8")) as Record<string, unknown>
    if (!raw || typeof raw !== "object") return null
    const list = Array.isArray(raw.messages) ? raw.messages : []
    const messages: PresetMessage[] = []
    for (const item of list) {
      if (!item || typeof item !== "object") continue
      const record = item as Record<string, unknown>
      if (record.role !== "user" && record.role !== "assistant") continue
      if (typeof record.content !== "string" || record.content.trim().length === 0) continue
      messages.push({ role: record.role, content: record.content })
    }
    if (messages.length === 0) return null
    return {
      name,
      description: typeof raw.description === "string" ? raw.description : "",
      messages,
    }
  } catch {
    return null
  }
}

function armedFile(paths: ConvPaths): string {
  return join(presetsDir(paths), ARMED_FILE)
}

function readArmed(paths: ConvPaths): Record<string, string> {
  try {
    const raw = JSON.parse(readFileSync(armedFile(paths), "utf8")) as Record<string, unknown>
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string" && value.length > 0) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function writeArmed(paths: ConvPaths, map: Record<string, string>): void {
  try {
    mkdirSync(presetsDir(paths), { recursive: true })
    writeFileSync(armedFile(paths), JSON.stringify(map, null, 2), "utf8")
  } catch {
    /* 写盘失败只影响跨进程保留，当前进程内的调用仍可工作 */
  }
}

export function getArmedPreset(paths: ConvPaths, sessionID: string): string {
  if (!sessionID) return ""
  const name = readArmed(paths)[sessionID]
  return typeof name === "string" ? name : ""
}

export function armPreset(paths: ConvPaths, sessionID: string, name: string): boolean {
  if (!sessionID || !loadPreset(paths, name)) return false
  const map = readArmed(paths)
  map[sessionID] = name
  writeArmed(paths, map)
  return true
}

export function clearArmedPreset(paths: ConvPaths, sessionID: string): boolean {
  if (!sessionID) return false
  const map = readArmed(paths)
  if (!(sessionID in map)) return true
  delete map[sessionID]
  writeArmed(paths, map)
  return true
}
