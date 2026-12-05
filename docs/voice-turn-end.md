# "Did they finish talking?" (hands-free voice input)

Chat → Voice Input has a **Hands-free (send when I'm done)** switch (off by
default, remembered on the device). With it on, the panel sends by itself
when the person has finished their turn, instead of waiting for Send.

## How it decides

1. **Pause.** After 0.9 s with no new words (`PAUSE_MS`), the browser asks
   `POST /api/chat/turn-end { text }`.
2. **Word check** (`api-server/src/lib/turnEnd.ts`, free): a trailing
   "and", "so", "um", "the", a comma or "..." means *not done*; a question
   mark or a short whole answer ("yes", "thanks") means *done*.
3. **Small model** for unclear cases only: Workers AI
   `@cf/meta/llama-3.2-3b-instruct`, one-word YES/NO, 700 ms timeout.
   `ANIMA_TURN_END_MODEL` picks another `@cf/...` model or `off` (word check
   only).
4. **Fallbacks.** If the model is off, slow or fails, an unclear pause counts
   as done. If the check says *not done*, the panel keeps listening and sends
   anyway after 3 s of silence (`MAX_QUIET_MS`). A new word cancels any
   pending decision.

The turn-end check stores no transcript; a message it sends follows normal
chat retention. The route needs sign-in, takes at most 16 KB, and is rate
limited (90/min).
Barge-in (talking over the companion) is unchanged.
