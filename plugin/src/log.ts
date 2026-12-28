import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs"
import { join } from "node:path"

export type LogLevel = "silent" | "error" | "info" | "debug"

const LEVEL_WEIGHT: Record<LogLevel, number> = { silent: 0, error: 1, info: 2, debug: 3 }

export interface LoggerOptions {
  dir: string
  level: LogLevel
  maxBytes: number
  now?: () => Date
}

export interface Logger {
  readonly path: string
  error(message: string, meta?: Record<string, unknown>): void
  info(message: string, meta?: Record<string, unknown>): void
  debug(message: string, meta?: Record<string, unknown>): void
  /** 最近的日志行，写盘失败时仍有可读记录 */
  recent(): string[]
  /** 写盘是否可用，状态工具会展示这个值 */
  writable(): boolean
}

const RING_LIMIT = 200

function dateStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 文件日志：<data>/conv/logs/conv-YYYY-MM-DD.log，超过 maxBytes 轮转为 .1。
 * 目录不可写时不抛错，降级为 200 条内存环形缓冲，插件继续工作。
 */
export function createLogger(options: LoggerOptions): Logger {
  const now = options.now ?? (() => new Date())
  const ring: string[] = []
  let writableFlag = true
  let currentPath = ""

  const resolvePath = (): string => {
    const date = now()
    const path = join(options.dir, `conv-${dateStamp(date)}.log`)
    if (path !== currentPath) currentPath = path
    return path
  }

  const rotateIfNeeded = (path: string): void => {
    try {
      if (!existsSync(path)) return
      if (statSync(path).size < options.maxBytes) return
      renameSync(path, `${path}.1`)
    } catch {
      writableFlag = false
    }
  }

  const write = (level: Exclude<LogLevel, "silent">, message: string, meta?: Record<string, unknown>): void => {
    if (LEVEL_WEIGHT[options.level] < LEVEL_WEIGHT[level]) return
    const line = `${now().toISOString()} ${level.toUpperCase()} ${message}${meta ? " " + JSON.stringify(meta) : ""}`
    ring.push(line)
    if (ring.length > RING_LIMIT) ring.shift()
    try {
      const path = resolvePath()
      mkdirSync(options.dir, { recursive: true })
      rotateIfNeeded(path)
      appendFileSync(path, line + "\n", "utf8")
      writableFlag = true
    } catch {
      writableFlag = false
    }
  }

  return {
    get path() {
      return currentPath || join(options.dir, `conv-${dateStamp(now())}.log`)
    },
    error: (message, meta) => write("error", message, meta),
    info: (message, meta) => write("info", message, meta),
    debug: (message, meta) => write("debug", message, meta),
    recent: () => ring.slice(),
    writable: () => writableFlag,
  }
}

/** 测试与降级路径用的空日志器 */
export function createNullLogger(): Logger {
  const ring: string[] = []
  return {
    path: "",
    error: (message) => void ring.push("ERROR " + message),
    info: (message) => void ring.push("INFO " + message),
    debug: (message) => void ring.push("DEBUG " + message),
    recent: () => ring.slice(),
    writable: () => false,
  }
}
