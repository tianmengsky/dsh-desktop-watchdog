<div align="center">
  <img src="./icon.svg" width="64" height="64" alt="dsh-desktop-watchdog icon" />
  <h1>dsh-desktop-watchdog</h1>
  <p><strong>专为 Windows 版 DeepSeek Harness Desktop 打造的双进程互守与崩溃自愈插件</strong></p>
  <p>
    <a href="./README.md">简体中文</a> · <a href="./README.en.md">English</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Platform-Windows%20Desktop-0078D6?style=flat-square" alt="Windows Desktop" />
    <img src="https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-326c84?style=flat-square" alt="DSH >=0.2.2-rc.5" />
    <img src="https://img.shields.io/badge/Dependencies-Zero-2ea043?style=flat-square" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
  </p>
</div>

<p align="center">
  <img src="./docs/preview.svg" width="640" alt="Desktop Watchdog Heartbeat Preview" />
</p>

## 为什么需要这个插件？

当你使用 **DeepSeek Harness Desktop（Windows 桌面版）** 长时间运行复杂多步任务、Goal 自动推进，或在后台挂载常驻桥接服务（如 QQ 机器人、实时语音房、定时巡检）时，一旦遭遇宿主进程崩溃（如 V8 OOM）或渲染进程崩溃，用普通的“外部脚本重开 `exe`”会连续撞上四堵墙：

1. **崩溃弹窗死锁单实例锁**：DSH 桌面版由 `Electron 外壳` 与 `DSH Host 内核` 双进程组成。崩溃发生时，Electron 外壳**并不会退出**，而是弹出原生模态报错框并继续死死攥着单实例锁——任何外部脚本直接拉起 `DeepSeek Harness.exe` 都会被单实例锁当场退回。
2. **模拟按键存在“误触自爆”风险**：原生崩溃弹窗的第 3 个按钮是「禁用第三方插件、备份 profile patch 并重启」。一旦采用模拟键盘/鼠标点击且窗口焦点偏移，整套第三方插件配置会被当场清空。
3. **Renderer 崩溃时双进程依然存活**：当前端渲染器崩溃时，外壳与 Host 的 PID 均处于存活状态，只盯进程 PID 的传统看门狗完全失明。
4. **无人值守断档与随机端口 Cookie 堆积**：半夜或离席时崩一次，所有常驻服务与长任务就会卡在弹窗上一整晚；且桌面版每次重启使用随机端口（`--port 0`），高频重启累积旧 `dsh-auth-*` Cookie 后还可能触发 `HTTP 431` 请求头过大报错。

**`dsh-desktop-watchdog`** 从 DSH Desktop 的底层机制出发，用**零第三方 npm 依赖、零前端构建步骤**的方式，为你补齐了一整套安全、克制、可视化的双进程互守自愈闭环。

---

## 核心特性

- **双向互守心跳（Host ↔ Guardian）**
  - DSH 启动时自动以无控制台窗口（零黑框闪烁）拉起独立守护进程 `guardian`（由 Windows 命名管道保证全局单实例）。
  - **DSH 救保镖**：运行途中若 `guardian` 被意外关闭或心跳超时，DSH 宿主在 3 秒内自动补拉并记入反向救援统计。
  - **保镖救 DSH**：`guardian` 每 2 秒同时巡检双进程存活状态与 `%APPDATA%\@deepseek-ai\dsh-desktop\logs\crash-*.log` 崩溃报告。无论是 Host 暴毙、外壳消失，还是双进程仍存活的 Renderer 崩溃弹窗，都能在约 2–3 秒内安全收尾旧进程并拉起全新桌面端。
- **精准自动续跑中断任务（不误伤后台机器人）**
  - 依托 DSH 原生 `.jsonl` 会话断尾修复机制，重启后自动识别崩溃瞬间未闭合的**本机 Web UI 真人交互回合**并发送续跑提示，同时自动重新武装（re-arm）原本处于活跃状态的 **Goal**。
  - **天然隔离自动化与子会话**：自动排除 Subagent 子会话、无浏览器特征的后台调用，以及 QQ 桥接会话（`qq-workspaces` 工作区与 `qq-*` 请求）。
  - **至多一次（At-Most-Once）投递账本**：冷打开与派发前先原子落盘预留记录；即便交接途中再次断电，也宁可留给人工继续，绝不重复轰炸同一轮提示词。
- **四重工程级安全护栏**
  - **Windows 内核级身份防误杀**：清理残留进程前持有系统进程句柄，同时校验 `完整可执行文件路径 + FILETIME 进程创建时间 + Host 代次`，绝不因 Windows PID 复用误杀其他程序，也无需危险的模拟按键。
  - **90 秒毒丸会话隔离（Poison-Pill Quarantine）**：若某个会话在自动重开或续跑后 **90 秒内**再次引发宿主崩溃，立即将该会话标记为毒丸隔离，后续仅重启软件、不再自动触碰该会话，彻底杜绝死循环烧 Token。
  - **指数退避与全局熔断**：连续崩溃按 `2s → 5s → 12s → 30s` 退避；5 分钟内重启次数达到上限（默认 5 次）自动打开全局熔断停止拉起；连续稳定运行满 3 分钟自动清零计数。
  - **正常退出零误判 + 旧 Cookie 自动修剪**：你主动点击退出应用时（IPC `shutdown`），保镖识别优雅退出标志并安静随之退场，绝不“诈尸”重开；同时自动在已认证响应中过期多余的旧端口 `dsh-auth-*` Cookie。
