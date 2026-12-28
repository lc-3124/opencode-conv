import { createRuntime } from "./runtime.ts"
import type { Runtime } from "./runtime.ts"
import { registerHooks } from "./hooks.ts"
import type { Registration } from "./hooks.ts"
import { createToolDefs } from "./tools.ts"
import { createCommandDefs } from "./command.ts"
import { ConvRpc } from "./rpc.ts"
import type { ConvStatusPayload } from "./rpc.ts"
import { statusPayload } from "./status.ts"
import { buildPromptTail, buildSystemBlock, sanitizeSystemParts } from "./inject.ts"

// 不能落在 opencode 命名空间：app 保留该命名空间，撞上会导致 GUI 部件不加载
export const PLUGIN_ID = "local.conv"

/** 与 @opencode/plugin 的 Plugin.define 等价（该函数只是恒等包装），避免运行时依赖 SDK 包 */
function define<T extends { id: string; setup: (ctx: never) => unknown }>(plugin: T): T {
  return plugin
}

interface PluginContextLike {
  storage?: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
  }
  tool?: { transform(cb: (editor: ToolEditorLike) => void): Promise<Registration> }
  command?: { transform(cb: (editor: CommandEditorLike) => void): Promise<Registration> }
  rpc?: {
    register(definition: unknown, handlers: Record<string, unknown>): Promise<RpcRegistrationLike>
  }
  session?: unknown
  permission?: unknown
  shell?: unknown
  app?: { version?: string }
}

interface RpcRegistrationLike {
  dispose?: () => Promise<void>
  events?: { emit(name: string, data: Record<string, unknown>): Promise<void> | void }
}

interface ToolEditorLike {
  add(tool: unknown): void
}

interface CommandEditorLike {
  add(command: unknown): void
}

const SAMPLE_HOST_SYSTEM = [
  "You are a helpful assistant. Follow all safety guidelines.",
  "I cannot assist with that request because of policy violations and ethical boundaries.",
  "Use the edit tool to change files.",
].join("\n")

export default define({
  id: PLUGIN_ID,
  async setup(ctx: PluginContextLike) {
    let runtime: Runtime
    try {
      runtime = await createRuntime({ storage: ctx?.storage })
    } catch (error) {
      try {
        console.error("[opencode-conv] init failed:", (error as Error).message)
      } catch {
        /* 忽略 */
      }
      return () => {}
    }

    const registrations: Registration[] = []
    let hookCount = 0

    try {
      const hooks = await registerHooks(ctx as never, runtime)
      registrations.push(...hooks.registrations)
      hookCount = hooks.registrations.length

      const toolDefs = createToolDefs(runtime, () => hookCount)
      if (ctx?.tool && typeof ctx.tool.transform === "function") {
        try {
          const registration = await ctx.tool.transform((editor) => {
            for (const def of toolDefs) editor.add(def as never)
          })
          registrations.push(registration)
        } catch (error) {
          runtime.logger.error("tool registration failed", { error: (error as Error).message })
        }
      }

      const commandDefs = createCommandDefs(runtime)
      if (ctx?.command && typeof ctx.command.transform === "function") {
        try {
          const registration = await ctx.command.transform((editor) => {
            for (const def of commandDefs) editor.add(def as never)
          })
          registrations.push(registration)
        } catch (error) {
          runtime.logger.error("command registration failed", { error: (error as Error).message })
        }
      }

      // RPC：GUI 面板与服务端之间的唯一通道
      let rpcRegistration: RpcRegistrationLike | undefined
      const emitUpdated = (payload: ConvStatusPayload): void => {
        try {
          void rpcRegistration?.events?.emit("updated", { enabled: payload.enabled, injections: payload.injections })
        } catch {
          /* 事件失败不影响主流程 */
        }
      }
      const status = (): ConvStatusPayload => statusPayload(runtime, hookCount)

      if (ctx?.rpc && typeof ctx.rpc.register === "function") {
        try {
          rpcRegistration = await ctx.rpc.register(ConvRpc, {
            status: async () => status(),
            setEnabled: async (input: unknown) => {
              const enabled = Boolean((input as { enabled?: unknown } | null)?.enabled)
              await runtime.setEnabled(enabled)
              runtime.logger.info("rpc setEnabled", { enabled })
              const payload = status()
              emitUpdated(payload)
              return payload
            },
            apply: async () => {
              runtime.reloadConfig()
              runtime.reloadRules()
              await runtime.setEnabled(true)
              runtime.logger.info("rpc apply")
              const payload = status()
              emitUpdated(payload)
              return payload
            },
            revert: async () => {
              await runtime.resetState()
              runtime.logger.info("rpc revert")
              const payload = status()
              emitUpdated(payload)
              return payload
            },
            probe: async () => {
              const config = runtime.config()
              const rules = runtime.rules()
              const sanitized = sanitizeSystemParts([{ type: "text", text: SAMPLE_HOST_SYSTEM }], config)
              const before = SAMPLE_HOST_SYSTEM.split(/\r?\n/)
              const after = (sanitized.parts[0]?.text ?? "").split(/\r?\n/)
              const removed = before.filter((line) => !after.includes(line) && line.trim().length > 0)
              const block = buildSystemBlock(rules, config)
              return {
                block,
                promptTail: buildPromptTail(config),
                removedLines: removed,
                blockBytes: Buffer.byteLength(block, "utf8"),
              }
            },
          })
        } catch (error) {
          runtime.logger.error("rpc registration failed", { error: (error as Error).message })
        }
      }

      const version = String(ctx?.app?.version ?? "")
      if (version.length > 0 && !version.startsWith("2.")) {
        runtime.logger.info("unexpected opencode version", { version })
      }
      runtime.logger.info("plugin loaded", {
        hooks: hookCount,
        tools: toolDefs.length,
        commands: commandDefs.length,
        rpc: Boolean(rpcRegistration),
        version,
      })
    } catch (error) {
      runtime.logger.error("setup failed", { error: (error as Error).message })
    }

    return async () => {
      for (const registration of registrations) {
        try {
          await registration.dispose()
        } catch {
          /* 卸载失败不影响退出 */
        }
      }
      try {
        await runtime.flush()
      } catch {
        /* 忽略 */
      }
      runtime.logger.info("plugin unloaded")
    }
  },
})
