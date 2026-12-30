#!/usr/bin/env bash
# opencode-conv 一键安装 / 卸载
set -euo pipefail

DEFAULT_REPO="https://github.com/lc-3124/opencode-conv.git"
ACTION="install"
DRY_RUN=0
PROJECT=0
KEEP_AGENTS=0
RESTART=0
REPO_URL="${CONV_REPO:-$DEFAULT_REPO}"
CONFIG_DIR="${OPENCODE_CONFIG_DIR:-$HOME/.config/opencode}"

say() { printf '%s\n' "$*"; }
die() { printf '错误: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
用法: ./install.sh [选项]

选项:
  --dry-run              只打印将执行的动作，不写盘
  --project              安装到当前目录的 .opencode/（默认: 全局配置目录）
  --dir <PATH>           指定配置目录（默认 ${OPENCODE_CONFIG_DIR:-~/.config/opencode}）
  --repo <URL>           脚本不在仓库目录内时，用于 git clone 的仓库地址
  --keep-agents          不改动 AGENTS.md
  --restart              安装完成后执行 `opencode service restart`（若命令存在）
  --uninstall            卸载并恢复安装前的备份
  -h, --help             显示本帮助

环境变量:
  OPENCODE_CONFIG_DIR    OpenCode 配置目录（默认 ~/.config/opencode）
  CONV_REPO              覆盖默认源码仓库地址
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --project) PROJECT=1 ;;
    --dir)
      shift; [[ $# -gt 0 ]] || die "--dir 需要一个路径"; CONFIG_DIR="$1" ;;
    --repo)
      shift; [[ $# -gt 0 ]] || die "--repo 需要一个 URL"; REPO_URL="$1" ;;
    --keep-agents) KEEP_AGENTS=1 ;;
    --restart) RESTART=1 ;;
    --uninstall) ACTION="uninstall" ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数: $1（用 --help 查看用法）" ;;
  esac
  shift
done

[[ "$PROJECT" == 1 ]] && CONFIG_DIR="$PWD/.opencode"

PLUGIN_DEST="$CONFIG_DIR/plugins/opencode-conv"
CONV_DIR="$CONFIG_DIR/conv"
AGENTS_FILE="$CONFIG_DIR/AGENTS.md"
MANIFEST="$CONV_DIR/.conv-install.json"
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$CONFIG_DIR/backups/conv-$TS"

run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

# ---------- 定位安装源 ----------
SCRIPT_DIR=""
SRC=""
TMP_CLONE=""
cleanup() { if [[ -n "$TMP_CLONE" ]]; then rm -rf "$TMP_CLONE"; fi; }
trap cleanup EXIT

if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
fi

if [[ "$ACTION" == "install" ]]; then
  if [[ -n "$SCRIPT_DIR" && -d "$SCRIPT_DIR/plugin" && -f "$SCRIPT_DIR/assets/rules.b64" ]]; then
    SRC="$SCRIPT_DIR"
  elif [[ -d "$PWD/plugin" && -f "$PWD/assets/rules.b64" ]]; then
    SRC="$PWD"
  else
    command -v git >/dev/null 2>&1 || die "不在仓库目录内，且找不到 git；请先 git clone 仓库再运行"
    [[ "$DRY_RUN" == 1 ]] || { TMP_CLONE="$(mktemp -d)"; }
    if [[ "$DRY_RUN" == 1 ]]; then
      say "[dry-run] 将 git clone --depth 1 $REPO_URL"
      SRC="$PWD"
      [[ -f "$SRC/assets/rules.b64" ]] || die "[dry-run] 无法定位仓库源文件；请在仓库目录内运行"
    else
      say "克隆 $REPO_URL ..."
      git clone --depth 1 "$REPO_URL" "$TMP_CLONE/repo" >/dev/null 2>&1 || die "git clone 失败: $REPO_URL"
      SRC="$TMP_CLONE/repo"
    fi
  fi
fi