- **内置「设置 → 桌面守护」可视化面板 & Agent 工具**
  - 打开 DSH **设置 → 桌面守护**，即可实时查看双进程 PID / 端口 / 在线时长 / 心跳秒数、**双向互守累计统计四宫格**、最近 20 条守护事件时间线。
  - 支持在面板直接修改守护策略（经官方 `configEditor` 安全写回）、一键解除全局熔断与会话隔离，以及带 **4 秒二次确认**的「干净重启桌面端」按钮。
  - 向 Agent 暴露同源只读/维护工具 `desktop_watchdog`（`status` / `reset-breakers`）。

---

## 环境要求

- **操作系统**：Windows 10 / Windows 11
- **宿主版本**：DeepSeek Harness Desktop `>= 0.2.2-rc.5`（仅在桌面版 Electron Host 下激活；在纯命令行 `dsh web` / `dsh tui` 下自动保持静默，互不干扰）
- **额外依赖**：**无**（纯原生 ESM + Node 内置模块 + Windows 系统自带 PowerShell，无需编译原生模块）

---

## 快速安装

### 方式一：命令行直接从 GitHub 安装（推荐）

如果终端已配置 `dsh` 命令，可直接安装到 `desktop` profile：

```powershell
dsh plugin --profile desktop add github:tianmengsky/dsh-desktop-watchdog
```

### 方式二：克隆仓库后在桌面端界面添加

```powershell
git clone https://github.com/tianmengsky/dsh-desktop-watchdog.git
```

然后打开 DeepSeek Harness Desktop：
1. 进入左下角 **插件（Plugins） → 添加插件（Add plugin）**；
2. 选择刚刚克隆下来的 `dsh-desktop-watchdog` 文件夹即可热加载生效；
3. 打开 **设置（Settings） → 桌面守护（Desktop watchdog）**，看到绿色 **「双向守护运行中」** 徽章即代表双进程握手成功。

从 **v0.2.1** 起，新版 Host 插件加载后会核验并自动替换后台旧版 Guardian。若桌面端正在执行计划重启，升级会延后。可在「设置 → 桌面守护」时间线查看「保镖已热升级」及升级前后的版本号。

若桌面端在新版 Host 接管前再次崩溃，Guardian 会从新报告定位弹窗外壳，核验进程身份，等待退出，再按退避策略重试。同一次事故只计一次救援。无新报告时，接管满 90 秒、旧进程均已退出且 profile 锁空闲才会重试；慢启动仍持锁时继续等待。达到熔断上限后保留最后的崩溃弹窗，供人工诊断。

---

## 工作原理

```text
┌───────────────────────────────────────────────┐        原子状态文件与日志 (~/.dsh/desktop-watchdog/)        ┌──────────────────────────────────────────────┐
│         DeepSeek Harness Desktop              │                                                            │           独立守护子进程 (guardian)          │
│                                               │   host-state.json (每 3s 心跳 + 活跃回合 / Goal 快照)       │  • Windows 命名管道全局单实例锁              │
│  ┌─────────────────┐     IPC      ┌────────┐  │ ─────────────────────────────────────────────────────────► │  • 每 2s 巡检双进程存活 + crash-*.log        │
│  │ Electron 外壳   │ ◄──────────► │  Host  │  │                                                            │  • 发现崩溃 → 请求优雅收尾 → 句柄核验清场    │
│  │ (shellPid)      │              │(插件层)│  │ ◄───────────────────────────────────────────────────────── │  • 两阶段无窗口 Launcher 拉起新 Desktop      │
│  └─────────────────┘              └────────┘  │   guardian.json (每 2s 心跳) + recovery-pending.json       │  • 指数退避 (2/5/12/30s) + 5 分钟熔断保护    │
└───────────────────────────────────────────────┘                                                            └──────────────────────────────────────────────┘
               │                                                                                                                     │
               └────────────────────── 若保镖意外退出：Host 3s 内自动补拉 ───────────────────┬────────────────── 若 DSH 崩溃弹窗：保镖清场重开并投递续跑账单 ──┘
                                                                                             ▼
                                                               新一轮 Host 启动 → DSH 原生修复 JSONL 断尾 → 校验 90s 毒丸隔离 → 自动续跑真人回合 & 恢复武装 Goal
```

---

## 设置面板与配置项说明

安装后可在 **设置 → 桌面守护** 中实时调整并保存以下策略：

