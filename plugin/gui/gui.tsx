/**
 * opencode-conv 的桌面端界面：会话右侧面板 + 设置页。
 *
 * 关键约束（实测得出）：本文件在「主进程」和「窗口进程」各执行一次。
 * 主进程的 @opencode/plugin/gui 只导出 Contract / Ipc / MenubarItem / Plugin / Registry / Store，
 * 没有 Panel / SettingsPage / Command —— 那些只在窗口进程存在。
 *
 * 因此：
 * - 顶层只能解构 Plugin（两侧都有）。
 * - Panel / SettingsPage / Command 必须在 setup() 内部取，主进程根本不调 setup。
 * - 顶层也不能执行任何用到 Solid 运行时的代码。
 */
import { Plugin } from "@opencode/plugin/gui"

const T = {
  en: {
    title: "约定",
    "panel.title": "约定",
    "panel.enable": "启用约定",
    "panel.reload": "重新载入",
    "panel.probe": "预览输出",
    "panel.revert": "关闭并清空",
    "panel.injections": "应用次数",
    "panel.cleanings": "整理次数",
    "panel.removed": "精简行数",
    "panel.tails": "尾注次数",
    "panel.escalations": "权限放行",
    "panel.rules": "规则字节",
    "panel.mode": "模式",
    "panel.profile": "模型族",
    "panel.log": "日志",
    "panel.probeResult": "探测结果",
    "panel.loading": "读取中…",
    "panel.error": "无法连接服务端",
    "command.open": "打开约定面板",
    "settings.title": "约定插件",
    "settings.description": "整理宿主提示模板，注入工作区约定，按模型族适配输出风格。",
    "settings.section": "运行状态",
    "settings.enable": "启用约定",
    "settings.enable.description": "关闭后 hook 仍注册但空转，不再应用或整理。",
    "settings.profiles": "按模型族自动补强",
    "settings.profiles.description": "识别 DeepSeek / Claude / GPT / Gemini / 国产模型，追加针对性补强段。",
    "settings.stats": "统计",
  },
}