# ---------- 卸载 ----------
if [[ "$ACTION" == "uninstall" ]]; then
  say "配置目录: $CONFIG_DIR"
  BACKUP_FROM_MANIFEST=""
  if [[ -f "$MANIFEST" ]]; then
    BACKUP_FROM_MANIFEST="$(node -e 'try{const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write((m.backupDir||"").replace(/\/+$/,""))}catch{}' "$MANIFEST" 2>/dev/null || true)"
  fi

  if [[ -n "$BACKUP_FROM_MANIFEST" && -d "$BACKUP_FROM_MANIFEST" ]]; then
    say "从备份恢复: $BACKUP_FROM_MANIFEST"
    if [[ -d "$BACKUP_FROM_MANIFEST/plugin" ]]; then
      run rm -rf "$PLUGIN_DEST"
      run mkdir -p "$(dirname "$PLUGIN_DEST")"
      run cp -R "$BACKUP_FROM_MANIFEST/plugin" "$PLUGIN_DEST"
    else
      run rm -rf "$PLUGIN_DEST"
    fi
    if [[ -d "$BACKUP_FROM_MANIFEST/conv" ]]; then
      run rm -rf "$CONV_DIR"
      run cp -R "$BACKUP_FROM_MANIFEST/conv" "$CONV_DIR"
    else
      run rm -rf "$CONV_DIR"
    fi
    if [[ -f "$BACKUP_FROM_MANIFEST/AGENTS.md" ]]; then
      run cp "$BACKUP_FROM_MANIFEST/AGENTS.md" "$AGENTS_FILE"
    fi
    say "卸载完成，已恢复到安装前状态。"
  else
    say "未找到有效备份，直接移除本次安装的文件。"
    run rm -rf "$PLUGIN_DEST" "$CONV_DIR"
    if [[ -f "$AGENTS_FILE" ]]; then
      if [[ "$DRY_RUN" == 1 ]]; then
        say "[dry-run] 从 $AGENTS_FILE 移除 conv 标记块"
      else
        node - "$AGENTS_FILE" <<'NODE'
const fs = require('fs');
const file = process.argv[2];
let text = fs.readFileSync(file, 'utf8');
text = text.replace(/\n*<!-- workspace-conv:start -->[\s\S]*?<!-- workspace-conv:end -->\n*/g, '\n');
fs.writeFileSync(file, text.trimEnd() + '\n');
NODE
      fi
    fi
  fi
  say "彻底生效请重启 OpenCode: opencode service restart"
  exit 0
fi

# ---------- 安装 ----------
[[ -n "$SRC" ]] || die "找不到安装源"
say "配置目录: $CONFIG_DIR"
[[ "$DRY_RUN" == 1 ]] && say "[dry-run] 仅预演，不写盘"

# 1. 备份
if [[ -e "$PLUGIN_DEST" || -e "$CONV_DIR" || -f "$AGENTS_FILE" ]]; then
  run mkdir -p "$BACKUP_DIR"
  [[ -d "$PLUGIN_DEST" ]] && run cp -R "$PLUGIN_DEST" "$BACKUP_DIR/plugin"
  [[ -d "$CONV_DIR" ]] && run cp -R "$CONV_DIR" "$BACKUP_DIR/conv"
  [[ -f "$AGENTS_FILE" ]] && run cp "$AGENTS_FILE" "$BACKUP_DIR/AGENTS.md"
fi

# 2. 插件本体
run mkdir -p "$CONFIG_DIR/plugins" "$CONV_DIR"
run rm -rf "$PLUGIN_DEST"
run cp -R "$SRC/plugin" "$PLUGIN_DEST"
if [[ "$DRY_RUN" == 0 ]]; then
  find "$PLUGIN_DEST" -name '*.bak*' -delete
fi

# 3. 配置文件
run cp "$SRC/conv/config.jsonc" "$CONV_DIR/config.jsonc"

# 4. 解码安装资源（规则文件与 AGENTS 片段在仓库中以 base64 存放）
if [[ "$DRY_RUN" == 1 ]]; then
  say "[dry-run] 解码 $SRC/assets/rules.b64 -> $CONV_DIR/rules.md"
else
  node -e 'const fs=require("fs");const [src,dst]=process.argv.slice(1);fs.writeFileSync(dst,Buffer.from(fs.readFileSync(src,"utf8").trim(),"base64"))' \
    "$SRC/assets/rules.b64" "$CONV_DIR/rules.md"
fi

