# AGENTS.md

## Project Goal & Intended Users
Single-user Windows local bridge connecting the **Antigravity 2.0 Standalone Desktop App** (over Chrome DevTools Protocol at `127.0.0.1:9333`) to a private **Telegram Forum Topics** Supergroup. Each Antigravity conversation maps to one Telegram Topic so the user can chat, invoke native Antigravity slash commands, and answer desktop-first permission or multiple-choice prompts from their phone without swipe-to-reply routing.

## SDD Mode & Spec Location
- **Mode**: `lean-spec` (Full mode for user-visible features).
- **Spec Location**: `specs/` (active living spec: `specs/0001-telegram-remote-v2.md`).
- **Task Slicing**: Use `.scratch/` if slicing tickets locally (no external issue tracker configured).
- Keep active specs versioned in Git alongside code and update them in the same change whenever behavior evolves.

## Technology Stack & Architecture
- **Runtime**: Node.js 24 + TypeScript (strict ESM, `tsx` for execution, `tsc --noEmit` for typechecking).
- **Telegram SDK**: `grammy` (native TypeScript types, Forum Topics support, Bot API HTML formatting including `<blockquote expandable>`).
- **Antigravity Bridge**: `chrome-remote-interface` over local CDP (`127.0.0.1:9333`). Never read or mutate `state.vscdb`, OS credential stores, or undocumented internal auth files; interact strictly through documented/sanctioned UI controls via CDP or local read-only config/skills paths.
- **State Persistence**: Atomic local JSON (`data/state.json`, gitignored) — avoids native C++ SQLite build dependencies on Windows.
- **Testing**: Built-in `node:test` + `node:assert/strict` (`node --import tsx --test`).

## Development Conventions & Constraints
- Apply `ponytail` at level `full` by default: smallest clean modular implementation, zero speculative abstractions or over-engineering.
- Strict TypeScript (`strict: true`, no `any` on public interfaces).
- Never hardcode, log, or commit `.env`, `data/state.json`, `BOT_TOKEN`, or user IDs. Keep `.env` in `.gitignore`.
- Never modify `antigravity-telegram-suite/` (kept temporarily as a working fallback until v2 passes live verification and is removed).

## Project Structure & Directory Map
- `specs/` — Living lean specs (`0001-telegram-remote-v2.md`).
- `src/` — Modular TypeScript source:
  - `config.ts`, `state.ts`, `queue.ts`, `index.ts`
  - `cdp/` (`client.ts`, `driver.ts`, `turn_tracker.ts`)
  - `watchers/` (`desktop_prompt_watcher.ts`)
  - `telegram/` (`formatter.ts`, `topics.ts`, `commands.ts`, `bot.ts`)
- `test/` — Unit and contract tests (`*.test.ts`).
- `scripts/` & root `.vbs`/`.bat` — Zero-PowerShell Windows launchers.
- `antigravity-telegram-suite/` — Legacy fallback reference (untouched; remove after v2 verification).

## Development, Build & Test Commands
- `npm run typecheck` — `tsc --noEmit`
- `npm test` — `node --import tsx --test test/*.test.ts`
- `npm start` — `node --import tsx src/index.ts`

## Verification & Acceptance Criteria
- Run `npm run typecheck` and targeted `node --import tsx --test <file>` on every edit.
- Before marking any milestone complete, run the full `npm test` + `npm run typecheck` and verify live end-to-end flows against Antigravity 2.0 CDP (`127.0.0.1:9333`) and the private Telegram Forum Supergroup.

## Project-Specific Engineering Rules
- **Turn-Fingerprinted Responses**: Capture `{ assistantTurnCount, lastAssistantHash }` before every send/click and serialize chat operations through a single FIFO queue so previous replies are never returned on new turns.
- **Desktop-First 20s Rule**: Poll desktop prompts every 2s; forward to Telegram only after 20s unanswered, and resolve cleanly whichever side (desktop or Telegram) acts first.
- **Topic Safety**: Closing or deleting a Telegram Topic only archives its local mapping in `data/state.json` and must never delete the Antigravity conversation.

## Active Skills, Plugins & MCP Map
- `lean-spec` — Authoring and updating `specs/*.md`.
- `tdd` — Writing tests first from `AC1..ACn` before implementation.
- `ponytail` (`full`) — Default coding and refactoring discipline.
- `code-review` — Fresh read-only Standards + Spec review after implementation.
- `diagnosing-bugs` — Diagnosing stubborn CDP/DOM/Telegram issues.
- `context7-mcp` — Fetching up-to-date `grammy` and `chrome-remote-interface` docs (preferred over installing redundant third-party skills).
- `antigravity-guide` — Antigravity 2.0 Standalone reference.
