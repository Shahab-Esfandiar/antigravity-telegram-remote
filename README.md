<div align="center">

<img src="docs/assets/hero.jpg" alt="Antigravity Telegram Remote" width="100%" />

# Antigravity Telegram Remote

*Control your local Antigravity 2.0 Desktop agent from a private Telegram Forum Topics Supergroup.*

[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7_Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![grammY](https://img.shields.io/badge/Telegram-grammY-0088CC?style=flat-square&logo=telegram&logoColor=white)](https://grammy.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square&logo=windows&logoColor=white)](#quick-start)
[![Tests](https://img.shields.io/badge/Tests-31_Passing-22C55E?style=flat-square)](#development--testing)
[![License: MIT](https://img.shields.io/badge/License-MIT-A855F7?style=flat-square)](LICENSE)

</div>

---

## Overview

Antigravity Telegram Remote is a lightweight Windows bridge that links the Antigravity 2.0 Standalone Desktop App (via local Chrome DevTools Protocol on `127.0.0.1:9333`) to a private Telegram Forum Topics Supergroup.

When you step away from your desk during a long coding session, your agent often pauses for a shell permission or a clarifying question. Instead of dealing with fragile reply-routing or coming back to a stalled run, this bridge maps each Antigravity conversation to its own Telegram Topic. From your phone, you can read updates, approve commands, answer multiple-choice prompts, switch models or modes, and trigger native slash commands directly.

---

## ✨ Key Features

#### 1. Forum Topic Routing
*Every Antigravity conversation gets its own dedicated Telegram Topic with automatic title syncing. Just open a topic and type normally, with no swipe-to-reply routing needed.*

#### 2. Desktop-First Prompt Watcher (10s Delay)
*The bridge polls desktop permission dialogs and multiple-choice questions every 2 seconds. If you answer at your desk within 20 seconds, Telegram stays completely quiet. If you are away, the bot automatically opens that chat's Topic and forwards the prompt with interactive buttons. Whichever side responds first resolves cleanly.*

#### 3. In-Place Model & Mode Switching:
*Switch between live Antigravity models (including **Orchestrator** and individual **Effort Tiers**) as well as execution modes (`Request Review`, `Auto`, `Turbo`) right inside the inline menu using trusted CDP mouse dispatch.*

#### 4. Native Slash Command Pass-Through
*Built-in bot commands like `/chats`, `/quota`, `/model`, `/mode`, and `/status` control the bridge itself. Any other slash command (including `/btw`, `/plan`, `/compact`, `/tdd`, or custom workspace skills) is passed straight through to Antigravity verbatim.*

#### 5. Live Sidebar Sync & Safe Archiving
*The `/chats` list mirrors your real desktop sidebar and filters out headless subagent runs. Deleting a chat on desktop automatically closes and archives its Telegram Topic, while closing a Topic in Telegram *never* deletes the underlying Antigravity conversation.*

#### 6. Clean Lifecycle & Quota View
*On startup, the bot clears old clutter from the `General` topic and posts a fresh control panel. When stopped through `Stop Bot.bat`, it sends a graceful offline notice (`🔴 Antigravity Remote v2 Stopped`) before exiting. You can also check remaining model capacity anytime with `/quota`, rendered as color-coded progress bars (`🟢` / `🟡` / `🔴`).*

---

<div align="center">
  <img src="docs/assets/architecture.jpg" alt="System Architecture" width="100%" />
</div>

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

## ⚙️ Performance & Engineering Highlights

Designed to sit quietly in the background on Windows without eating CPU, RAM, or causing layout thrashing in the desktop app:

| Operation | How it stays fast | Measured Live Latency |
| :--- | :--- | :--- |
| **Idle Prompt Poll** | Persistent pooled CDP WebSocket, splash-target filtering, and cheap DOM pre-checks | `1-2 ms` |
| **Sidebar Chat List (30 chats)** | Single Redux state read (`trajectorySummaries`) | `1 ms` |
| **Model & Effort-Tier Discovery** | Direct React fiber extraction with trusted CDP hover fallback | `374 ms` *(down from ~4.0 s)* |
| **Mode / Model Read** | Direct DOM selector read over the pooled socket | `1-2 ms` |
| **Account Lookup** | Direct Redux `userStatus` read | `1 ms` |
| **Resident Memory (RSS)** | Pure TypeScript/Node with zero native C++ addons and bounded caches | `~69 MB` |

A few architectural choices that keep daily use reliable:

- **Turn-fingerprinted responses:** *Before sending any message, the bridge captures `{ assistantTurnCount, lastAssistantHash }` and serializes chat actions in a single FIFO queue so stale replies are never returned on a new turn.*
- **Trusted CDP input:** *Uses real `Input.dispatchMouseEvent` events (`mousePressed`, `mouseReleased`, `mouseMoved`) so Base UI menus and dropdowns behave identically to physical clicks.*
- **Atomic state writes:** *Local state in `data/state.json` is persisted through a serialized temp-file-and-rename queue to avoid file corruption or Windows rename races.*

---

## 🚀 Quick Start

### Prerequisites

- Windows 10 or 11
- Node.js 24+
- Antigravity 2.0 Standalone Desktop App launched with `--remote-debugging-port=9333`
- A Telegram Bot Token from [@BotFather](https://t.me/BotFather)
- A private Telegram Supergroup with **Topics** enabled (add the bot as an Admin with `Manage Topics` and `Delete Messages` permissions)

### 1. Clone & Install

```bash
git clone [https://github.com/Shahab-Esfandiar/antigravity-telegram-remote.git](https://github.com/Shahab-Esfandiar/antigravity-telegram-remote.git)
cd antigravity-telegram-remote
npm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in your credentials:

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

If you prefer running without a visible terminal window, use the included Windows launchers:

| Launcher | Purpose |
| :--- | :--- |
| `Launch Antigravity + Bot.vbs` | Starts Antigravity with `--remote-debugging-port=9333` (if not running) and launches the bot silently |
| `Start Bot Only.vbs` | Starts only the Telegram bridge in the background |
| `Stop Bot.bat` | Triggers a graceful shutdown and sends the offline notice to Telegram |
| `Install Shortcuts.bat` | Creates Desktop shortcuts and optionally adds the bridge to Windows Startup |

---

## 💬 Telegram Commands

| Command | Description |
| :--- | :--- |
| `/menu` | Open the main control panel in the `General` topic |
| `/chats` | List live desktop conversations and open or focus their Telegram Topic |
| `/model` | View and switch the active AI model, Orchestrator, and effort tier in place |
| `/mode` | Switch execution mode (`Request Review`, `Auto`, `Turbo`) in place |
| `/quota` | Check remaining model quota with color-coded progress bars |
| `/status` | Inspect CDP connection health, active chat, model, and mode |
| `/accounts` | View the signed-in Antigravity account |
| `/btw <prompt>` | Forward a native `/btw` side-question directly to Antigravity |
| `/<any-skill>` | Forward any non-reserved slash command verbatim to Antigravity |

---

## 📁 Project Structure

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

## 🔐 Security & Privacy

- **Single-user allowlist:** *Every incoming update is verified against both `ALLOWED_USER_ID` and `FORUM_CHAT_ID`. Unauthorized users and chats are silently ignored.*
- **Local-only CDP:** *Connects exclusively to `127.0.0.1` and never exposes your machine over the network.*
- **Sanctioned UI interaction:** *Never reads or modifies `state.vscdb`, OS credential stores, or internal auth files.*
- **Secret hygiene:** *`.env` and `data/state.json` stay strictly gitignored and are never printed to logs.*

---

## 🧪 Development & Testing

Built with Node's native `node:test` runner and strict TypeScript typechecking:

```bash
# Typecheck
npm run typecheck

# Run all 31 unit & contract tests
npm test
```

---

## 📄 License

Released under the [MIT License](LICENSE).