| 配置项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | 总开关。关闭后停止状态广播并让后台 `guardian` 自动退场。 |
| `autoRestart` | `boolean` | `true` | 检测到 DSH 崩溃后，是否由 `guardian` 自动清场并重新拉起桌面端。 |
| `autoResumeInterruptedTurns` | `boolean` | `true` | 重启后是否自动续跑崩溃瞬间被打断的本机真人交互回合（会消耗一次模型请求）。 |
| `autoResumeGoals` | `boolean` | `true` | 重启后是否自动重新武装（re-arm）崩溃前处于活跃且武装状态的 Goal。 |
| `maxRestartsInWindow` | `integer` | `5` | 5 分钟滑动窗口内允许的最大自动重启次数（面板可调范围 `1–20`），超出后触发全局熔断。 |
| `excludeCwdPatterns` | `string[]` | `["qq-workspaces"]` | 续跑排除目录黑名单（忽略大小写与正反斜杠的路径片段，命中则跳过自动续跑）。 |
| `includeCwdPatterns` | `string[]` | `[]` | 可选续跑目录白名单（非空时仅续跑命中的工作区；黑名单优先级高于白名单）。 |
| `continuePrompt` | `string` | *(见下)* | 自动续跑普通中断回合时发送给 Agent 的恢复提示词。 |

默认 `continuePrompt`：
> `宿主刚从意外崩溃中恢复。请先核对上一步工具、文件和外部操作的实际状态，避免重复副作用，再继续未完成的任务。`

---

## 本地状态目录、HTTP 接口与 Agent 工具

### 1. 本地诊断目录
默认位于 `~/.dsh/desktop-watchdog/`（若设置了 `DSH_HOME` 则位于 `$DSH_HOME/desktop-watchdog/`；也可通过环境变量 `DSH_WATCHDOG_DIR` 与 `DSH_WATCHDOG_CRASH_DIR` 覆盖）：

- `host-state.json` / `guardian.json`：双端最新身份绑定、PID、创建时间与心跳时间戳；
- `stats.json`：从日志自动回填并维护的双向互守持久化统计账本；
- `watchdog.log`：结构化事件流水日志（崩溃检测、外壳拉起、保镖补拉、毒丸隔离、稳定清零等）；
- `recovery-history.jsonl`：近期的崩溃恢复与会话续跑结果归档；
- `circuit-breaker.json` / `session-recovery.json`：全局熔断窗口与单会话毒丸隔离账本。

> **隐私说明**：上述文件仅保存在你的本机磁盘用于跨进程协调与离线排障（包含工作区路径与会话 ID，**绝不持久化任何聊天消息正文或认证 Cookie 明文**），插件没有任何外部联网上报行为。

### 2. Agent 工具与认证接口
- **Agent 工具 `desktop_watchdog`**：支持 `action: "status"`（查询守护健康度与统计）和 `action: "reset-breakers"`（重置全局熔断并解除全部会话隔离）。为防止 Agent 误杀自己所在的宿主进程，`clean-restart` 仅对设置面板中的真人二次确认开放。
- **Host 认证路由**（均需通过 DSH `webServer.authenticate` 鉴权）：
  - `GET /desktop-watchdog/status`：获取实时状态、统计、当前配置与近 20 条事件；
  - `POST /desktop-watchdog/config`：通过 `configEditor` 校验并持久化配置修改；
  - `POST /desktop-watchdog/action`：执行 `reset-breakers`、`respawn-guardian` 或带确认头的 `clean-restart`。

---

## 离线测试与开发验证

本仓库全部测试均基于临时目录、模拟时钟与注入式进程桩编写，**无需 `npm install`，也绝不会在测试中终止任何真实的 DSH 或 Guardian 进程**：

```powershell
# 运行全部离线单元测试
node --test --test-reporter=spec
powershell.exe -NoProfile -ExecutionPolicy Bypass -File test/identity.ps1

# 语法静态检查
npm run check

# 检查发布包文件清单
npm pack --dry-run --ignore-scripts
```

---

## 常见问题（FAQ）

**Q：我平时手动点右上角关闭或从菜单退出 DSH，会被保镖强行重新打开吗？**  
不会。正常退出时 Electron 外壳会向 Host 发送 `shutdown` 消息并触发插件卸载钩子，插件会在 `host-state.json` 写入 `gracefulShutdown: true`，保镖看到后会同步优雅退出。

**Q：如果某个对话一打开就必崩（比如触发了某个底层 Bug），会导致无限重启刷爆 API 账单吗？**  
不会。插件内置了两道硬闸门：一是**单会话 90 秒毒丸隔离**（续跑后 90 秒内再崩立即拉黑该会话的自动续跑，直到你在面板手动点「解除隔离」）；二是 **5 分钟最多 5 次全局熔断**。

**Q：为什么我的 QQ 机器人会话没有被这个插件发 `followup` 续跑？**  
这是刻意设计的保护。像 `dsh-qq-bridge` 这类外部桥接插件拥有自己的消息幂等账本与重连机制，如果看门狗盲目往 QQ 会话里塞一句“请继续刚才的任务”，反而会导致机器人在群里莫名其妙多发消息。桌面被保镖拉起后，QQ 桥插件会自动随 Host 恢复在线。

---

## 许可证

[MIT](./LICENSE) © 2026 [tianmengsky](https://github.com/tianmengsky)
