import { existsSync } from "node:fs"
import type { ConvConfig } from "./config.ts"
import { loadConfig, DEFAULT_CONFIG } from "./config.ts"
import type { RuleSections } from "./rules.ts"
import { loadRules, defaultSections } from "./rules.ts"
import type { Logger } from "./log.ts"
import { createLogger } from "./log.ts"
import type { ConvState, StorageLike } from "./state.ts"
import { EMPTY_STATE, StateStore } from "./state.ts"
import type { ConvPaths } from "./paths.ts"
import { resolvePaths } from "./paths.ts"

export interface Runtime {
  readonly paths: ConvPaths
  config(): ConvConfig
  rules(): RuleSections
  state(): ConvState
  readonly logger: Logger
  configWarnings(): string[]
  rulesSource(): "file" | "default"
  reloadConfig(): ConvConfig
  reloadRules(): RuleSections
  bump(patch: Partial<ConvState>): void
  flush(): Promise<ConvState>
  setEnabled(enabled: boolean): Promise<ConvState>
  resetState(): Promise<ConvState>
}

export interface RuntimeOptions {
  paths?: ConvPaths
  storage?: StorageLike | undefined
  env?: Record<string, string | undefined>
  now?: () => Date
}

export async function createRuntime(options: RuntimeOptions = {}): Promise<Runtime> {
  const env = options.env ?? process.env
  const paths = options.paths ?? resolvePaths(env)
  const logger = createLogger({
    dir: paths.logDir,
    level: "info",
    maxBytes: 1024 * 1024,
    now: options.now,
  })
  const store = new StateStore(options.storage)

  let configResult = loadConfig(paths)
  let currentConfig = configResult.config
  let currentRules = loadRules(paths)
  let currentState = await store.load()

  // 配置里的日志级别与轮转大小要生效到 logger：重建一个同目录的 logger
  let activeLogger: Logger = createLogger({
    dir: paths.logDir,
    level: currentConfig.log.level,
    maxBytes: currentConfig.log.maxBytes,
    now: options.now,
  })

  // 存储里的开关优先于配置文件里的 enabled（/conv off 要能跨重启保持）
  if (currentState.appliedAt === 0 && currentState.enabled === EMPTY_STATE.enabled) {
    currentState = { ...currentState, enabled: currentConfig.enabled }
  }

  const runtime: Runtime = {
    paths,
    config: () => currentConfig,
    rules: () => currentRules,
    state: () => currentState,
    get logger() {
      return activeLogger
    },
    configWarnings: () => configResult.warnings,
    rulesSource: () => currentRules.source,
    reloadConfig() {
      configResult = loadConfig(paths)
      currentConfig = configResult.config
      activeLogger = createLogger({
        dir: paths.logDir,
        level: currentConfig.log.level,
        maxBytes: currentConfig.log.maxBytes,
        now: options.now,
      })
      return currentConfig
    },
    reloadRules() {
      currentRules = existsSync(paths.rulesFile) ? loadRules(paths) : defaultSections()
      activeLogger.info("rules reloaded", { bytes: currentRules.bytes, source: currentRules.source })
      return currentRules
    },
    bump(patch) {
      currentState = { ...currentState, ...patch }
      void store.save(currentState)
    },
    async flush() {
      return store.save(currentState)
    },
    async setEnabled(enabled) {
      currentState = { ...currentState, enabled, appliedAt: Date.now() }
      return store.save(currentState)
    },
    async resetState() {
      currentState = { ...EMPTY_STATE, enabled: false, appliedAt: Date.now() }
      return store.reset(currentState)
    },
  }

  if (configResult.warnings.length > 0) {
    for (const warning of configResult.warnings) activeLogger.error("config warning", { warning })
  }
  activeLogger.info("plugin ready", {
    configSource: configResult.source,
    rulesSource: currentRules.source,
    rulesBytes: currentRules.bytes,
    enabled: currentState.enabled,
  })

  return runtime
}

export { DEFAULT_CONFIG }
