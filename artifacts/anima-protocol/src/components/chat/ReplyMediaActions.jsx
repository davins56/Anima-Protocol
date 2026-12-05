import { Clapperboard, Loader, Mic, Square } from "lucide-react";
import { speakableText, useEmotionalVoice } from "@/hooks/useEmotionalVoice";

const PILL =
  "flex-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 border font-mono text-[11px] tracking-widest uppercase transition-all touch-manipulation disabled:opacity-40";

/**
 * The row under a companion reply: "Animate" (only when the reply carries a
 * photo) and "Voice" (reads the spoken words aloud; *actions* are skipped).
 * Both are explicit taps; nothing plays or moves on its own.
 */
export default function ReplyMediaActions({
  content,
  hasPhoto = false,
  animated = false,
  onToggleAnimate,
  characterId,
  characterName,
  characterEmotion = "neutral",
  characterEmotionIntensity = 5,
  voiceId = null,
}) {
  const { speakWithEmotion, isPlaying, isLoading, error, stop } = useEmotionalVoice();
  // Voice reads spoken words only; an actions-only reply has nothing to say.
  const canVoice = Boolean(speakableText(String(content || "")));
  if (!canVoice && !hasPhoto) return null;

  const handleVoice = () => {
    if (isPlaying || isLoading) {
      stop();
      return;
    }
    speakWithEmotion(content, voiceId, characterId, characterEmotion, characterEmotionIntensity);
  };

  return (
    <div className="flex w-full items-stretch gap-1 mt-1" data-testid="reply-media-actions">
      {hasPhoto && onToggleAnimate && (
        <button
          type="button"
          data-testid="animate-reply"
          onClick={onToggleAnimate}
          aria-pressed={animated}
          aria-label={animated ? "Stop animating the photo" : "Animate the photo"}
          className={`${PILL} ${
            animated
              ? "border-fuchsia-400/60 bg-fuchsia-500/15 text-fuchsia-100"
              : "border-primary/25 bg-black/50 text-primary/80 hover:border-primary/50"
          }`}
        >
          {animated ? <Square className="w-3.5 h-3.5" /> : <Clapperboard className="w-3.5 h-3.5" />}
          {animated ? "Still" : "Animate"}
        </button>
      )}
      {canVoice && (
        <button
          type="button"
          data-testid="voice-reply"
          onClick={handleVoice}
          aria-label={isPlaying || isLoading ? "Stop voice" : `Hear ${characterName || "her"} say this`}
          title={error ? `Voice failed: ${error}` : undefined}
          className={`${PILL} ${
            isPlaying
              ? "border-green-400/60 bg-green-500/15 text-green-200"
              : error
              ? "border-red-400/40 bg-black/50 text-red-200/80"
              : "border-primary/25 bg-black/50 text-primary/80 hover:border-primary/50"
          }`}
        >
          {isLoading ? (
            <Loader className="w-3.5 h-3.5 animate-spin" />
          ) : isPlaying ? (
            <Square className="w-3.5 h-3.5" />
          ) : (
            <Mic className="w-3.5 h-3.5" />
          )}
          {isLoading ? "Loading" : isPlaying ? "Stop" : "Voice"}
        </button>
      )}
    </div>
  );
}
