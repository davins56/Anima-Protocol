# Expression tags in the reply stream (ACT)

The companion can mark how she looks on a sentence with a tag right before it:

```
Oh! <|ACT {"expression":"happy","duration":3}|> You came back.
```

The tag is never shown, stored or spoken. The person sees "Oh! You came back."
and the companion's portrait (header ring and mood chip) shows *happy* from
that sentence on, for `duration` seconds, before the settled mood returns.

## Switch

| Variable | Default | Effect |
|---|---|---|
| `ANIMA_ACT_TAGS` (Worker var) | off | `on` adds one short prompt line asking the model for tags. |

With the flag off nothing asks for tags, but any tag the model writes anyway
is still removed, on the server and again in the browser.

## Tag

`<|ACT {json}|>`, at most 200 characters, on one line. Longer runs, or runs
that cross a line break, stay plain text.

| Field | Values |
|---|---|
| `expression` | `happy`, `playful`, `romantic`, `anxious`, `sad`, `hostile`, `fearful`, `curious`, `tender`, `watchful`, `cold`, `neutral`. Common words map onto these (e.g. `smiling` → happy, `nervous` → anxious). Unknown words carry no expression. `<|ACT sad|>` also works. |
| `duration` | Seconds, clamped to 0.5–12. Default 4. |
| `motion` | Optional gesture word for world bodies (`nod`, `wave`, …), lower-case. |

## Flow

1. **Server** (`api-server/src/lib/actTags.ts`): `ActTagFilter` takes tags out
   of the stream chunk-safely (a trailing `<`, `<|`, `<|AC…` is held until it
   is decided) and sends an SSE frame `{ act: { expression, duration, motion?, at } }`
   in the tag's place. `at` is how much visible text came before it (a
   JavaScript string length, so UTF-16 code units, after stage markers are
   removed), for lining up speech or lip sync. The stored reply and `done.visible` have no tags.
2. **Browser** (`src/lib/streamChatReply.js`): `onAct(act)` gets each frame in
   order with the text (paints are batched per animation frame, so an act can
   fire up to one frame early). `{ act_clear: true }` means a guard replaced
   the streamed reply; the chat drops the expression. Raw tags that still arrive (an older server) are
   hidden by `src/lib/actTags.js`.
3. **Chat page** (`src/hooks/useActExpression.js`): shows the expression for
   its duration and fires the window event below.

## World and gesture hook

Every act that carries a known expression or a motion is sent as a window
event (a tag with neither, e.g. an unknown expression word, is dropped):

```js
window.addEventListener("anima:act", (e) => {
  const { characterId, expression, motion, duration, at } = e.detail;
});
```

World bodies can play `motion` and blend `expression` from this one event.
