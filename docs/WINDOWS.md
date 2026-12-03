# Windows 适配与实机验收

本分支已同步 Mac 的像塑 10.0.0 能力契约，保留 Windows 原生路径、进程、窗口、媒体和安装适配。**Windows 适配尚未发布；npm 现有 macOS 包不能代替本分支验收。**

当前 10.0.0 同步移除了旧 `ai3d` 扩展，3D 改走官方 `dyeh_ai_assets_tools` 的 `model_3d` / `skeletal_animation`，并加入 `project_plan`、`agame_production`。下方 2026-12-02 至 12-03 的原业务流程结果来自像塑 9.9.1，作为历史证据保留；不能沿用到 10.0.0 未重跑的写入、生成和交付流程。

同步后的 Mac 全量回归为 **694 项：693 通过、0 失败、1 项按平台跳过**；两组故障注入分别证明 3D 能力路由和旧 `ai3d` RPC 回归会使测试变红。Windows 运行同一目录时，15 项 macOS 安装器测试和 1 项 macOS `sips` 测试按平台跳过；其余测试必须通过。

同日通过新建的受限反向 SSH 通道在无影复验：Windows 原生 Node.js 24.21.0 全量 **694/678/0/16**，隔离包验收 **7 项**、原生预检 **10 项**通过；源码 ZIP 的两端 SHA-256 一致。随后从像塑官网提取 Windows 10.0.0 官方直链，CLI 下载 1,149,799,672 字节安装包并验证 Authenticode 有效，保存并正常关闭原测试工程后完成 9.9.1 → 10.0.0 升级。

10.0.0 重启后 `ext_status` 实测官方 MCP 连接成功（44 个工具）、插件 0.10.1 保留、窗口无未保存改动，`self_check.ok=true`、`missing=[]`，全部功能族和细分操作为 true。实时 `model_3d` 与 `skeletal_animation` 能力查询通过：建模支持 image/video，视频需主体确认；骨骼动作支持 preset/video，当前账号 `text_enabled=false`。官方目录包含 `project_plan`、`agame_production`，不包含 Mac 说明中的 `start_record_video` / `stop_record_video`；Windows 使用扩展 `preview_record`，不得假定官方录屏工具存在。

2026-12-02 至 12-03 在无影 Windows Server 2025 Datacenter x64、8 CPU、16 GB、无独立 GPU 上，实测官方像塑 9.9.1 和 Windows 原生 Node.js 24.21.0。以下旧版记录不代表 10.0.0 业务流程通过；复杂效果帧率、手机扫码播放未测。

12-03 三处修复后的 Mac 全量回归为 **696 项：695 通过、0 失败、1 项按平台跳过**。Windows 已确认四文件同步前后完整 **163 文件**符合预期，AI 3D/VFX 定向测试 **26/26**，并完成真实路径、云端错误和导入错误详情复验。`xs-windows-final-regression.zip` 已取回并核对：**5 个阶段全部通过、passed=true**，Windows 全量 **696/695/0/1**，隔离包验收 **7 项**、原生预检 **10 项**通过，结束时完整 163 文件仍一致、真实插件配置未改变。

12-02 的历史基线 `xs-windows-ar-final-v2.zip` 为 8 阶段全部通过：163 文件一致，AR 聚焦 17/17，全量 693/692/0/1，隔离包验收 7 项、预检 10 项，真实插件配置未改变。这份归档不包含 12-03 的三处修复。

### 已完成的真机流程

