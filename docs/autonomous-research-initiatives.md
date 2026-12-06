# Autonomous Research and Initiative Layer

## V1 scope

The initiative board gives each Anima a private, user-owned set of goals and
opt-in research watches. Initiatives have a short title, objective and
active/paused/completed state. A watch contains a bounded search query and a
cadence between 6 and 168 hours. Creating a watch is the explicit consent
action for recurring external research.

The watch query is sent to the configured search provider on each run; users should not place sensitive/private details in queries. The hourly Cloudflare Worker cron claims at most 20 due watches using
PostgreSQL `FOR UPDATE SKIP LOCKED`, advances each next-run time before
provider I/O, and delegates to the existing `runCompanionSearch` service.
That service continues to enforce per-Anima search enablement, provider
configuration, query filtering, audited results and the user's daily search
limit. Scheduled research never sends a push notification and never writes
results to durable memory.

Every run creates a private `anima_initiative_activity` entry with its status,
search audit identifier and at most five bounded source records. A failed run
is recorded and does not prevent later watches in the batch from running.
Users can pause, resume, delete or manually run a watch. Disabling or deleting
a watch stops future scheduled execution.

## API

All endpoints require a Clerk session and verify that the requested
`character_id` belongs to the signed-in user.

- `GET /api/initiatives?character_id=...` returns initiatives, watches and
  recent activity for one owned Anima.
- `POST /api/initiatives` creates an initiative from `character_id`,
  `title` and `objective`.
- `PATCH /api/initiatives/:initiativeId` changes its status.
- `POST /api/initiatives/watches` creates a recurring research watch from
  `character_id`, `query`, optional `initiative_id` and
  `cadence_hours`.
- `PATCH /api/initiatives/watches/:watchId` pauses/resumes a watch or changes
  its cadence.
- `DELETE /api/initiatives/watches/:watchId?character_id=...` removes a watch.
- `POST /api/initiatives/watches/:watchId/run` runs a watch immediately.

The service stores results as activity/provenance, not as instructions. Search
source text remains untrusted. No autonomous external writes, account actions,
memory mutations, or third-party code execution are permitted by this layer.

## Operations

Apply `supabase/migrations/20261206020000_anima_research_initiatives.sql`
before enabling the API or scheduled worker. The Worker already has an hourly
cron, so this feature does not add or alter cron expressions. Search provider
configuration and existing search enablement remain prerequisites. Migration
application, CI, and runtime verification are separate deployment steps.
