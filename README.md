<div align="center">

<img src="docs/assets/hero.jpg" alt="Antigravity Telegram Remote" width="100%" />

# Antigravity Telegram Remote

**Control your local Antigravity 2.0 Desktop agent from a private Telegram Forum Topics Supergroup.**

[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7_Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![grammY](https://img.shields.io/badge/Telegram-grammY-0088CC?style=flat-square&logo=telegram&logoColor=white)](https://grammy.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square&logo=windows&logoColor=white)](#windows-silent-launchers)
[![Tests](https://img.shields.io/badge/Tests-31_Passing-22C55E?style=flat-square)](#development--testing)
[![License: MIT](https://img.shields.io/badge/License-MIT-A855F7?style=flat-square)](LICENSE)

</div>

---

## Overview

**Antigravity Telegram Remote** is a lightweight, single-user Windows local bridge that connects the **Antigravity 2.0 Standalone Desktop App** (over Chrome DevTools Protocol on `127.0.0.1:9333`) to a private **Telegram Forum Topics Supergroup**.

Instead of relying on fragile swipe-to-reply routing or leaving long-running coding sessions blocked while you step away from your desk, each Antigravity conversation maps cleanly to its own **Telegram Topic**. You can monitor progress, approve permissions, answer multiple-choice agent prompts, switch models or execution modes, and pass native slash commands straight from your phone.

---

## Key Features

- **1:1 Forum Topic Routing** — Each Antigravity conversation maps to a dedicated Telegram Topic with automatic title sync and zero swipe-to-reply friction.
- **Desktop-First 20-Second Prompt Watcher** — Polls desktop permission dialogs and multiple-choice questions every 2s. If you answer at your desk within 20s, Telegram stays quiet; if you're away, the bot automatically creates/opens that chat's Topic and forwards the prompt with interactive inline buttons. Whichever side acts first resolves cleanly.
- **Live In-Place Model & Mode Control** — Switch between all live Antigravity models (including **Orchestrator** and per-model **Effort Tiers**) and execution modes (`Request Review`, `Auto`, `Turbo`) directly inside the inline menu via trusted CDP input dispatch.
- **Native Slash Command Pass-Through** — Reserved bot commands (`/chats`, `/quota`, `/model`, `/mode`, `/status`, etc.) control the bridge; everything else (including `/btw`, `/plan`, `/compact`, `/tdd`, and custom workspace skills) is forwarded verbatim into the active Antigravity conversation.
- **Live Sidebar Sync & Non-Destructive Archiving** — `/chats` mirrors your real desktop sidebar (filtering out headless subagent runs). Deleting a conversation on desktop automatically closes and archives its Telegram Topic; closing a Topic on Telegram never deletes your Antigravity conversation.
- **Clean Lifecycle UX** — Automatically clears previous `General` topic clutter on startup, posts the main control panel, and delivers a graceful offline notice (`🔴 Antigravity Remote v2 Stopped`) when stopped via `Stop Bot.bat`.
- **Visual Quota Monitoring** — Displays per-model remaining capacity with continuous color-coded progress bars (`🟢` / `🟡` / `🔴`).

---

## Mobile Experience

<div align="center">
  <img src="docs/assets/telegram-ui.jpg" alt="Antigravity Telegram Remote Mobile UI" width="100%" />
</div>

---

## Architecture

<div align="center">
  <img src="docs/assets/architecture.jpg" alt="System Architecture" width="100%" />
</div>

### Request & Prompt Flow

```mermaid
sequenceDiagram
    participant Phone as Telegram Forum Supergroup
    participant Bot as Local Node.js Bridge (grammY)
    participant Queue as FIFO Queue & Turn Tracker
    participant CDP as Pooled CDP Client (127.0.0.1:9333)
    participant Agy as Antigravity 2.0 Desktop

    Phone->>Bot: Message / Slash Command in Topic
    Bot->>Queue: Enqueue serialized chat operation
    Queue->>CDP: Fingerprint current turn {count, hash}
    CDP->>Agy: Switch conversation + dispatch message
    Agy-->>CDP: Stream assistant response
    CDP-->>Bot: New turn detected + Markdown -> Telegram HTML
    Bot-->>Phone: Formatted response (with expandable reasoning)

    Note over Agy,Phone: Desktop-First 20s Prompt Flow
    Agy-->>CDP: Permission / Question modal appears
    CDP-->>Bot: Detected (idle timer starts)
    alt Answered on Desktop < 20s
        Bot-->>Bot: Silent dismissal
    else Unanswered after 20s
        Bot-->>Phone: Auto-open Topic + Inline Allow/Deny or Options
        Phone->>Bot: User taps inline button
        Bot->>CDP: Trusted CDP click -> resolves modal
    end
```

---

## Performance & Engineering Highlights

Built for continuous background execution on Windows with minimal CPU, RAM, and GPU/layout overhead:

| Operation | Optimization | Measured Live Latency |
| --- | --- | --- |
| **Idle Prompt Poll** | Persistent pooled CDP WebSocket + splash-target filtering + cheap DOM pre-checks | **1–2 ms** |
| **Sidebar Chat List (`30` chats)** | Single Redux state eval (`trajectorySummaries`) | **1 ms** |
| **Model & Effort-Tier Discovery** | React fiber extraction with trusted CDP hover fallback | **374 ms** (down from ~4.0 s) |
| **Mode / Model Read** | Cached DOM selector read over pooled socket | **1–2 ms** |
| **Account Lookup** | Direct Redux `userStatus` read | **1 ms** |
| **Resident Memory (RSS)** | Zero native C++ dependencies; atomic JSON state + bounded caches | **~69 MB** |

Additional reliability guarantees:
- **Turn-Fingerprinted Responses**: Captures `{ assistantTurnCount, lastAssistantHash }` before every send and serializes operations through a single FIFO queue so stale replies are never returned on new turns.
- **Trusted CDP Input Dispatch**: Uses real `Input.dispatchMouseEvent` (`mousePressed` / `mouseReleased` / `mouseMoved`) so Base UI dropdowns and popovers respond identically to physical clicks.
- **Atomic Coalesced State Writes**: `data/state.json` uses serialized write-temp-and-rename persistence to prevent file corruption or Windows rename races.

---

## Quick Start

### Prerequisites

- **Windows 10/11**
- **Node.js 24+**
- **Antigravity 2.0 Standalone Desktop App** launched with `--remote-debugging-port=9333`
- A **Telegram Bot Token** from [@BotFather](https://t.me/BotFather)
- A private **Telegram Supergroup** with **Topics** enabled (add your bot as an Admin with `Manage Topics` and `Delete Messages` permissions)

### 1. Clone & Install

```bash
git clone https://github.com/Shahab-Esfandiar/antigravity-telegram-remote.git
cd antigravity-telegram-remote
npm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in your values:

```bash
copy .env.example .env
```

```env
BOT_TOKEN=123456789:your-telegram-bot-token-here
ALLOWED_USER_ID=123456789
FORUM_CHAT_ID=-1001234567890
CDP_PORT=9333
DESKTOP_PROMPT_DELAY_SEC=20
```

### 3. Run

```bash
npm start
```

Or use the included **Windows Silent Launchers** (no visible terminal window):

- **`Launch Antigravity + Bot.vbs`** — Starts Antigravity with `--remote-debugging-port=9333` (if not already running) and launches the bridge silently in the background.
- **`Start Bot Only.vbs`** — Starts only the Telegram bridge silently.
- **`Stop Bot.bat`** — Triggers a graceful shutdown (sends the offline notification to Telegram before exiting).
- **`Install Shortcuts.bat`** — Creates Desktop shortcuts and optionally registers Windows Startup auto-launch.

---

## Telegram Commands

| Command | Description |
| --- | --- |
| `/menu` | Open the main control panel in the `General` topic |
| `/chats` | List live desktop conversations and open/focus their Telegram Topic |
| `/model` | View and switch the active AI model, Orchestrator, and effort tier in place |
| `/mode` | Switch execution mode (`Request Review`, `Auto`, `Turbo`) in place |
| `/quota` | Check remaining model quota with color-coded progress bars |
| `/status` | Inspect CDP connection health, active chat, model, and mode |
| `/accounts` | View the signed-in Antigravity account |
| `/btw <prompt>` | Pass-through native `/btw` side-question directly to Antigravity |
| `/<any-skill>` | Any non-reserved slash command is forwarded verbatim to Antigravity |

---

## Project Structure

```text
├── src/
│   ├── index.ts                       # Entrypoint & graceful shutdown (.stop + signals)
│   ├── config.ts                      # Strict env validation
│   ├── state.ts                       # Atomic coalesced JSON state persistence
│   ├── queue.ts                       # FIFO serial execution queue
│   ├── cdp/
│   │   ├── client.ts                  # Persistent pooled CDP WebSocket client
│   │   ├── driver.ts                  # Antigravity 2.0 DOM, Redux & trusted-input driver
│   │   └── turn_tracker.ts            # Turn-fingerprinted completion tracker
│   ├── watchers/
│   │   └── desktop_prompt_watcher.ts  # Desktop-first 20s permission & question watcher
│   └── telegram/
│       ├── bot.ts                     # grammY bot lifecycle, General cleanup & sync loop
│       ├── commands.ts                # Control panel, inline menus & callback handlers
│       ├── router.ts                  # Reserved vs pass-through slash command router
│       ├── topics.ts                  # Forum Topic lifecycle & deletion reconciliation
│       └── formatter.ts               # Markdown-to-Telegram-HTML & quota bar renderer
├── test/                              # Unit & contract test suites (node:test)
├── specs/                             # Living lean-spec documentation
├── scripts/                           # Windows launcher & shortcut installers
└── docs/assets/                       # README visuals & architecture diagrams
```

---

## Security & Privacy

- **Strict Single-User Allowlist**: Every Telegram update is verified against both `ALLOWED_USER_ID` and `FORUM_CHAT_ID`; unauthorized senders and groups are silently ignored.
- **Local-Only CDP**: Connects exclusively to `127.0.0.1` — never exposes your desktop to the network.
- **Sanctioned UI Interaction Only**: Never reads or mutates `state.vscdb`, OS credential stores, or undocumented auth files.
- **Secret Hygiene**: `.env` and `data/state.json` are strictly gitignored and never logged.

---

## Development & Testing

This project uses Node's built-in `node:test` runner with strict TypeScript checking:

```bash
# Typecheck
npm run typecheck

# Run all 31 unit & contract tests
npm test
```

---

## License

Released under the [MIT License](LICENSE).
