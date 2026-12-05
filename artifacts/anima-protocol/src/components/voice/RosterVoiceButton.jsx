import { useEffect, useState } from "react";
import { Check, Loader, Mic, X } from "lucide-react";
import { toast } from "sonner";
import { animaClient } from "@/api/animaClient";
import VoicePicker from "@/components/voice/VoicePicker";
import { fetchElevenLabsVoices } from "@/lib/voice/elevenLabsVoices";

const stop = (e) => e.stopPropagation();

/**
 * "Voice" on a character card in the roster: pick an ElevenLabs voice for the
 * character without opening the full edit form. The picker's play buttons
 * preview each voice from ElevenLabs' own sample (no TTS cost). Choosing a
 * voice saves it at once.
 */
export default function RosterVoiceButton({ character, onSaved, update = animaClient.entities.Character.update }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [voiceName, setVoiceName] = useState("");
  const voiceId = character?.elevenlabs_voice_id || "";

  useEffect(() => {
    let alive = true;
    if (!voiceId) {
      setVoiceName("");
      return undefined;
    }
    fetchElevenLabsVoices().then(({ voices }) => {
      if (alive) setVoiceName(voices.find((v) => v.voice_id === voiceId)?.name || "");
    });
    return () => {
      alive = false;
    };
  }, [voiceId]);

  const save = async (nextId) => {
    if (!character?.id || nextId === voiceId) {
      setOpen(false);
      return;
    }
    setSaving(true);
    try {
      await update(character.id, { elevenlabs_voice_id: nextId || "" });
      onSaved?.({ ...character, elevenlabs_voice_id: nextId || "" });
      toast.success(nextId ? `Voice saved for ${character.name}.` : `Voice removed from ${character.name}.`);
      setOpen(false);
    } catch (err) {
      toast.error(err?.message || "Couldn't save the voice.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="mt-3"
      data-testid="roster-voice"
      onMouseDown={stop}
      onTouchStart={stop}
      onClick={stop}
    >
      <button
        type="button"
        data-testid="roster-voice-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 min-h-[36px] px-2.5 border border-primary/25 bg-black/50 text-primary/70 hover:text-primary hover:border-primary/50 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors"
      >
        {saving ? <Loader className="w-3 h-3 animate-spin" /> : voiceId ? <Check className="w-3 h-3 text-green-400/80" /> : <Mic className="w-3 h-3" />}
        <span className="flex-1 truncate text-left">
          {voiceId ? `Voice: ${voiceName || "set"}` : "Add voice"}
        </span>
        {open && <X className="w-3 h-3" aria-hidden="true" />}
      </button>
      {open && (
        <div className="mt-1.5">
          <VoicePicker value={voiceId} onChange={save} />
          <p className="mt-1 font-mono text-[9px] text-primary/35 tracking-wider">
            Tap ▶ to hear a voice, then pick it to save.
          </p>
        </div>
      )}
    </div>
  );
}
