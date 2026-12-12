# Antigravity Telegram Remote v2
Control Antigravity 2.0 Standalone from a private Telegram Forum Topics Supergroup with one Topic per conversation, turn-fingerprinted replies, and 10s desktop-first prompts.

Status: Draft | Mode: Full
Metric: Duplicate/stale reply rate on sequential turns 100% eliminated -> 0%; Topic routing -> 100% zero-swipe-to-reply

## Problem
- Who: Single Windows developer running Antigravity 2.0 Standalone (`Auto` mode) when stepping away from the desk.
- Pain: `antigravity-telegram-suite` suffers from `waitForAgentResponse` race conditions that return a previous turn's reply onto a new message/button click, forces swipe-to-reply routing in one DM, and clutters messages with repeated headers and 20+ menu commands.
- Evidence: Observed live in `antigravity-telegram-suite/src/cdp_controller.js` (`GRACE_PERIOD_MS = 5000` without turn fingerprinting) and user-reported stale replies during sequential Telegram turns.

## Scope
In scope:
- Private Telegram Forum Topics Supergroup (`1 Antigravity conversation = 1 Topic`, On-Demand creation).
- FIFO task queue and Turn-Fingerprinted response engine over local CDP (`127.0.0.1:9333`).
- 10-second Desktop-first permission and `ask_question` watcher with dual-sided resolution.
- Clean live-editing Telegram HTML UI (thinking hidden by default, paragraph/code-block splitting >4,000 chars, `.md` file attachment >12,000 chars).
- 11 bot commands (`/chats`, `/model`, `/mode`, `/stop`, `/latest`, `/screenshot`, `/status`, `/restart`, `/quota`, `/accounts`, `/menu`) + pass-through of native Antigravity slash commands (`/plan`, `/goal`, `/btw`, `/compact`, etc.).
- Startup General-topic history cleanup (clearing bot-tracked General messages before posting the online status + main control panel) and graceful Windows shutdown notification (`🔴 Antigravity Remote v2 Stopped`).
- `/mode` offers exactly 3 presets (Request Review, Auto, Turbo). `/chats` mirrors Antigravity's sidebar (titled chats only); a chat deleted on desktop is removed from `/chats` and its Topic is closed + archived locally after 2 consecutive 15s checks (never when the live list is unreadable).
- Private DM redirect reminder and Windows launcher updates after v2 verification.

Out of scope:
- Multi-user access control, Telegram Mini App, Telegraph publishing, Work Orders, CronCrew scheduling, `/file`, `/cmd`, `/artifacts`, `/skills`, `/workspace`.
- Deleting Antigravity conversations from Telegram.
- Direct reads/writes to `state.vscdb` or OS credential stores.

## Flows
### 1. Telegram Topic Message -> Turn-Fingerprinted Response
1. User sends text or native slash command in Topic `T` -> Auth guard verifies `ALLOWED_USER_ID` and `FORUM_CHAT_ID`.
2. Task enters FIFO queue -> If `T`'s `conversationId` differs from the active Antigravity conversation, driver switches to it via CDP.
3. Driver captures `TurnSnapshot { assistantTurnCount, lastAssistantHash }` -> Sends message -> Polls until generation ends AND fingerprint advances -> Edits live status `⏳ Thinking · Ns` into final HTML response.

### 2. Desktop-First 10s Prompt
1. `DesktopPromptWatcher` polls active Antigravity CDP target every `2000ms` -> Detects open permission card or `ask_question` modal.
2. If unanswered for `>=10000ms` -> Resolves or creates Topic for that conversation -> Posts structured card with inline buttons.
3. Whichever side acts first (Telegram button click via CDP or Desktop user click) resolves the card and updates the Telegram keyboard to a status badge.

### 3. On-Demand Topic Creation
1. User picks a chat in `/chats` (backed by Redux `trajectorySummaries` + active desktop chat) or a desktop permission/`ask_question` prompt reaches `>=10000ms` -> Bot creates a Telegram Topic, saves `conversationId <-> topicId` in `data/state.json`, and renames the Topic once when Antigravity generates a non-placeholder title.