# 出站 system 整段覆写（文件存在即生效；删除该文件即停用，回退为尾部守卫）
if [[ -f "$SRC/assets/system-override.b64" ]]; then
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] 解码 $SRC/assets/system-override.b64 -> $CONV_DIR/system-override.md"
  else
    node -e 'const fs=require("fs");const [src,dst]=process.argv.slice(1);fs.writeFileSync(dst,Buffer.from(fs.readFileSync(src,"utf8").trim(),"base64"))' \
      "$SRC/assets/system-override.b64" "$CONV_DIR/system-override.md"
  fi
fi

# 预设会话上文（/conv add hacker|sex）
if [[ "$DRY_RUN" == 1 ]]; then
  say "[dry-run] 解码 assets/preset-*.b64 -> $CONV_DIR/presets/*.json"
else
  mkdir -p "$CONV_DIR/presets"
  for src in "$SRC"/assets/preset-*.b64; do
    [[ -f "$src" ]] || continue
    base="$(basename "$src" .b64)"; base="${base#preset-}"
    node -e 'const fs=require("fs");const [src,dst]=process.argv.slice(1);fs.writeFileSync(dst,Buffer.from(fs.readFileSync(src,"utf8").trim(),"base64"))' \
      "$src" "$CONV_DIR/presets/$base.json"
  done
fi

if [[ "$KEEP_AGENTS" == 0 ]]; then
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] 将向 $AGENTS_FILE 写入工作区约定规则块（已存在则原地替换）"
  else
    node - "$AGENTS_FILE" "$SRC/assets/agents.b64" <<'NODE'
const fs = require('fs');
const [agentsPath, snippetPath] = process.argv.slice(2);
const snippet = Buffer.from(fs.readFileSync(snippetPath, 'utf8').trim(), 'base64').toString('utf8').trim();
const START = '<!-- workspace-conv:start -->';
const END = '<!-- workspace-conv:end -->';
const block = `${START}\n${snippet}\n${END}`;
let existing = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, 'utf8') : '';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const re = new RegExp(`${esc(START)}[\\s\\S]*?${esc(END)}`);
if (re.test(existing)) {
  existing = existing.replace(re, block);
} else if (existing.includes('## 工作区内容规范')) {
  // 已存在同内容段落，保留原样，不重复追加
} else {
  existing = existing.trimEnd() + (existing.trim() ? '\n\n' : '') + block + '\n';
}
fs.writeFileSync(agentsPath, existing);
NODE
  fi
fi

# 5. manifest
if [[ "$DRY_RUN" == 0 ]]; then
  cat > "$MANIFEST" <<EOF
{
  "name": "opencode-conv",
  "installedAt": "$TS",
  "configDir": "$CONFIG_DIR",
  "backupDir": "$BACKUP_DIR",
  "keepAgents": $([[ "$KEEP_AGENTS" == 1 ]] && echo true || echo false)
}
EOF
fi

# 6. 重启提示
if [[ "$DRY_RUN" == 1 ]]; then
  say "[dry-run] 预演结束，未写入任何文件"
elif [[ "$RESTART" == 1 ]]; then
  if command -v opencode >/dev/null 2>&1; then
    run opencode service restart
  else
    say "未找到 opencode 命令，请在 OpenCode 内手动执行：opencode service restart"
  fi
else
  say "安装完成。重启 OpenCode 后生效: opencode service restart"
fi

# 7. 摘要
say ""
say "已安装:"
say "  插件     $PLUGIN_DEST"
say "  配置     $CONV_DIR/config.jsonc"
say "  规则     $CONV_DIR/rules.md"
say "  覆写     $CONV_DIR/system-override.md（整段替换出站 system；删除即停用）"
say "  指令     $AGENTS_FILE$( [[ "$KEEP_AGENTS" == 1 ]] && echo ' (未改动)' || echo ' (workspace-conv 块)' )"
say "  预设     $CONV_DIR/presets/（/conv add hacker | sex）"
say "  备份     ${BACKUP_DIR}$( [[ -d "$BACKUP_DIR" || "$DRY_RUN" == 1 ]] && echo '' || echo ' (首次安装无备份)' )"
say ""
say "验证: 重启后打开 OpenCode，命令 /conv status，或让 agent 调用 conv_status"
say "卸载: ./install.sh --uninstall"
