# opencode-conv plugin

[opencode-conv](../README.md) 的插件本体，适配 OpenCode 2.x 插件 API（v2）。

## 模块

- `src/index.ts`：插件入口（`define` / `setup`），注册 hook、工具、命令与 RPC。
- `shell.blockSleep`：`shell.create.before` 拦截 sleep/轮询等待，要求长命令 `background: true`。
- `src/hooks.ts`：`session.context`、`session.prompt`、`session.compaction`、`permission.evaluate`、`shell.create.before`，以及最终出站请求钩子 `session.http.request`。
- `src/spread.ts` / `src/transport.ts`：分布在 system 多处与出站请求尾部的 `workspace_guard` 守卫段。
- `src/runtime.ts`：配置、规则与状态的加载/热重载。
- `src/inject.ts`：系统提示整理、约定块组装、附件/尾注、压缩块。
- `src/rules.ts`：按 `<!--conv:prime|authority|style|tools-->` 锚点解析规则。
- `src/profiles.ts`：按模型 ID 识别族别并追加输出风格补强。
- `src/boost.ts` / `src/protocol.ts`：尾部强化段与能力协议段。
- `src/presets.ts`：`/conv add <name>` 预设会话上文（预置 hacker / sex），通过 `session.context` 的 `messages` 最前面插入。
- `src/tools.ts` / `src/command.ts`：工具（`conv_status` / `conv_apply` / `conv_revert` / `conv_probe`）与 `/conv` 命令。
- `src/gui` / `src/rpc.ts`：GUI 面板与 RPC 状态通道。
- `config/default.jsonc`：默认配置（部署配置见仓库根 `conv/config.jsonc`）。

## 工具 API

- `conv_status`：查看状态、计数、模型族、规则与日志路径。
- `conv_apply`：热重载配置与规则并启用。
- `conv_revert`：关闭并清空计数状态（不动配置文件）。
- `conv_probe`：预览下一次注入块、被整理的样例行与尾注。

## 安装

使用仓库根的 `install.sh`（自动复制插件、写配置、解码规则并追加 AGENTS 片段）：

```bash
../install.sh
```

许可：GPL-3.0-or-later（见 `LICENSE`；上游 MIT 声明保留在 `../LICENSES/MIT-ZXEB.txt`）。