- **工程和场景**：创建、保存、关闭、重开及文字持久化；两个工程窗口的实例/路径选择、路径别名、歧义和错配拒绝。受管对象真实 GUID 的创建、设置、读回、错误文字注入、恢复、删除通过。新建窗口最小化打开；前台恢复的限制单列如下。
- **布局**：全新测试工程内完成界内、越界、恢复。位移按原生画布宽加对象宽推导；先查询确认故障位置实际改变，再验证溢出诊断由 0 变为正数，恢复后重新为 0。旧副工程因丢弃修改造成的未托管父对象错误保留为样例准备失败。
- **编译**：TypeScript 的正常、实际 TS2322 故障、恢复通过；材质 `ShaderToyPalette.omtl` 和原生创建的 StandardQuad VFX 均完成 `succeeded → failed → succeeded`，故障字节/源哈希先核对。`add_vfx_source` 是 **`edit_by_dsl` 内的命令**，不是独立工具；先前仅搜索工具名而漏掉该命令的结论已纠正。手工复制 VFX 模板的旧样例因缺少原生 `.vfxsrc.folder` 布局而报 `MISSING_CONTROLLER`，不算编译适配缺陷。
- **自动试玩**：触摸、拖动、音频、截图和帧差正例通过；缺失日志反例与超时均失败并清理。真实同进程工程切换反例通过：先完成基线步骤，切到另一测试工程后返回 `PROJECT_CONTEXT_CHANGED`，剩余步骤 `not_run`，明确跳过旧输入恢复，避免写入新工程。此反例的 `cleanup.success=false` 是预期保护结果。
- **媒体与 H5**：音效合成、音频探测/导出/渲染/模板准备、工程包打开、文字 PNG、图片查看及混合透明拼图通过。Windows 字体子集实际生成 47,200 字节 WOFF2，并核对许可证。双图 H5 构建、35,467 字节 ZIP 实际摘要、输入绑定/篡改摘要反例、原生导入和上下文读回通过。12-03 按实时 graph revision 提交 Combination，最终回执 `SUCCEEDED`、远端结果 `MATERIALIZED`，给出 720×1280、24 fps、5 秒、23,796 字节的项目内 MP4。
- **交付准备**：合成图标男女两份上传、云端特效检测通过，手机预览包上传并生成二维码。普通副工程及补齐 Combination 预览后的 H5 主工程均完成 `submit_prepare` 检测通过并关闭窗口。**没有调用 `submit_confirm`，没有正式提交审核。**
- **AI 生成与导入**：AR 视频 direct 模式生成成功并导入，带来 AR 跟踪对象、透明视频播放器与原声资源。既有 AI 美妆结果的面部、美瞳、眼部、睫毛、唇部五层全部导入。图片超分、抠图、消除、重绘均生成文件并记录字节数和 SHA-256。新画面特效任务正确返回 task_id，生成成功且预览可用；导入未通过，见下方。
- **账号独立后台**：在 Windows 当前账号下启动独立查询/采集进程，使用独立数据库和新令牌，不复用 Mac 令牌或原后台。原生 UID 与后台响应一致，`account_status`、`pipeline_works` 正向查询通过；错误令牌返回 401，注入错误账号后先确认接口确实读到错误 UID，再确认身份检查失败，恢复后重新通过。凭证值只保留在 Windows 本机。客户端配置在 `%USERPROFILE%\xiangsu-ops-windows\<账号UID>\mcp-config.json`。

### 本轮集中修复及复验

1. **绝对视频路径被重复拼接**：原生探针会把包含 `BuiltinResource` 的路径当作相对路径，调用时现已显式传绝对路径标志。无影复验同一内置视频与其普通目录副本均读到 720×1280、3.23 秒；故意省略标志的原生负向对照仍返回 `valid=false`。未为这次路径复验重复提交云端任务。
2. **AI 3D 失败原因丢失**：空 outputNodeList 时保留顶层 message 和 errorCode，查询及历史均覆盖。真实图片转 3D、视频转动作任务现返回 `AI正忙，请稍后再试`、`803102500`，不再是 `failure:null`。这修复的是错误信息，不是云端生成服务。
3. **画面特效导入只返回泛化提示**：读取原生替换后的任务记录内 importErrorMessage。真实复验现返回 `导入回执需要核验，不能自动重复追加`；没有把它当作导入成功，也不换 request_id 强行重复追加。

上述新增断言完成 5 项 AST 故障注入：先核对坏代码已写入，再确认分支执行标记出现、测试变红，最后恢复源码并重跑 26/26。Mac 全量用绝对路径 Node 24 重跑通过；另一次 npm 误选 Node 22 导致 3 个测试文件加载失败的日志也保留。

此前 AR 历史轮询的销毁 manager/无进展死循环修复继续保留：`AR_VIDEO_MANAGER_CLOSED` / `AR_VIDEO_HISTORY_STALLED`，不直接重置原生 destroyed 状态。17 项聚焦、9 项 AST 负向注入及恢复后回归的原始证据仍可查。

### 仍未通过或被前置条件阻塞

