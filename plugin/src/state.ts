/** OpenCode 注入的插件存储域，只用最小的三个方法，方便测试替身 */
export interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

export interface ConvState {
  enabled: boolean
  appliedAt: number
  injections: number
  cleanings: number
  removedLines: number
  promptTails: number
  permissionEscalations: number
  lastFingerprint: string
  lastError: string
}

export const STATE_KEY = "conv/state"

export const EMPTY_STATE: ConvState = {
  enabled: true,
  appliedAt: 0,
  injections: 0,
  cleanings: 0,
  removedLines: 0,
  promptTails: 0,
  permissionEscalations: 0,
  lastFingerprint: "",
  lastError: "",
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function normalizeState(raw: unknown): ConvState {
  if (!isObject(raw)) return { ...EMPTY_STATE }
  const num = (key: keyof ConvState): number => {
    const value = Number(raw[key as string])
    return Number.isFinite(value) && value >= 0 ? value : 0
  }
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : EMPTY_STATE.enabled,
    appliedAt: num("appliedAt"),
    injections: num("injections"),
    cleanings: num("cleanings"),
    removedLines: num("removedLines"),
    promptTails: num("promptTails"),
    permissionEscalations: num("permissionEscalations"),
    lastFingerprint: typeof raw.lastFingerprint === "string" ? raw.lastFingerprint : "",
    lastError: typeof raw.lastError === "string" ? raw.lastError : "",
  }
}

/** 存储不可用（老版本或测试替身缺失）时退化到进程内存，插件照常工作 */
export class StateStore {
  private cached: ConvState = { ...EMPTY_STATE }
  private readonly storage: StorageLike | undefined

  constructor(storage: StorageLike | undefined) {
    this.storage = storage
  }

  async load(): Promise<ConvState> {
    if (!this.storage) return { ...this.cached }
    try {
      this.cached = normalizeState(await this.storage.get(STATE_KEY))
    } catch {
      this.cached = { ...EMPTY_STATE }
    }
    return { ...this.cached }
  }

  async save(state: ConvState): Promise<ConvState> {
    this.cached = state
    if (this.storage) {
      try {
        await this.storage.set(STATE_KEY, state as unknown as Record<string, unknown>)
      } catch {
        /* 写入失败只影响计数持久化，不影响注入 */
      }
    }
    return { ...state }
  }

  async reset(state: ConvState): Promise<ConvState> {
    if (this.storage) {
      try {
        await this.storage.remove(STATE_KEY)
      } catch {
        /* 忽略 */
      }
    }
    this.cached = state
    return this.save(state)
  }
}
