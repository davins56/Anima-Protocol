import { Package, Brain, History, Sliders, GitBranch, Download, Upload, Menu, BookOpen, ChevronDown, X, Zap, Settings, MessageSquare, Wrench, Sparkles, Waves, ScanSearch } from "lucide-react";
import { Link } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import CharacterQuickChat from "./CharacterQuickChat";
import SessionToolsDropdown from "./SessionToolsDropdown";
import TTSControls from "./TTSControls";
import EmotionalSoundscapeControl from "@/components/audio/EmotionalSoundscapeControl";
import ChatHeader from "./ChatHeader";
import VoiceInteractionPanel from "@/components/voice/VoiceInteractionPanel";
import StoryDocumentUpload from "./StoryDocumentUpload";
import CodeRepairConsole from "./CodeRepairConsole";
import ProtocolUpgradeConsole from "./ProtocolUpgradeConsole";
import DeviceScanConsole from "./DeviceScanConsole";
import PortaledFixedPanel from "./PortaledFixedPanel";
import { TalkSectionSummaryBar, TalkSectionToggle, talkSectionIds } from "./CollapsibleTalkSection";
import TalkHeaderSummary from "./TalkHeaderSummary";
import { useTalkSectionCollapse } from "@/hooks/useTalkSectionCollapse";
import { useAuth } from "@/lib/AuthContext";
import { sessionMemoryTargets } from "@/lib/whatSheRemembers";

