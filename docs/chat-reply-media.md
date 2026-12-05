# Reply media row: Animate and Voice

Every finished companion reply that has spoken words or a photo gets a row of
finger-sized buttons under the bubble, always visible (no hover needed). The
row is hidden while a reply streams or is being edited.

- **Voice** reads the reply aloud through the existing `POST /api/tts`
  (ElevenLabs, the companion's own `elevenlabs_voice_id` when set), falling
  back to the device voice. Roleplay `*actions*` are skipped, so only the
  spoken words are read (`speakableText` in `useEmotionalVoice.js`). Tap again
  to stop. This replaces the small corner speaker icon.
- **Animate** shows only when the reply carries a photo (the existing
  companion-photo / scene-photo pipeline, see `companion-photos.md`). It turns
  the still into a "living photo": a slow push-in, drift and light sweep done
  in CSS (`livingPhoto.css`). It costs nothing and calls no model. Tap
  **Still** to stop. `prefers-reduced-motion` turns the motion off.

Nothing plays or moves until the person taps.

Code: `src/components/chat/ReplyMediaActions.jsx`, `MessageBubble.jsx`,
`livingPhoto.css`; tests in `MessageBubble.media.test.jsx`.

Already in place before this change and reused as is:
- `*action*` narration renders in italics in every bubble path
  (`MessageMarkdown` and `renderItalicText`).
- Scene photos alongside replies, on request and occasionally unprompted, with
  the existing adult gate and limits (`companion-photos.md`).

Not built yet: real image-to-video. A paid provider (for example an
image-to-video model on fal.ai, which this repo already calls for photos via
`FAL_KEY`) could replace the CSS loop behind the same button. That needs the
owner's go-ahead because it costs money per clip.

## Real ElevenLabs voices

Voice uses ElevenLabs only when the Worker has `ELEVENLABS_API_KEY`. Without
it, `POST /api/tts` answers 503 and the button falls back to the device's
built-in speech, which sounds robotic. The key can be a Worker secret or a
Secrets Store binding; both reach `process.env` (it is listed in
`CLOUDFLARE_RUNTIME_ENV_NAMES`). `ELEVENLABS_VOICE_ID` sets the default voice.

Each companion's voice is picked in its edit form (ElevenLabs Voice picker),
which now loads the account's voices from `GET /api/voices`. The old
`functions.invoke("elevenLabsVoices")` stub always returned an empty list.