- **工程改名**：原生 prepare 经 IPC 返回 undefined，状态先 unknown 后 not_found，旧目录存在、新目录不存在。尚未完成真机改名；不能用单测绿宣称修复，也没有自行替换为改变跨窗口恢复语义的目录改名。
- **焦点恢复**：无影会话内偶发 `FOCUS_NOT_RETURNED: WINDOWS_FOREGROUND_DENIED`。守护循环不会提前停止，但不能保证 Windows 每次允许恢复前台。
- **AR motion**：真实任务失败，原生代码 `803180400`、提示生成失败。direct 成功不能替代 motion。
- **AI 3D**：图片转 3D 和视频转动作均提交成功后被云端以 `803102500` 拒绝。公开花瓶环绕片段的 GS 主体分割任务状态 finished，但原生结果列表为空；后续重建和模型导入因此没有执行。该样例只是环绕片段，不用于评价完整 360° 模型质量。
- **画面特效导入**：生成成功；原生导入返回需要核验回执。只读查询原任务后，结果已恢复到 `succeeded/done`、`can_import=true`，但该入口未查到可确认的成功导入回执，实际导入仍未通过。没有发出新的生成或追加导入请求。
- **用户脚本日志正例**：实际脚本已创建、编译，资源路径和原始 GUID 均已读到，但挂载返回 `SCRIPT_RESOURCE_NOT_FOUND` / `NOT_FOUND`。日志正例仍被前置挂载阻塞，尚未证明是 `playthrough_test` 自身缺陷；没有把日志反例或单测当作正例通过。
- **手机实际扫码播放**未覆盖。正式送审不属于本轮默认验收。

**自定义 GAN / AI 实时变脸按用户要求排除后续实测。** 排除前已发出过一次训练请求、训练次数从 5 变为 4；本地轮询已停止，没有确认云端任务撤回，未继续生成或训练。

### 原始证据

报告保留在本次本机验收产物目录，未随分支发布。单阶段成功、生成记录成功和整份脚本通过分别记录。

| 记录 | 结果 |
| --- | --- |
| `windows-ar-final-v2/report.json` | 修复前 8 阶段通过；163 文件、AR 17/17、全量 693/692/0/1、包 7 项、预检 10 项。 |
| `windows-remaining-all/managed/report.json` | 原有真实 GUID 场景、试玩动作、反例/超时、材质编译故障恢复。 |
| `windows-native-cases/report.json` | 布局界内/越界/恢复、原生 DSL VFX 创建及编译故障恢复通过；初次日志挂载参数失败原样保留。 |
| `windows-switch-target/report.json`、`switch-proof.json` | 同进程实际切到另一工程，基线执行、上下文错误、后续不执行、新工程不恢复旧输入。 |
| `windows-native-final-gaps/report.json` | H5 整图生成、物化回执、含 H5 主工程送审准备及关闭；旧场景/VFX 样例准备失败保留。 |
| `windows-ai-gaps/report.json` | AR direct 生成/导入、五部位美妆导入、四项图片处理通过；AR motion、图片转 3D、画面导入失败。 |
| `windows-cloud-final/report.json` | 普通路径视频转动作成功提交后云端失败；GS 分割返回空结果，后续重建未执行。 |
| `xs-windows-ops-setup/report.json` | 独立后台、账号绑定、令牌/错误账号反例、两项正向运营查询通过。 |
| `xs-windows-final-fix-verify/report.json` | 四文件同步且 163 文件一致、26/26、绝对路径正负对照、真实云端错误信息、VFX 具体导入错误。 |
| `final-fix-validation/report.json`、各 mutant 日志 | 5 项注入生效、分支触达、变红，恢复后 26/26。 |
| `macos-final-errors-node24.log` | Mac 全量 696/695/0/1。 |
| `xs-windows-final-regression/report.json`、单测/包/预检日志 | Windows 5 阶段全部通过，696/695/0/1、包 7 项、预检 10 项、163 文件一致且真实插件配置不变。 |
| `xs-windows-final-unit-refresh/report.json` | 所有临时原生探针恢复后，全量再次为 696/695/0/1；163 文件一致、真实插件配置未变。 |
| `xs-windows-live-log-bindings/report.json`、`xs-windows-script-raw-ref/report.json` | 原生脚本挂载失败的真实回执；VFX 原任务只读恢复为 succeeded、可导入，但没有成功导入回执。 |
| `xs-ar-history-validation-20261202/report.json` | AR 17/17、9 项负向注入及恢复后回归。 |

## 运行边界

