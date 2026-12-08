<div align="center">
  <img src="./icon.svg" width="64" height="64" alt="dsh-desktop-watchdog icon" />
  <h1>dsh-desktop-watchdog</h1>
  <p><strong>Dual-process mutual watchdog & crash recovery plugin for DeepSeek Harness Desktop on Windows</strong></p>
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

## Why This Plugin?

When running long-horizon tasks, autonomous Goals, or 24/7 background bridges (chat bots, voice rooms, scheduled jobs) in **DeepSeek Harness Desktop on Windows**, an unexpected Host V8 OOM or Renderer crash leaves standard external restart scripts helpless:

1. **Modal Crash Dialog Holds the Single-Instance Lock**: DSH Desktop splits into an `Electron Shell` and a `DSH Host` child process. When the Host or Renderer crashes, the Electron shell stays alive showing a blocking native modal dialog while holding the single-instance lock—any newly launched `DeepSeek Harness.exe` immediately exits.
2. **Simulated Keystrokes Risk Wiping Plugins**: Button #3 on the native crash dialog disables all third-party plugins and backs up `cordis.patch.yml`. Blindly sending keystrokes or clicks when focus shifts can wipe your active plugin setup.
3. **Renderer Crashes Leave Both PIDs Alive**: During a renderer crash, both the Electron shell PID and Host PID remain alive, making naive PID-only watchdogs completely blind.
4. **Unattended Downtime & Ephemeral Port Cookie Bloat**: Desktop binds to a fresh ephemeral port (`--port 0`) on every boot, which can also accumulate stale `dsh-auth-*` cookies over dozens of restarts (`HTTP 431`).

**`dsh-desktop-watchdog`** solves the entire lifecycle cleanly with **zero npm dependencies** and **zero frontend build steps**.

---

## Key Features

- **Two-Way Mutual Supervision (`Host ↔ Guardian`)**
  - Automatically spawns a hidden, windowless detached `guardian` process (enforced as a single instance via a Windows named pipe).
  - **DSH rescues Guardian**: If the `guardian` process exits or its heartbeat stalls, the DSH Host respawns it within ~3 seconds.
  - **Guardian rescues DSH**: Polls process health and `%APPDATA%\@deepseek-ai\dsh-desktop\logs\crash-*.log` every 2 seconds. Safely tears down stuck crash dialogs/orphaned processes and relaunches Desktop in GUI mode within seconds.
- **Safe Task & Goal Resumption**
  - Leverages DSH's native JSONL interrupted-turn repair on cold open to automatically continue interrupted interactive Web UI turns (`followup`) and re-arm previously active, armed `Goals`.
  - **Skips Bots & Subagents**: Automatically excludes subagents, headless calls, and QQ bridge workspaces (`qq-workspaces` and `qq-*` RPC IDs).
  - **At-Most-Once Reservation**: Reserves recovery attempts atomically on disk before opening or dispatching so interrupted handoffs never double-send prompts.
- **Defense-in-Depth Safety Guardrails**
  - **Kernel-Verified Process Identity**: Holds a Windows process handle while verifying `MainModule.FileName + StartTime (FILETIME UTC) + Host Generation` before terminating anything—immune to Windows PID reuse and free of fragile UI keystrokes.
  - **90-Second Poison-Pill Session Quarantine**: If a resumed session crashes the Host again within 90 seconds, that session is persistently quarantined from future automatic continuation.
  - **Exponential Backoff & Global Circuit Breaker**: Backs off `2s → 5s → 12s → 30s` and opens a circuit breaker after 5 restarts in 5 minutes; automatically resets after 3 minutes of healthy operation.
  - **Clean Exit Awareness & Cookie Pruning**: Recognizes intentional user quits (`shutdown` IPC) without relaunching, and expires excess stale `dsh-auth-*` cookies on authenticated localhost responses.
- **Built-In Settings Dashboard (`Settings → Desktop watchdog`) & Agent Tool**
  - Real-time dual-process health cards, 2×2 mutual rescue statistics, recent 20-event timeline, inline policy editor (persisted via DSH's official `configEditor`), one-click breaker/quarantine reset, and a 2-step confirmed **Restart Desktop** button.
  - Exposes a matching `desktop_watchdog` agent tool (`status` | `reset-breakers`).

---

## Requirements

- **OS**: Windows 10 / Windows 11
- **Host**: DeepSeek Harness Desktop `>= 0.2.2-rc.5` (remains a harmless no-op on non-Windows or CLI `dsh web` / `dsh tui` hosts)
- **Runtime Dependencies**: **None** (pure ESM + Node built-ins + inbox Windows PowerShell)

---

## Installation

### Option 1: Install directly from GitHub via CLI

```powershell
dsh plugin --profile desktop add github:tianmengsky/dsh-desktop-watchdog
```

### Option 2: Clone & add in Desktop UI

```powershell
git clone https://github.com/tianmengsky/dsh-desktop-watchdog.git
```

1. In DeepSeek Harness Desktop, open **Plugins → Add plugin**;
2. Select the cloned `dsh-desktop-watchdog` folder;
3. Open **Settings → Desktop watchdog** to verify the green **Two-way protection active** badge.

Starting with **v0.2.1**, loading the updated Host plugin automatically verifies and replaces an older background guardian. A pending planned restart defers the upgrade. The **Guardian upgraded** timeline entry shows both versions.

If Desktop crashes again before its Host attaches, the guardian reads the new reports, verifies the modal shell's process identity and waits for it to exit before retrying with backoff. Retries count as one rescue per incident. A silent handoff can retry after 90 seconds only when the old processes have exited and the profile lock is free. A live lock owner can take longer to start. At the restart limit, the last crash dialog stays available for diagnosis.

---

## Configuration (`Settings → Desktop watchdog`)

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | Enables the watchdog and keeps the detached `guardian` active. |
| `autoRestart` | `boolean` | `true` | Automatically clears crash dialogs and relaunches Desktop after crashes. |
| `autoResumeInterruptedTurns` | `boolean` | `true` | Resumes interrupted interactive Web UI turns (sends a model request). |
| `autoResumeGoals` | `boolean` | `true` | Re-arms previously active and armed Goals after recovery. |
| `maxRestartsInWindow` | `integer` | `5` | Max automatic restarts allowed within a 5-minute rolling window (`1–20`). |
| `excludeCwdPatterns` | `string[]` | `["qq-workspaces"]` | Case-insensitive path fragments excluded from automatic session continuation. |
| `includeCwdPatterns` | `string[]` | `[]` | Optional allowlist of workspace path fragments (`excludeCwdPatterns` wins). |
| `continuePrompt` | `string` | *(built-in)* | Prompt delivered when continuing an interrupted interactive turn. |

---

## Offline Testing

The offline tests use temporary directories, fake clocks and injected process stubs. Run them directly from the checkout:

```powershell
node --test --test-reporter=spec
powershell.exe -NoProfile -ExecutionPolicy Bypass -File test/identity.ps1
npm run check
npm pack --dry-run --ignore-scripts
```

---

## License

[MIT](./LICENSE) © 2026 [tianmengsky](https://github.com/tianmengsky)