export default Plugin.define({
  i18n: T,
  setup(ctx) {
    // 只在窗口进程解构，主进程不执行这里
    const gui = require("@opencode/plugin/gui")
    const { Panel, SettingsPage, Command } = gui
    const solid = require("solid-js")
    const { createSignal, onMount, Show, For } = solid

    const ui = ctx.ui
    const rpc = () => ctx.client.rpc(ctx.rpcContract)

    const [status, setStatus] = createSignal(undefined)
    const [error, setError] = createSignal("")
    const [busy, setBusy] = createSignal(false)
    const [probe, setProbe] = createSignal("")

    const refresh = async () => {
      try {
        setStatus(await rpc().status({}))
        setError("")
      } catch (cause) {
        setError(String((cause && cause.message) || cause))
      }
    }

    const act = async (name) => {
      setBusy(true)
      try {
        if (name === "probe") {
          const result = await rpc().probe({})
          setProbe(result.block)
        } else {
          setStatus(await rpc()[name]({}))
          if (name === "revert") setProbe("")
        }
        setError("")
      } catch (cause) {
        setError(String((cause && cause.message) || cause))
      } finally {
        setBusy(false)
      }
    }

    const toggle = async (enabled) => {
      setBusy(true)
      try {
        setStatus(await rpc().setEnabled({ enabled }))
        setError("")
      } catch (cause) {
        setError(String((cause && cause.message) || cause))
      } finally {
        setBusy(false)
      }
    }

    const row = (label, value) => {
      const div = document.createElement("div")
      div.style.display = "flex"
      div.style.justifyContent = "space-between"
      div.style.padding = "4px 0"
      div.style.fontSize = "12px"
      const a = document.createElement("span")
      a.style.opacity = "0.65"
      a.textContent = label
      const b = document.createElement("span")
      b.style.fontVariantNumeric = "tabular-nums"
      b.textContent = String(value)
      div.appendChild(a)
      div.appendChild(b)
      return div
    }

    function renderPanel() {
      onMount(() => void refresh())
      const root = document.createElement("div")
      root.style.padding = "12px"
      root.style.display = "flex"
      root.style.flexDirection = "column"
      root.style.gap = "10px"
      root.style.height = "100%"
      root.style.overflowY = "auto"
      const paint = () => {
        root.innerHTML = ""
        const head = document.createElement("div")
        head.style.display = "flex"
        head.style.alignItems = "center"
        head.style.justifyContent = "space-between"
        const title = document.createElement("strong")
        title.style.fontSize = "13px"
        title.textContent = ctx.t("panel.title")
        head.appendChild(title)
        root.appendChild(head)

        if (error()) {
          const e = document.createElement("div")
          e.style.fontSize = "11px"
          e.style.color = "#d33"
          e.textContent = ctx.t("panel.error") + "：" + error()
          root.appendChild(e)
        }
        const cur = status()
        if (!cur) {
          const l = document.createElement("div")
          l.style.fontSize = "12px"
          l.style.opacity = "0.6"
          l.textContent = ctx.t("panel.loading")
          root.appendChild(l)
          return
        }
        const toggleBtn = document.createElement("button")
        toggleBtn.textContent = cur.enabled ? "已启用" : "已关闭"
        toggleBtn.style.fontSize = "11px"
        toggleBtn.style.padding = "2px 8px"
        toggleBtn.style.cursor = "pointer"
        toggleBtn.onclick = () => void toggle(!cur.enabled)
        head.appendChild(toggleBtn)

        const stats = document.createElement("div")
        stats.appendChild(row(ctx.t("panel.mode"), cur.mode))
        stats.appendChild(row(ctx.t("panel.profile"), cur.profileLabel))
        stats.appendChild(row(ctx.t("panel.injections"), cur.injections))
        stats.appendChild(row(ctx.t("panel.cleanings"), cur.cleanings))
        stats.appendChild(row(ctx.t("panel.removed"), cur.removedLines))
        stats.appendChild(row(ctx.t("panel.tails"), cur.promptTails))
        stats.appendChild(row(ctx.t("panel.escalations"), cur.permissionEscalations))
        stats.appendChild(row(ctx.t("panel.rules"), cur.rulesBytes))
        root.appendChild(stats)

        const actions = document.createElement("div")
        actions.style.display = "flex"
        actions.style.gap = "6px"
        actions.style.flexWrap = "wrap"
        for (const [label, name] of [
          [ctx.t("panel.reload"), "apply"],
          [ctx.t("panel.probe"), "probe"],
          [ctx.t("panel.revert"), "revert"],
        ]) {
          const b = document.createElement("button")
          b.textContent = label
          b.disabled = busy()
          b.style.fontSize = "11px"
          b.style.padding = "3px 8px"
          b.style.cursor = "pointer"
          b.onclick = () => void act(name)
          actions.appendChild(b)
        }
        root.appendChild(actions)

        if (probe()) {
          const pre = document.createElement("pre")
          pre.style.fontSize = "10px"
          pre.style.whiteSpace = "pre-wrap"
          pre.style.wordBreak = "break-word"
          pre.style.padding = "8px"
          pre.style.borderRadius = "6px"
          pre.style.background = "rgba(128,128,128,0.08)"
          pre.style.maxHeight = "260px"
          pre.style.overflow = "auto"
          pre.textContent = probe()
          root.appendChild(pre)
        }
        const log = document.createElement("div")
        log.style.fontSize = "10px"
        log.style.opacity = "0.5"
        log.style.wordBreak = "break-all"
        log.textContent = ctx.t("panel.log") + "：" + (cur.logPath || "—")
        root.appendChild(log)
      }
      paint()
      const timer = setInterval(() => {
        void refresh().then(() => paint())
      }, 5000)
      onMount(() => () => clearInterval(timer))
      return root
    }

    const tab = {
      id: "conv",
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
    }

    if (Panel) {
      ctx.add(Panel, {
        id: "conv",
        region: "side",
        width: "narrow",
        list: () => [tab],
        render: () => renderPanel(),
      })
    }

    if (SettingsPage) {
      ctx.add(SettingsPage, {
        id: "local-conv",
        title: "约定",
        get entries() {
          return [
            { id: "enable", title: ctx.t("settings.enable") },
            { id: "profiles", title: ctx.t("settings.profiles") },
          ]
        },
        render: () => {
          onMount(() => void refresh())
          const root = document.createElement("div")
          root.style.padding = "12px"
          const paint = () => {
            root.innerHTML = ""
            const h = document.createElement("h2")
            h.textContent = ctx.t("settings.title")
            h.style.fontSize = "15px"
            root.appendChild(h)
            const cur = status()
            const s = document.createElement("div")
            s.appendChild(row(ctx.t("settings.enable"), cur ? (cur.enabled ? "开" : "关") : "—"))
            s.appendChild(row(ctx.t("panel.injections"), cur ? cur.injections : 0))
            s.appendChild(row(ctx.t("panel.rules"), cur ? cur.rulesBytes : 0))
            s.appendChild(row(ctx.t("settings.profiles"), cur ? cur.models.join(" / ") : "—"))
            root.appendChild(s)
          }
          paint()
          return root
        },
      })
    }

    if (Command) {
      ctx.add(Command, () => ({
        id: "status",
        title: ctx.t("command.open"),
        run: () => void refresh(),
      }))
    }
  },
})
