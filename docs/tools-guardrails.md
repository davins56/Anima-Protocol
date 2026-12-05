# Companion tools guardrails: schema (feature/tools-guardrails-schema)

Migration: `supabase/migrations/20261111020000_tools_guardrails.sql`. The API in `artifacts/api-server/src/routes/tools.ts` and `src/lib/tools/` uses it (see "API" below). Chat does not start tools yet. The owner approved applying it to production (2026-12-05). Nobody has to run it by hand: when `ANIMA_TOOLS` is on and the four tool tables are missing, the first `/api/tools` request runs the migration itself (a verbatim copy in `src/lib/tools/toolSchemaSql.ts`, kept in sync by `test/toolSchemaSql.test.ts`), as one transaction under an advisory lock. It also creates `public.anima_forbid_mutation()` if that function is missing, and never replaces it. A failed create is logged as `[tools] could not create the tool tables` and retried after a minute. With `ANIMA_TOOLS` off, nothing touches the database.

## Rules the schema encodes
- **Only an explicit command or button triggers a tool.** `tool_action_log.trigger_kind` is `command` (for example `/search`, `/read <url>`, `/webhook <name>`) or `button`. Plain language, initiative, background and cron have no value to write. The only other value is `settings_test`: a webhook test from Settings, which must have no turn.
- **Every chat-triggered row names its user turn.** It must have `turn_id`, `conversation_id` (= `chat_sessions.id`, as in `memory_events`) and `user_message_id = turn_id || ':user'` (the `chat_turns` convention). The API must take these from the `chat_turns` row its own request created, never from the request body.
- **Per-action order.** Each action has its own `seq`, starting at 1. A BEFORE INSERT trigger requires:
  - the next `seq`, with no gaps or repeats;
  - the same user, companion, conversation, turn, tool and trigger kind as row 1;
  - no event after a terminal one (`succeeded | failed | denied | expired | stopped`);
  - at most one `started` per action;
  - a `started` that follows `confirmation_required` only once that confirmation is `confirmed`.
- **Events:** `started | confirmation_required | progress | succeeded | failed | denied | expired | stopped`. Denials say why in `reason`, for example `not_allowed`, `killed`, `user_denied`, `ssrf_blocked` or `limit`.
- **Append-only.** `anima_forbid_mutation()` blocks UPDATE, DELETE and TRUNCATE on the log, the same as `memory_recalls` and `search_audit`.
- **Confirmations** (`tool_pending_confirmations`):
  - Each row has `target`, `payload_summary`, `amount`/`currency` (required for `purchase`) and `request_hash` (sha256 hex).
  - Rows are created `pending` and change status once. Nothing else can change, including `request_hash`, `payload_summary`, `amount` and `expires_at`.
  - `confirmed` is never allowed at or after `expires_at`, and `expired` only after it. Both checks use `clock_timestamp()`.
  - Rows can never be deleted.
- **Permissions are per companion.** `tool_permissions(user_id, character_id, tool)`. No row, or `allowed = false`, means denied. `confirm_all` can only add confirmations.
- **Kill switches.** The global switch is the Worker setting `ANIMA_TOOLS_KILL`, so there is no table for it, and changing it needs a secret or variable update. The per-user switch is `tool_user_settings.tools_killed`, where no row means not killed.
- **Outside fetches run on the Cloudflare Worker.** `target_host` and `resolved_ip` record the host and the address that was checked. The Worker's `fetch` cannot be pinned to that IP, so a DNS answer can change between the check and the connection. That race is open for security review. The `/read` executor (once wired into `/api/tools`) narrows it with a second DNS check after the fetch (see `docs/web-read.md`).
- **RLS.** RLS is on for all four tables.
  - `authenticated` may only SELECT its own action-log rows (`auth.jwt()->>'sub'`), and has no other privilege on these tables.
  - `anon` has none.
  - The API writes through its own DB role.

## What the DB does not prove
- A `started` row is a claim. Nothing in Postgres stops an executor from running a tool without logging it. The `ToolContext` and executor checks in code are still required.
- Attempts from background turns have no turn, so they cannot be logged here. Code must reject them and use app logs.
- Changes to permissions and kill switches are mutable rows with `updated_at`, with no audit trail.
- Each action has one confirmation (`action_id` is UNIQUE). A webpage action that needs several confirmed steps would need one action per step, or a schema change.
- Account deletion conflicts with append-only, the same as for `search_audit` and `memory_recalls`.

## API (`/api/tools`, `routes/tools.ts`)
Client: `artifacts/anima-protocol/src/lib/tools/toolsApi.ts`. Off unless the Worker setting `ANIMA_TOOLS` is `on`; `ANIMA_TOOLS_KILL` is the global kill switch.

| Route | What it does |
|---|---|
| `GET /settings?character_id=` | Per-tool `enabled`, `confirm_all`, `requires_confirmation`, `daily_limit`, `used_today`, `remaining`, `available`, plus `killed` / `killed_by` (`global` or `user`). |
| `PUT /settings` | `{ character_id, tools?: [{ tool, enabled?, confirm_all?, daily_limit? }], tools_killed? }`. Turning the per-user kill on also stops open actions. Proposed shape: the client has no writer yet. |
| `GET /actions?character_id=&limit=20` | `{ actions: [latest frame per action] }`, newest first. |
| `POST /actions/:id/confirm` | `{ confirmation_id, decision: "confirm" \| "deny", request_hash }`. Confirm starts the executor in the background; follow it on `/events`. |
| `POST /actions/:id/stop`, `POST /stop` | Stop one action, or every open action. Cancels a pending confirmation and aborts a running executor. |
| `GET /actions/:id/events?after_seq=N` | SSE, `event: tool` / `data: {"tool": frame}`, until the action ends or about 25 s pass. |
| `GET /actions/:id/preview` | `501 preview_not_available` until phase 3. |

Frame: `{ action_id, tool, turn_id, user_message_id, character_id, seq, event, summary, reason, confirmation?, result?, created_at }`. `confirmation` (webhook and browser only) is `{ id, action_kind, expires_at, request_hash, target, payload_summary, amount, currency, status }`.

Errors: `400 character_id_required`, `invalid_tool`, `duplicate_tool`, `invalid_daily_limit` or `invalid` for a bad body; `401 auth`; `503 tools_disabled`; `503 tools_schema_missing` while the tables are missing and could not be created (see the Worker log); `404 not_found` (also for another user's action); `409 already_decided`; `410 expired`; `412 changed` (on confirm: hash differs or is malformed; deny ignores the hash); `423 killed` with `killed: true` (confirm only: deny and stop still work); `501 not_available` when no executor is registered for the tool; `500 error` otherwise.

A confirm re-checks the companion's permission and daily limit; if either fails now, the action is denied (`not_allowed` or `limit`) instead of run. Stop also reaches a run on another Worker isolate: the executor checks the log every second and aborts once it sees `stopped`.

Nothing in `/api/tools` starts a tool. The chat route calls `startToolAction()` from `lib/tools/toolActions.ts` with the turn ids from the `chat_turns` row it created. That function checks the flag, kill switches, permission (`not_allowed`), daily limit (`limit`) and confirmation rule, logs every step, and runs the executor registered with `registerToolExecutor(tool, fn)`.

Choices made without a spec (change freely):
- Default daily limits when `daily_limit` is NULL: web_search 25, web_read 50, webhook 20, browser 20.
- Confirmations expire after 10 minutes.
- `confirm_all` on web_search or web_read denies the action (`confirmation_unavailable`), because the confirmations table only allows webhook and browser.
- Expired confirmations are marked lazily, when the action is listed, replayed or confirmed.