## Requirements
R1. While listening for updates, the system must process commands/messages only from `ALLOWED_USER_ID` inside `FORUM_CHAT_ID`, silently ignore other users, and reply to `ALLOWED_USER_ID` in private DMs with a redirect reminder containing a button/link to `FORUM_CHAT_ID`.
R2. The system must persist `conversationId <-> topicId` mappings (and General-topic message IDs) atomically in `data/state.json` and create Topics only on `/chats` selection or a desktop prompt reaching `>=10000ms`.
R3. When Antigravity replaces a placeholder title (`"New Chat"`) with a generated title, the system must rename the linked Topic once; if a Topic is closed or deleted in Telegram, the system must mark the mapping archived locally without deleting the Antigravity conversation.
R4. The system must serialize all CDP chat operations through a single FIFO queue and auto-switch Antigravity to the Topic's `conversationId` via CDP when it differs from the active desktop conversation.
R5. Before sending a prompt or clicking an option, the system must capture `{ assistantTurnCount, lastAssistantHash }` and wait up to `450000ms` until generation stops AND `(assistantTurnCount > beforeCount || lastAssistantHash !== beforeHash)`, never returning the prior turn's text.
R6. While waiting for a reply, the system must display one status message (`⏳ Thinking · Ns`, updated every `5000ms`), replace it in place with the final HTML reply (or first chunk), and hide Thinking/tool-call blocks by default.
R7. When formatted HTML exceeds `4000` characters, the system must split only at paragraph or fenced code-block boundaries with balanced HTML tags; if raw response exceeds `12000` characters, it must send a `1500`-character summary plus a `.md` document attachment.
R8. While not mid-Telegram-send, the system must poll CDP every `2000ms` and post one card per open permission or `ask_question` prompt that remains unresolved for `>=10000ms` into that conversation's Topic (creating the Topic if unmapped).
R9. When the user clicks a Telegram prompt button, the system must click the matching desktop button via CDP and replace the keyboard with `✅ <label> (Telegram)`; if resolved on desktop first, it must replace the keyboard with `✅ Answered on Desktop`.
R10. When the user sends a `/command` in a Topic that is not one of the 11 reserved bot commands, the system must forward it verbatim into that conversation's Antigravity input; `/plan`, `/goal`, and `/btw` must appear in Telegram's command menu as shortcuts.
R11. The system must provide `/chats`, `/model`, `/mode`, `/stop`, `/latest`, `/screenshot`, `/status`, `/menu`, and `/restart` via inline keyboards and CDP.
R12. The system must provide `/quota` (read live 5-hour and weekly family quota with thin continuous colored bars via CDP, excluding internal/orchestrator models) and `/accounts` (display active account and switch between the user's 2 Google accounts via Antigravity's UI/CDP only).
R13. While the user chats on desktop, the system must forward only `>=10000ms` unanswered permission/question prompts (`R8`) and must not mirror normal desktop replies unless `/latest` is invoked.
R14. If CDP `127.0.0.1:9333` is unreachable, the system must reply with `"⚠️ Antigravity CDP (port 9333) is not reachable. Start Antigravity with Launch Antigravity + Bot.vbs."` and keep polling without crashing.

## Acceptance
AC1 <- R1: Unauthorized sender receives no reply; `ALLOWED_USER_ID` in DM receives redirect reminder with `FORUM_CHAT_ID` link.
AC2 <- R2,R3:
- Given: `/new` is invoked in General Topic and Antigravity later renames `"New Chat"` to `"Fix Auth"`.
- When: First turn completes and user later deletes the Telegram Topic.
- Then: Topic is created on demand, renamed once to `"Fix Auth"`, and deleting the Topic marks `archived: true` in `data/state.json` without touching Antigravity.
AC3 <- R4,R5:
- Given: Topic A and Topic B receive messages 500ms apart while desktop is on Chat A.
- When: Queue processes Topic A then switches to Chat B.
- Then: Turn B captures Chat B's snapshot and returns only Chat B's newly generated reply, never Chat A's or Chat B's previous reply.
AC4 <- R6,R7: Status edits from `⏳ Thinking · 5s` into final HTML; a `5000`-char response with a fenced code block splits cleanly with balanced tags; a `13000`-char response sends a `1500`-char summary + `.md` file.
AC5 <- R8,R9,R13: Desktop permission open `<10s` triggers zero Telegram messages; at `>=10s` posts one card in the chat's Topic; desktop click updates keyboard to `✅ Answered on Desktop`; Telegram click triggers desktop click and updates to `✅ <label> (Telegram)`. Normal desktop turns emit no Telegram reply.
AC6 <- R10,R11,R12: `/plan test` forwards verbatim to Antigravity; `/quota`, `/accounts`, and core commands render working inline controls; `/accounts` switches via UI without touching `state.vscdb`.
AC7 <- R14: Stopping Antigravity returns the exact CDP unreachable warning and recovers automatically once port `9333` reopens.