- 使用 **Windows 原生 Node.js 24+**，不是 WSL/Linux Node。本次机器的 24.14.0 在整份 `works.test.mjs` 中以 Windows 退出码 `3221226505` 中止，换成官方 24.21.0 后该文件 30 项和全套测试通过；在这台机器继续验收应使用 24.21.0。MCP 服务与像塑在同一台 Windows 机器、同一用户和桌面会话运行；Mac 可以通过远程桌面操作它。
- 像塑至少启动过一次，生成用户插件目录。当前目标内部接口为 10.0.0；Windows 包是否包含同样的原生接口必须实机确认，不能由 Mac 模拟测试推断。
- H5 编译、转换需要 Python 3；字体子集需要 uv 及其获取的 fonttools、Brotli。没有这些依赖时，其他工具仍可发现和使用。
- FFmpeg/FFprobe 默认使用像塑内置版本。预览、试玩、视频与 AI 还需正常的图形驱动和相应登录权限。
- 插件 RPC 只监听 `127.0.0.1`，官方 MCP 默认也走本机。**不要为远程桌面或 MCP 在公网开放插件端口。**

## 安装本分支

在 Windows 源码目录运行；涉及命令行 JSON 的验收脚本建议用 PowerShell 7。运行时助手使用系统 Windows PowerShell，无须更改系统执行策略。

```powershell
npm ci
# 非默认位置或自动发现失败时设置；产品目录、electron 目录或 exe 路径均可。
$env:XIANGSU_APP = 'D:\应用程序\Douyin AR'
node scripts/install.mjs
npm run check:windows -- "$env:TEMP\xs-windows-preflight"
```

安装脚本会强制将真实插件指向这份源码，随后保存并重开工程窗口。开发分支未提升 npm 版本，已有同版本插件时，仅重启服务可能保留旧代码，因此验收要显式安装一次。**安装命令只在准备验收的机器上运行。**

MCP 客户端指向原生 Node 与本分支绝对路径，不使用 npm 已发布版本或 WSL。例如：

```json
{
  "mcpServers": {
    "xiangsu": {
      "command": "node",
      "args": ["D:\\code\\xiangsu-mcp-plus\\src\\server.mjs"],
      "env": { "XIANGSU_APP": "D:\\应用程序\\Douyin AR" }
    }
  }
}
```

自定义环境变量应写到 MCP 服务配置中；一个 PowerShell 窗口里的变量不会传给已经运行的其他客户端。

## 路径与覆盖

| 项目 | Mac 原有布局 | Windows 布局 / 覆盖 |
| --- | --- | --- |
| 应用 | `/Applications/Douyin AR.app` | 查运行进程、LOCALAPPDATA / Program Files 下产品目录；自定义位置用 `XIANGSU_APP` |
| 资源 | `Contents/Resources` | 产品目录的 `Resources`；exe 在产品目录或 `electron` 下 |
| 用户数据 | `~/Library/Application Support/DouyinAR` | `%LOCALAPPDATA%\DouyinAR`；`XIANGSU_USER_DATA` 可覆盖 |
| 插件 | 用户数据下 `Plugins/v<版本>/Local` | 同样按编辑器版本分目录；`XIANGSU_PLUGIN_ROOT` 可覆盖 |
| 服务状态 | `~/.xiangsu-mcp-plus` | `%USERPROFILE%\.xiangsu-mcp-plus`；`XIANGSU_MCP_PLUS_STATE` 可覆盖 |
| 媒体工具 | 内置 ffmpeg / ffprobe | 内置 ffmpeg.exe / ffprobe.exe；`XIANGSU_FFMPEG` 指定前者绝对路径，后者须在旁边 |
| H5 Python | python3 | python；`XIANGSU_PYTHON` 可指定可执行文件绝对路径 |

服务与编辑器插件必须看到相同的 `XIANGSU_MCP_PLUS_STATE`。路径原样返回，仅在身份比较时折叠 Windows 大小写和分隔符差异。ZIP 内部名称和场景对象路径仍用 `/`，不是系统文件路径。

Mac 图标和截图继续使用原有 sips 实现，不缩减系统支持的图像格式。Windows 独立使用 Skia 处理 PNG/JPEG/WebP 等图像，不依赖 sips、zip、unzip 或 Unix 进程命令。

## 自动验收

```powershell
# 单测进程使用隔离的假编辑器布局，为音频测试提供真实二进制目录。
$env:XIANGSU_TEST_FFMPEG_DIR = Split-Path (node --input-type=module -e "import { editorFfmpeg } from './src/editorres.mjs'; console.log(editorFfmpeg())")
npm test
npm run check:package -- "$env:TEMP\xs-package-artifacts"
```

