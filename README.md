# xiangsu-mcp-plus

[![test](https://github.com/Muqian-Sun/xiangsu-mcp-plus/actions/workflows/test.yml/badge.svg)](https://github.com/Muqian-Sun/xiangsu-mcp-plus/actions/workflows/test.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![platform: macOS and Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey)

像塑（Douyin AR）的 macOS / Windows MCP 扩展，让 AI 直接操作编辑器。一个服务包含官方 MCP 工具和扩展能力，支持 Claude Code、Codex、Cursor 等客户端。

**当前适配像塑 10.0.0。非官方项目，仅用于学习和个人制作，禁止抄袭他人作品。**

## 能做什么

- **制作特效**：编辑场景、浏览和应用官方素材、调整妆容与实时参数、管理资源和工程。
- **使用 AI**：妆容提取、画面特效、实时变脸、AR 视频、图片编辑；3D 建模与骨骼动画使用官方入口。
- **验证与交付**：后台截图和录屏、编译检查、按步骤自动试玩、制作图标、特效检测与投稿。
- **寻找方向**：灵感、任务、排行榜、教程和公开工程；作品表现、审核进度及收益需另配运营平台令牌。
- **制作素材与音源**：文字和底板 PNG、音效、音频剪辑混音、歌曲生成与原生音源包。音源真实投稿尚未做线上验收。

## 安装

macOS 先安装并启动一次像塑。安装器会自动准备 Node.js 24+，无需单独安装 Node 或使用 sudo。

```bash
curl -fsSL https://raw.githubusercontent.com/Muqian-Sun/xiangsu-mcp-plus/main/install.sh | /bin/bash
```

Windows 适配尚未发布到 npm；在本分支源码目录使用 Windows 原生 Node.js 24+：

```powershell
npm ci
$env:XIANGSU_APP = 'D:\应用程序\Douyin AR' # 默认位置可省略
node scripts/install.mjs
node src/server.mjs
```

Windows 环境、预检和实机边界见 [Windows 说明](docs/WINDOWS.md)。

按客户端选择一条注册命令：

```bash
# Claude Code
claude mcp add -s user xiangsu -- "$HOME/.xiangsu-mcp-plus/bin/xiangsu-mcp-plus"

# Codex
codex mcp add xiangsu -- "$HOME/.xiangsu-mcp-plus/bin/xiangsu-mcp-plus"
```

Cursor 等客户端填写以下 JSON，`command` 使用安装器打印的实际路径：

```json
{
  "mcpServers": {
    "xiangsu": {
      "command": "/Users/你的用户名/.xiangsu-mcp-plus/bin/xiangsu-mcp-plus",
      "args": []
    }
  }
}
```

插件自动安装；已经打开的工程需保存后重开。AI 生成等操作耗时较长，Codex 可在 `~/.codex/config.toml` 的 `[mcp_servers.xiangsu]` 下设 `tool_timeout_sec = 1500`。

macOS 已有 Node.js 24+ 也可用 `npx -y @muqian/xiangsu-mcp-plus` 启动。Windows 发布前不要用 npm 上的 macOS 包代替本分支。服务已包含官方工具；像塑自带 skill 若要求服务名 `xiangsu-mcp-manager`，可保留官方配置。

## 使用

连接后直接向 AI 描述需求，例如“看看这个工程用了哪些妆容”“录一段预览”“检查脚本和材质编译”。

- `ext_status`：查连接、工程窗口和接口兼容性。
- `editor_capabilities`：查内置组件、AI 能力与当前账号可用模型。
- `tool_search` → `tool_describe` → `tool_call`：发现并调用其他工具；支持原生延迟加载的客户端会直接看到完整工具。

多个工程同时打开时传 `project_path` 或 `instance_id`。MCP 打开的窗口默认最小化，截图和录屏仍可运行；像塑最多同时开两个工程窗口。

## 更新

停止 MCP 服务，重新执行安装命令，再启动服务并保存、重开工程窗口。版本变化见 [CHANGELOG](CHANGELOG.md)。

像塑 10.0.0 的接口变化：

- 旧 `ai3d` 扩展已移除，改用官方 `dyeh_ai_assets_tools` 的 `model_3d` / `skeletal_animation`。实时能力和动作预设通过 `editor_capabilities` 查询；文字动作依账号开关开放。
- `project_plan` 替代 `save_plan` / `update_handoff_context`；新增 `agame_production` 游戏制作与包交接。
- macOS 官方录屏使用同批配对的 `start_record_video` / `stop_record_video`；Windows 10.0.0 实测官方目录未暴露这两个工具，使用扩展 `preview_record` 跨调用录制。

从 0.9.0 升级时，停止旧服务并刷新客户端工具列表；不要同时运行旧版 `XiangsuMcpExt`。

## 开发

需要 Node.js 24+：

```bash
npm ci
npm test
npm run check:package
node src/server.mjs
```

修改 `src/` 后重启 MCP；修改插件 feature 后自动重载，修改 `runtime.cjs` 后重开工程。`npm run install-plugin` 可将本机插件指回当前源码目录。

日志位于 `~/.xiangsu-mcp-plus/logs/`。本项目依赖编辑器内部接口，升级后先用 `ext_status` 检查；能力查询成功不等于生成或交付已验收。

## 协议与声明

代码采用 [MIT](LICENSE) 协议。与字节跳动、抖音、像塑无关联，仓库不含编辑器代码或素材。通过本工具访问的官方素材和他人作品归原权利人所有，须遵守平台规则；他人作品仅供学习，不得原样或稍改后发布、投稿、商用或冒充原创，下载后用 `works_cleanup` 清理。

## English

Unofficial macOS and Windows MCP for Douyin AR, adapted to editor 10.0.0. Combines official tools with asset browsing, scene editing, AI workflows, preview capture, compilation checks and playtesting. The macOS installer prepares Node.js 24+ automatically; Windows currently runs from this branch with native Node.js 24+. For learning and personal creation only; do not copy or republish other creators’ works.