## Edge Cases
| Case | Input / Trigger | System Behavior | R |
|---|---|---|---|
| Empty message | Whitespace-only text in Topic | Ignore silently, do not enqueue | R4 |
| Stale button | Click callback on already-resolved prompt | Answer toast `"Already resolved"`, replace keyboard with `✅ Already resolved` | R9 |
| Concurrent send | Two messages in 2 Topics within 1s | Second waits in FIFO queue; send `🕒 Queued (#1)` notice | R4 |
| Concurrent resolve | Desktop and Telegram click same prompt | First succeeds; second sees prompt gone and sets `✅ Already resolved on Desktop` | R9 |
| Deleted Topic | Prompt due for archived/deleted Topic | Recreate Topic on Telegram `400 thread not found`, update `data/state.json`, post card | R2,R3 |
| Turn timeout | Generation exceeds `450000ms` | Edit status to `"⚠️ Timed out after 450s. Use /latest or /stop."`, release queue | R5 |
| Unchanged title | Antigravity title stays `"New Chat"` | Keep initial Topic name without extra rename API calls | R3 |
| CDP offline | Port `9333` closed during send or poll | Reply with exact port-9333 warning; watcher skips cycle without throwing | R14 |

## States & UI Copy
- Live status: `"⏳ Thinking · 5s"` (updates every 5s)
- Queued notice: `"🕒 Queued (#1)"`
- Permission card: `"🔐 Permission Required (Desktop · 10s)"`
- Question card: `"❓ Question from Antigravity (Desktop · 10s)"`
- Resolved badges: `"✅ Answered on Desktop"`, `"✅ <label> (Telegram)"`, `"✅ Already resolved"`
- DM redirect: `"💬 Please use the Antigravity Forum group so each chat stays in its own Topic."`
- CDP offline: `"⚠️ Antigravity CDP (port 9333) is not reachable. Start Antigravity with Launch Antigravity + Bot.vbs."`

## Contract
- `TopicMapping`: `{ conversationId: string; topicId: number; title: string; titleSynced: boolean; archived: boolean }`
- `TurnSnapshot`: `{ assistantTurnCount: number; lastAssistantHash: string; capturedAt: number }`
- `DesktopPrompt`: `{ requestId: string; kind: 'permission' | 'modal'; header: string; actions: { label: string; role: 'allow' | 'deny' }[]; options?: string[]; conversationTitle?: string }`
- `TaskQueue.enqueue<T>(label: string, task: () => Promise<T>): Promise<T>`

## Stack & Decisions
- Language: `TypeScript (Node 24 + tsx)` instead of `plain JS`, for strict contracts across CDP and Telegram modules.
- Telegram SDK: `grammy` instead of `telegraf`, for native TypeScript types and first-class Forum Topics support.
- CDP Client: `chrome-remote-interface` instead of `Playwright`, to attach directly to Antigravity 2.0 on `127.0.0.1:9333` with minimal overhead.
- Storage: `Atomic JSON (data/state.json)` instead of `better-sqlite3`, avoiding C++ native compilation issues on Windows.
- Testing: `node:test` instead of `vitest`, zero extra test-runner dependencies on Node 24.
- Accounts/Quota: `CDP UI control` instead of `state.vscdb / credential-store injection`, obeying security and access-control boundaries.

## Change Map
- New: `AGENTS.md`, `specs/0001-telegram-remote-v2.md`, `package.json`, `tsconfig.json`, `src/**/*.ts`, `test/**/*.test.ts`
- Edit (post-v2 verification): `scripts/launch-all.ps1` (point to v2 entrypoint)
- Untouched: `antigravity-telegram-suite/` (kept intact as fallback until v2 passes live verification), `antigravity-telegram-suite/.env`, Antigravity `state.vscdb` and OS credential stores.

## Assumptions
1. ~Assumption: User creates a private Telegram Supergroup with Topics enabled and promotes the bot as Admin with `Manage Topics` — if missing, `R2` receives Telegram 400/403 and posts setup instructions in General.
2. ~Assumption: Antigravity 2.39.0 DOM selectors for turns, `Stop` button, `ask_question`, permission cards, and account menu remain consistent with our live instance — if an update changes selectors, `R5, R8, R11, R12` require updating `src/cdp/driver.ts`.
3. ~Assumption: Antigravity 2.0 exposes account switching for the user's 2 Google accounts inside its UI/profile menu without token injection — if re-authentication is required on switch, `/accounts` triggers the UI switch flow and reports status (`R12`).

## Verification
- [ ] R2,R3,R4,R5,R6,R7,R8,R9 -> `npm run typecheck && npm test`
- [ ] R1,R10,R11,R12,R13,R14 -> Manual: Send DM (verify redirect), send `/new` + `/plan` + sequential messages in 2 Topics (verify zero stale replies), wait 20s on desktop `ask_question` & permission card (verify Topic card + dual-side resolution), run `/skills`, `/quota`, `/accounts`, and stop/restart Antigravity CDP.