- `npm test` 不打开真实编辑器。状态、用户数据、安装布局隔离；Mac 跳过真正的 PowerShell/user32 测试，Windows 跳过真正的 sips 测试，不隐藏业务工具。
- `test/fixtures/mac-10.0.0-contract.json` 来自 Mac 的像塑 10.0.0 实现实际运行目录：130 个扩展工具的输入 schema/注解、129 个插件方法。比较的是独立基线，不是候选代码与自身比较；官方动态工具仍由官方服务发现和透传。
- `check:package` 验证真实 npm tarball、全新安装、stdio 握手、两种工具目录模式、PNG，以及实际 npm 0.9.0 升级、防降级、强制重装。删除 npx 缓存后检查稳定插件自己的 ZIP/图片尺寸依赖。需联网，不改真实编辑器配置。
- CI 配置覆盖 Linux、Mac、Windows，保留包验收。**配置存在不等于远程 CI 已运行。**
- 新增/修改断言需要负向验证：内存注入生产故障，先证明故障分支确实执行，再确认测试变红，最后重跑正向回归，不改坏真实插件。

`check:windows` 只是原生环境预检，不是全功能验收。它检查安装/版本/插件目录、H5 脚本、Python/uv、FFmpeg/FFprobe、原生 canvas、CIM 进程时间、前台窗口读取；只写报告和 PNG，不安装插件、不启动工程、不切前台。缺项逐项报错并非零退出，不静默跳过。

## Windows 真机通过判据

使用**可丢弃的测试工程/副本**，记录 ext_status、编辑器版本、Node 架构、预检报告。AI/云端检测可能消耗额度或上传素材；正式发布和送审不属于默认验收，**不运行 submit_confirm**。

| 功能族 | 通过判据 |
| --- | --- |
| 进程、窗口、焦点 | 冷启动出现空闲插件窗口后能开本地工程；已有窗口能开第二个工程；新建、保存、关闭、窗口数量限制正确。前台属于其他应用或用户中途切应用时能归还焦点；系统拒绝激活时明确返回 focus_error。 |
| 官方 MCP、场景 | 工具可发现；project_path、instance_id、默认单窗口选目标正确；读取、DSL 编辑、参数更新、保存不串窗口。Windows 路径别名不绕过已打开工程保护。 |
| 工程改名、受管场景 | 关闭工程副本执行 inspect/rename，核对目录、名称、回执、重试；打开工程拒绝改名。受管创建/编辑/删除有效，显式 GUID 不串对象。 |
| 布局 | managed_scene 布局快照读到原生坐标；用预先摆好的界内/越界对象验证诊断，确认只读、不改场景。 |
| 编译 | compile_check 分别编译 TypeScript、材质、VFX：正确输入成功；注入实际编译错误后失败并有原生诊断；修复后重新成功。 |
| 自动试玩 | playthrough_test 的触摸、拖动、音频、动作、截图、日志可用；显式日志/JSON/帧差断言成立时通过，故意改错时失败；结束、超时、切工程后状态恢复正确。 |
| 素材、生成 | 官方素材、模板、作品搜索/下载/导入；图片编辑、妆容、组合、3D、AR 视频、VFX 各跑受控样例。登录/额度限制记录真实报错，不能算成功。 |
| 媒体、H5 | 图标、截图、裁剪、缩放、录制、抽帧、音频编辑/打包/续编/上传准备。H5 outcome=ok、摘要与 ZIP 字节一致且可导入；中文、空格、单引号路径可用。 |
| 交付、账号 | 图标上传、云端特效检测、手机预览二维码、送审检查/准备与关闭；账号/任务/榜单只读查询。正式送审另行授权。 |
| 安装、失败路径 | 重开窗口后插件有效；清理 npx 缓存后仍可加载；升级保留其他插件、不被旧服务降级；未开工程、未加载插件、原生接口缺失时诊断明确。 |

现有 `scripts/e2e-full-no-submit.mjs`、`scripts/e2e-script-tools.mjs` 支持 `XIANGSU_E2E_H5_ROOT`，默认当前用户 Downloads 下 `xiangsu-h5-src`。素材需含 `snow-polaroid/`、`snow-polaroid.brief.json`、`_fonts/NotoSansSC.ttf`、`_fonts/OFL.txt`。后者支持 `XIANGSU_E2E_PROJECTS_ROOT` 指向测试模板父目录。**脚本会编辑测试工程，可能调用在线生成或检测，不要直接用于日常工程。** 它们不替代上表新增原生接口和失败路径验收。
