import { homedir } from "node:os"
import { join } from "node:path"

/**
 * 所有路径都在一处解析，安装器与运行时共用，避免两边各算一套。
 * OPENCODE_CONV_HOME 会把整棵目录树重定向到指定根，用于验收与沙箱测试。
 */
export interface ConvPaths {
  /** OpenCode 用户配置目录，例如 ~/.config/opencode */
  readonly configRoot: string
  /** 插件在配置目录下的安装位置 */
  readonly pluginDir: string
  /** 约定自己的配置目录：<configRoot>/conv */
  readonly convConfigDir: string
  readonly configFile: string
  readonly rulesFile: string
  /** 运行态目录：日志与被改写的缓存 */
  readonly dataDir: string
  readonly logDir: string
}

export function resolvePaths(env: Record<string, string | undefined> = process.env): ConvPaths {
  const override = env.OPENCODE_CONV_HOME
  const home = override && override.length > 0 ? override : homedir()
  const xdgConfig = env.XDG_CONFIG_HOME
  const configRoot = join(xdgConfig && xdgConfig.length > 0 ? xdgConfig : join(home, ".config"), "opencode")
  const convConfigDir = join(configRoot, "conv")
  const dataDir = join(override ?? join(home, ".local", "share"), "opencode", "conv")
  return {
    configRoot,
    pluginDir: join(configRoot, "plugins", "opencode-conv"),
    convConfigDir,
    configFile: join(convConfigDir, "config.jsonc"),
    rulesFile: join(convConfigDir, "rules.md"),
    dataDir,
    logDir: join(dataDir, "logs"),
  }
}