export default function ChatToolbar({
  activeSession,
  characters,
  currentMood,
  actExpression = null,
  moodIntensity,
  characterEmotions,
  inventoryItems,
  serenity,
  showMentalLine,
  isReadingStory,
  isPlaying, setIsPlaying,
  volume, setVolume,
  intensity, currentSoundscape,
  tts, elTTS, emotionalTTS,
  onShowInventory,
  onToggleMentalLine,
  onReadStory,
  onStopReadingStory,
  onShowImageGen,
  onShowEditModal,
  onToggleDeepMode,
  onToggleStoryMode,
  storyModeOn,
  onOpenRecap,
  onSelectBranch,
  onCreateBranch,
  onShowExport,
  onAvatarClick,
  llmProvider,
  companionSpeaking = false,
  onOpenStage,
  onOpenHistory,
  replying = false,
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const { collapsed: headerCollapsed, toggle: toggleHeader } = useTalkSectionCollapse("header");
  const { panelId: headerPanelId, toggleId: headerToggleId } = talkSectionIds("header");
  const [showActionsPanel, setShowActionsPanel] = useState(false);
  const [showDocUpload, setShowDocUpload] = useState(false);
  const [showCodeRepair, setShowCodeRepair] = useState(false);
  const [showProtocolUpgrade, setShowProtocolUpgrade] = useState(false);
  const [showDeviceScan, setShowDeviceScan] = useState(false);
  const onlineButtonRef = useRef(null);
  const memoryTargets = sessionMemoryTargets(activeSession, characters);
  const activeChar = (characters || []).find((c) => c.id === activeSession?.character_id);
  const chattingWithAnima = Boolean(activeChar?._isAnima) && activeSession?.mode === "solo";

  useEffect(() => {
    if (!showActionsPanel) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setShowActionsPanel(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showActionsPanel]);

  useEffect(() => {
    if (headerCollapsed) setShowActionsPanel(false);
  }, [headerCollapsed]);

  return (
    <div
      data-glass-surface="header"
      data-testid="talk-section-header"
      data-collapsed={headerCollapsed ? "true" : "false"}
      className="flex flex-col border-b border-primary/20 bg-black/60 backdrop-blur-md flex-shrink-0 relative"
    >
      {headerCollapsed && (
        <TalkSectionSummaryBar
          section="header"
          label="Companion header"
          collapsed={headerCollapsed}
          onToggle={toggleHeader}
          className="px-3 py-1.5"
        >
          <TalkHeaderSummary
            session={activeSession}
            characters={characters}
            characterEmotions={characterEmotions}
            onAvatarClick={onAvatarClick}
            actExpression={actExpression}
          />
        </TalkSectionSummaryBar>
      )}

      {/* Stack navigation on narrow screens; never let header actions overlap. */}
      <div
        id={headerPanelId}
        role="region"
        aria-label="Companion header"
        aria-labelledby={headerToggleId}
        hidden={headerCollapsed}
        inert={headerCollapsed || undefined}
        className={headerCollapsed ? "hidden" : "flex flex-col"}
      >
      <div className="flex flex-col lg:flex-row lg:items-center min-w-0">
        <div className="min-w-0 w-full lg:flex-1 overflow-x-auto overscroll-x-contain">
          <ChatHeader
            session={activeSession}
            characters={characters}
            mood={currentMood}
            actExpression={actExpression}
            moodIntensity={moodIntensity}
            characterEmotions={characterEmotions}
            onToggleDeepMode={onToggleDeepMode}
            onToggleStoryMode={onToggleStoryMode}
            storyModeOn={storyModeOn}
            onAvatarClick={onAvatarClick}
            llmProvider={llmProvider}
            replying={replying}
            speaking={companionSpeaking}
          />
        </div>

        <div className="flex items-center justify-end gap-2 px-3 py-2 lg:py-0 flex-shrink-0 border-t border-primary/10 lg:border-t-0">
          {typeof onOpenHistory === "function" && (
            <button
              type="button"
              onClick={onOpenHistory}
              className="flex items-center gap-1.5 px-3 py-1.5 border border-primary/30 text-primary/70 hover:text-primary hover:border-primary/50 font-mono text-[9px] tracking-widest uppercase transition-all"
              title="Recent chats"
              aria-label="Recent chats"
            >
              <History className="w-3 h-3" />
              Chats
            </button>
          )}
          {onOpenStage && (
            <button
              type="button"
              onClick={onOpenStage}
              className="flex items-center gap-1.5 px-3 py-1.5 border border-primary/30 text-primary/70 hover:text-primary hover:border-primary/50 font-mono text-[9px] tracking-widest uppercase transition-all"
              title="Open living presence stage"
            >
              <Sparkles className="w-3 h-3" />
              Stage
            </button>
          )}
          {/* Online / Actions button */}
          <button
            ref={onlineButtonRef}
            type="button"
            aria-expanded={showActionsPanel}
            aria-haspopup="menu"
            onClick={() => setShowActionsPanel(!showActionsPanel)}
            className={`flex items-center gap-1.5 px-3 py-1.5 border font-mono text-[9px] tracking-widest uppercase transition-all ${
              showActionsPanel
                ? "border-primary/60 text-primary bg-primary/10"
                : "border-primary/30 text-primary/50 hover:text-primary hover:border-primary/50"
            }`}
          >
            <Zap className={`w-3 h-3 ${showActionsPanel ? "text-primary" : "text-primary/50"}`} />
            Online
            <ChevronDown className={`w-3 h-3 transition-transform ${showActionsPanel ? "rotate-180" : ""}`} />
          </button>
          {!headerCollapsed && (
            <TalkSectionToggle
              section="header"
              label="Companion header"
              collapsed={headerCollapsed}
              onToggle={toggleHeader}
            />
          )}
        </div>
      </div>

      <PortaledFixedPanel
        open={showActionsPanel && !headerCollapsed}
        onDismiss={() => setShowActionsPanel(false)}
        anchorRef={onlineButtonRef}
        align="right"
        className="w-64 border border-primary/20 bg-black/95 backdrop-blur-md shadow-2xl shadow-black/80 overflow-y-auto"
        panelTestId="chat-online-actions-panel"
        backdropTestId="chat-online-actions-backdrop"
      >
              <div className="flex flex-col">

                {memoryTargets.length > 0 && (
                  <div className="px-3 py-2 border-b border-primary/10">
                    <p className="font-mono text-[8px] text-primary/30 tracking-widest uppercase mb-1.5">Memory</p>
                    <div className="flex flex-col gap-0.5">
                      {memoryTargets.map((target) => (
                        <Link
                          key={target.id}
                          to={target.to}
                          data-testid="what-she-remembers-link"
                          onClick={() => setShowActionsPanel(false)}
                          className="flex items-center gap-3 px-2 min-h-11 text-base text-primary/80 hover:text-primary hover:bg-primary/5 transition-all rounded touch-manipulation"
                        >
                          <Brain className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                          <span className="min-w-0 leading-snug">{target.label}</span>
                        </Link>
                      ))}
                    </div>
                  </div>
                )}

                {/* Navigation */}
                <div className="px-3 py-2 border-b border-primary/10">
                  <p className="font-mono text-[8px] text-primary/30 tracking-widest uppercase mb-1.5">Navigate</p>
                  <div className="flex flex-col gap-0.5">
                    <Link
                      to={`/orchestrate/${activeSession.id}`}
                      onClick={() => setShowActionsPanel(false)}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded"
                    >
                      <Sliders className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">Orchestrate</span>
                    </Link>
                    <Link
                      to="/what-if"
                      onClick={() => setShowActionsPanel(false)}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded"
                    >
                      <GitBranch className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">What If</span>
                    </Link>
                    <Link
                      to={`/story-reader/${activeSession.id}`}
                      onClick={() => setShowActionsPanel(false)}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded"
                    >
                      <BookOpen className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">Story Reader</span>
                    </Link>
                  </div>
                </div>

                {/* Actions */}
                <div className="px-3 py-2 border-b border-primary/10">
                  <p className="font-mono text-[8px] text-primary/30 tracking-widest uppercase mb-1.5">Actions</p>
                  <div className="flex flex-col gap-0.5">
                    {activeSession.mode === "solo" && activeSession.character_id && (
                      <button
                        onClick={() => { onShowInventory(); setShowActionsPanel(false); }}
                        className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                      >
                        <Package className="w-3.5 h-3.5 flex-shrink-0" />
                        <span className="font-mono text-[10px] tracking-widest uppercase">Inventory</span>
                        {inventoryItems.length > 0 && (
                          <span className="ml-auto font-mono text-[9px] text-primary/40">{inventoryItems.length}</span>
                        )}
                      </button>
                    )}
                    {serenity && (
                      <button
                        onClick={() => { onToggleMentalLine(); setShowActionsPanel(false); }}
                        className={`flex items-center gap-3 px-2 py-2 transition-all rounded text-left ${
                          showMentalLine ? "text-purple-400 bg-purple-600/10" : "text-primary/50 hover:text-primary hover:bg-primary/5"
                        }`}
                      >
                        <Brain className="w-3.5 h-3.5 flex-shrink-0" />
                        <span className="font-mono text-[10px] tracking-widest uppercase">Mental Line</span>
                      </button>
                    )}
                    <button
                      onClick={() => { isReadingStory ? onStopReadingStory() : onReadStory(); setShowActionsPanel(false); }}
                      disabled={!activeSession?.messages?.length}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left disabled:opacity-30"
                    >
                      <span className="text-sm leading-none">{isReadingStory ? "🔇" : "🔊"}</span>
                      <span className="font-mono text-[10px] tracking-widest uppercase">{isReadingStory ? "Stop Reading" : "Read Aloud"}</span>
                    </button>
                    {onOpenStage && (
                      <button
                        onClick={() => { onOpenStage(); setShowActionsPanel(false); }}
                        className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                      >
                        <Sparkles className="w-3.5 h-3.5 flex-shrink-0" />
                        <span className="font-mono text-[10px] tracking-widest uppercase">Living Stage</span>
                      </button>
                    )}
                    <button
                      onClick={() => { onShowImageGen(); setShowActionsPanel(false); }}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                    >
                      <span className="text-sm leading-none">🎨</span>
                      <span className="font-mono text-[10px] tracking-widest uppercase">Generate Image</span>
                    </button>
                    <button
                      onClick={() => { setShowDocUpload(!showDocUpload); setShowActionsPanel(false); }}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                    >
                      <Upload className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">Upload Docs</span>
                    </button>
                    <button
                      onClick={() => { setShowCodeRepair(!showCodeRepair); setShowActionsPanel(false); }}
                      className={`flex items-center gap-3 px-2 py-2 transition-all rounded text-left ${
                        showCodeRepair ? "text-primary bg-primary/10" : "text-primary/50 hover:text-primary hover:bg-primary/5"
                      }`}
                    >
                      <Wrench className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">Repair Console</span>
                    </button>
                    {chattingWithAnima && (
                      <button
                        onClick={() => { setShowDeviceScan(!showDeviceScan); setShowActionsPanel(false); }}
                        className={`flex items-center gap-3 px-2 py-2 transition-all rounded text-left ${
                          showDeviceScan ? "text-primary bg-primary/10" : "text-primary/50 hover:text-primary hover:bg-primary/5"
                        }`}
                      >
                        <ScanSearch className="w-3.5 h-3.5 flex-shrink-0" />
                        <span className="font-mono text-[10px] tracking-widest uppercase">Device Scan</span>
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        onClick={() => { setShowProtocolUpgrade(!showProtocolUpgrade); setShowActionsPanel(false); }}
                        className={`flex items-center gap-3 px-2 py-2 transition-all rounded text-left ${
                          showProtocolUpgrade ? "text-cyan-300 bg-cyan-500/10" : "text-primary/50 hover:text-primary hover:bg-primary/5"
                        }`}
                      >
                        <Waves className="w-3.5 h-3.5 flex-shrink-0" />
                        <span className="font-mono text-[10px] tracking-widest uppercase">Protocol Weave</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Session */}
                <div className="px-3 py-2 border-b border-primary/10">
                  <p className="font-mono text-[8px] text-primary/30 tracking-widest uppercase mb-1.5">Session</p>
                  <div className="flex flex-col gap-0.5">
                    <button
                      onClick={() => { onShowEditModal(); setShowActionsPanel(false); }}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                    >
                      <Settings className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">Settings</span>
                    </button>
                    <button
                      onClick={() => { onOpenRecap(); setShowActionsPanel(false); }}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                    >
                      <span className="text-sm leading-none">📖</span>
                      <span className="font-mono text-[10px] tracking-widest uppercase">Session Recap</span>
                    </button>
                    <button
                      onClick={() => { onShowExport(); setShowActionsPanel(false); }}
                      className="flex items-center gap-3 px-2 py-2 text-primary/50 hover:text-primary hover:bg-primary/5 transition-all rounded text-left"
                    >
                      <Download className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="font-mono text-[10px] tracking-widest uppercase">Export</span>
                    </button>
                    <div className="px-2 py-1">
                      <SessionToolsDropdown
                        sessionId={activeSession.id}
                        characterId={activeSession.character_id}
                        onSelectBranch={onSelectBranch}
                        onCreateBranch={onCreateBranch}
                      />
                    </div>
                    <div className="px-2 py-1">
                      <CharacterQuickChat
                        characters={characters}
                        sessionId={activeSession.id}
                        mode={activeSession.mode}
                        groupCharacterIds={activeSession.group_character_ids}
                      />
                    </div>
                  </div>
                </div>

                {/* Audio */}
                <div className="px-3 py-3">
                  <p className="font-mono text-[8px] text-primary/30 tracking-widest uppercase mb-2">Audio</p>
                  <div className="space-y-3">
                    <EmotionalSoundscapeControl
                      isPlaying={isPlaying}
                      setIsPlaying={setIsPlaying}
                      volume={volume}
                      setVolume={setVolume}
                      intensity={intensity}
                      currentSoundscape={currentSoundscape}
                    />
                    <VoiceInteractionPanel
                      characterName={activeSession?.mode === 'solo' ? characters.find(c => c.id === activeSession.character_id)?.name : 'Voice'}
                      characterEmotion={activeSession?.mode === 'solo' ? characterEmotions[activeSession.character_id]?.emotion : 'neutral'}
                      isEnabled={elTTS.isEnabled}
                      onToggle={elTTS.toggle}
                      messageContent={activeSession?.messages?.[activeSession.messages.length - 1]?.content}
                      isMessagePlaying={elTTS.isSpeaking}
                    />
                    <TTSControls
                      isEnabled={tts.isEnabled}
                      isSpeaking={tts.isSpeaking || elTTS.isSpeaking || emotionalTTS.isSpeaking}
                      isSupported={tts.isSupported}
                      voices={tts.voices}
                      selectedVoice={tts.selectedVoice}
                      onSetVoice={tts.setSelectedVoice}
                      onToggle={tts.toggle}
                      onStop={() => { tts.stop(); elTTS.stop(); emotionalTTS.stop(); }}
                      elEnabled={elTTS.isEnabled}
                      onElToggle={elTTS.toggle}
                    />
                  </div>
                </div>
              </div>
      </PortaledFixedPanel>

      {/* Document upload panel */}
      {showDocUpload && (
        <div className="border-t border-primary/10 p-3 bg-black/40 backdrop-blur-md">
          <StoryDocumentUpload
            sessionId={activeSession?.id}
            onDocumentProcessed={() => setShowDocUpload(false)}
          />
        </div>
      )}
      {showCodeRepair && (
        <CodeRepairConsole
          sessionId={activeSession?.id}
          onClose={() => setShowCodeRepair(false)}
        />
      )}
      {showProtocolUpgrade && (
        <ProtocolUpgradeConsole
          sessionId={activeSession?.id}
          onClose={() => setShowProtocolUpgrade(false)}
        />
      )}
      {showDeviceScan && chattingWithAnima && (
        <DeviceScanConsole
          anima={activeChar}
          onClose={() => setShowDeviceScan(false)}
        />
      )}
      </div>
    </div>
  );
}
