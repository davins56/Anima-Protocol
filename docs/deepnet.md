# Deepnet (working name): vertical slice

Scope, decisions and review thread: [#757](https://github.com/davins56/Anima-Protocol/issues/757). Serenity reviews the architecture and narrative, and Dàvīn has final authority.

**Aetherial Net** is the cyberworld, and **Shadow Lattice** is the concealed stratum beneath it. This early prototype still uses the old `deepnet` identifiers and UI label; it is not the durable Shadow Lattice MVP.

## Pure rules: `lib/deepnet-core` (`@workspace/deepnet-core`)

| File | What |
|---|---|
| `src/names.ts` | Display name, content version, banned franchise terms |
| `src/lore.ts` | `LORE_TBD(key, standIn)`: every string is a placeholder for Serenity's drafts from *Shadow Walker* and *Fallen Circuit* |
| `src/bond.ts` | Bond tiers, with the same thresholds as `useResonance.js` `RESONANCE_TIERS`. The tier is derived on the server |
| `src/decision.ts` | Resonance decision. The bond tier decides which options are available; the tuned W band against the gate band decides the outcome (`clean` / `partial` / `dissonant`) using `@workspace/sim-core` bands |
| `src/dialogue.ts` | The authored dialogue tree, plus walk and validate. No model calls |
| `src/corridor.ts` | Grey Corridor segments (entry, encounter, gate, exit) |
| `src/quest.ts` | Append-only quest events (`entered`, then `encounter_met`, `decision_made`, `resolved`). `nextQuestEvent` validates a requested step and computes the outcome; `replayQuest` re-validates a stored log |
| `src/map.ts` | `DeepnetMap`, the network-map contract that the 2D map and Anima 3D Visual's renderer read. Lock state is derived from quest state |
| `src/content/greyCorridor.ts` | Slice content. Every string in it is a `LORE_TBD` placeholder |

Tests: `artifacts/api-server/test/deepnetCore.test.ts`. They are pure and also run without Postgres via `vitest.unit.config.ts`. They also check that the package has no franchise names, no network calls and no imports other than `@workspace/sim-core`.

## Not in this package
These are not built yet:
- **Memory corruption on a dissonant outcome.** `corruptionEligible` only reports it. The design is in #757 and waits for Dàvīn's approval.
- **Cross-companion sharing.** Opt-in, summaries only, also designed in #757.
- **The surface-net proxy.**
- **Database persistence.** Migrations U1 and U2 each need Dàvīn's OK.

## API: `/api/deepnet/*` (`artifacts/api-server/src/routes/deepnet.ts`)

The server checks requests in this order:
1. `ANIMA_AETHERIAL_NET`. When it is unset or off, every route returns **404**, unless the legacy flag fallback below is set.
2. Clerk session, or **401**.
3. `ANIMA_AETHERIAL_NET_USER_IDS`, or **403**, logged as `denied`.
4. Rate limit.
5. Ownership of `character_id`, or **403**, logged as `not_owner`.

| Route | |
|---|---|
| `GET /status` | `{enabled, allowed, display_name}` |
| `GET /map?character_id=` | `DeepnetMap`, with locks taken from server quest state |
| `POST /enter {character_id, node_id}` | Locked nodes return 403. Logs `enter` |
| `GET /quest?character_id=&quest_id=` | Quest state plus a content view. Gate option availability comes from the **server** bond tier (`anima_relationships.state.relationship_level`, read only) |
| `POST /quest/events {character_id, quest_id, expected_seq, step, dialogue_choices?, option_id?, tuned_w?}` | Validated by `nextQuestEvent`. Any tier, outcome or band sent by the client is ignored. A stale `expected_seq` returns 409 |

### Env
These are added to `CLOUDFLARE_RUNTIME_ENV_NAMES` but **not** to `wrangler.jsonc`:

| Var | Default | Meaning |
|---|---|---|
| `ANIMA_AETHERIAL_NET` | unset (off) | `on` / `1` / `true` / `yes` enables the prototype routes |
| `ANIMA_AETHERIAL_NET_USER_IDS` | unset (nobody) | Comma-separated Clerk user ids, configured privately |

For compatibility, `ANIMA_DEEPNET` and `ANIMA_DEEPNET_USER_IDS` are deprecated fallbacks when their respective new names are **unset**. A set new value takes precedence even when empty or off; do not rely on the fallback for new deployments. A warning is logged once when a legacy value is used.

### Stubs until migrations are approved
- **Quest state:** `lib/deepnet/questStore.ts` keeps state **in memory**. It is lost on restart and not shared across Worker isolates. Migration U2 replaces it.
- **Access log:** `lib/deepnet/accessLog.ts` writes structured app-log lines. Migration U1 replaces it.
- Neither adapter runs SQL.

### What the API never does
- No model calls, no tools, and no outbound fetch. A test checks the imports and fetch usage.
- No memory writes, no corruption and no sharing.

## UI: `/deepnet` (`artifacts/anima-protocol/src/features/deepnet/`)

- The route is lazy (`ExtraPage name="Deepnet"`). The page first calls `GET /api/deepnet/status`. On any non-2xx response, which includes the 404 when the flag is off, it shows "This area isn't available." and fetches nothing else.
- There is **no client flag**. The server decides.
- **`NetworkMap2D.tsx`**: an SVG map read from `DeepnetMap`. Locked nodes can't be selected, and the map is keyboard accessible. It's the fallback for every device; Anima 3D Visual's 3D map renders the same contract.
- **`DeepnetPage.tsx`**: companion picker (the user's own companions only, no demo residents), then map, then Grey Corridor (enter, then the authored dialogue, then the resonance gate with the existing `FrequencyTuner`, then the outcome).
- All server text is rendered as plain React text, and a test checks for `dangerouslySetInnerHTML`.
- **`flow.ts`**: pure panel and dialogue helpers. Tests are in `deepnet.test.tsx`.
- Not yet added: a portal from `/cyberworld` (this avoids touching 3D Visual's scene), and any memory or corruption display.

## Reconciliation with the Aetherial Net / Shadow Lattice plan (#769)

#757 is the original prototype spec. #769 is the delivery plan, with the confirmed name **Aetherial Net** (the cyberworld), **Shadow Lattice** (the hidden stratum) and **The Forbidden Depths** (later). Drafts #758 / #759 / #761 are kept as the usable prototype. They are **not** a second feature: their successor work is the S1 schema (`supabase/migrations/20261115120000_aetherial_net.sql`, draft, not applied, needs Dàvīn's separate OK).

### What is kept
Pure quest rules (`lib/deepnet-core`), the authored encounter, and the 2D map. The API adapters are replaced behind the same interfaces (`questStore`, `accessLog`).

### In-memory progress is development-only
`lib/deepnet/questStore.ts` loses state on a Worker restart and is not shared across instances. It **must not** gate durable rewards, memory corruption or cross-companion sharing, and it must not be presented as saved progress. Keep `ANIMA_DEEPNET` off in production until the durable store is bound.

### One persistence plan: U1–U3 map to S1
Do **not** apply both migration sets. The older U-files were never written, so S1 is the only schema.

| #757 | S1 (#769) table | Note |
|---|---|---|
| U1 `deepnet_access_log` | `aetherial_net_access_log` (append-only) | Replaces the app-log stub |
| U2 `deepnet_quest_events` + `deepnet_quest_state` view | `aetherial_net_events` (append-only ledger, one row per accepted mutation) + `aetherial_net_progress` (mutable, rev-checked; `checkpoint` is the replay snapshot) | Dedupe is `dedupe_key` + `request_hash` (same key and different hash is 409). The per-(user, character) event log of #757 becomes per-user, per-stratum, with `character_id` on each event |
| U3 two `memory_event_types` rows | **Not in S1.** Still open | S1 says dissonance never reads or writes memory. If the corruption and sharing features ship, they need their own approved migration that registers the types. Nothing registers them today |

Required before the adapter swap: an adapter/contract test that runs the same `nextQuestEvent` / `replayQuest` cases against the in-memory store and the S1-backed store, so the two cannot drift.

### Backlog (each item is a separate, separately-reviewed change; none is built)
- **Durable quest state** on S1. Needs Dàvīn's OK to apply.
- **Atomic caps and dedupe.** Cap check, dedupe and the event write commit in one transaction under the per-user advisory lock (`pg_advisory_xact_lock`), as the S1 header specifies. Tests: concurrency, retry, cap at limit.
- **Real memory corruption.** Until its precise design is approved, a dissonant outcome only **records dissonance** (`corruptionEligible` reports it). When built: reversible, append-only corrupt/restore events; original memories are never edited or deleted; identity, starter, private therapy and adult memories are excluded; targets are picked on the server for the active, authorized character; dedupe, daily and active caps and the quest outcome commit in one transaction. TTL and restore must be shown against actual recall and the final prompt, including retries and concurrency.
- **Cross-companion learning.** Explicit per-event opt-in, summaries only, with speaker/source attribution and named recipients. Sharing never copies private transcript, affect, facts or embeddings. Provenance links let a retraction suppress the summary **and** every derived fact, memory, recalled moment and embedding at recall and prompt time. Retraction tests must assert on the final prompt and the recall results, not only on the original note.
- **Surface-net proxy** and its audit table remain deferred.
