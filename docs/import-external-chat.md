# Import External Chat (Screen Recordings / Claude Transcripts)

## API

`POST /api/chat/import-external`

**Auth:** Clerk session required.

**Body**
```json
{
  "targetChatKey": "Avengers-GOTG",
  "messages": [
    { "role": "user", "content": "...", "timestamp": "2026-12-01T12:00:00Z", "characterName": optional },
    { "role": "assistant", "content": "...", "characterName": "Tony" }
  ],
  "replaceExisting": false,
  "titleOverride": "optional new title if session must be created"
}
```

**Response**
```json
{
  "ok": true,
  "sessionId": "...",
  "sessionTitle": "Avengers-GOTG",
  "insertedCount": 42,
  "replaced": false
}
```

## Drop-in UI Button

Copy the component below into your chat header / overflow menu. It opens a small modal, accepts pasted Claude JSON (or a simple role/content array), and posts to the endpoint.

```tsx
// components/ImportExternalChatButton.tsx
import { useState } from "react";

type ExternalMessage = {
  role: string;
  content: string;
  timestamp?: string | number;
  characterName?: string;
};

type Props = {
  /** Pre-fill with the current chat title / key (e.g. "Avengers-GOTG") */
  defaultTargetKey?: string;
  /** Called after a successful import so the chat window can refetch */
  onImported?: (sessionId: string) => void;
  /** Base API prefix, default "/api" */
  apiBase?: string;
};

export function ImportExternalChatButton({
  defaultTargetKey = "",
  onImported,
  apiBase = "/api",
}: Props) {
  const [open, setOpen] = useState(false);
  const [targetKey, setTargetKey] = useState(defaultTargetKey);
  const [raw, setRaw] = useState("");
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  async function handleImport() {
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      let messages: ExternalMessage[];
      try {
        const parsed = JSON.parse(raw);
        messages = Array.isArray(parsed) ? parsed : parsed.messages;
        if (!Array.isArray(messages)) throw new Error("Expected array or { messages: [] }");
      } catch (e) {
        throw new Error("Paste valid JSON (array of { role, content } or { messages: [...] })");
      }

      const res = await fetch(`${apiBase}/chat/import-external`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          targetChatKey: targetKey.trim(),
          messages,
          replaceExisting: replace,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);

      setResult(`Imported ${data.insertedCount} messages → "${data.sessionTitle}"`);
      onImported?.(data.sessionId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="px-3 py-1.5 text-sm rounded-md border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/10"
      >
        Import transcript
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-xl bg-zinc-900 border border-zinc-700 p-5 shadow-xl">
            <h2 className="text-lg font-semibold text-zinc-100 mb-3">Import external chat</h2>

            <label className="block text-xs text-zinc-400 mb-1">Target chat key / title</label>
            <input
              value={targetKey}
              onChange={(e) => setTargetKey(e.target.value)}
              placeholder="Avengers-GOTG"
              className="w-full mb-3 px-3 py-2 rounded-md bg-zinc-800 border border-zinc-600 text-zinc-100 text-sm"
            />

            <label className="block text-xs text-zinc-400 mb-1">
              Claude JSON (array of messages)
            </label>
            <textarea
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
              rows={10}
              placeholder={'[\n  { "role": "user", "content": "..." },\n  { "role": "assistant", "content": "...", "characterName": "Tony" }\n]'}
              className="w-full mb-3 px-3 py-2 rounded-md bg-zinc-800 border border-zinc-600 text-zinc-100 text-xs font-mono"
            />

            <label className="flex items-center gap-2 text-sm text-zinc-300 mb-4">
              <input
                type="checkbox"
                checked={replace}
                onChange={(e) => setReplace(e.target.checked)}
              />
              Replace existing messages in that chat
            </label>

            {error && <p className="text-sm text-red-400 mb-2">{error}</p>}
            {result && <p className="text-sm text-emerald-400 mb-2">{result}</p>}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-3 py-1.5 text-sm rounded-md text-zinc-400 hover:text-zinc-200"
              >
                Close
              </button>
              <button
                type="button"
                disabled={busy || !targetKey.trim() || !raw.trim()}
                onClick={handleImport}
                className="px-4 py-1.5 text-sm rounded-md bg-cyan-600 text-white disabled:opacity-40 hover:bg-cyan-500"
              >
                {busy ? "Importing…" : "Import"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
```

Wire it wherever the chat header lives:

```tsx
<ImportExternalChatButton
  defaultTargetKey={currentSessionTitle}   // or "Avengers-GOTG"
  onImported={(sessionId) => {
    // invalidate / refetch messages for this session
    queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
  }}
/>
```

## Flow with Claude

1. Claude extracts the screen recording → JSON array of `{ role, content, characterName?, timestamp? }`.
2. Paste that JSON into the modal (or have Claude post it directly if you later add a webhook).
3. Set the target key to the chat name ("Avengers-GOTG").
4. Hit Import → messages land in the live window.
