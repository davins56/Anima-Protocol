import { useMemo, useState } from "react";
import { ChevronLeft, Zap, BookText, Check, Loader, BookOpen, Sparkles, Palette, ScrollText } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { animaClient } from "@/api/animaClient";
import MoodIndicator from "@/components/chat/MoodIndicator";
import AffectCue from "@/components/chat/AffectCue";
import { useEmotionCues } from "@/components/chat/EmotionCuesContext";
import VesselPortrait from "@/components/vessel/VesselPortrait";
import MemoryHealth from "@/components/memory/MemoryHealth";
import PresenceIndicator from "@/components/continuity/PresenceIndicator";
import { useDriftingEmotions } from "@/hooks/useDriftingEmotions";
import { latestActivityAt } from "@/lib/continuity";
import RichPresencePill from "@/components/chat/RichPresencePill";
import { describePresence, richPresenceEnabled, useDeviceOnline, useHomeModelState } from "@/lib/richPresence";

// Chat upgrade 6b: off by default; with it off the "Online" pill is unchanged.
const RICH_PRESENCE_ENABLED = richPresenceEnabled();
import {
  llmDisplayBadgeClass,
  llmDisplayLabel,
  llmDisplayTitle,
} from "@/lib/llmProviderLabel";

export default function ChatHeader({ session, characters, mood, moodIntensity, actExpression = null, characterEmotions, onToggleDeepMode, onToggleStoryMode, storyModeOn, onAvatarClick, llmProvider, llmBrand, replying = false, speaking = false }) {
  const navigate = useNavigate();
  const [summarizing, setSummarizing] = useState(false);
  const [summarized, setSummarized] = useState(false);

  const isGroup = session?.mode === "group";
  const charIds = isGroup ? (session.group_character_ids || []) : (session?.character_id ? [session.character_id] : []);
  const activeChars = characters.filter((c) => charIds.includes(c.id));
  const primaryChar = activeChars[0];
  // Each companion's own felt state, easing back toward her baseline while quiet.
  const shownEmotions = useDriftingEmotions(characterEmotions);
  const primaryEmotion = primaryChar?.id ? shownEmotions?.[primaryChar.id] : null;
  // ACT tag on the sentence being shown: a short-lived expression that wins
  // over the settled felt state for this companion.
  const actMood =
    actExpression?.expression && (!actExpression.characterId || actExpression.characterId === primaryChar?.id)
      ? actExpression.expression
      : null;
  const activeAt = useMemo(() => latestActivityAt(session?.messages), [session?.messages]);
  // #765 (ANIMA_EMOTIONS): with the flag on, the label/number felt-state row
  // and the mood chip give way to a soft cue. Off, nothing below changes.
  const emotionCues = useEmotionCues();
  const cuesOn = emotionCues.enabled === true;
  const primaryCue = cuesOn && primaryChar?.id ? emotionCues.cueFor(primaryChar.id) : null;
  const homeModel = useHomeModelState(RICH_PRESENCE_ENABLED);
  const deviceOnline = useDeviceOnline(RICH_PRESENCE_ENABLED);
  const richPresence = RICH_PRESENCE_ENABLED
    ? describePresence({
        messages: session?.messages,
        replying,
        homeModel,
        deviceOnline,
        name: isGroup ? "Someone" : primaryChar?.name,
      })
    : null;

  const handleSummarize = async () => {
    if (!session?.id || summarizing) return;
    setSummarizing(true);
    await animaClient.functions.invoke("generateStorySummary", { session_id: session.id }).catch(() => {});
    setSummarizing(false);
    setSummarized(true);
    setTimeout(() => setSummarized(false), 3000);
  };

  const getEmotionColor = (emotion) => {
    const colors = {
      joyful: "text-green-400",
      happy: "text-yellow-400",
      playful: "text-pink-400",
      romantic: "text-rose-400",
      tender: "text-rose-300",
      curious: "text-cyan-400",
      watchful: "text-teal-300",
      calm: "text-blue-400",
      sad: "text-cyan-300",
      angry: "text-red-400",
      hostile: "text-red-400",
      afraid: "text-orange-300",
      fearful: "text-orange-300",
      anxious: "text-amber-400",
      disgusted: "text-purple-400",
      surprised: "text-yellow-400",
      hopeful: "text-lime-400",
      conflicted: "text-pink-400",
      desperate: "text-red-300",
      cold: "text-slate-400",
      neutral: "text-primary/60",
    };
    return colors[emotion] || "text-primary/60";
  };

  const getEmotionPercent = (value) => {
    if (value == null) return 0;
    const numeric = Number(value);
    if (Number.isNaN(numeric)) return 0;
    return numeric <= 10 ? numeric * 10 : Math.min(100, Math.max(0, numeric));
  };

  const emotionIntensityPct = getEmotionPercent(primaryEmotion?.intensity);
  const emotionArousalPct = primaryEmotion?.arousal != null ? getEmotionPercent(primaryEmotion.arousal) : null;
  const emotionArousalLabel = emotionArousalPct != null ? `${emotionArousalPct}%` : null;

  return (
    <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 sm:py-3 bg-transparent min-w-max">
      <button
        onClick={() => navigate("/")}
        className="lg:hidden text-primary/40 hover:text-primary transition-colors p-1"
      >
        <ChevronLeft className="w-4 sm:w-5 h-4 sm:h-5" />
      </button>

      {/* Character Avatar(s) — tap to open bio sheet */}
      {isGroup ? (
        <div className="flex -space-x-1.5 sm:-space-x-2">
          {activeChars.slice(0, 4).map((char, i) => (
            <button
              key={char.id}
              type="button"
              onClick={() => onAvatarClick?.(char)}
              title={`View ${char.name} bio sheet`}
              className="w-6 sm:w-8 h-6 sm:h-8 border border-primary/40 bg-primary/10 overflow-hidden flex-shrink-0 hover:border-primary/70 hover:ring-1 hover:ring-primary/40 transition-all focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
              style={{ zIndex: 4 - i }}
            >
              {char.avatar_url ? (
                <img src={char.avatar_url} alt={char.name} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center font-mono text-primary text-[10px] sm:text-xs">
                  {char.name[0]}
                </div>
              )}
            </button>
          ))}
          {activeChars.length > 4 && (
            <div className="w-6 sm:w-8 h-6 sm:h-8 border border-primary/40 bg-primary/10 flex items-center justify-center">
              <span className="font-mono text-primary text-[8px] sm:text-[9px]">+{activeChars.length - 4}</span>
            </div>
          )}
        </div>
      ) : primaryChar ? (
        <button
          type="button"
          onClick={() => onAvatarClick?.(primaryChar)}
          title={`View ${primaryChar.name} bio sheet`}
          className="w-6 sm:w-8 h-6 sm:h-8 border border-primary/40 overflow-hidden flex-shrink-0 hover:border-primary/70 hover:ring-1 hover:ring-primary/40 transition-all focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
        >
          <VesselPortrait
            characterId={primaryChar.id}
            name={primaryChar.name}
            mood={actMood || primaryEmotion?.emotion}
            intensity={primaryEmotion?.intensity}
            dims={actMood ? undefined : primaryCue?.dims || undefined}
            speaking={speaking}
            fallback={
              primaryChar.avatar_url ? (
                <img src={primaryChar.avatar_url} alt={primaryChar.name} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full bg-primary/10 flex items-center justify-center font-mono text-primary text-sm">
                  {primaryChar.name[0]}
                </div>
              )
            }
          />
        </button>
      ) : null}

      {/* Title */}
      <div className="flex-1 min-w-0">
        <h2 className="font-mono text-[9px] sm:text-xs text-primary tracking-[0.2em] uppercase truncate">
          {session?.title || (isGroup ? "Group" : primaryChar?.name || "Session")}
        </h2>
        {!isGroup && primaryChar?.id && (
          <PresenceIndicator
            characterId={primaryChar.id}
            name={primaryChar.name}
            surface="chat"
            showGreeting
            activeAt={activeAt}
            replying={replying}
          />
        )}
        <div className="flex items-center gap-1.5 sm:gap-3 mt-0.5 flex-wrap">
          {richPresence && !(isGroup && richPresence.kind === "here") ? (
            <RichPresencePill presence={richPresence} />
          ) : (
            <div className="flex items-center gap-1">
              <div className="w-1 sm:w-1.5 h-1 sm:h-1.5 bg-primary rounded-full animate-pulse" />
              <span className="text-[8px] sm:text-[9px] font-mono text-primary/40 tracking-widest uppercase">
                {isGroup ? `${activeChars.length} active` : "Online"}
              </span>
            </div>
          )}
          {cuesOn && !isGroup && primaryChar?.id && (
            <AffectCue
              cue={primaryCue}
              name={primaryChar.name}
              reunion={emotionCues.reunionIds.includes(primaryChar.id)}
              testId="header-affect-cue"
            />
          )}
          {cuesOn && isGroup && activeChars.length > 0 && (
            <div className="hidden md:flex items-center gap-1.5" data-testid="header-group-affect-cues">
              {activeChars.slice(0, 4).map((c) => (
                <AffectCue
                  key={c.id}
                  cue={emotionCues.cueFor(c.id)}
                  name={c.name}
                  reunion={emotionCues.reunionIds.includes(c.id)}
                  size="sm"
                  testId={`header-affect-cue-${c.id}`}
                />
              ))}
            </div>
          )}
          {!cuesOn && !isGroup && primaryEmotion && (
            <div className="hidden md:flex items-center gap-2 text-[8px] sm:text-[9px] font-mono" data-testid="header-felt-state">
              <div className="flex items-center gap-1">
                <span className="text-primary/50 tracking-widest">Feeling:</span>
                <span
                  key={`feeling-${primaryEmotion.emotion}`}
                  data-testid="header-feeling"
                  className={`tracking-widest uppercase transition-colors duration-700 animate-in fade-in duration-700 motion-reduce:animate-none ${getEmotionColor(primaryEmotion.emotion)}`}
                >
                  {primaryEmotion.emotion}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <span className="text-primary/50 tracking-widest">Level:</span>
                <span
                  key={`level-${primaryEmotion.emotion_level || primaryEmotion.level || "balanced"}`}
                  data-testid="header-level"
                  className="uppercase tracking-widest text-primary/70 animate-in fade-in duration-700 motion-reduce:animate-none"
                >
                  {primaryEmotion.emotion_level || primaryEmotion.level || 'Balanced'}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <span className="text-primary/50 tracking-widest">Arousal:</span>
                <span className="uppercase tracking-widest text-primary/70 tabular-nums" data-testid="header-arousal">
                  {emotionArousalLabel || '—'}
                </span>
              </div>
              <div className="w-12 h-0.5 border border-primary/20 bg-primary/10">
                <div
                  className="h-full bg-primary/60 transition-all duration-700 ease-out motion-reduce:transition-none"
                  style={{ width: `${emotionIntensityPct}%` }}
                />
              </div>
            </div>
          )}
          {!cuesOn && isGroup && activeChars.some((c) => shownEmotions?.[c.id]?.emotion) && (
            <div className="hidden md:flex items-center gap-2 text-[8px] sm:text-[9px] font-mono" data-testid="header-group-felt-states">
              {activeChars.slice(0, 4).map((c) => {
                const e = shownEmotions?.[c.id];
                if (!e?.emotion) return null;
                return (
                  <span key={c.id} className="flex items-center gap-1" data-testid={`header-felt-${c.id}`} title={`${c.name} feels ${e.emotion}`}>
                    <span className="text-primary/50 tracking-widest truncate max-w-[6rem]">{c.name}:</span>
                    <span
                      key={`g-feeling-${c.id}-${e.emotion}`}
                      className={`tracking-widest uppercase transition-colors duration-700 animate-in fade-in duration-700 motion-reduce:animate-none ${getEmotionColor(e.emotion)}`}
                    >
                      {e.emotion}
                    </span>
                    {(e.emotion_level || e.level) && (
                      <span className="uppercase tracking-widest text-primary/50">· {e.emotion_level || e.level}</span>
                    )}
                  </span>
                );
              })}
            </div>
          )}
          {!cuesOn && !isGroup && (actMood || mood) && <MoodIndicator mood={actMood || mood} intensity={moodIntensity} />}
          {!isGroup && primaryChar?.id && (
            <MemoryHealth
              characterId={primaryChar.id}
              characterName={primaryChar.name}
              refreshKey={Math.floor((session?.messages?.length || 0) / 4)}
              sessionId={session?.id}
              returnTo={session?.id ? `/chat/${session.id}` : "/chat"}
            />
          )}
          {session?.therapy_mode && (
            <span
              title={session.therapy_topic || "Therapy mode"}
              className="font-mono text-[8px] sm:text-[9px] tracking-widest uppercase px-1.5 py-0.5 border border-violet-400/40 text-violet-200 bg-violet-500/10 max-w-[12rem] truncate"
            >
              Therapy{session.therapy_topic ? ` · ${session.therapy_topic}` : ""}
            </span>
          )}
        </div>
      </div>

      {/* Shows Anima custom LLM brand, or the concrete backend that served the reply */}
      {llmProvider && (
        <span
          title={llmDisplayTitle(llmProvider, llmBrand)}
          className={`flex items-center gap-1 px-2 py-1 border font-mono text-[8px] sm:text-[9px] tracking-widest uppercase ${llmDisplayBadgeClass(llmProvider, llmBrand)}`}
        >
          {llmDisplayLabel(llmProvider, llmBrand) || llmProvider}
        </span>
      )}

      {/* Deep mode toggle — forces every reply onto the most capable model */}
      {onToggleDeepMode && (
        <button
          onClick={onToggleDeepMode}
          title={
            session?.deep_mode
              ? "Deep mode ON — replies use the most capable model"
              : "Deep mode OFF — replies use cost-saving auto routing"
          }
          aria-pressed={!!session?.deep_mode}
          className={`flex items-center gap-1 px-2 py-1 border font-mono text-[8px] sm:text-[9px] tracking-widest uppercase transition-all ${
            session?.deep_mode
              ? "border-primary/60 text-primary bg-primary/10"
              : "border-primary/20 text-primary/30 hover:text-primary/70 hover:border-primary/40"
          }`}
        >
          <Sparkles className="w-2.5 h-2.5" />
          <span className="hidden sm:inline">Deep</span>
        </button>
      )}

      {/* Story mode toggle — the Narrator adds scene updates when the story calls for them */}
      {onToggleStoryMode && (
        <button
          type="button"
          onClick={onToggleStoryMode}
          title={
            storyModeOn
              ? "Story mode ON — a narrator steps in when the story needs a scene update"
              : "Story mode OFF — no narrator scene updates"
          }
          aria-pressed={!!storyModeOn}
          data-testid="story-mode-toggle"
          className={`flex items-center gap-1 px-2 py-1 border font-mono text-[8px] sm:text-[9px] tracking-widest uppercase transition-all ${
            storyModeOn
              ? "border-primary/60 text-primary bg-primary/10"
              : "border-primary/20 text-primary/30 hover:text-primary/70 hover:border-primary/40"
          }`}
        >
          <ScrollText className="w-2.5 h-2.5" />
          <span className="hidden sm:inline">Story</span>
        </button>
      )}

      {/* Customise Anima — solo sessions with a personal Anima companion */}
      {!isGroup && primaryChar?._isAnima && (
        <button
          type="button"
          onClick={() =>
            navigate(
              primaryChar.id
                ? `/customise-anima?anima=${primaryChar.id}&tab=look`
                : "/customise-anima?tab=look",
            )
          }
          title={`Customise ${primaryChar.name}`}
          className="flex items-center gap-1 px-2 py-1 border border-primary/20 text-primary/30 hover:text-primary/70 hover:border-primary/40 font-mono text-[8px] sm:text-[9px] tracking-widest uppercase transition-all"
        >
          <Palette className="w-2.5 h-2.5" />
          <span className="hidden sm:inline">Customise</span>
        </button>
      )}

      {/* Story Reader button */}
      <button
        onClick={() => navigate(`/story-reader/${session?.id}`)}
        title="Read as formatted story"
        className="hidden md:flex items-center gap-1 px-2 py-1 border border-primary/20 text-primary/30 hover:text-primary/70 hover:border-primary/40 font-mono text-[8px] sm:text-[9px] tracking-widest uppercase transition-all"
      >
        <BookOpen className="w-2.5 h-2.5" />
        <span className="hidden sm:inline">Read</span>
      </button>

      {/* Summarize button */}
      <button
        onClick={handleSummarize}
        disabled={summarizing}
        title="Generate story summary lore entry"
        className={`hidden md:flex items-center gap-1 px-2 py-1 border font-mono text-[8px] sm:text-[9px] tracking-widest uppercase transition-all ${
          summarized
            ? "border-green-400/50 text-green-400 bg-green-400/10"
            : "border-primary/20 text-primary/30 hover:text-primary/70 hover:border-primary/40"
        }`}
      >
        {summarizing ? (
          <Loader className="w-2.5 h-2.5 animate-spin" />
        ) : summarized ? (
          <Check className="w-2.5 h-2.5" />
        ) : (
          <BookText className="w-2.5 h-2.5" />
        )}
        <span className="hidden sm:inline">{summarized ? "Saved" : "Summarize"}</span>
      </button>

      {/* Status */}
      <div className="hidden md:flex items-center gap-1.5 text-primary/30">
        <Zap className="w-2.5 h-2.5" />
        <span className="font-mono text-[8px] tracking-[0.2em] uppercase">Online</span>
      </div>
    </div>
  );
}