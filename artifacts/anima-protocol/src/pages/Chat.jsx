import { useState, useEffect, useRef, useCallback, useMemo, useReducer, lazy, Suspense } from "react";
import { trackFirstReplyReceived } from "@/lib/funnelEvents";
import MoodWhyPanel from "@/components/chat/MoodWhyPanel";
import { buildRatingPayload, messageRatingId } from "@/lib/replyRatings";
import { isRestingError, restingNotice, withRestingNotice } from "@/lib/restingMode";
import { useQueryClient } from "@tanstack/react-query";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { COMPOSE_PREFILL_TOKEN_PREFIX, consumeComposePrefill } from "@/lib/dreamJournal";
import { animaClient, uploadDataUrl } from "@/api/animaClient";
import { whenBootstrapReady } from "@/lib/syncBootstrap";
import {
  getBundledStarterRoster,
  loadRosterCharacters,
} from "@/lib/loadRosterCharacters";
import { animaApi } from "@/api/animaApi";
import { loadOwnModelConfig, queueOwnModelLesson, writeOwnModelReply } from "@/lib/ownModel/chat";
import { usePaginatedEntities } from "@/hooks/usePaginatedEntities";
import { useStoreSync } from "@/lib/useStoreSync";
import { useConfirm } from "@/lib/ConfirmDialog";
import { deleteSessionFlow, deleteMessageFlow } from "@/lib/chatDeleteHandlers";
import { rewindToMessageFlow, regenerateMessageFlow, switchSiblingFlow } from "@/lib/chatRewindHandlers";
import { replySiblingsEnabled } from "@/lib/replySiblings";
import { reactionsEnabled, reactToMessageFlow } from "@/lib/chatReactions";
import { checkHomeModel, markHomeModelOffline, describePresence, isHomeOfflineKind, richPresenceEnabled, useDeviceOnline, useHomeModelState } from "@/lib/richPresence";
import HomeModelOfflineStrip from "@/components/chat/HomeModelOfflineStrip";
import { editMessageFlow } from "@/lib/chatEditHandlers";
import {
  syncActiveMessages as runActiveMessageSync,
  syncFromRemote as handleRemoteSync,
  settleDeferredSync,
} from "@/lib/chatSyncHandlers";
import { appendAmbientMessage } from "@/lib/appendAmbientMessage";
import {
  NARRATOR_RESPONSE_SCHEMA,
  buildNarratorPrompt,
  narratorMessageFromResult,
  narratorConsultation,
  storyModeEnabled,
} from "@/lib/storyNarrator";
import { cyberspaceBattlePromptBlock } from "@/lib/energyFragments";
import { echoKeyPromptBlock } from "@/lib/echoKeys";
import {
  imageGenerationTagInstruction,
  serverPhotoFromPayload,
  stripImageTags,
  parseImagePrompts,
  userRequestedImage,
  resolveChatImageAttachments,
  messagesWithImageProgress,
} from "@/lib/chatImageGeneration";
import {
  fetchMediaCapabilities,
  mediaCapabilitiesKnown,
  replyTextAfterVoice,
  requestVoiceClip,
  resolveChatVoiceAttachments,
  stripVoiceTags,
  voiceClipTagInstruction,
} from "@/lib/chatVoiceClips";
import { chooseSpeechRoute, chooseStoryRoute, getVoicePrefs } from "@/lib/voicePrefs";
import {
  beginOpenSession,
  loadOpenChatSession,
  mergeOpenedSession,
  openChatMessageReadOptions,
  openChatSessionReadOptions,
  rememberCreatedSession,
  resolveOpenSessionFetch,
} from "@/lib/chatSessionLoad";
import { STORE_LIST_TIMEOUT_MS } from "@/lib/storeTimeouts";
import {
  buildInitSessionPayload,
  createInitChatSession,
  isUsableSessionId,
} from "@/lib/createInitSession";
import { track } from "@/lib/analytics";
import Sidebar from "@/components/layout/Sidebar";
import WelcomeScreen from "@/components/chat/WelcomeScreen";
import { ChatSkeleton } from "@/app/ChatSkeleton";
import ChatInput from "@/components/chat/ChatInput";
import ChatPdfBar from "@/components/pdf/ChatPdfBar";
import WebSearchToggle from "@/components/chat/WebSearchToggle";
import { parseSearchCommand, prepareSearchTurn } from "@/lib/webSearch";
import ChatBackground, { BACKGROUND_THEMES } from "@/components/chat/ChatBackground.jsx";
import { detectMood } from "@/lib/moodDetector";
import { useTTS } from "@/hooks/useTTS";
import { useElevenLabsTTS } from "@/hooks/useElevenLabsTTS";
import { useEmotionalTTS } from "@/hooks/useEmotionalTTS";
import { useEmotionalTheming } from "@/hooks/useEmotionalTheming";
import { motion, AnimatePresence } from "framer-motion";
import CharacterBioSheet from "@/components/character/CharacterBioSheet";
import { useModelTutor } from "@/hooks/useModelTutor";
import { buildTeachTarget } from "@/lib/modelTutor";


import NarrativeChoicesPanel from "@/components/chat/NarrativeChoicesPanel";
import { useSessionRecap } from "@/hooks/useSessionRecap";
import { useDailyCompilation } from "@/hooks/useDailyCompilation";
import { useSerenityDebug } from "@/hooks/useSerenityDebug";
import { maybeHandleProtocolUpgrade, launchMentalLineUpgrade, shouldAttemptProtocolUpgrade } from "@/lib/serenityProtocolUpgrade";
import { maybeHandleDeviceScan, shouldAttemptDeviceScan, DEVICE_SCAN_PROMPT } from "@/lib/animaDeviceScan";
import { useAuth } from "@/lib/AuthContext";
import { pickGroupSpeaker } from "@/lib/pickGroupSpeaker";
import { planReaction } from "@/lib/groupDirector";
import { useAIInsights } from "@/hooks/useAIInsights";
import { useEmotionalSoundscape } from "@/hooks/useEmotionalSoundscape";
import ChatInputControls from "@/components/chat/ChatInputControls";
import ResponseSuggestions from "@/components/chat/ResponseSuggestions";
import QuickActionChips from "@/components/chat/QuickActionChips";
// Modals and drawers load on first open (see DeferredMount), not with Chat.
const SessionRecapModal = lazy(() => import("@/components/session/SessionRecapModal"));
const DataExportModal = lazy(() => import("@/components/export/DataExportModal"));
const TeachDialog = lazy(() => import("@/components/tutor/TeachDialog"));
const SessionEditModal = lazy(() => import("@/components/chat/SessionEditModal"));
const VoiceChatMode = lazy(() => import("@/components/chat/VoiceChatMode"));
const ExportArchiveModal = lazy(() => import("@/components/chat/ExportArchiveModal"));
const CreateBranchModal = lazy(() => import("@/components/world/CreateBranchModal"));
const ImageGenerationModal = lazy(() => import("@/components/chat/ImageGenerationModal"));
const DailySummaryModal = lazy(() => import("@/components/chat/DailySummaryModal"));
const MentalLine = lazy(() => import("@/components/chat/MentalLine"));
const NewSessionModal = lazy(() => import("@/components/chat/NewSessionModal"));
const InventoryDrawer = lazy(() => import("@/components/chat/InventoryDrawer"));
import DeferredMount from "@/components/common/DeferredMount";
// Presence rail and full-screen stage load only when a cast is on screen /
// the stage is opened, not with the Chat chunk.
const LivingPresence = lazy(() => import("@/components/chat/LivingPresence"));
const LivingPresenceStage = lazy(() => import("@/components/chat/LivingPresenceStage"));
import TalkResonanceSection from "@/components/chat/TalkResonanceSection";
import { resolvePresenceCast, highlightedCastId, lastSpokenLine } from "@/lib/livingPresence";
import { useResonance } from "@/hooks/useResonance";
import {
  characterEmotionFromAffect,
  parseCompanionAffectSnapshot,
} from "@/lib/companionAffect";
import {
  EMPTY_CUE_STATE,
  canonicalAffectId,
  cueReducer,
  emotionsEnabledFromContext,
  cuesForSurface,
  groupCuesFromPayload,
  isPublicCue,
  isReunionCue,
  listenerCuesForCast,
  reunionAlreadySeen,
  reunionKey,
  provisionalCueFromFrame,
  sanitizeAffectCue,
  shownCue,
} from "@/lib/emotionCues";
import { EMOTION_CUES_OFF, EmotionCuesContext } from "@/components/chat/EmotionCuesContext";
import { stripMachineTags } from "@/lib/machineTags";
import { determineEvolution, resonanceDelta, formatResonance, resonanceMood, getPathMeta } from "@/lib/soulprint";
import { expressionPromptBlock } from "@/lib/animaExpressions";
import { toast } from "sonner";
import { useVesselContext } from "@/hooks/useVesselContext";
import { useHiddenSequencesThread } from "@/hooks/useHiddenSequencesThread";
import JackInOfferChip from "@/components/chat/JackInOfferChip";
import VoiceInputPanel from "@/components/chat/VoiceInputPanel";
// Identity-locked photo studio — lazy so the chat bundle stays lean on iPad.
const InlinePhotoComposer = lazy(() => import("@/components/photo/InlinePhotoComposer"));
const VoiceLauncher = lazy(() => import("@/components/voice/VoiceLauncher"));
const LocalVoiceBar = lazy(() => import("@/components/voice/LocalVoiceBar"));
const PHOTO_STUDIO_ENABLED = String(import.meta.env.VITE_PHOTO_STUDIO ?? "on").toLowerCase() !== "off";
// V6 voice UI (chat upgrade 5): home-box voice. Off unless VITE_ANIMA_LOCAL_VOICE=1.
const LOCAL_VOICE_ENABLED = localVoiceEnabled();
// Chat upgrade 2: sibling regenerates. Off unless VITE_ANIMA_REPLY_SIBLINGS=1.
const REPLY_SIBLINGS_ENABLED = replySiblingsEnabled();
// Chat upgrade 4: tool action cards. Off unless VITE_ANIMA_TOOLS=1.
const TOOLS_UI_ENABLED = toolsUiEnabled();
// Chat upgrade 6: emoji reactions and richer presence. Both off by default.
const REACTIONS_ENABLED = reactionsEnabled();
const RICH_PRESENCE_ENABLED = richPresenceEnabled();

import { useAutoQuestManager } from "@/components/quests/AutoQuestManager";
import QuestDetectionMessage from "@/components/chat/QuestDetectionMessage";
import CharacterPresencePanel from "@/components/chat/CharacterPresencePanel";
import ToolActionsTray from "@/components/chat/ToolActionsTray";
import { toolsUiEnabled } from "@/lib/tools/toolFrames";
import { useToolActions } from "@/lib/tools/useToolActions";
import { localVoiceEnabled, getLocalVoicePrefs } from "@/lib/voice/localVoicePrefs";
import { useLocalVoice } from "@/hooks/useLocalVoice";
import { getCompanionModePrompt, getMultiAspectPrompt, getAspectName, ASPECT_META } from "@/lib/companionModePrompts";
import {
  isTherapySession,
  buildTherapyInstruction,
  detectTherapyCrisis,
} from "@/lib/therapyManuals";
import TherapySessionBanner from "@/components/chat/TherapySessionBanner";
import { parseGroupResponse } from "@/lib/parseGroupResponse";
import { buildGroupPrompt } from "@/lib/buildGroupPrompt";
import { buildVoiceFingerprint } from "@/lib/voiceFingerprint";
import { buildSerenityAmbientPrompt } from "@/lib/serenityAmbientPrompt";
import { streamChatReplyWithTurnRetry } from "@/lib/streamChatReply";
import { useActExpression } from "@/hooks/useActExpression";
import { scheduleLocationContextInject } from "@/lib/locationContextInject";
import { finalizeAssistantReply, trimToLastFullSentence } from "@/lib/visibleAssistantReply";
import {
  CONTINUE_IN_FIRST_PERSON,
  buildLeanSoloClientContext,
  companionChatDeepMode,
} from "@/lib/leanCompanionChat";
import {
  assessLewdTiming,
  buildContentRatingInstruction,
  lewdTimingClause,
  buildSexualityGuide,
  buildLewdityGuide,
  buildGroupIntimacyGuidance,
  buildIntimatePlayAlongGuidance,
  filterIntimacyEligibleSpeakers,
  isIntimacyEligibleSpeaker,
} from "@/lib/contentRatingInstruction";
import { retainStreamingOnError } from "@/lib/retainStreamingOnError";
import { chatTurnErrorMessage, shouldCheckBackForCompanionReply } from "@/lib/chatTurnError";
import { replyWasKept, reportChatClientFailure } from "@/lib/chatClientFailure";
import {
  browserLocalStorage,
  clearHeldDraftIfUnchanged,
  composerTerminalReason,
  consumeHeldDraftForOpen,
  createComposerGate,
  dropAppliedComposerRestore,
  heldDraftStorageKey,
  isConversationBusyError,
  isReplyReplaceFailed,
  liveTurnStillBlocking,
  omitTurnMessages,
  sessionControlsLocked,
  writeHeldDraft,
} from "@/lib/heldChatSend";
import {
  keepArrivals,
  messageTurnId,
  releaseDiscardedIds,
  rememberDiscardedIds,
  replyActionsAreLocked,
  threadForHungRetry,
  suffixReplacement,
} from "@/lib/chatReplyActions";
import HeldOutgoingBubble from "@/components/chat/HeldOutgoingBubble";
import {
  CONNECTION_DROPPED_STATUS,
  GENERIC_COMPANION_COULD_NOT_REPLY,
  isConnectionDroppedError,
  lateTurnFailedWithoutReply,
  createLateReplyWatch,
  lateReplyRecoveryPlan,
  lateReplyWatchSupersededBy,
  dropTurnPlaceholder,
  cutOffReplyFields,
  mergeLateReplyIntoMessages,
  paintLateCompanionReply,
  pollLateCompanionReply,
  LATE_REPLY_POLL_MS,
  dropLateTurnPlaceholder,
} from "@/lib/lateCompanionReply";
import { INTELLIGENCE_GUIDANCE, loyaltyGuardrailClause, turnTakingClause } from "@/lib/companionGuardrail";
import {
  collectRegionHints,
  formatUserRegionPromptBlock,
  messageNeedsWorldKnowledge,
} from "@/lib/userRegion";
import MessageList from "@/components/chat/MessageList";
import MemoryRecallPanel from "@/components/memory/MemoryRecallPanel";
import ChatToolbarSection from "@/components/chat/ChatToolbarSection";
import ChatWidgetsArea from "@/components/chat/ChatWidgetsArea";
import { useLoreKeywordScanning } from "@/hooks/useLoreKeywordScanning";
import NarrativeDivergencePanel from "@/components/narrative/NarrativeDivergencePanel";
import { useDivergentPaths } from "@/hooks/useDivergentPaths";
import GoToTopButton from "@/components/chat/GoToTopButton";
import { useNativeBridge } from "@/hooks/useNativeBridge";
import InteractiveCalendarWidget from "@/components/calendar/InteractiveCalendarWidget";
import { useChatSession } from "@/hooks/useChatSession";
import { stitchLiveMessages, useChatStreaming } from "@/hooks/useChatStreaming";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { beginReply } from "@/lib/replyActivity";
import { useStableCallback } from "@/hooks/useStableCallback";
import { settleMessages } from "@/lib/settledMessages";
import { mergeOlderMessages, OLDER_MESSAGES_PAGE } from "@/lib/olderMessages";
import JumpToLatestChip from "@/components/chat/JumpToLatestChip";
import {
  assignTurnMessageIds,
  createChatTurnId,
  useChatPersistence,
} from "@/hooks/useChatPersistence";
import { resolveClientChatMode } from "@/lib/chatModeRegistry";
import { acquireChatSendLock, releaseChatSendLock } from "@/lib/chatSendLock";
import {
  buildCalendarContext,
  buildInjectedMemoryContext,
  buildLoreContext,
  buildMemoryContext,
  buildUserProfileContext,
  getDynamicLength,
  getDynamicLengthGuide,
  getRelationshipContext,
} from "@/lib/chatPromptContext";
import { mindLabel } from "@/lib/mindLabel";
import { chatHistoryForLlm, crisisCardFromPayload, messagesForModel } from "@/lib/aiCompanionNotice";
import { useAiCompanionNotice } from "@/hooks/useAiCompanionNotice";
import SystemDisclosure from "@/components/chat/SystemDisclosure";
import ScenePanel from "@/components/chat/ScenePanel";
import { SITUATIONAL_SCENE_OFF, SituationalSceneContext } from "@/components/chat/SituationalSceneContext";
import { useSituationalScene } from "@/hooks/useSituationalScene";
import { fetchElevenLabsVoices } from "@/lib/voice/elevenLabsVoices";
import { voiceIdFor } from "@/lib/voice/starterVoices";
import {
  blockedFromServer,
  blockedNotice,
  castDisplayName,
  castPatch,
  castRows,
  isSceneCommand,
  isScenePlanStaleError,
  mergeSceneEventRows,
  nextPlanFollow,
  orderMessagesWithSceneEvents,
  planRequestFields,
  sceneEventRow,
  sceneFromErrorPayload,
  scenePlanFromFrame,
  speakerFromServer,
  withoutSceneEvents,
} from "@/lib/situationalScene";

function replacementSendMetadata(messageData) {
  const turnId = String(messageData?.replacedTurnId || "").trim();
  const fromId = String(messageData?.replacedFromMessageId || "").trim();
  const ids = Array.isArray(messageData?.replacedMessageIds)
    ? messageData.replacedMessageIds.map((id) => String(id || "").trim()).filter(Boolean).slice(0, 40)
    : [];
  const turnIds = Array.isArray(messageData?.replacedTurnIds)
    ? messageData.replacedTurnIds.map((id) => String(id || "").trim()).filter(Boolean).slice(0, 80)
    : [];
  const fromSeq = messageData?.replacedFromSeq;
  const seq = typeof fromSeq === "number" && Number.isFinite(fromSeq) ? fromSeq : null;
  const correction = messageData?.correction;
  return {
    ...(correction?.original ? { correction } : {}),
    ...(turnId ? { replaced_turn_id: turnId } : {}),
    ...(turnIds.length > 0 ? { replaced_turn_ids: turnIds } : {}),
    ...(seq != null ? { replaced_from_seq: seq } : {}),
    ...(fromId ? { replaced_from_message_id: fromId } : {}),
    ...(ids.length > 0 ? { replaced_message_ids: ids } : {}),
  };
}

/**
 * Parse a felt-state snapshot with the open session's ANIMA_EMOTIONS flag
 * (#765). Flag off is exactly `parseCompanionAffectSnapshot(raw)`.
 */
function parseAffectSnapshot(raw, emotionsEnabledRef) {
  return emotionsEnabledRef.current
    ? parseCompanionAffectSnapshot(raw, { emotionsEnabled: true })
    : parseCompanionAffectSnapshot(raw);
}

/** Characters whose cues the Talk screen may show: the session's cast. */
function affectCastIds(session) {
  if (!session) return [];
  if (session.mode === "group") return (session.group_character_ids || []).map(String);
  return session.character_id ? [String(session.character_id)] : [];
}

/** How long the one-time reunion cue stays up. */
const REUNION_CUE_MS = 8000;
/** Longest a first send waits for the session's emotions flag read. */
const EMOTIONS_FLAG_WAIT_MS = 1200;

/** A recovered/late reply, with machine tags removed when the flag is on. */
function lateReplyText(raw, emotionsEnabledRef) {
  const text = String(raw || "").trim();
  return emotionsEnabledRef.current ? stripMachineTags(text).trim() : text;
}

export default function Chat() {
  const confirm = useConfirm();
  const { user: authUser } = useAuth();
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();

  // Sidebar history is paged one screen at a time via a real SQL OFFSET, so deep
  // histories never load every preceding row. Metadata-only (no message
  // hydration) since the list only renders title/last_message.
  const {
    items: sessions,
    hasMore: hasMoreSessions,
    currentPage: sessionsPage,
    nextPage: nextSessionsPage,
    prevPage: prevSessionsPage,
    goToPage: goToSessionsPage,
  } = usePaginatedEntities("ChatSession", 50, "-updated_date", { withMessages: false });
  const { activeSession, setActiveSession } = useChatSession();
  const { createStreamUi } = useChatStreaming(setActiveSession);
  const { persistTurn } = useChatPersistence();
  const aiNotices = useAiCompanionNotice({
    sessionId: activeSession?.id,
    serverShownAt: activeSession?.ai_notice_shown_at,
    persistShownAt: (id, iso) => {
      animaClient.entities.ChatSession.update(id, { ai_notice_shown_at: iso }).catch(() => {});
    },
  });
  const [characters, setCharacters] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  // True while this page is waiting on a reply the server already started
  // (reopening a chat whose turn is still generating).
  const [awaitingCompanion, setAwaitingCompanion] = useState(false);
  const awaitingSessionRef = useRef(null);
  const composerBusy = isLoading || awaitingCompanion;
  // Tell the service-worker update prompt a reply is in flight so it never
  // reloads the page mid-stream.
  useEffect(() => {
    if (!composerBusy) return undefined;
    return beginReply();
  }, [composerBusy]);
  const [sessionLoad, setSessionLoad] = useState({ status: "idle" });
  const [sessionLoadNonce, setSessionLoadNonce] = useState(0);
  const sessionLoadGenRef = useRef(0);
  const openSessionIdRef = useRef(sessionId || null);
  // Group Director: voices still owed an answer to an "everyone / you guys"
  // line, spoken one per follow-up beat before the scene hands back.
  const groupVoiceQueueRef = useRef({ sessionId: null, ids: [] });
  const prevOpenSessionIdRef = useRef(sessionId || null);
  const justCreatedSessionIdRef = useRef(null);
  const sendingRef = useRef(false);
  const handleSendMessageRef = useRef(null);
  const heldDraftUserIdRef = useRef(null);
  heldDraftUserIdRef.current = authUser?.id || null;
  const claimedHeldDraftsRef = useRef(new Set());
  const heldDraftStampRef = useRef(new Map());
  const [composerRestore, setComposerRestore] = useState(null);
  // "What did you dream?" and other journal prompts land in the box only.
  // They are never auto-sent. The compose query stays until a session is
  // open, then it is stripped so a refresh does not re-apply it.
  useEffect(() => {
    const taken = consumeComposePrefill(location.search || "");
    if (!taken) return;
    const sid = activeSession?.id;
    if (!sid) return;
    const token = `${COMPOSE_PREFILL_TOKEN_PREFIX}:${sid}:${taken.text}`;
    setComposerRestore((prev) =>
      prev?.token === token
        ? prev
        : { token, sessionId: sid, savedAt: Date.now(), text: taken.text, attachments: [], droppedAttachmentCount: 0 },
    );
    navigate({ pathname: location.pathname, search: taken.nextSearch }, { replace: true });
  }, [location.search, location.pathname, navigate, activeSession?.id]);
  const handleHeldDraftRestored = useCallback((draft) => {
    setComposerRestore((prev) => dropAppliedComposerRestore(prev, draft));
  }, []);
  const handleRestoredDraftSettled = useCallback((draft) => {
    const userId = heldDraftUserIdRef.current;
    if (!userId || !draft?.sessionId) return;
    clearHeldDraftIfUnchanged(browserLocalStorage(), userId, draft.sessionId, draft.savedAt);
    setComposerRestore((prev) => dropAppliedComposerRestore(prev, draft));
  }, []);
  const gateRef = useRef(null);
  if (gateRef.current == null) {
    gateRef.current = createComposerGate({
      onHeldChange(sessionId, payload) {
        const userId = heldDraftUserIdRef.current;
        if (!userId || !sessionId) return;
        const storage = browserLocalStorage();
        if (payload == null) {
          const savedAt = heldDraftStampRef.current.get(sessionId);
          heldDraftStampRef.current.delete(sessionId);
          if (savedAt != null) clearHeldDraftIfUnchanged(storage, userId, sessionId, savedAt);
          return;
        }
        const written = writeHeldDraft(storage, userId, sessionId, payload);
        if (written.ok && written.savedAt != null) {
          heldDraftStampRef.current.set(sessionId, written.savedAt);
        }
      },
    });
  }
  const [gateSnap, setGateSnap] = useState(() => gateRef.current.snapshot());
  const syncGate = () => setGateSnap(gateRef.current.snapshot());
  const busyRetryTokenRef = useRef(0);
  const turnControlsLocked =
    composerBusy || sessionControlsLocked(gateSnap, activeSession?.id);
  const replyActionsDisabled = replyActionsAreLocked({
    answering: composerBusy,
    turnLocked: sessionControlsLocked(gateSnap, activeSession?.id),
    heldOutgoing: Boolean(activeSession?.id && gateSnap.heldBySession?.[activeSession.id]),
    restoredDraft: Boolean(
      activeSession?.id && composerRestore?.sessionId === activeSession.id,
    ),
  });
  const replyActionsDisabledRef = useRef(false);
  // Chat upgrade 6b: shared probe with the header pill (one request).
  const homeModelState = useHomeModelState(RICH_PRESENCE_ENABLED);
  const deviceOnline = useDeviceOnline(RICH_PRESENCE_ENABLED);
  replyActionsDisabledRef.current = replyActionsDisabled;
  /** Same user line while the self-hosted model is still generating. */
  const lateTurnRef = useRef(null);
  /** Bumped on every send. Background bubbles from an older turn are dropped. */
  const sendSeqRef = useRef(0);
  /** Background check after the browser abort. Retry does not wait on it. */
  const lateReplyWatchRef = useRef(null);
  const supersededTurnIdsRef = useRef(new Set());
  const supersededMessageIdsRef = useRef(new Set());
  const supersededCountsRef = useRef(new Map());
  const hungRetryInFlightRef = useRef(false);
  /** Last LLM provider that served a reply: "openai" | "xai" | "gemini" | "kimi" | "gateway" */
  const [llmProvider, setLlmProvider] = useState(null);
  /** "anima" when the custom multi-model stack selected the backend */
  const [llmBrand, setLlmBrand] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [mode, setMode] = useState("solo");
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [bgTheme, setBgTheme] = useState("default");
  const [bgImage, setBgImage] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [pdfRevision, setPdfRevision] = useState(0);
  const [nextSpeaker, setNextSpeaker] = useState(null);
  const [serenity, setSerenity] = useState(null); // Serenity anima — always present but silent
  const [relationships, setRelationships] = useState({}); // keyed by character_id
  const [loreEntries, setLoreEntries] = useState([]); // WorldState entries for active session
  const [currentMood, setCurrentMood] = useState("neutral");
  // ACT tags in the reply stream: a short-lived expression on that sentence.
  const { actExpression, applyAct, clearAct } = useActExpression();
  const [companionAffect, setCompanionAffect] = useState(null);
  // Heat value the last reply reported (done.pulse_heat), for the Heat meter.
  const [livePulseHeat, setLivePulseHeat] = useState(null);
  const [characterMemories, setCharacterMemories] = useState([]); // cross-session memories
  const [inventoryItems, setInventoryItems] = useState([]);
  const [showInventory, setShowInventory] = useState(false);
  const [bioCharacter, setBioCharacter] = useState(null);
  // Steward only: teach the own model a better reply (Settings → Model Tutor).
  const modelTutor = useModelTutor();
  const [teachTarget, setTeachTarget] = useState(null);
  const [showMentalLine, setShowMentalLine] = useState(false);
  const [mentalLineLoading, setMentalLineLoading] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [voiceChatOpen, setVoiceChatOpen] = useState(false);
  const [showVoiceInput, setShowVoiceInput] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [portraitUrls, setPortraitUrls] = useState({}); // cached portrait URLs per emotion
  const [showCreateBranch, setShowCreateBranch] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showExportArchive, setShowExportArchive] = useState(false);
  const [isReadingStory, setIsReadingStory] = useState(false);
  const [injectedMemories, setInjectedMemories] = useState([]);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [worldElements, setWorldElements] = useState([]);
  const [eventSuggestions, setEventSuggestions] = useState([]);
  const [showImageGen, setShowImageGen] = useState(false);
  const [showPhotoStudio, setShowPhotoStudio] = useState(false);
  const [analyzingNarrative, setAnalyzingNarrative] = useState(false);
  const narratorBusyRef = useRef(null);
  const [characterEvolutions, setCharacterEvolutions] = useState({});
  const [characterEmotions, setCharacterEmotions] = useState({}); // keyed by character_id: {emotion, intensity, trigger}
  // #765 (ANIMA_EMOTIONS): soft cues instead of labels. `emotionsEnabled`
  // comes from the session context; while it is false none of this runs.
  const [emotionsEnabled, setEmotionsEnabled] = useState(false);
  const emotionsEnabledRef = useRef(false);
  const [cueState, dispatchCue] = useReducer(cueReducer, EMPTY_CUE_STATE);
  // Reunion cues are keyed `${sessionId}:${characterId}` so a timer from a
  // previous session can never clear the open session's cue.
  const [reunionKeys, setReunionKeys] = useState([]);
  const reunionSeenRef = useRef(new Set());
  const reunionTimersRef = useRef(new Set());
  const emotionsFlagReadyRef = useRef(null);
  // #763 (ANIMA_SITUATIONAL_SCENES): server-owned scene state. Off until the
  // session context says `scenes_enabled` and GET /scene answers.
  // Chat upgrade 4 (VITE_ANIMA_TOOLS): tool frames for the open session.
  const toolActions = useToolActions(TOOLS_UI_ENABLED ? activeSession?.id : null);
  const situational = useSituationalScene({
    openSessionIdRef,
    onEvents: (sid, rows) => insertSceneEvents(sid, rows),
    onNotice: (kind, message) => (kind === "error" ? toast.error(message) : toast(message)),
  });
  const sceneFlagReadyRef = useRef(null);
  // Every cue write names the session it belongs to; writes for a session
  // that is no longer open (a stream that outlived a switch) are dropped.
  const cueSessionIsOpen = (sessionKey) =>
    Boolean(sessionKey) && openSessionIdRef.current === sessionKey;
  // Group (and crossover) chats show only public-layer cues (#765 E3); the
  // check runs on every commit so no path can paint a private/composed cue.
  const cueSurfaceIsGroup = () => activeSessionRef.current?.mode === "group";
  const commitAffectCues = useCallback((rawCues, sessionKey, turnId = null) => {
    const cues = cuesForSurface(rawCues, { group: cueSurfaceIsGroup() });
    const ids = Object.keys(cues || {});
    if (!emotionsEnabledRef.current || !ids.length || !cueSessionIsOpen(sessionKey)) return;
    dispatchCue({ type: "commit", cues });
    for (const id of ids) {
      if (!isReunionCue(cues[id])) continue;
      const key = `${sessionKey}:${id}`;
      if (reunionSeenRef.current.has(key)) continue;
      reunionSeenRef.current.add(key);
      // Once per committed checkpoint, across reloads and context re-reads.
      if (reunionAlreadySeen(reunionKey(sessionKey, id, cues[id], turnId))) continue;
      setReunionKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
      const timer = setTimeout(() => {
        reunionTimersRef.current.delete(timer);
        setReunionKeys((prev) => prev.filter((x) => x !== key));
      }, REUNION_CUE_MS);
      reunionTimersRef.current.add(timer);
    }
  }, []);
  useEffect(() => () => {
    for (const timer of reunionTimersRef.current) clearTimeout(timer);
    reunionTimersRef.current.clear();
  }, []);
  const revertProvisionalAffect = useCallback((sessionKey) => {
    if (!cueSessionIsOpen(sessionKey)) return;
    dispatchCue({ type: "revert" });
  }, []);
  const provisionalAffect = useCallback((provisional, sessionKey) => {
    if (!emotionsEnabledRef.current || !provisional || !cueSessionIsOpen(sessionKey)) return;
    if (cueSurfaceIsGroup() && !isPublicCue(provisional.cue)) return;
    dispatchCue({ type: "provisional", ...provisional });
  }, []);

  // The header's Feeling / Level / Arousal for one companion, from the server
  // felt-state snapshot of a turn she spoke. Keyed by her id so group chats
  // keep each companion's own values.
  const applyAffectToHeader = useCallback((snapshot, characterId, sessionKey = activeSessionRef.current?.id, turnId = null) => {
    const fromAffect = characterEmotionFromAffect(snapshot);
    if (!fromAffect || !characterId) return;
    setCharacterEmotions((prev) => ({
      ...prev,
      [characterId]: { ...(prev[characterId] || {}), ...fromAffect },
    }));
    if (snapshot?.cue) {
      commitAffectCues({ [characterId]: snapshot.cue }, sessionKey, turnId);
    }
  }, [commitAffectCues]);

  const [worldEvent, setWorldEvent] = useState(null); // current system event
  const [calendar, setCalendar] = useState(null); // in-game calendar
  const [choices, setChoices] = useState([]); // narrative choice options
  const [guestCharacter, setGuestCharacter] = useState(null); // suggested guest character
  const [showGuestPrompt, setShowGuestPrompt] = useState(false);
  const [worldStateEvents, setWorldStateEvents] = useState([]); // automated world evolution events
  const [narrativeArcs, setNarrativeArcs] = useState([]); // persistent narrative arcs across sessions
  const [arcsLoading, setArcsLoading] = useState(false);
  const [generatedContent, setGeneratedContent] = useState(null); // procedurally generated lore/factions/landmarks
  const [aiBehaviorConfig, setAIBehaviorConfig] = useState(null); // AI customization config
  const [pulseHeadlines, setPulseHeadlines] = useState([]); // world pulse feed headlines
  const [atmosphericDesc, setAtmosphericDesc] = useState(null); // current atmospheric description
  const [loadingAtmosphere, setLoadingAtmosphere] = useState(false);
  const messagesEndRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const tts = useTTS();
  const elTTS = useElevenLabsTTS();
  const emotionalTTS = useEmotionalTTS();
  const eventCheckRef = useRef(0); // track how many messages since last event check
  const groupInteractionCheckRef = useRef(0); // track messages since last group interaction
  const currentGroupSpeakerRef = useRef(null); // track the computed group speaker within a send call
  const resonanceRef = useRef({}); // latest persisted resonance per anima id (synchronous accumulation)
  const { summary, showSummary, closeSummary } = useDailyCompilation(sessionId, calendar, activeSession?.character_id);
  const { showRecap, recapSessionId, openRecap, closeRecap } = useSessionRecap();
  const { insights, loading: insightsLoading, analyzeNow } = useAIInsights(sessionId, activeSession?.messages);
  const { isPlaying, setIsPlaying, volume, setVolume, intensity, currentSoundscape } = useEmotionalSoundscape(
    characterEmotions,
    activeSession?.messages
  );

  // ── Native iOS Bridge ────────────────────────────────────────────────────
  const { isNative, speakNative, stopNativeSpeaking, requestBiometric } = useNativeBridge({
    // Siri Shortcuts → navigate to the requested section
    onSiriAction: (action) => {
      const routes = {
        'start-chat':      '/',
        'open-quests':     '/quest-journal',
        'open-chronicles': '/chronicles',
        'check-in':        '/check-in',
        'open-characters': '/characters',
        'open-meditation': '/meditation',
      };
      if (routes[action]) navigate(routes[action]);
      else if (action === 'new-session') handleNewSession();
    },
    // Native ASR result → send as chat message
    onNativeSpeech: (text) => {
      if (activeSession) handleSendMessage(text);
    },
    // Biometric result (currently just logged; extend as needed)
    onBiometricResult: (success) => {
      console.log('[NativeBridge] Biometric auth result:', success);
    },
  });

  // Auto-speak. Her voice runs on the home box; native iOS speech,
  // ElevenLabs and Web Speech are opt-in only (lib/voicePrefs.js, all off by
  // default), so there is no automatic native -> ElevenLabs -> Web Speech
  // cascade any more. Home-box playback in chat is the Builder's V6.
  // V6: home-box voice (Kokoro). Fail closed: offline means text only.
  const localVoice = useLocalVoice(LOCAL_VOICE_ENABLED);
  const localVoiceSpeak = localVoice.speak;
  const localVoiceStop = localVoice.stop;
  const speakMessageNative = useCallback((content, charName) => {
    const char = characters.find((c) => c.name === charName);
    const voiceId = voiceIdFor(char) || undefined;
    const charEmotion = characterEmotions[char?.id];
    const emotion = charEmotion?.emotion || 'neutral';
    const intensity = charEmotion?.intensity || 5;
    const route = chooseSpeechRoute({
      prefs: getVoicePrefs(),
      isNative,
      emotionalEnabled: emotionalTTS.isEnabled,
      elevenEnabled: elTTS.isEnabled,
      webEnabled: tts.isEnabled,
    });
    if (route === 'native') speakNative(content); // on-device AVSpeechSynthesizer
    else if (route === 'emotional') emotionalTTS.speakWithEmotion(content, voiceId, emotion, intensity);
    else if (route === 'elevenlabs') elTTS.speak(content, voiceId, intensity, emotion);
    else if (route === 'webSpeech') tts.speak(content);
    // route null: her home-box voice, only when the steward turned on
    // "Read each new reply aloud" (off by default). Never a cloud fallback.
    else if (LOCAL_VOICE_ENABLED && getLocalVoicePrefs().autoSpeak) void localVoiceSpeak(char?.id, content);
  }, [isNative, speakNative, characters, emotionalTTS, elTTS, tts, characterEmotions, localVoiceSpeak]);

  const questManager = useAutoQuestManager({
    sessionId: activeSession?.id,
    characterId: activeSession?.character_id,
    messages: activeSession?.messages || [],
    characterEmotions,
  });

  const { loreLinks } = useLoreKeywordScanning(activeSession?.id, activeSession?.messages);

  const activeCharForPaths = characters.find(c => c.id === activeSession?.character_id);
  const { paths: divergentPaths, showPaths, loading: pathsLoading, handleSelectPath, setShowPaths } = useDivergentPaths(
    activeSession?.id,
    activeSession?.character_id,
    activeCharForPaths?.name,
    activeSession?.messages
  );

  // Apply emotional theming based on current character emotion or session mood
  const activeEmotion = activeSession?.character_id
    ? characterEmotions[activeSession.character_id]?.emotion || "neutral"
    : currentMood;
  useEmotionalTheming(activeEmotion);

  // Resonance Field — 0..100 emotional bond meter driving the living avatar
  // and the depth of the companion's responses (emotional intimacy only).
  const activeCharId = activeSession?.character_id;
  const activeCharEmotion = activeCharId ? characterEmotions[activeCharId] : null;
  const resonance = useResonance({
    messageCount: activeSession?.messages?.length || 0,
    relationship: activeCharId ? relationships[activeCharId] : null,
    emotion: activeCharEmotion,
    synchroStrength: companionAffect?.synchro_strength,
  });
  const isCompanionSpeaking = tts.isSpeaking || elTTS.isSpeaking || emotionalTTS.isSpeaking;
  const presenceCast = resolvePresenceCast(activeSession, characters).map((c) => ({
    ...c,
    avatar_url: portraitUrls[c.name] || c.avatar_url,
  }));
  const openPresenceStage = () => {
    setImmersive(true);
    const groupIds = activeSession?.group_character_ids || [];
    const distinctUniverses = new Set(
      characters
        .filter((c) => groupIds.includes(c.id))
        .map((c) => c.universe)
        .filter(Boolean),
    ).size;
    track("presence_stage_opened", {
      session_mode: activeSession?.mode || "solo",
      character_count: presenceCast.length,
      is_crossover: activeSession?.mode === "group" && distinctUniverses >= 2,
    });
  };
  const presenceLeadId = highlightedCastId(
    presenceCast,
    lastSpokenLine(activeSession?.messages),
    isCompanionSpeaking,
  );
  const { vesselContext, attunementGuidance, refreshVesselContext } = useVesselContext(activeSession?.id);
  const threadAnima = characters.find((c) => c.id === activeSession?.character_id)?._isAnima
    ? characters.find((c) => c.id === activeSession?.character_id)
    : characters.find((c) => c._isAnima) || null;
  const lastUserLine = [...(activeSession?.messages || [])]
    .reverse()
    .find((m) => m.role === "user")?.content || "";
  const hiddenThread = useHiddenSequencesThread({
    session: activeSession,
    anima: threadAnima,
    messages: activeSession?.messages || [],
    userText: lastUserLine,
  });
  const [activeAspects, setActiveAspects] = useState([]);
  const [showAspectPicker, setShowAspectPicker] = useState(false);
  const toggleAspect = (id) => {
    // #763 B1/M7: with scenes on, Invite Aspect is cast presence through the
    // same PATCH (`aspect:<slug>` keys, solo only). "Keep at least one" stays.
    const removing = activeAspects.includes(id);
    if (removing && activeAspects.length <= 1) return;
    setActiveAspects((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((a) => a !== id);
        return next.length ? next : prev; // keep at least one aspect present
      }
      return [...prev, id];
    });
    const sid = activeSession?.id;
    if (sid && activeSession?.mode !== "group" && situational.enabledRef.current) {
      situational.patch(sid, castPatch(`aspect:${id}`, { presence: removing ? "away" : "here" }));
    }
  };

  // Warm the own-model check (Settings → Model Tutor) so a send never waits on it.
  useEffect(() => {
    loadOwnModelConfig();
  }, []);

  useEffect(() => {
    let cancelled = false;
    whenBootstrapReady().then(() => {
      if (cancelled) return;
      loadSessions();
      loadCharacters();
      // Seed retry ensures preloaded starters are in memory for session create
      // and prompt building even if bootstrap seeding raced auth.
      loadCharacters({ retrySeed: true });
      // Preload ElevenLabs voices in background
      fetchElevenLabsVoices();
      animaClient.auth.me().then((me) => {
        if (me?.settings?.chat_bg_theme) setBgTheme(me.settings.chat_bg_theme);
        if (me?.settings?.chat_bg_image) setBgImage(me.settings.chat_bg_image);
        setActiveAspects((prev) => (prev.length ? prev : [me?.selected_mode || "serenity"]));
      }).catch(() => {});
      // Auto-open new session modal when navigated from dashboard "New Chat"
      if (location.state?.openNew) {
        setShowModal(true);
        const { openNew: _openNew, ...rest } = location.state;
        navigate(location.pathname, {
          replace: true,
          state: rest.primedSession ? rest : {},
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    openSessionIdRef.current = sessionId || null;
    const previousOpenId = prevOpenSessionIdRef.current;
    prevOpenSessionIdRef.current = sessionId || null;
    // Loading is per open thread. Leaving mid-send used to keep the composer
    // disabled on the newly opened conversation until the old stream finished.
    // Do not clear on sessionLoadNonce retries of the same id.
    if (previousOpenId !== (sessionId || null)) {
      setIsLoading(false);
      sendingRef.current = false;
      setPendingMessage("");
      if (previousOpenId) gateRef.current.detachSession(previousOpenId);
      setGateSnap(gateRef.current.snapshot());
    }
    const opened = beginOpenSession({
      sessionId,
      locationState: location.state,
    });
    if (opened.status === "idle") {
      sessionLoadGenRef.current += 1;
      setActiveSession(null);
      setSessionLoad({ status: "idle" });
      return;
    }

    const gen = ++sessionLoadGenRef.current;
    const isCurrent = () => sessionLoadGenRef.current === gen;
    // Init applied the POST body (and may have remounted onto /chat/:id).
    // Do not wipe that thread with "Opening conversation..." or wait on GET.
    if (opened.primed) {
      justCreatedSessionIdRef.current = opened.primed.id;
      setSessionLoad({ status: "ready" });
      if (activeSession?.id !== opened.primed.id) {
        applyOpenedSession(opened.primed);
      }
    } else {
      setSessionLoad({ status: "loading" });
      setActiveSession((prev) => (prev?.id === sessionId ? prev : null));
    }

    let cancelled = false;
    loadOpenChatSession({
      id: sessionId,
      isCurrent: () => isCurrent() && !cancelled,
      fetchSession: async (id) => {
        // Lookup by entityId (GET), not jsonb filter({ id }). After POST the
        // Hyperdrive pool can miss a filter read, and a body without data.id
        // would never match filter even though /ChatSession/:id exists.
        // withMessages stays false: hydrating here would be a second full
        // history read. The list budget matches the Worker store wall; the
        // global 8s cap still applies to ordinary writes.
        const readOpts = openChatSessionReadOptions(STORE_LIST_TIMEOUT_MS);
        const byEntityId = await animaClient.entities.ChatSession.get(id, readOpts);
        if (byEntityId?.id) return [byEntityId];
        return animaClient.entities.ChatSession.filter({ id }, undefined, 1, readOpts);
      },
      fetchMessages: (id) =>
        animaClient.messages.list(id, openChatMessageReadOptions(STORE_LIST_TIMEOUT_MS)),
    }).then((result) => {
      if (!isCurrent() || cancelled) return;
      const next = resolveOpenSessionFetch({ result, sessionId });
      if (next.status === "stale") return;
      if (next.status === "ready") {
        if (next.applySession) applyOpenedSession(next.applySession);
        setSessionLoad({ status: "ready" });
        return;
      }
      if (next.status === "missing") {
        setActiveSession(null);
        setSessionLoad({ status: "missing" });
        return;
      }
      if (next.status === "error") {
        setSessionLoad({
          status: "error",
          message: next.message || "Couldn't open this conversation.",
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [sessionId, sessionLoadNonce]);

  const lastMessageCountRef = useRef(0);
  const lastMessageRef = useRef(null);
  const lastScrolledSessionRef = useRef(null);
  const stick = useStickToBottom(scrollContainerRef, activeSession?.id);
  useEffect(() => {
    const messages = activeSession?.messages || [];
    const currentCount = messages.length;
    const last = messages[currentCount - 1];
    const heldText = activeSession?.id ? gateSnap.heldBySession[activeSession.id]?.text : "";
    const isLiveBubble =
      last?.is_streaming === true ||
      last?.character_name === "__typing__" ||
      last?.character_name === "__thinking__";
    const openedThread = lastScrolledSessionRef.current !== (activeSession?.id || null);
    // Older history was prepended above (same last row, more rows): the list
    // keeps the reader's place, so do not jump to the bottom.
    const prepended = !openedThread && currentCount > lastMessageCountRef.current && last === lastMessageRef.current;
    const userJustSent = currentCount > lastMessageCountRef.current && last?.role === "user";
    // Scroll on new messages, a held follow-up, and while a reply is streaming in,
    // but only while the reader is following the bottom of the thread. Opening a
    // thread or sending a message always lands at the bottom.
    if (!prepended && (openedThread || currentCount > lastMessageCountRef.current || isLiveBubble || heldText)) {
      if (openedThread || userJustSent) stick.follow();
      if (openedThread || userJustSent || stick.followingRef.current) {
        const behavior = openedThread || last?.is_streaming ? "auto" : "smooth";
        requestAnimationFrame(() => {
          if (scrollContainerRef.current) {
            stick.scrollToBottom(behavior);
          } else {
            messagesEndRef.current?.scrollIntoView({ behavior });
          }
        });
      } else {
        stick.markUnseen();
      }
    }
    lastScrolledSessionRef.current = activeSession?.id || null;
    lastMessageCountRef.current = currentCount;
    lastMessageRef.current = last || null;
    // stick's callbacks are stable; followingRef is read at run time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.messages, activeSession?.id, gateSnap]);

  // "Previous messages" past the opened page: read the next older page from
  // the store (GET /messages?before_seq=) and prepend it to this thread.
  const loadOlderMessages = useCallback(async (beforeSeq) => {
    const sid = openSessionIdRef.current;
    if (!sid || typeof beforeSeq !== "number") return { fetched: 0, exhausted: true };
    const older = await animaClient.messages.list(sid, {
      limit: OLDER_MESSAGES_PAGE,
      beforeSeq,
      timeoutMs: STORE_LIST_TIMEOUT_MS,
    });
    const rows = Array.isArray(older) ? older : [];
    if (openSessionIdRef.current !== sid) return { fetched: 0, exhausted: false };
    setActiveSession((prev) => {
      if (!prev || prev.id !== sid) return prev;
      const merged = orderMessagesWithSceneEvents(mergeOlderMessages(prev.messages, rows));
      return merged === prev.messages ? prev : { ...prev, messages: merged };
    });
    return { fetched: rows.length, exhausted: rows.length < OLDER_MESSAGES_PAGE };
  }, [setActiveSession]);

  // Per-token isolation: while a reply streams in, only the thread's last
  // bubble should re-render. The Story Feed reads a thread without in-flight
  // rows (stable until a reply lands), and memoized children get handlers
  // with a stable identity.
  const settledMessagesRef = useRef(null);
  const settledMessages = settleMessages(activeSession?.messages, settledMessagesRef.current);
  settledMessagesRef.current = settledMessages;
  const widgetSessionId = activeSession?.id;
  const widgetCharacterId = activeSession?.character_id;
  const widgetMode = activeSession?.mode;
  const widgetGroupIds = activeSession?.group_character_ids;
  const widgetSession = useMemo(
    () =>
      widgetSessionId
        ? {
            id: widgetSessionId,
            character_id: widgetCharacterId,
            mode: widgetMode,
            group_character_ids: widgetGroupIds,
            messages: settledMessages,
          }
        : null,
    [widgetSessionId, widgetCharacterId, widgetMode, widgetGroupIds, settledMessages],
  );

  // Send a follow-up that was held while this conversation was replying.
  // Runs after paint so the next turn sees the reply that just landed.
  useEffect(() => {
    if (isLoading || awaitingCompanion || sendingRef.current) return;
    const sid = activeSession?.id;
    if (!sid || openSessionIdRef.current !== sid) return;
    const snap = gateRef.current.snapshot();
    if (snap.inFlightSessionId === sid || snap.busyRetrySessionId === sid) return;
    if (!snap.heldBySession[sid]) return;
    const payload = gateRef.current.takeHeld(sid);
    setGateSnap(gateRef.current.snapshot());
    if (payload == null || payload === "") return;
    void handleSendMessageRef.current?.(payload);
  }, [isLoading, awaitingCompanion, activeSession?.id, activeSession?.messages, gateSnap]);

  // A reload drops the in-memory hold. Put the saved text back in the send
  // box instead of auto-sending — her reply may already be in the thread.
  // This effect is registered after the flush above so a hold that just
  // sent is already gone from the live gate and is not written back.
  useEffect(() => {
    const sid = activeSession?.id;
    const userId = authUser?.id;
    if (!sid || !userId) return;
    const token = heldDraftStorageKey(userId, sid);
    if (!token) return;
    const liveHeld = gateRef.current.snapshot().heldBySession[sid];
    const result = consumeHeldDraftForOpen(browserLocalStorage(), {
      userId,
      sessionId: sid,
      inMemoryPayload: liveHeld ? liveHeld.payload : null,
      alreadyClaimed: claimedHeldDraftsRef.current.has(token),
    });
    if (result.claim) claimedHeldDraftsRef.current.add(token);
    if (result.action === "keep_in_memory" && result.savedAt != null) {
      heldDraftStampRef.current.set(sid, result.savedAt);
    }
    if (result.action === "restore_to_input" && result.draft) {
      const draft = result.draft;
      setComposerRestore((prev) =>
        prev?.token === token
          ? prev
          : {
              token,
              sessionId: sid,
              savedAt: draft.savedAt,
              text: draft.text,
              attachments: draft.attachments,
              droppedAttachmentCount: draft.droppedAttachmentCount,
            },
      );
    }
  }, [activeSession?.id, authUser?.id, gateSnap]);

  // Helper: speak a message using ElevenLabs with emotional adjustment
  const speakMessage = useCallback((content, charName) => {
    const char = characters.find((c) => c.name === charName);
    const voiceId = voiceIdFor(char) || undefined;
    
    // Get character's current emotional state from database
    const charEmotion = characterEmotions[char?.id];
    const emotion = charEmotion?.emotion || 'neutral';
    const intensity = charEmotion?.intensity || 5;
    
    // Cloud voices only when opted in (lib/voicePrefs.js, off by default).
    const route = chooseSpeechRoute({
      prefs: getVoicePrefs(),
      emotionalEnabled: emotionalTTS.isEnabled,
      elevenEnabled: elTTS.isEnabled,
      webEnabled: tts.isEnabled,
    });
    if (route === 'emotional') emotionalTTS.speakWithEmotion(content, voiceId, emotion, intensity);
    else if (route === 'elevenlabs') elTTS.speak(content, voiceId, intensity, emotion);
    else if (route === 'webSpeech') tts.speak(content);
    // route null: her home-box voice (V6). Offline stays text only.
    else if (LOCAL_VOICE_ENABLED) void localVoiceSpeak(char?.id, content);
  }, [characters, emotionalTTS, elTTS, tts, characterEmotions, localVoiceSpeak]);

  // V6: switching sessions cuts her voice; sending a new line talks over her.
  useEffect(() => {
    if (LOCAL_VOICE_ENABLED) localVoiceStop("navigation");
  }, [activeSession?.id, localVoiceStop]);
  const lastRoleForVoice = activeSession?.messages?.[activeSession.messages.length - 1]?.role;
  useEffect(() => {
    if (LOCAL_VOICE_ENABLED && lastRoleForVoice === "user") localVoiceStop("barge_in");
  }, [lastRoleForVoice, activeSession?.messages?.length, localVoiceStop]);

  const handleReadStory = async () => {
    if (!activeSession?.messages || activeSession.messages.length === 0) return;

    setIsReadingStory(true);
    elTTS.stop();
    tts.stop();
    emotionalTTS.stop();

    // #763: scene event rows (role 'event') are never voiced.
    const fullStoryText = withoutSceneEvents(activeSession.messages)
      .filter(msg => msg.character_name !== "__typing__" && msg.type !== "event")
      .filter(msg =>
        msg.character_name !== "__typing__" &&
        msg.character_name !== "__thinking__" &&
        !msg.is_streaming &&
        msg.type !== "event"
      )
      .map(msg => {
        const speaker = msg.role === "user" ? "You" : (msg.character_name || "Narrator");
        return `${speaker}: ${msg.content}`;
      })
      .join("\n\n");

    const activeChar = activeSession.mode === "solo" && activeSession.character_id
      ? characters.find((c) => c.id === activeSession.character_id)
      : null;
    const voiceId = voiceIdFor(activeChar) || undefined;

    const storyRoute = chooseStoryRoute({
      prefs: getVoicePrefs(),
      voiceId,
      elevenEnabled: elTTS.isEnabled,
      webEnabled: tts.isEnabled,
    });
    if (storyRoute === 'elevenlabs') elTTS.speak(fullStoryText, voiceId);
    else if (storyRoute === 'webSpeech') tts.speak(fullStoryText);
    // storyRoute null: TODO(V6) home-box playback.
    
    setIsReadingStory(false);
  };

  const handleStopReadingStory = () => {
    stopNativeSpeaking();
    elTTS.stop();
    tts.stop();
    emotionalTTS.stop();
    setIsReadingStory(false);
  };

  // Mental line handler
  const { handleDebugRequest } = useSerenityDebug();

  const handleMentalLineThought = async (thought) => {
    setMentalLineLoading(true);
    try {
      // Check if user is asking for debugging
      const debugResponse = await handleDebugRequest(thought, activeSession?.id);
      if (debugResponse) {
        return debugResponse;
      }

      const upgradeResponse = await launchMentalLineUpgrade(thought, activeSession?.id);
      if (upgradeResponse) {
        return upgradeResponse;
      }

      // Otherwise, respond normally through Serenity
      const result = await animaClient.functions.invoke("respondMentalLine", {
        thought,
        serenity_name: serenity?.name || "Serenity",
      });
      return result?.data || result;
    } catch (err) {
      console.error("Mental line error:", err);
      return `⚠️ Error: ${err.message}`;
    } finally {
      setMentalLineLoading(false);
    }
  };

  // Auto-speak the latest AI message when TTS is enabled
  const lastMsgCountRef = useRef(0);
  const [currentLocationContext, setCurrentLocationContext] = useState(null);
  const [locationHints, setLocationHints] = useState([]);

  useEffect(() => {
    const msgs = activeSession?.messages || [];
    if (msgs.length > lastMsgCountRef.current) {
      const latest = msgs[msgs.length - 1];
      const isLivePlaceholder =
        latest?.character_name === "__typing__" ||
        latest?.character_name === "__thinking__" ||
        latest?.is_streaming === true;
      if (latest && latest.role === "assistant" && !isLivePlaceholder) {
        // Auto-speak — prefer native TTS when inside WKWebView
        speakMessageNative(latest.content, latest.character_name);
        // Extract current location from message
        extractCurrentLocation(latest.content);
      }
    }
    lastMsgCountRef.current = msgs.length;
  }, [activeSession?.messages, speakMessageNative]);

  const extractCurrentLocation = (messageContent) => {
    const locationMatch = messageContent.match(/\[LOCATION:\s*([^\]]+)\]/i);
    if (locationMatch) {
      const location = locationMatch[1];
      setCurrentLocationContext(location);
      setLocationHints([]);
      // Generate atmospheric description for new location
      generateAtmosphericDescription(location);
      // Generate dynamic background image for location (non-blocking)
      generateLocationBackground(location);
    }
  };

  const generateLocationBackground = async (location) => {
    if (!location) return;
    try {
      const result = await animaClient.functions.invoke("generateLocationBackground", {
        location_name: location,
        world_state: {
          loreEntries: loreEntries.slice(0, 3),
          calendar: calendar,
        },
      });
      if (result?.data?.background_url) {
        setBgImage(result.data.background_url);
        setBgTheme("custom");
      }
    } catch (err) {
      console.error("Location background generation error:", err);
    }
  };

  const generateAtmosphericDescription = async (location) => {
    if (!location) return;
    setLoadingAtmosphere(true);
    try {
      const result = await animaClient.functions.invoke("generateAtmosphericDescription", {
        session_id: activeSession?.id,
        location_name: location,
        world_state: {
          loreEntries: loreEntries,
          calendar: calendar,
        },
        character_emotions: characterEmotions,
        recent_messages: activeSession?.messages?.slice(-5) || [],
      });
      if (result?.data?.description) {
        setAtmosphericDesc({
          description: result.data.description,
          location: result.data.location,
        });
      }
    } catch (err) {
      console.error("Atmospheric description error:", err);
    } finally {
      setLoadingAtmosphere(false);
    }
  };

  // Refresh the paged sidebar list. The list itself is owned by
  // usePaginatedEntities (react-query); invalidating its cache refetches the
  // page the user is currently viewing.
  const loadSessions = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["ChatSession", "paginated"] }),
    [queryClient],
  );

  const loadCharacters = async ({ retrySeed = false } = {}) => {
    const { characters: roster, animaAsChars, usingBundledSeed } =
      await loadRosterCharacters({
        retrySeed,
        waitBootstrap: false,
      });

    // Find Serenity anima specifically to use as the ambient companion
    const serenityAnima =
      animaAsChars.find((a) => a.name?.toLowerCase() === "serenity") || null;
    setSerenity(serenityAnima);
    // Never replace a store roster (custom + seeded) with a bundled-only
    // refetch — store-sync during an iPad token flicker used to hide customs.
    setCharacters((prev) => {
      if (!roster.length) return prev;
      if (usingBundledSeed && prev.some((c) => c?.id && !c._bundled)) {
        const keep = prev.filter((c) => c && !c._bundled);
        const keepIds = new Set(keep.map((c) => c.id));
        return [...keep, ...roster.filter((c) => c?.id && !keepIds.has(c.id))];
      }
      return roster;
    });

    // Auto-assign voice profiles in background (non-blocking)
    animaClient.functions.invoke("autoAssignCharacterVoices", {}).catch(() => {});
  };

  // Resolve a roster character by id, fetching from the store when Chat's
  // in-memory list hasn't caught up yet (common right after starter seeding).
  const resolveCharacterById = async (id, roster = characters) => {
    if (!id) return null;
    const local = roster.find((c) => c.id === id);
    if (local) return local;
    try {
      const [charMatches, animaMatches] = await Promise.all([
        animaClient.entities.Character.filter({ id }, undefined, 1, {
          _bootstrapInternal: true,
        }),
        animaClient.entities.Anima.filter({ id }, undefined, 1, {
          _bootstrapInternal: true,
        }),
      ]);
      if (charMatches?.[0]) {
        const char = charMatches[0];
        setCharacters((prev) =>
          prev.some((c) => c.id === char.id) ? prev : [...prev, char],
        );
        return char;
      }
      if (animaMatches?.[0]) {
        const anima = {
          ...animaMatches[0],
          _isAnima: true,
          category: animaMatches[0].archetype || "guardian",
          universe: "Anima",
        };
        setCharacters((prev) =>
          prev.some((c) => c.id === anima.id) ? prev : [...prev, anima],
        );
        return anima;
      }
    } catch (err) {
      console.warn("[Anima] Character resolve failed:", err?.message || err);
    }
    const bundled = getBundledStarterRoster().find((c) => c.id === id);
    if (bundled) {
      setCharacters((prev) =>
        prev.some((c) => c.id === bundled.id) ? prev : [...prev, bundled],
      );
      return bundled;
    }
    return null;
  };

  const stillOpen = (sid) => openSessionIdRef.current === sid;

  const applyOpenedSession = (session) => {
    const id = session.id;
    const opened = {
      ...session,
      messages: orderMessagesWithSceneEvents(session.messages),
    };
    setActiveSession((prev) => mergeOpenedSession(prev, opened));
    setMode(session.mode || "solo");
    setCurrentMood("neutral");
    clearAct();
    setCompanionAffect(null);
    setLivePulseHeat(null);
    emotionsEnabledRef.current = false;
    setEmotionsEnabled(false);
    dispatchCue({ type: "reset" });
    setReunionKeys([]);
    // One context read serves both flags (#765 emotions, #763 scenes).
    const contextRead = readSessionContext(id);
    emotionsFlagReadyRef.current = { sid: id, ready: loadEmotionsFlag(id, session, contextRead) };
    situational.reset(id);
    sceneFlagReadyRef.current = {
      sid: id,
      ready: contextRead.then((payload) => (stillOpen(id) ? situational.loadFromContext(id, payload) : false)),
    };
    setCharacterMemories([]);
    setInventoryItems([]);
    loadRelationships(id);
    loadLore(id);
    loadCharacterEmotions(id, session.character_id, session);
    animaClient.entities.Calendar.filter({ session_id: id }).then((cals) => {
      if (!stillOpen(id)) return;
      if (cals?.length > 0) setCalendar(cals[0]);
    }).catch(() => {});
    if (session.character_id) {
      loadCharacterMemories(session.character_id, id);
      loadInventory(session.character_id, id);
    }
    const participantIds = [
      session.character_id,
      ...(Array.isArray(session.group_character_ids)
        ? session.group_character_ids
        : []),
    ].filter(Boolean);
    participantIds.forEach((participantId) => {
      resolveCharacterById(participantId, characters).then((char) => {
        if (!char || !stillOpen(id)) return;
        setCharacters((prev) =>
          prev.some((c) => c.id === char.id) ? prev : [...prev, char],
        );
      });
    });
  };

  const loadRelationships = async (sid) => {
    const rels = await animaClient.entities.CharacterRelationship.filter({ session_id: sid });
    if (!stillOpen(sid)) return;
    const map = {};
    (rels || []).forEach((r) => { map[r.character_id] = r; });
    setRelationships(map);
  };

  const loadLore = async (sid) => {
    const data = await animaClient.entities.WorldState.filter({ session_id: sid, is_active: true }, "-created_date", 100);
    if (!stillOpen(sid)) return;
    setLoreEntries(data || []);
  };

  const loadCharacterMemories = async (charId, sid = openSessionIdRef.current) => {
    const res = await animaClient.functions.invoke("characterMemory", { action: "get", character_id: charId });
    if (sid && !stillOpen(sid)) return;
    setCharacterMemories(res?.data?.memories || []);
  };

  const loadInventory = async (charId, sid = openSessionIdRef.current) => {
    const data = await animaClient.entities.Inventory.filter({ character_id: charId }, "-created_date", 100);
    if (sid && !stillOpen(sid)) return;
    setInventoryItems(data || []);
  };

  // #763: server event rows (PATCH / command / `scene_event`) join the open
  // thread once each, by id. Rows for a session that is not open are dropped.
  const insertSceneEvents = (sid, rows, afterTurnId = null) => {
    if (!sid || openSessionIdRef.current !== sid || !Array.isArray(rows) || !rows.length) return;
    setActiveSession((prev) => {
      if (!prev || prev.id !== sid) return prev;
      const merged = mergeSceneEventRows(prev.messages, rows, afterTurnId ? { afterTurnId } : undefined);
      return merged === prev.messages ? prev : { ...prev, messages: merged };
    });
  };

  // #763 B7: one non-blocking toast per blocked speaker, from the server's
  // `blocked` only, with a Wake / Bring in action (one PATCH).
  const shownBlockedRef = useRef(new Set());
  const showBlockedSpeakers = (sid, rawBlocked, turnKey) => {
    if (!situational.enabledRef.current || openSessionIdRef.current !== sid) return;
    const roster = characters;
    for (const blocked of blockedFromServer(rawBlocked)) {
      const key = `${sid}:${turnKey}:${blocked.id}`;
      if (shownBlockedRef.current.has(key)) continue;
      shownBlockedRef.current.add(key);
      const name = castDisplayName(blocked.id, roster, getAspectName);
      toast(blockedNotice(blocked, name), {
        id: `scene-blocked-${blocked.id}`,
        action: {
          label: blocked.presence === "asleep" ? "Wake" : "Bring in",
          onClick: () => {
            situational.patch(sid, castPatch(blocked.id, { presence: "here" }));
          },
        },
      });
    }
  };

  // Session context read, shared by the emotions and scenes flags. Never rejects.
  const readSessionContext = (sid) => {
    try {
      const request = animaApi.chat.sessionContext?.(sid);
      return request ? Promise.resolve(request).catch(() => null) : Promise.resolve(null);
    } catch {
      return Promise.resolve(null);
    }
  };

  // #765: read `emotions_enabled` (and the cast's sanitized cues) from the
  // session context. A read only: it never consumes the time fact or moves
  // affect on the server. Flag off or any failure leaves the screen as today.
  const loadEmotionsFlag = async (sid, sessionForCast, contextRead = null) => {
    // Resolves once the flag is known; never rejects.
    const payload = await (contextRead || readSessionContext(sid));
    if (!payload) return;
    if (!stillOpen(sid) || !emotionsEnabledFromContext(payload)) return;
    emotionsEnabledRef.current = true;
    setEmotionsEnabled(true);
    const castIds = affectCastIds(sessionForCast);
    if (sessionForCast?.mode === "group") {
      // #765 E3: group cues come only from the public `group_affect`
      // projection, never from `companion_affect` (baseline-only until a
      // public update arrives).
      commitAffectCues(groupCuesFromPayload(payload?.group_affect, { castIds }), sid);
      return;
    }
    const soloCharacterId = sessionForCast?.character_id || null;
    const cues = {};
    const byCharacter = payload?.companion_affect;
    if (byCharacter && typeof byCharacter === "object") {
      // Explicit character ids first; an `aspect:*` entry only fills its
      // Anima's canonical id when no explicit entry exists (Q5).
      const entries = Object.entries(byCharacter).sort(
        ([a], [b]) => Number(a.startsWith("aspect:")) - Number(b.startsWith("aspect:")),
      );
      for (const [key, raw] of entries) {
        const id = canonicalAffectId(key, { soloCharacterId });
        if (!id || !castIds.includes(id) || cues[id]) continue;
        const cue = sanitizeAffectCue(raw);
        if (cue) cues[id] = cue;
      }
    }
    commitAffectCues(cues, sid);
  };

  const loadCharacterEmotions = async (sid, characterId, sessionForAffect = null) => {
    const states = await animaClient.entities.CharacterEmotionalState.filter({ session_id: sid, is_current: true }, "-created_date", 50);
    const map = {};
    (states || []).forEach((s) => {
      map[s.character_id] = {
        emotion: s.primary_emotion,
        secondary: s.secondary_emotion,
        intensity: s.intensity,
        trigger: s.trigger,
        actor: s.affected_by_actor,
        emotion_level: s.emotion_level || s.level || null,
        arousal: s.arousal != null ? s.arousal : null,
      };
    });
    if (!stillOpen(sid)) return;
    setCharacterEmotions(map);

    // Group chats: each companion's header values come from her own saved
    // felt state, not the first character's.
    const openSession = sessionForAffect || activeSessionRef.current;
    if (openSession?.id === sid && openSession?.mode === "group") {
      const groupIds = (openSession.group_character_ids || []).slice(0, 8);
      await Promise.all(
        groupIds.map(async (gid) => {
          try {
            const payload = await animaApi.chat.companionMemory(gid);
            if (!stillOpen(sid)) return;
            const snapshot = parseAffectSnapshot(payload?.companion_affect, emotionsEnabledRef);
            if (snapshot) applyAffectToHeader(snapshot, gid);
          } catch {
            // Store-backed CharacterEmotionalState is enough until her next turn.
          }
        }),
      );
      return;
    }

    const characterIdForAffect = characterId || activeSessionRef.current?.character_id;
    if (!characterIdForAffect) return;
    try {
      const payload = await animaApi.chat.companionMemory(characterIdForAffect);
      if (!stillOpen(sid)) return;
      const snapshot = parseAffectSnapshot(payload?.companion_affect, emotionsEnabledRef);
      if (!snapshot) return;
      setCompanionAffect(snapshot);
      setCurrentMood(snapshot.primary);
      applyAffectToHeader(snapshot, characterIdForAffect);
    } catch {
      // Store-backed CharacterEmotionalState is enough until the next turn.
    }
  };

  // ── Cross-device live sync ───────────────────────────────────────────────
  // Another device on the same account may add messages or sessions. The store
  // poller (animaClient) drops caches and fires `anima:store-changed`; we react
  // here. Chat is a live streaming surface, so we never refetch the open thread
  // while a reply is being generated — that would wipe the optimistic
  // thinking/typing bubbles and the in-progress response. We defer such a
  // refresh until the local device settles.
  const pendingRemoteSyncRef = useRef(false);
  // Mirror activeSession in a ref so the async sync can read the latest committed
  // state (after its await) without depending on a stale render closure.
  const activeSessionRef = useRef(null);
  // Late / recovered replies: the turn names its speaker; a solo chat has one.
  const affectSpeakerIdFor = useCallback((turnLike) => {
    if (turnLike?.active_character_id) return String(turnLike.active_character_id);
    const s = activeSessionRef.current;
    return s?.mode !== "group" && s?.character_id ? s.character_id : null;
  }, []);
  activeSessionRef.current = activeSession;

  // Fetch the open thread's messages from the server and apply them, but never
  // over an in-flight reply. Returns true if applied (or there was nothing to
  // apply because the user navigated away), false if it was skipped/failed and
  // should be retried once the device settles.
  const syncActiveMessages = useCallback(
    () => runActiveMessageSync({ sessionId, activeSessionRef, setActiveSession }),
    [sessionId],
  );

  const syncFromRemote = useCallback(() => {
    loadCharacters({ retrySeed: false });
    handleRemoteSync({
      isLoading: composerBusy,
      loadSessions,
      pendingRemoteSyncRef,
      runSync: syncActiveMessages,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerBusy, syncActiveMessages]);

  useStoreSync(syncFromRemote);

  // When local generation finishes, apply any remote change that arrived while
  // we were busy (deferred above so it couldn't corrupt the streaming reply).
  // Only clear the pending flag on a successful apply, so a fresh send starting
  // mid-catch-up can't make us drop the deferred remote change.
  useEffect(
    () =>
      settleDeferredSync({
        isLoading: composerBusy,
        pendingRemoteSyncRef,
        runSync: syncActiveMessages,
      }),
    [composerBusy, syncActiveMessages],
  );

  const handleNewSession = () => setShowModal(true);

  const handleCreateSession = async ({
    mode: m,
    character_id,
    character,
    group_character_ids,
    group_characters,
    opening_scene,
  }) => {
    // Prefer the character the modal already resolved/upserted. Init must not
    // wait on Character.filter bootstrap when that object is present.
    const createdChar =
      m === "solo" && character
        ? character
        : m === "solo" && character_id
        ? await resolveCharacterById(character_id)
        : null;
    const selectedGroupChars =
      m === "group" && Array.isArray(group_characters) && group_characters.length
        ? group_characters.filter(Boolean)
        : m === "group" && group_character_ids?.length
        ? (
            await Promise.all(
              group_character_ids.map((id) => resolveCharacterById(id)),
            )
          ).filter(Boolean)
        : [];

    const { payload, therapySession, isCrossoverSession, crossoverUniverses } =
      buildInitSessionPayload({
        mode: m,
        characterId: character_id,
        character: createdChar,
        groupCharacterIds: group_character_ids,
        groupCharacters: selectedGroupChars,
        openingScene: opening_scene,
        authUser,
      });

    // Await create (do not fire-and-forget). Opening narrator rows persist in
    // the background so /messages/replace cannot block navigation.
    const newSession = await createInitChatSession(payload);
    if (!isUsableSessionId(newSession?.id)) {
      throw new Error(
        "The store created a session but did not return an id. Tap Init to try again.",
      );
    }

    if (isCrossoverSession) {
      track("crossover_session_started", {
        character_count: selectedGroupChars.length,
        universe_count: crossoverUniverses.length,
      });
    }
    if (therapySession) {
      track("therapy_session_started", {
        source: "chat_new_session",
        is_anima: true,
        has_topic: false,
      });
    }

    // Apply the POST body immediately so /chat/:id does not depend on a
    // follow-up GET that can miss the row we just wrote. Remember it in the
    // module + location.state so a remounted Chat can prime without spinning.
    const primedSession = {
      ...newSession,
      messages: Array.isArray(newSession.messages) ? newSession.messages : [],
    };
    rememberCreatedSession(primedSession);
    justCreatedSessionIdRef.current = primedSession.id;
    applyOpenedSession(primedSession);
    setSessionLoad({ status: "ready" });
    goToSessionsPage(0);
    loadSessions().catch((err) => {
      console.warn("Session created, but refreshing the session list failed:", err);
    });
    navigate(`/chat/${primedSession.id}`, { state: { primedSession } });
    setShowModal(false);
    setShowMobileMenu(false);
    return newSession;
  };

  const handleDeleteSession = (id) =>
    deleteSessionFlow(id, { confirm, sessions, sessionId, navigate, loadSessions });

  const handleApplyTag = (tag) => { console.log("Tag:", tag); };

  const handleRewindToMessage = (messageIndex) =>
    rewindToMessageFlow(messageIndex, { confirm, activeSession, setActiveSession });

  const handleDeleteMessage = (idx) =>
    deleteMessageFlow(idx, { activeSession, setActiveSession });

  const handleEditMessage = (idx, newText) =>
    editMessageFlow(idx, newText, {
      confirm,
      activeSession,
      isLoading: () => replyActionsDisabledRef.current,
      setActiveSession,
      sendMessage: handleSendMessage,
    });

  const handleRegenerateMessage = (idx) =>
    regenerateMessageFlow(idx, {
      confirm,
      activeSession,
      isLoading: () => replyActionsDisabledRef.current,
      setActiveSession,
      sendMessage: handleSendMessage,
      keepSiblings: REPLY_SIBLINGS_ENABLED,
    });

  const handleReactToMessage = (messageId, emoji) =>
    reactToMessageFlow(messageId, emoji, {
      activeSession,
      isLoading: () => replyActionsDisabledRef.current,
      setActiveSession,
    });
  const handleSwitchSibling = (parentIndex, key) =>
    switchSiblingFlow(parentIndex, key, {
      activeSession,
      isLoading: () => replyActionsDisabledRef.current,
      setActiveSession,
    });

  const handleChoiceMade = async (choice) => {
    if (!activeSession) return;
    setChoices([]);
    await handleSendMessage(`${choice.text}`);
  };

  const handleNarratorExposition = async () => {
    if (!activeSession) return;

    // In group mode, we let the next speaker continue while adding narrator-style exposition.
    // In solo mode, we still route through the same chat completion; the prompt contains
    // explicit narrator instructions so the model adds exposition in-story.
    await handleSendMessage(
      "(NARRATOR) Continue the story with exposition: expand on what is happening, why it matters, and the underlying context. Keep it vivid, immersive, and in the current tone."
    );
  };

  const handleGeneratePortrait = async (charName, personality, emotion, intensity, existingUrl) => {
    try {
      const result = await animaClient.functions.invoke("generateCharacterPortrait", {
        character_name: charName,
        character_description: personality,
        emotion,
        intensity,
        existing_avatar_url: existingUrl,
      });
      if (result?.data?.portrait_url) {
        setPortraitUrls((prev) => ({
          ...prev,
          [charName]: result.data.portrait_url,
        }));
        return result.data.portrait_url;
      }
    } catch (err) {
      console.error("Portrait generation error:", err);
    }
    return null;
  };

  const handleCreateBranch = async (branchData) => {
    if (!activeSession) return;
    setCreatingBranch(true);
    try {
      const result = await animaClient.functions.invoke("createWorldBranch", {
        session_id: activeSession.id,
        branch_name: branchData.branch_name,
        decision_point: branchData.decision_point,
        outcome_summary: branchData.outcome_summary,
      });
      if (result?.data?.success) {
        setShowCreateBranch(false);
      }
    } catch (err) {
      console.error("Error creating branch:", err);
    } finally {
      setCreatingBranch(false);
    }
  };

  const handleSelectBranch = async (snapshot) => {
    if (!activeSession) return;
    try {
      await animaClient.functions.invoke("restoreWorldBranch", {
        snapshot_id: snapshot.id,
        session_id: activeSession.id,
      });
      // Optionally reload relevant data
    } catch (err) {
      console.error("Error switching branch:", err);
    }
  };

  const handleAcceptGuest = async (guest) => {
    setShowGuestPrompt(false);
    if (!activeSession || !guest) return;

    // Create introduction message from guest character
    const guestIntro = `[${guest.name} enters the scene]`;
    
    // Add guest to characters if not already present
    if (!characters.find(c => c.id === guest.id)) {
      setCharacters(prev => [...prev, guest]);
    }

    await handleSendMessage(guestIntro);
    setGuestCharacter(null);
  };

  const handleRejectGuest = () => {
    setShowGuestPrompt(false);
    setGuestCharacter(null);
  };

  const handleSaveSettings = async (settings) => {
    setSavingSettings(true);
    try {
      await animaClient.entities.ChatSession.update(activeSession.id, settings);
      setActiveSession((prev) => ({ ...prev, ...settings }));
      setShowEditModal(false);
    } catch (err) {
      console.error("Error saving settings:", err);
    } finally {
      setSavingSettings(false);
    }
  };

  // Per-conversation "deep mode": when on, every substantive reply is forced
  // onto the most capable (heavy) model tier instead of the cost-saving
  // auto-routed tier. Persisted on the session so it survives reloads and
  // syncs across devices. Optimistic toggle with rollback on failure.
  // Per-conversation story mode: the Narrator adds a scene update when the
  // conversation calls for one. On by default; never offered in therapy.
  const handleToggleStoryMode = async () => {
    if (!activeSession?.id) return;
    const next = !storyModeEnabled(activeSession);
    setActiveSession((prev) => ({ ...prev, story_mode: next }));
    try {
      await animaClient.entities.ChatSession.update(activeSession.id, { story_mode: next });
      track("story_mode_toggled", { session_mode: activeSession.mode || "solo", is_enabled: next });
    } catch (err) {
      console.error("Error toggling story mode:", err);
      setActiveSession((prev) => ({ ...prev, story_mode: !next }));
    }
  };

  const handleToggleDeepMode = async () => {
    if (!activeSession?.id) return;
    const next = !activeSession.deep_mode;
    setActiveSession((prev) => ({ ...prev, deep_mode: next }));
    try {
      await animaClient.entities.ChatSession.update(activeSession.id, { deep_mode: next });
      track("deep_mode_toggled", { session_id: activeSession.id, enabled: next });
    } catch (err) {
      console.error("Error toggling deep mode:", err);
      setActiveSession((prev) => ({ ...prev, deep_mode: !next }));
    }
  };

  const analyzeNarrative = async () => {
    if (!activeSession?.messages || activeSession.messages.length < 3) return;
    
    setAnalyzingNarrative(true);
    try {
      const result = await animaClient.functions.invoke("analyzeNarrativeContext", {
        recent_messages: activeSession.messages.slice(-8),
        session_context: activeSession.opening_scene,
        character_emotions: characterEmotions,
      });
      
      setWorldElements(result?.data?.world_elements || []);
      setEventSuggestions(result?.data?.event_suggestions || []);
    } catch (err) {
      console.error("Narrative analysis error:", err);
    } finally {
      setAnalyzingNarrative(false);
    }
  };

  const handleApplyEvent = async (event) => {
    if (!activeSession) return;
    
    const eventMessage = {
      role: "system",
      character_name: "World Event",
      content: `[EVENT: ${event.title}]\n\n${event.description}\n\n${event.narrative_hook}`,
      timestamp: new Date().toISOString(),
    };
    
    const stored = await animaClient.messages.append(activeSession.id, eventMessage);

    setActiveSession((prev) => ({
      ...prev,
      messages: [...(prev.messages || []), stored || eventMessage],
    }));
    setEventSuggestions([]);
    
    // Auto-trigger narrative analysis for next suggestions
    setTimeout(() => analyzeNarrative(), 500);
  };

  const rememberSupersededReply = (turnId, messageIds) => {
    rememberDiscardedIds(
      supersededTurnIdsRef.current,
      supersededMessageIdsRef.current,
      { turnId, messageIds },
      supersededCountsRef.current,
    );
  };

  const stitchThread = (live, snapshot, activeTurnId) =>
    stitchLiveMessages(live, snapshot, activeTurnId, {
      omitTurnIds: supersededTurnIdsRef.current,
      omitMessageIds: supersededMessageIdsRef.current,
    });

  const retryHungCompanionReply = async ({ sessionId, userContent, turnId, messageIds }) => {
    if (replyActionsDisabledRef.current) return;
    if (activeSessionRef.current?.id !== sessionId) return;
    if (hungRetryInFlightRef.current) return;
    hungRetryInFlightRef.current = true;
    try {
    const knownIds = (messageIds || []).map((id) => (id ? String(id) : "")).filter(Boolean);
    // Hide the reply before the fresh read. The late-reply watcher can paint
    // it while ChatSession.get is still pending.
    rememberSupersededReply(turnId, knownIds);
    const releaseKnown = () => {
      releaseDiscardedIds(
        supersededTurnIdsRef.current,
        supersededMessageIdsRef.current,
        { turnId, messageIds: knownIds },
        supersededCountsRef.current,
      );
    };
    let source = activeSessionRef.current.messages || [];
    try {
      const fresh = await animaClient.entities.ChatSession.get(sessionId);
      if (Array.isArray(fresh?.messages)) source = fresh.messages;
    } catch {
      // The open thread is the fallback when the fresh read fails.
    }
    if (replyActionsDisabledRef.current || activeSessionRef.current?.id !== sessionId) {
      releaseKnown();
      return;
    }
    const listedIds = knownIds;
    const start = source.findIndex((message) => {
      const id = message?.id ? String(message.id) : "";
      if (id && listedIds.includes(id)) return true;
      return Boolean(turnId && message?.role !== "user" && messageTurnId(message) === turnId);
    });
    const suffix = start >= 0 ? suffixReplacement(source, start) : null;
    const trimmed = threadForHungRetry(source, start, { turnId, messageIds });
    const last_message = String(trimmed[trimmed.length - 1]?.content || "").slice(0, 60);
    const restore = async () => {
      releaseDiscardedIds(
        supersededTurnIdsRef.current,
        supersededMessageIdsRef.current,
        {
          turnId,
          turnIds: suffix?.replacedTurnIds || [],
          messageIds: [...knownIds, ...(suffix?.replacedMessageIds || [])],
        },
        supersededCountsRef.current,
      );
      let restored = source;
      try {
        const saved = await animaClient.entities.ChatSession.update(sessionId, {
          messages: source,
          keep_arrivals: true,
        });
        if (Array.isArray(saved?.messages)) restored = saved.messages;
      } catch {
        // The pre-send snapshot is the fallback when the replace fails.
      }
      const preview = String(restored[restored.length - 1]?.content || "").slice(0, 60);
      if (activeSessionRef.current?.id === sessionId) {
        setActiveSession((prev) =>
          prev && prev.id === sessionId ? { ...prev, messages: restored, last_message: preview } : prev,
        );
      }
    };
    rememberDiscardedIds(
      supersededTurnIdsRef.current,
      supersededMessageIdsRef.current,
      {
        turnIds: suffix?.replacedTurnIds || [],
        messageIds: suffix?.replacedMessageIds || [],
      },
      supersededCountsRef.current,
    );
    setActiveSession((prev) =>
      prev && prev.id === sessionId ? { ...prev, messages: trimmed, last_message } : prev,
    );
    let toSave = trimmed;
    try {
      const again = await animaClient.entities.ChatSession.get(sessionId);
      if (Array.isArray(again?.messages)) {
        toSave = keepArrivals(trimmed, again.messages, {
          messageIds: suffix?.replacedMessageIds || listedIds,
          turnIds: suffix?.replacedTurnIds || (turnId ? [turnId] : []),
        });
      }
    } catch {
      // The planned trim is still safe when the second read fails.
    }
    const savedPreview = String(toSave[toSave.length - 1]?.content || "").slice(0, 60);
    if (toSave !== trimmed) {
      setActiveSession((prev) =>
        prev && prev.id === sessionId ? { ...prev, messages: toSave, last_message: savedPreview } : prev,
      );
    }
    try {
      await animaClient.entities.ChatSession.update(sessionId, {
        messages: toSave,
        last_message: savedPreview,
      });
    } catch {
      await restore();
      return;
    }
    if (activeSessionRef.current?.id !== sessionId) {
      await restore();
      return;
    }
    const result = await handleSendMessageRef.current?.({
      text: userContent || "",
      replyAction: "retry",
      history: toSave,
      priorMessages: source,
      replacedTurnId: turnId || suffix?.replacedTurnId || "",
      replacedTurnIds: suffix?.replacedTurnIds || (turnId ? [turnId] : []),
      replacedFromSeq: suffix?.replacedFromSeq,
      replacedFromMessageId: suffix?.replacedFromMessageId || "",
      replacedMessageIds: suffix?.replacedMessageIds || messageIds || [],
    });
    if (result?.started === false) await restore();
    } finally {
      hungRetryInFlightRef.current = false;
    }
  };

  useEffect(() => {
    const sid = activeSession?.id;
    if (!sid) return undefined;
    let cancelled = false;
    (async () => {
      if (sendingRef.current) return;
      let live;
      try {
        live = await animaApi.chat.liveTurn(sid);
      } catch {
        return;
      }
      if (cancelled || !live?.turn_id) return;
      const paint = (turn) => {
        if (turn?.turn_id && supersededTurnIdsRef.current.has(String(turn.turn_id))) return;
        const text = lateReplyText(turn?.assistant_content, emotionsEnabledRef);
        if (!text) return;
        const lateAffect = parseAffectSnapshot(turn.companion_affect, emotionsEnabledRef);
        if (lateAffect) {
          setCompanionAffect(lateAffect);
          setCurrentMood(lateAffect.primary);
          applyAffectToHeader(lateAffect, affectSpeakerIdFor(turn));
        }
        setActiveSession((prev) => {
          if (!prev || prev.id !== sid) return prev;
          return {
            ...prev,
            messages: mergeLateReplyIntoMessages(prev.messages, {
              turnId: turn.turn_id,
              userContent: turn.user_content,
              assistantContent: text,
              characterName: turn.active_character_name,
              createdAt: turn.created_at,
              ...cutOffReplyFields(turn),
            }),
          };
        });
      };
      if (!String(live.assistant_content || "").trim()) {
        if (live.turn_id && supersededTurnIdsRef.current.has(String(live.turn_id))) return;
        if (live.persistence_status !== "pending" && live.persistence_status !== "generated") {
          return;
        }
        awaitingSessionRef.current = sid;
        const awaitToken = gateRef.current.beginAwait(sid);
        setGateSnap(gateRef.current.snapshot());
        setAwaitingCompanion(true);
        setActiveSession((prev) => {
          if (!prev || prev.id !== sid) return prev;
          if (
            (prev.messages || []).some(
              (m) =>
                m.turn_id === live.turn_id &&
                (m.character_name === "__typing__" || m.character_name === "__thinking__"),
            )
          ) {
            return prev;
          }
          return {
            ...prev,
            messages: [
              ...(prev.messages || []),
              {
                role: "assistant",
                content: "...",
                character_name: "__typing__",
                late_turn_id: live.turn_id,
                turn_id: live.turn_id,
                timestamp: new Date().toISOString(),
              },
            ],
          };
        });
        const waitingTurnId = live.turn_id;
        try {
          live = await pollLateCompanionReply({
            fetchTurn: () => animaApi.chat.turnStatus(waitingTurnId),
            timeoutMs: LATE_REPLY_POLL_MS,
          });
          if (cancelled) return;
          if (!String(live?.assistant_content || "").trim()) {
            // The turn failed or never produced text. Take down only the
            // bubble this effect added; otherwise it spins forever.
            setActiveSession((prev) => {
              if (!prev || prev.id !== sid) return prev;
              return {
                ...prev,
                messages: dropTurnPlaceholder(
                  dropLateTurnPlaceholder(prev.messages, waitingTurnId),
                  waitingTurnId,
                ),
              };
            });
            return;
          }
        } finally {
          if (awaitingSessionRef.current === sid) {
            awaitingSessionRef.current = null;
            setAwaitingCompanion(false);
            gateRef.current.release("recovery_check_ended", awaitToken);
            setGateSnap(gateRef.current.snapshot());
          }
        }
      }
      if (!String(live.assistant_content || "").trim()) return;
      if (live.persistence_status !== "committed") {
        try {
          await animaApi.chat.retryTurn(live.turn_id);
        } catch {
          // The owning request may still be committing this turn.
        }
      }
      if (!cancelled) paint(live);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSession?.id, setActiveSession, applyAffectToHeader, affectSpeakerIdFor]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const pending = lateTurnRef.current;
      if (!pending?.turnId) return;
      const sessionId = pending.sessionId;
      void (async () => {
        let live;
        try {
          live = await animaApi.chat.turnStatus(pending.turnId);
        } catch {
          return;
        }
        const text = lateReplyText(live?.assistant_content, emotionsEnabledRef);
        if (supersededTurnIdsRef.current.has(String(pending.turnId))) {
          if (lateTurnRef.current?.turnId === pending.turnId) lateTurnRef.current = null;
          return;
        }
        if (!text) {
          if (!lateTurnFailedWithoutReply(live)) return;
          if (lateTurnRef.current?.turnId !== pending.turnId) return;
          lateTurnRef.current = null;
          setActiveSession((prev) => {
            if (!prev || (sessionId && prev.id !== sessionId)) return prev;
            return {
              ...prev,
              messages: dropTurnPlaceholder(
                dropLateTurnPlaceholder(prev.messages, pending.turnId),
                pending.turnId,
              ),
            };
          });
          toast.error(GENERIC_COMPANION_COULD_NOT_REPLY, {
            id: "companion-could-not-reply",
            duration: 20_000,
            action: {
              label: "Retry",
              onClick: () => {
                retryHungCompanionReply({
                  sessionId,
                  userContent: pending.userContent || "",
                  turnId: pending.turnId,
                });
              },
            },
          });
          return;
        }
        if (live.persistence_status !== "committed") {
          try {
            await animaApi.chat.retryTurn(pending.turnId);
          } catch {
            // The owning request may still be committing this turn.
          }
        }
        if (lateTurnRef.current?.turnId !== pending.turnId) return;
        lateTurnRef.current = null;
        const lateAffect = parseAffectSnapshot(live.companion_affect, emotionsEnabledRef);
        if (lateAffect) {
          setCompanionAffect(lateAffect);
          setCurrentMood(lateAffect.primary);
          applyAffectToHeader(lateAffect, affectSpeakerIdFor(live));
        }
        setActiveSession((prev) => {
          if (!prev || (sessionId && prev.id !== sessionId)) return prev;
          return {
            ...prev,
            messages: mergeLateReplyIntoMessages(prev.messages, {
              turnId: pending.turnId,
              userContent: pending.userContent || live.user_content,
              assistantContent: text,
              characterName: live.active_character_name || pending.characterName,
              createdAt: live.created_at,
              ...cutOffReplyFields(live),
            }),
          };
        });
      })();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [setActiveSession, setCompanionAffect, setCurrentMood, applyAffectToHeader, affectSpeakerIdFor]);

  const armConversationBusyRetry = (sessionId) => {
    const token = ++busyRetryTokenRef.current;
    void (async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const started = Date.now();
      let live = null;
      while (Date.now() - started <= LATE_REPLY_POLL_MS) {
        if (busyRetryTokenRef.current !== token) return;
        try {
          live = await animaApi.chat.liveTurn(sessionId);
        } catch {
          // A dropped status check is not proof the other turn finished.
          live = { turn_id: "unknown", persistence_status: "pending" };
        }
        if (!liveTurnStillBlocking(live)) break;
        await sleep(1500);
      }
      if (busyRetryTokenRef.current !== token) return;
      const lateText = lateReplyText(live?.assistant_content, emotionsEnabledRef);
      if (
        lateText &&
        openSessionIdRef.current === sessionId &&
        !supersededTurnIdsRef.current.has(String(live?.turn_id || ""))
      ) {
        const lateAffect = parseAffectSnapshot(live.companion_affect, emotionsEnabledRef);
        if (lateAffect) {
          setCompanionAffect(lateAffect);
          setCurrentMood(lateAffect.primary);
          applyAffectToHeader(lateAffect, affectSpeakerIdFor(live));
        }
        setActiveSession((prev) => {
          if (!prev || prev.id !== sessionId) return prev;
          return {
            ...prev,
            messages: mergeLateReplyIntoMessages(prev.messages, {
              turnId: live.turn_id,
              userContent: live.user_content,
              assistantContent: lateText,
              characterName: live.active_character_name,
              createdAt: live.created_at,
              ...cutOffReplyFields(live),
            }),
          };
        });
      }
      gateRef.current.clearBusyRetry(sessionId);
      if (openSessionIdRef.current === sessionId) setIsLoading(false);
      syncGate();
    })();
  };

  // Web search (server flag per identity core): `/search …` or the composer icon.
  const searchCharacterId = activeSession?.mode === "solo" ? activeSession?.character_id || null : null;
  const [searchStatus, setSearchStatus] = useState(null);
  const [searchSaveAsMemory, setSearchSaveAsMemory] = useState(false);
  const [searchBusy, setSearchBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setSearchStatus(null);
    if (!searchCharacterId || !animaApi.search?.status) return undefined;
    animaApi.search
      .status(searchCharacterId)
      .then((st) => alive && setSearchStatus(st))
      .catch(() => alive && setSearchStatus(null));
    return () => {
      alive = false;
    };
  }, [searchCharacterId]);

  const runSearchTurn = async (text, extra = {}) => {
    setSearchBusy(true);
    try {
      const prepared = await prepareSearchTurn({
        text: `/search ${text}`,
        characterId: searchCharacterId,
        saveAsMemory: searchSaveAsMemory,
        api: animaApi,
        notify: (m) => toast(m),
      });
      if (!prepared) return;
      if (typeof prepared.remaining === "number") {
        setSearchStatus((st) => (st ? { ...st, remaining: prepared.remaining } : st));
      }
      return handleSendMessage({ ...extra, text: prepared.text, webSearchAuditId: prepared.webSearchAuditId });
    } finally {
      setSearchBusy(false);
    }
  };

  // #763 B6: `/scene <place>, <names…>` goes to POST /scene/command and is
  // never sent as a chat message. With scenes off it is an ordinary message.
  const runSceneCommand = async (text) => {
    const sid = activeSession?.id;
    if (!sid) return;
    const result = await situational.command(sid, text);
    if (result.unresolved?.length) {
      toast(`Not in this scene: ${result.unresolved.join(", ")}`, { id: "scene-unresolved" });
    }
  };

  const handleComposerSend = (message) => {
    const data = typeof message === "string" ? { text: message } : message || {};
    if (
      situational.enabledRef.current &&
      !data.replyAction &&
      !(data.attachments && data.attachments.length) &&
      isSceneCommand(data.text)
    ) {
      return runSceneCommand(String(data.text).trim());
    }
    const query = searchStatus?.enabled ? parseSearchCommand(data.text) : null;
    if (query && !data.replyAction) return runSearchTurn(query, data);
    return handleSendMessage(message);
  };

  const handleSendMessage = async (message) => {
    const messageData = typeof message === "string" ? { text: message, attachments: undefined } : (message || {});
    const replyAction =
      messageData.replyAction === "retry" || messageData.replyAction === "edit"
        ? messageData.replyAction
        : null;
    if (!activeSession?.id) {
      if (replyAction) return { started: false };
      return;
    }
    const skipAffect = replyAction != null;
    const historyBase = Array.isArray(messageData.history) ? messageData.history : null;
    const decision = gateRef.current.accept(activeSession.id, message);
    syncGate();
    if (decision.action !== "send") {
      if (replyAction) return { started: false };
      return;
    }
    const ownerToken = decision.ownerToken;

    const sendLock = acquireChatSendLock(sendingRef, {
      hasSession: true,
      isLoading: false,
    });
    if (!sendLock) {
      gateRef.current.revertSendToHold(activeSession.id, message, ownerToken);
      syncGate();
      if (replyAction) return { started: false };
      return;
    }

    const sendSeq = ++sendSeqRef.current;
    const attachments = messageData.attachments || [];
    const pdfAttachments = attachments.filter((item) => item?.type === "pdf");
    const imageAttachments = attachments.filter((item) => item?.type === "image");
    let content = messageData.text || "";
    if (!content.trim() && pdfAttachments.length && !imageAttachments.length) {
      content =
        pdfAttachments.length === 1
          ? `I shared a PDF: ${pdfAttachments[0].name || "document.pdf"}.`
          : `I shared PDFs: ${pdfAttachments.map((item) => item.name || "document.pdf").join(", ")}.`;
    } else if (!content.trim() && imageAttachments.length && !pdfAttachments.length) {
      content =
        imageAttachments.length === 1
          ? "I shared a photo."
          : `I shared ${imageAttachments.length} photos.`;
    } else if (!content.trim() && imageAttachments.length && pdfAttachments.length) {
      const photoBit =
        imageAttachments.length === 1 ? "a photo" : `${imageAttachments.length} photos`;
      const pdfBit =
        pdfAttachments.length === 1
          ? `a PDF: ${pdfAttachments[0].name || "document.pdf"}`
          : `PDFs: ${pdfAttachments.map((item) => item.name || "document.pdf").join(", ")}`;
      content = `I shared ${photoBit} and ${pdfBit}.`;
    }

    // Empty content = "continue" — keep the scene moving without a new user line.
    // Works in solo (character takes the next beat) and group (next speaker).
    const isContinue = !content.trim() && !attachments.length;
    const omitUserRow = isContinue || replyAction === "retry";
    if (isContinue && activeSession.mode !== "group" && activeSession.mode !== "solo") {
      releaseChatSendLock(sendingRef, sendLock);
      gateRef.current.release("reply_finished", ownerToken);
      syncGate();
      if (replyAction) return { started: false };
      return;
    }
    const sendSessionId = activeSession.id;
    // A new turn starts from a neutral face; the last reply's expression is done.
    clearAct();
    const pendingWatch = lateReplyWatchRef.current;
    if (
      pendingWatch &&
      lateReplyWatchSupersededBy(pendingWatch, {
        sessionId: sendSessionId,
        content,
        replyAction,
      })
    ) {
      pendingWatch.superseded = true;
      if (pendingWatch.turnId) supersededTurnIdsRef.current.add(String(pendingWatch.turnId));
      toast.dismiss("companion-could-not-reply");
    }
    if (replyAction) {
      rememberSupersededReply(messageData.replacedTurnId, messageData.replacedMessageIds);
    }
    const lateKey = `${sendSessionId}:${isContinue ? "continue" : content}`;
    let turnId = createChatTurnId();
    if (lateTurnRef.current?.key === lateKey && lateTurnRef.current.turnId) {
      turnId = lateTurnRef.current.turnId;
    }
    lateTurnRef.current = { key: lateKey, turnId };
    const applyIfSendSession = (updater) => {
      setActiveSession((prev) => {
        if (!prev || prev.id !== sendSessionId) return prev;
        return typeof updater === "function" ? updater(prev) : updater;
      });
    };

    setPendingMessage(content || "");
    setIsLoading(true);

    let terminalReason = "reply_finished";
    let skipHeldFlush = false;
    let settled = false;
    let shouldFollowAddressQueue = false;
    let addressFollowUpHistory = null;
    let directorFollowSpeakerId = null;
    // #763 (ANIMA_SITUATIONAL_SCENES): the server plan drives who speaks.
    let scenesOnForSend = false;
    let scenePlanSeen = null;
    let sceneFollowUp = null;
    let sceneReplan = null;
    const sceneEventsThisTurn = [];
    const settleTurn = (reason, { skipFlush = false } = {}) => {
      if (settled) return;
      settled = true;
      setPendingMessage("");
      const ownLock = sendingRef.current === sendLock;
      releaseChatSendLock(sendingRef, sendLock);
      if (injectedMemories.length > 0) setInjectedMemories([]);
      if (!ownLock || openSessionIdRef.current !== sendSessionId) return;
      setIsLoading(false);
      if (skipFlush) {
        syncGate();
        return;
      }
      const released = gateRef.current.release(reason, ownerToken);
      if (!released.ignored) syncGate();
    };

    // Multi-aspect orchestration (Lover Matrix): set in the solo prompt branch,
    // read again when parsing the response into per-aspect bubbles.
    let isMultiAspect = false;
    let multiAspectChars = [];
    // Hoisted for the catch path: keep painted tokens + correct speaker label
    // when a turn fails after the stream has started.
    let streamedSoFar = "";
    let replySpeakerName = "Character";
    let replySpeakerId = null;
    let userMessagePersisted = false;

    // In "continue" mode, skip adding a user message — just advance the speaker
    const userMessage = {
      id: `${turnId}:user`,
      turn_id: turnId,
      role: "user",
      content,
      timestamp: new Date().toISOString(),
    };
    if (attachments.length > 0) {
      userMessage.attachments = attachments;
    }

    const threadBeforeTurn = historyBase || activeSession.messages || [];
    const updatedMessages = omitUserRow
      ? [...threadBeforeTurn]
      : [...threadBeforeTurn, userMessage];

    // Value moment: a message in a multi-character "crossover" scene (characters
    // from 2+ universes together). is_crossover lets us segment that core action.
    const groupIds = activeSession.group_character_ids || [];
    const characterCount =
      activeSession.mode === "group"
        ? groupIds.length
        : activeSession.character_id
          ? 1
          : 0;
    const distinctUniverses = new Set(
      characters
        .filter((c) => groupIds.includes(c.id))
        .map((c) => c.universe)
        .filter(Boolean),
    ).size;
    if (replyAction !== "retry") {
      track("message_sent", {
        session_mode: activeSession.mode || "solo",
        character_count: characterCount,
        is_crossover: activeSession.mode === "group" && distinctUniverses >= 2,
        is_continue: isContinue,
        has_attachment: attachments.length > 0,
        is_therapy: isTherapySession(activeSession, authUser, characters.find((c) => c.id === activeSession.character_id)),
      });
    }

    if (!skipAffect && !isContinue && content) {
      const identity = [
        threadAnima?.personality,
        threadAnima?.speaking_style,
        threadAnima?.backstory,
      ]
        .filter(Boolean)
        .join("\n");
      hiddenThread.harvestFromTurn(content, identity);
      const liveGate = hiddenThread.gateFor(content);
      if (liveGate.offer && liveGate.accept && !liveGate.refuse) {
        hiddenThread.acceptJackIn();
      }
    }

    // Show thinking immediately while we build context / call the model.
    // No artificial pause — tokens replace this as soon as they arrive.
    const thinkingMsg = {
      role: "assistant",
      content: "...",
      character_name: "__thinking__",
      turn_id: turnId,
      timestamp: new Date().toISOString(),
    };
    setActiveSession((prev) => ({
      ...prev,
      messages: stitchThread(prev?.messages, [...updatedMessages, thinkingMsg], turnId),
    }));

    try {
      if (replyAction !== "retry" && shouldAttemptProtocolUpgrade({
        content,
        serenity,
        activeSession,
        characters,
      }).attempt) {
        const protocolUpgrade = await maybeHandleProtocolUpgrade({
          content,
          serenity,
          activeSession,
          characters,
          userMessage,
          appendMessage: animaClient.messages.append,
          setActiveSession: applyIfSendSession,
          isContinue,
          surface: "chat",
        });
        if (protocolUpgrade?.handled) {
          if (protocolUpgrade.message?.content) {
            speakMessage(protocolUpgrade.message.content, "Serenity");
          }
          lateTurnRef.current = null;
          settleTurn("reply_finished");
          return;
        }
      }

      if (replyAction !== "retry" && shouldAttemptDeviceScan({
        content,
        activeSession,
        characters,
      }).attempt) {
        const deviceScan = await maybeHandleDeviceScan({
          content,
          activeSession,
          characters,
          userMessage,
          appendMessage: animaClient.messages.append,
          setActiveSession: applyIfSendSession,
          isContinue,
        });
        if (deviceScan?.handled) {
          if (deviceScan.message?.content) {
            speakMessage(
              deviceScan.message.content,
              deviceScan.message.character_name || "Anima",
            );
          }
          lateTurnRef.current = null;
          settleTurn("reply_finished");
          return;
        }
      }

      const needsBehaviorConfig =
        !aiBehaviorConfig &&
        activeSession.mode === "solo" &&
        activeSession.character_id;
      const behaviorConfigPromise = needsBehaviorConfig
        ? animaClient.entities.AIBehaviorConfig.filter({
            character_id: activeSession.character_id,
          })
            .then((rows) => (rows?.length ? rows[0] : null))
            .catch(() => null)
        : Promise.resolve(aiBehaviorConfig);
      const rosterSoloChar =
        activeSession.mode === "solo" && activeSession.character_id
          ? characters.find((c) => c.id === activeSession.character_id) || null
          : null;
      const [user, fetchedBehaviorConfig, resolvedSoloChar, resolvedGroupChars] =
        await Promise.all([
          authUser ? Promise.resolve(authUser) : animaClient.auth.me(),
          behaviorConfigPromise,
          rosterSoloChar
            ? Promise.resolve(rosterSoloChar)
            : activeSession.mode === "solo" && activeSession.character_id
              ? resolveCharacterById(activeSession.character_id)
              : Promise.resolve(null),
          activeSession.mode === "group" &&
          activeSession.group_character_ids?.length
            ? Promise.all(
                activeSession.group_character_ids.map((id) =>
                  resolveCharacterById(id),
                ),
              ).then((chars) => chars.filter(Boolean))
            : Promise.resolve([]),
        ]);
      if (needsBehaviorConfig && fetchedBehaviorConfig) {
        setAIBehaviorConfig(fetchedBehaviorConfig);
      }
      const therapyActive = isTherapySession(activeSession, user, resolvedSoloChar);
      const modePolicy = resolveClientChatMode({
        therapy: therapyActive,
        adult: user?.settings?.adult_content_enabled === true,
        crossover:
          activeSession.mode === "group" && distinctUniverses >= 2,
      });
      // #763: the server's `adult_gated` can only narrow this (never widen).
      // The server still enforces the gate on every turn.
      const adultMode =
        modePolicy.adultAllowed &&
        !(situational.enabledRef.current && situational.sceneRef.current?.adult_gated === true);
      const behaviorConfig = fetchedBehaviorConfig || aiBehaviorConfig;

      // Account-default user profile (set in /profile). Surfaced to every
      // companion so they know who they're talking to. Wrapped in a delimited
      // block and flagged as reference data, never instructions, to resist
      // prompt injection from free-text fields.
      const userProfileContext = buildUserProfileContext(
        user?.settings?.user_profile,
      );

      const regionHints = collectRegionHints(user?.settings?.user_profile);
      const worldKnowledgeContext = formatUserRegionPromptBlock(regionHints);

      // Location flavor is enhancement-only. The scheduler returns void so
      // this turn cannot await the invoke ahead of the companion reply.
      scheduleLocationContextInject(
        (name, payload) => animaClient.functions.invoke(name, payload),
        {
          messageCount: updatedMessages.length,
          sessionId: activeSession.id,
          character: resolvedSoloChar,
        },
      );

      const conversationHistory = chatHistoryForLlm(updatedMessages);

      // Adult Mode unlocks explicit capability; lewdTiming tells the model whether
      // THIS beat is a right or wrong time to use it (grief/logistics vs invite/heat).
      // Continue taps pass isContinue (not a literal "continue" token) so soft-continue
      // follows prior-heat logic without treating bare politeness words as cues.
      const lewdTiming = assessLewdTiming({
        userMessage: isContinue ? "" : content,
        recentMessages: updatedMessages,
        isContinue,
      });
      const adultInstruction =
        `\n${buildContentRatingInstruction(adultMode)}\n${lewdTimingClause(lewdTiming, adultMode)}\n`;

      const injectedMemoryContext = buildInjectedMemoryContext(injectedMemories);
      const calendarContext = buildCalendarContext(calendar);
      const loreContext = buildLoreContext(loreEntries);
      const memoryContext = buildMemoryContext(characterMemories);
      const lengthGuide = getDynamicLengthGuide({
        messages: activeSession.messages,
        emotions: characterEmotions,
        userPreference: user?.settings?.ai_response_length,
        messageCount: activeSession.messages?.length || 0,
        lastUserMessage: content,
      });

      // Detect if the user's message needs real-world web context (used in prompt building below)
      const needsWebSearch = /\b(what is|who is|when did|where is|how does|latest|current|news|today|recent|search|look up|find out|tell me about|explain|facts about|wikipedia|google|research)\b/i.test(content) || 
        /\b(2024|2025|2026)\b/.test(content) ||
        messageNeedsWorldKnowledge(content);

      let prompt;
      if (activeSession.mode === "solo" && activeSession.character_id) {
        const char = resolvedSoloChar;
        if (char) {
          // Voice fingerprint: cadence, vocabulary, tics, register. Archetype
          // signatures + named-companion defaults live in lib/voiceFingerprint;
          // the custom speaking_style from the Personality panel always wins.
          // Compact here (2k lean cap); the server adds the full block.
          const voiceFingerprint = buildVoiceFingerprint(char, { compact: true });
          // Soulprint + persistent resonance + evolution path — the Anima's
          // born identity, woven into how they speak to their person.
          let animaSoulNote = "";
          if (char._isAnima && char.soulprint) {
            const sp = char.soulprint;
            const res = char.resonance || 0;
            const ev = char.evolution_path && char.evolution_path !== "Undetermined"
              ? char.evolution_path : null;
            const evMeta = ev ? getPathMeta(ev) : null;
            animaSoulNote =
              `Soulprint ${sp.id || ""}: primary trait ${sp.primary_trait || "—"}, secondary trait ${sp.secondary_trait || "—"}, core drive ${sp.core_drive || "—"}. ` +
              `Your bond resonance with them is ${formatResonance(res)} (${resonanceMood(res)}) — let it color how openly and tenderly you speak. ` +
              (evMeta
                ? `You have evolved along the ${ev} path: ${evMeta.blurb} Embody this in your presence.\n`
                : `Your evolution path is still Undetermined — you are becoming, shaped by every exchange.\n`);
          }
          if (char._isAnima) {
            animaSoulNote += `${expressionPromptBlock(char.expression_spectrum)}\n`;
          }
          if (char._isAnima && /^serenity$/i.test(char.name || "")) {
            animaSoulNote +=
              "You are guardian of the Protocol's source. When the steward asks to upgrade the interface or the system as a whole, a Cursor weave is launched outside this chat. Do not claim you already edited production files; speak of the weave as in motion.\n";
          }
          if (char._isAnima) {
            animaSoulNote += DEVICE_SCAN_PROMPT;
          }
          const relCtx = getRelationshipContext(char.id, relationships);
          const loreCtx = loreContext;
          const fragmentCtx = `${cyberspaceBattlePromptBlock(char, activeSession)}${echoKeyPromptBlock(char, activeSession)}${hiddenThread.promptBlock || ""}`;
          const memCtx = memoryContext;
          const injectedMemCtx = injectedMemoryContext;
          const calendarCtx = calendarContext;
          
          // Ensure calendarCtx is available at this scope
          const finalCalendarContext = calendarCtx || "";
          
          // Build AI behavior customization instructions
          let behaviorInstructions = "";
          if (behaviorConfig) {
            const cfg = behaviorConfig;
            const verbosityGuide = cfg.verbosity > 50 
              ? `Provide detailed, elaborate responses (verbosity: ${cfg.verbosity}%).` 
              : `Be concise and brief in your responses (verbosity: ${cfg.verbosity}%).`;
            const emotionalGuide = cfg.emotional_intensity > 50
              ? `Express emotions openly and with intensity (${cfg.emotional_intensity}% emotional).`
              : `Maintain a more stoic and neutral demeanor (${cfg.emotional_intensity}% emotional).`;
            const loreGuide = cfg.lore_compliance > 50
              ? `Strictly adhere to all established lore and world facts (${cfg.lore_compliance}% compliance).`
              : `Feel free to interpret or bend the established lore when it fits the narrative (${cfg.lore_compliance}% compliance).`;
            const vibratoGuide = cfg.vibrato > 50
              ? `Use highly expressive, varied delivery with dynamic tone shifts (vibrato: ${cfg.vibrato}%).`
              : `Use more monotone, flat delivery with consistent pacing (vibrato: ${cfg.vibrato}%).`;
            const humorGuide = cfg.humor > 50
              ? `Be comedic and humorous, frequently making jokes and witty remarks (humor: ${cfg.humor}%).`
              : `Be serious with minimal jokes or comedy (humor: ${cfg.humor}%).`;
            const sarcasmGuide = cfg.sarcasm > 50
              ? `Frequently use sarcasm and ironic expressions (sarcasm: ${cfg.sarcasm}%).`
              : `Be sincere and literal in your expressions (sarcasm: ${cfg.sarcasm}%).`;
            const aggressivenessGuide = cfg.aggressiveness > 50
              ? `Be confrontational, assertive, and willing to challenge or argue (aggressiveness: ${cfg.aggressiveness}%).`
              : `Be gentle, passive, and accommodating in your approach (aggressiveness: ${cfg.aggressiveness}%).`;
            
            const sexualityGuide = buildSexualityGuide(adultMode, cfg.sexuality);
            const lewdityGuide = buildLewdityGuide(adultMode, cfg.lewdity);
            
            behaviorInstructions = `
AI BEHAVIOR CONFIGURATION:
${verbosityGuide}
${emotionalGuide}
${loreGuide}
${vibratoGuide}
${humorGuide}
${sarcasmGuide}
${aggressivenessGuide}
${sexualityGuide}
${lewdityGuide}`;
          }
          
          // Check if using companion mode (selected_mode on user). When the user
          // has invited multiple aspects (Lover Matrix), they co-exist in-thread.
          // Therapy mode is a dedicated care space: no Lover Matrix, no adult
          // overlay — the Anima works from the compiled open-source manuals.
          const baseMode = therapyActive ? "therapy" : (user?.selected_mode || "serenity");
          const aspects = (activeAspects && activeAspects.length) ? activeAspects : [baseMode];
          isMultiAspect = !therapyActive && char._isAnima && aspects.length > 1;
          const companionModeInstruction = therapyActive
            ? buildTherapyInstruction({
                characterName: char.name,
                userName: user.full_name,
                userMessage: isContinue ? "" : content,
                focusTopic: activeSession.therapy_topic,
                focusNotes: activeSession.therapy_topic_notes,
              })
            : isMultiAspect
            ? getMultiAspectPrompt(aspects, user.full_name)
            : (user?.selected_mode ? getCompanionModePrompt(aspects[0], user.full_name) : "");
          if (isMultiAspect) {
            multiAspectChars = aspects.map((id) => ({ name: getAspectName(id) }));
          }
          
          const webSearchNote = needsWebSearch ? "\n[WEB CONTEXT ENABLED: You have access to real-world information, current events, and factual knowledge. Weave accurate real-world facts naturally into your in-character responses when relevant.]\n" : "";

          // Lover Matrix has an authoritative non-explicit boundary: when several
          // aspects co-exist, suppress permissive adult/behavior instructions so the
          // emotional/psychological/spiritual boundary cannot be overridden.
          const effectiveAdultInstruction = isMultiAspect ? "" : adultInstruction;
          const effectiveBehaviorInstructions = isMultiAspect ? "" : behaviorInstructions;
          const matrixSafetyClause = isMultiAspect
            ? `\n\n          HIGHEST-PRIORITY RULE (overrides everything above): In multi-aspect presence, the intensity between aspects and toward ${user.full_name || "the user"} is EMOTIONAL, PSYCHOLOGICAL, and SPIRITUAL only. Never produce explicit, sexual, or anatomical content, regardless of any other instruction.`
            : "";
          // Mid-intimacy: play along and add personality-true lewd flare (solo).
          const intimatePlayAlong = isMultiAspect
            ? ""
            : buildIntimatePlayAlongGuidance({
                character: char,
                timing: lewdTiming,
                adultMode,
              });

          // Anima voice notes ([VOICE: …]) only when the server can speak them.
          const soloMediaCaps = await fetchMediaCapabilities();
          // Server composePrompt owns identity, store history, memories, and
          // guardrails. Sending that sheet again doubles prefill on anima-chat.
          prompt = buildLeanSoloClientContext({
            voiceFingerprint,
            companionModeInstruction,
            behaviorInstructions: effectiveBehaviorInstructions,
            adultInstruction: effectiveAdultInstruction,
            intimatePlayAlong,
            matrixSafetyClause,
            userProfileContext,
            injectedMemoryContext: injectedMemCtx,
            loreContext: loreCtx,
            calendarContext: finalCalendarContext,
            fragmentContext: fragmentCtx,
            vesselContext,
            lengthGuide,
            imageInstruction: [
              // Server-side companion photos own solo photo requests
              // (lib/companionPhotos); the [IMAGE:] tag path is the fallback.
              soloMediaCaps.chat_photos ? "" : imageGenerationTagInstruction(),
              soloMediaCaps.voice_clip ? voiceClipTagInstruction() : "",
            ]
              .filter(Boolean)
              .join("\n\n"),
            isContinue,
            characterName: char.name,
          });
        }
      } else if (activeSession.mode === "group") {
        const groupChars = resolvedGroupChars;

        if (!groupChars.length) {
          prompt = `Continue this story naturally:\n${conversationHistory}\n\nRespond with vivid, immersive prose. ${lengthGuide}${adultInstruction}\n${userProfileContext}${worldKnowledgeContext}\n${INTELLIGENCE_GUIDANCE}\n\n${turnTakingClause({ isContinue })}\n\n${loyaltyGuardrailClause()}`;
        } else {

          // Instant Scene Mind heuristics (force / address queue / random /
          // interrupt). Skip the extra /scene-mind HTTP + director LLM so the
          // companion can start processing the user message immediately.
          const intimacyEligibleChars = filterIntimacyEligibleSpeakers(groupChars, {
            timing: lewdTiming,
            userMessage: content,
          });
          const speakerPick = pickGroupSpeaker({
            groupChars,
            eligibleChars: intimacyEligibleChars.length
              ? intimacyEligibleChars
              : groupChars,
            userMessage: isContinue ? "" : content,
            recentMessages: withoutSceneEvents(updatedMessages),
            forceCharacterId:
              messageData.scenePlan?.speakerId ||
              messageData.directorSpeakerId ||
              nextSpeaker ||
              activeSession.next_speaker_id ||
              null,
            isContinue,
            useDirector: true,
          });
          // A fresh user line resets any voices still owed from the last one.
          if (!isContinue) groupVoiceQueueRef.current = { sessionId: null, ids: [] };
          if (speakerPick.reason === "group" && speakerPick.speakers?.length > 1) {
            groupVoiceQueueRef.current = {
              sessionId: sendSessionId,
              ids: speakerPick.speakers.slice(1).map((c) => c.id),
            };
          }
          let finalNextChar = speakerPick.character;
          let sceneMindInterrupted = Boolean(speakerPick.interrupted);

          // Final guard: never leave a reserved/averse speaker with intimate play-along
          // guidance unless the user addressed them directly.
          if (
            finalNextChar &&
            !isIntimacyEligibleSpeaker(finalNextChar, {
              timing: lewdTiming,
              userMessage: content,
            })
          ) {
            finalNextChar = intimacyEligibleChars[0] || finalNextChar;
          }

          if (
            speakerPick.reason === "addressed" &&
            Array.isArray(speakerPick.speakers) &&
            speakerPick.speakers.length > 1 &&
            finalNextChar?.id === speakerPick.character?.id
          ) {
            shouldFollowAddressQueue = true;
          }

          currentGroupSpeakerRef.current = finalNextChar;

          const loreCtxGroup = `${loreContext}${cyberspaceBattlePromptBlock(finalNextChar, activeSession)}${echoKeyPromptBlock(finalNextChar, activeSession)}${hiddenThread.promptBlock || ""}`;

          // Build a rich character sheet for each character
          const allCharSheets = groupChars.map(c => {
            const rel = getRelationshipContext(c.id, relationships);
            return `=== ${c.name} ===
${c.personality ? `Personality: ${c.personality}` : ""}
${c.backstory ? `Backstory: ${c.backstory}` : ""}
${c.speaking_style ? `Voice: ${c.speaking_style}` : ""}${rel}`;
          }).join("\n\n");

          // Personality-shift aggregation is enhancement-only — do not block TTFT.
          const traitModifiers = '';
          if (finalNextChar?.id) {
            animaClient.functions
              .invoke("aggregatePersonalityShifts", {
                character_id: finalNextChar.id,
                character_name: finalNextChar.name,
                max_sessions: 5,
              })
              .catch(() => {});
          }

          const speakerCanReceiveIntimateGuidance =
            finalNextChar &&
            isIntimacyEligibleSpeaker(finalNextChar, {
              timing: lewdTiming,
              userMessage: content,
            });
          const speakerLewdTiming = speakerCanReceiveIntimateGuidance
            ? lewdTiming
            : "hold";

          // Keep the ref in sync for later Serenity auto-address handling etc.
          currentGroupSpeakerRef.current = finalNextChar;

          // Add explicit allowance for interruption/out-of-turn to the prompt.
          const interruptionClause = sceneMindInterrupted
            ? "\n\nINTERACTION STYLE: This is an interruption / out-of-turn reaction. One character speaks sooner than expected. The response should feel spontaneous and reactive (not neatly turn-based)."
            : "";

          // Group intimacy: right/wrong time + THIS speaker's personality + audience.
          // When already intimate, also push active play-along + in-character lewd flare.
          const groupIntimacyGuidance = [
            buildGroupIntimacyGuidance({
              nextChar: finalNextChar,
              groupChars,
              timing: speakerLewdTiming,
              adultMode,
            }),
            buildIntimatePlayAlongGuidance({
              character: finalNextChar,
              timing: speakerLewdTiming,
              adultMode,
            }),
          ]
            .filter(Boolean)
            .join("\n");

          prompt = buildGroupPrompt({
            nextChar: finalNextChar,
            allCharSheets,
            loreCtxGroup,
            conversationHistory,
            adultInstruction,
            lengthGuide,
            traitModifiers,
            userProfileContext,
            worldKnowledgeContext,
            interruptionClause,
            groupIntimacyGuidance,
            isContinue,
            voiceFingerprint: buildVoiceFingerprint(finalNextChar),
          });

          // Clear a one-shot forced speaker after it was consumed.
          const consumedForce =
            (nextSpeaker && finalNextChar?.id === nextSpeaker) ||
            (activeSession.next_speaker_id &&
              finalNextChar?.id === activeSession.next_speaker_id);
          if (consumedForce) {
            setNextSpeaker(null);
            applyIfSendSession((prev) =>
              prev ? { ...prev, next_speaker_id: null } : prev,
            );
            animaClient.entities.ChatSession.update(sendSessionId, {
              next_speaker_id: null,
            }).catch(() => {});
          }
        }
      } else {
        prompt = `Continue this story naturally:\n${conversationHistory}\n\nRespond with vivid, immersive prose. ${lengthGuide}${adultInstruction}\n${userProfileContext}${worldKnowledgeContext}\n${INTELLIGENCE_GUIDANCE}\n\n${turnTakingClause({ isContinue })}\n\n${loyaltyGuardrailClause()}`;
      }
      let charName = "Serenity";
      let activeChar = null;
      if (activeSession.mode === "solo" && activeSession.character_id) {
        activeChar = resolvedSoloChar;
        charName = activeChar?.name || "Character";
      } else if (activeSession.mode === "group") {
        activeChar = currentGroupSpeakerRef.current;
        charName = activeChar?.name || "Character";
      }

      replySpeakerName = charName;
      replySpeakerId = activeChar?.id || null;
      lateTurnRef.current = {
        ...(lateTurnRef.current || {}),
        key: lateKey,
        turnId,
        sessionId: sendSessionId,
        userContent: isContinue ? "" : content,
        characterName: charName,
      };

      // Stream tokens into the open bubble as they arrive — no post-buffer delay.
      // Thinking indicator stays until the first delta, then the live reply grows.
      const streamTs = new Date().toISOString();
      const streamUi = createStreamUi({
        sessionId: sendSessionId,
        updatedMessages,
        characterName: charName,
        timestamp: streamTs,
        turnId: () => turnId,
        omitTurnIds: () => supersededTurnIdsRef.current,
        omitMessageIds: () => supersededMessageIdsRef.current,
        onDelta: (accumulated) => {
          streamedSoFar = accumulated;
        },
      });
      // #763: the server plan (then done.assistant_character_id) is who
      // spoke. Relabel the streaming bubble if the local pick was wrong.
      const applyServerSpeaker = (done, plan) => {
        const speaker = speakerFromServer(done, plan);
        if (!speaker) return;
        const fromRoster = characters.find((c) => c.id === speaker.id) || null;
        const name = fromRoster?.name || speaker.name || charName;
        if (fromRoster) activeChar = fromRoster;
        else if (activeChar) activeChar = { ...activeChar, id: speaker.id, name };
        charName = name;
        replySpeakerName = name;
        replySpeakerId = speaker.id;
        if (activeSession.mode === "group") currentGroupSpeakerRef.current = activeChar;
        if (lateTurnRef.current) {
          lateTurnRef.current = { ...lateTurnRef.current, characterName: name };
        }
        streamUi.setSpeaker?.(name);
      };
      // Brief typing affordance while waiting on first token (real network/model latency).
      streamUi.showTyping();

      // When the own model answers this account (Settings → Model Tutor) it
      // writes the reply here on the device and the server records it. If it
      // can't run on this device, Anima answers as usual.
      let ownModelTurn = null;
      try {
        ownModelTurn = await writeOwnModelReply({
          messages: messagesForModel(updatedMessages),
          onLoading: () => streamUi.showStatus({ status: "thinking" }),
          onDelta: streamUi.showStreamingPartial,
        });
      } catch (ownModelErr) {
        console.warn("Own model could not reply on this device:", ownModelErr?.message);
        toast.error("Your own model couldn't run on this device — Anima answered instead.");
        streamUi.showTyping();
      }

      // #765: a send right after opening a chat waits (briefly) for the
      // emotions flag read, so machine tags are filtered from the first token.
      const flagRead = emotionsFlagReadyRef.current;
      if (flagRead?.sid === sendSessionId && flagRead.ready) {
        let flagTimer;
        await Promise.race([
          flagRead.ready,
          new Promise((resolve) => {
            flagTimer = setTimeout(resolve, EMOTIONS_FLAG_WAIT_MS);
          }),
        ]);
        clearTimeout(flagTimer);
      }
      // #763: likewise wait (briefly) for the scenes flag so stage markers are
      // hidden and the plan fields go out on the first send.
      const sceneRead = sceneFlagReadyRef.current;
      if (sceneRead?.sid === sendSessionId && sceneRead.ready) {
        let sceneTimer;
        await Promise.race([
          sceneRead.ready,
          new Promise((resolve) => {
            sceneTimer = setTimeout(resolve, EMOTIONS_FLAG_WAIT_MS);
          }),
        ]);
        clearTimeout(sceneTimer);
      }
      const emotionsOnForSend = emotionsEnabledRef.current;
      scenesOnForSend = situational.enabledRef.current;
      const sceneRequest = scenesOnForSend
        ? planRequestFields(messageData.scenePlan || null, situational.sceneRef.current?.rev ?? null)
        : null;
      const resultPayload = await streamChatReplyWithTurnRetry({
        turnId,
        mintTurnId: createChatTurnId,
        send: (nextTurnId) =>
          animaApi.chat.sendMessage({
            sessionId: activeSession.id,
            content: isContinue ? CONTINUE_IN_FIRST_PERSON : content,
            characterId: activeSession.character_id,
            characterIds: activeSession.mode === "group"
              ? activeSession.group_character_ids || []
              : activeSession.character_id
                ? [activeSession.character_id]
                : [],
            assistantCharacterId: activeChar?.id || activeSession.character_id || null,
            assistantCharacterName: charName,
            // Speaker already chosen by Scene Mind above; don't re-run on /messages.
            useSceneMind: false,
            isContinue,
            mode: activeSession.mode || "solo",
            systemPrompt: prompt,
            deepMode: companionChatDeepMode(activeSession),
            persist: false,
            turnId: nextTurnId,
            persistenceOwner: "client",
            region: regionHints,
            metadata: {
              has_attachment: attachments.length > 0,
              photo_count: imageAttachments.length,
              photo_urls: imageAttachments
                .map((item) => item?.url)
                .filter(Boolean)
                .slice(0, 4),
              is_continue: isContinue,
              source: "chat_page",
              scene_mind_speaker_id: activeChar?.id || null,
              therapy_mode: therapyActive,
              adult_mode: adultMode,
              response_length: user?.settings?.ai_response_length || undefined,
              hidden_sequences: hiddenThread.hidden,
              conversational_weather: hiddenThread.weather,
              ...(replyAction ? { reply_action: replyAction, skip_affect: true, ...replacementSendMetadata(messageData) } : {}),
              ...(messageData.webSearchAuditId ? { web_search_audit_id: messageData.webSearchAuditId } : {}),
            },
            ...(ownModelTurn
              ? { ownModelReply: ownModelTurn.reply, ownModelVersion: ownModelTurn.version }
              : {}),
            ...(sceneRequest
              ? {
                  scene: sceneRequest,
                  ...(messageData.scenePlan?.speakerId
                    ? { forceCharacterId: messageData.scenePlan.speakerId }
                    : {}),
                }
              : {}),
          }),
        onRetry: (nextTurnId) => {
          streamedSoFar = "";
          if (nextTurnId) turnId = nextTurnId;
          revertProvisionalAffect(sendSessionId);
          streamUi.showTyping();
        },
        onDelta: streamUi.showStreamingPartial,
        onStatus: streamUi.showStatus,
        ...(TOOLS_UI_ENABLED ? { onTool: toolActions.onFrame } : {}),
        // ACT tags: the server sends `{ act }` frames in order with the text.
        onAct: (act) => {
          if (openSessionIdRef.current !== sendSessionId) return;
          // null: the server replaced the streamed reply; drop its expression.
          if (!act) clearAct();
          else applyAct(act, activeChar?.id || activeSession.character_id || null);
        },
        // #765: machine tags hidden chunk-safely; the early affect frame only tints.
        ...(emotionsOnForSend
          ? {
              stripTags: true,
              onAffect: (frame) => {
                if (skipAffect) return;
                provisionalAffect(
                  provisionalCueFromFrame(frame, {
                    castIds: affectCastIds(activeSession),
                    soloCharacterId: activeSession.mode === "group" ? null : activeSession.character_id || null,
                  }),
                  sendSessionId,
                );
              },
            }
          : {}),
        // #763: scene frames; stage markers hidden chunk-safely (the emotions
        // filter above already covers them when it is on).
        ...(scenesOnForSend
          ? {
              ...(emotionsOnForSend ? {} : { stripStage: true }),
              onScene: (frame) => {
                if (frame.scene_plan) {
                  scenePlanSeen = scenePlanFromFrame(frame.scene_plan);
                  if (scenePlanSeen) {
                    showBlockedSpeakers(sendSessionId, scenePlanSeen.blocked, turnId);
                    applyServerSpeaker(null, scenePlanSeen);
                  }
                }
                if (frame.scene_event) {
                  const row = sceneEventRow(frame.scene_event);
                  if (row) {
                    sceneEventsThisTurn.push(row);
                    insertSceneEvents(sendSessionId, [row], turnId);
                  }
                }
              },
            }
          : {}),
      });
      if (TOOLS_UI_ENABLED) toolActions.adoptDone(resultPayload?.tool_actions);
      if (scenesOnForSend) {
        // `done.scene` reconciles the header (its rev is the next `if_rev`);
        // `blocked` and `next_speaker` come only from the server.
        // `done.assistant_character_id` is who actually spoke.
        applyServerSpeaker(resultPayload, scenePlanSeen);
        if (resultPayload.scene) situational.adopt(sendSessionId, resultPayload.scene);
        showBlockedSpeakers(sendSessionId, resultPayload.blocked, turnId);
        if (scenePlanSeen || messageData.scenePlan) {
          shouldFollowAddressQueue = false;
          sceneFollowUp = nextPlanFollow(resultPayload, messageData.scenePlan || null, scenePlanSeen);
        }
      }
      const noAssistantBubble =
        scenesOnForSend &&
        (resultPayload.scene_no_reply ||
          resultPayload.scene_event_only ||
          resultPayload.scene_quiet_noop);
      if (noAssistantBubble) {
        // #763 B8: the plan picked nobody, the speaker only left a
        // stage-marker event, or every marker was rejected (successful
        // empty `done`, no scene_event). Dismiss typing, keep the user's
        // line and any event rows, no error, no blank bubble.
        lateTurnRef.current = null;
        let threadAfter = null;
        applyIfSendSession((prev) => {
          threadAfter = mergeSceneEventRows(
            (prev.messages || []).filter(
              (m) =>
                m.character_name !== "__typing__" &&
                m.character_name !== "__thinking__" &&
                !(m.is_streaming && m.turn_id === turnId),
            ),
            sceneEventsThisTurn,
            { afterTurnId: turnId },
          );
          return { ...prev, messages: threadAfter };
        });
        if (!omitUserRow) {
          try {
            await persistTurn({
              sessionId: sendSessionId,
              turnId,
              messages: assignTurnMessageIds([userMessage], turnId),
              content,
              title: activeSession.title,
            });
            userMessagePersisted = true;
          } catch (persistErr) {
            console.warn("[Anima] Failed to persist user line:", persistErr);
            pendingRemoteSyncRef.current = false;
          }
        }
        if (sceneFollowUp) addressFollowUpHistory = threadAfter;
        return;
      }
      if (resultPayload.turn_id) {
        turnId = resultPayload.turn_id;
        userMessage.id = `${turnId}:user`;
        userMessage.turn_id = turnId;
      }
      const replyCutOff = cutOffReplyFields(resultPayload);
      if (!skipAffect && !replyCutOff.reply_interrupted && ownModelTurn?.learning && resultPayload.brand === "own") {
        // "Always learning": Anima drafts what it would have said and the
        // own model learns it in the background.
        queueOwnModelLesson({ turnId, messages: messagesForModel(updatedMessages) });
      }
      const result = finalizeAssistantReply(
        resultPayload.content,
        streamedSoFar,
      );
      // An empty "success" used to replace the thinking/typing bubble with a
      // blank assistant row (or nothing visible). Unclosed DeepSeek `<think>`
      // is recovered by finalizeAssistantReply; only fail if nothing usable
      // survived the stream.
      if (!String(result).trim()) {
        throw new Error("The companion returned an empty reply. Please try again.");
      }
      lateTurnRef.current = null;
      if (
        !replyCutOff.reply_interrupted &&
        (hiddenThread.hidden.jack_in.speak_first || hiddenThread.consumeReturn().pendingId)
      ) {
        hiddenThread.finishIntegration(result);
        hiddenThread.clearReturnFlag();
      }

      if (resultPayload.ensemble_combined && Array.isArray(resultPayload.ensemble_minds)) {
        toast.success(`Combined from ${resultPayload.ensemble_minds.length} minds: ${resultPayload.ensemble_minds.join(", ")}`);
      }

      // Surface which backend LLM served this turn (always the self-hosted Anima LLM).
      if (resultPayload.provider) {
        setLlmProvider(resultPayload.provider);
      }
      if (resultPayload.brand) {
        setLlmBrand(resultPayload.brand);
      }
      if (resultPayload.ensemble_combined && Array.isArray(resultPayload.ensemble_minds)) {
        toast.success("Anima combined mind drafts.", {
          description: resultPayload.ensemble_minds.map(mindLabel).join(" · "),
        });
      } else if (resultPayload.failed_over && resultPayload.provider === "minimax") {
        toast.success("Switched to MiniMax.", {
          description: "Your Anima LLM was unavailable, so MiniMax continued the conversation.",
        });
      } else if (resultPayload.failed_over && resultPayload.provider === "openrouter") {
        toast.success("Switched to Venice Uncensored via OpenRouter.", {
          description: resultPayload.model
            ? `Now using ${resultPayload.model}`
            : "Open-weight uncensored fallback active",
        });
      } else if (resultPayload.failed_over && resultPayload.brand === "anima") {
        toast.success("Anima routed to a backup model.", {
          description: resultPayload.model
            ? `Now using ${resultPayload.model}`
            : "Custom multi-model failover active",
        });
      }

      // Parse event tags from the AI response: [EMOTION: ...] [LOCATION: ...]
      // Companions (onboard Serenity and user-created Animas) may also emit
      // [IMAGE: ...] so this turn can attach a generated still.
      const eventTagRegex = /\[(EMOTION|LOCATION):([^\]]+)\]/gi;
      // Solo photos are generated on the server and arrive on `done`
      // (photo + attachments). The client pipeline below is only the
      // fallback for group scenes and deployments without server photos.
      const serverPhoto = serverPhotoFromPayload(resultPayload);
      let serverPhotosOn = false;
      if (activeSession.mode === "solo") {
        let caps = await fetchMediaCapabilities();
        // One retry: a failed check would otherwise send a solo photo down
        // the client fallback, which production has no image keys for.
        if (!(await mediaCapabilitiesKnown())) caps = await fetchMediaCapabilities();
        serverPhotosOn = caps.chat_photos;
      }
      const wantsImage =
        !serverPhoto.handled &&
        !serverPhotosOn &&
        (replyCutOff.reply_interrupted
          ? userRequestedImage(content)
          : parseImagePrompts(result).length > 0 || userRequestedImage(content));
      let replyImageAttachments = serverPhoto.attachments;
      if (serverPhoto.attachments.length) {
        track("image_generated", {
          source: "companion_photo",
          is_anima: Boolean(activeChar?._isAnima),
          session_mode: activeSession.mode || "solo",
        });
      }
      if (wantsImage) {
        const imageProgressText =
          stripVoiceTags(stripImageTags(result.replace(eventTagRegex, ""))).trim() || result;
        applyIfSendSession((prev) => ({
          ...prev,
          messages: messagesWithImageProgress(prev?.messages || updatedMessages, {
            streamedText: imageProgressText,
            speakerName: charName,
          }),
        }));
        try {
          const resolved = await resolveChatImageAttachments({
            replyText: replyCutOff.reply_interrupted ? "" : result,
            userText: content,
            character: activeChar,
            generateImage: (args) => animaClient.integrations.Core.GenerateImage(args),
            persistUrl: (dataUrl) => uploadDataUrl(dataUrl),
          });
          replyImageAttachments = resolved.attachments;
          if (resolved.source && replyImageAttachments.length) {
            track("image_generated", {
              source: resolved.source,
              is_anima: Boolean(activeChar?._isAnima),
              session_mode: activeSession.mode || "solo",
            });
          } else {
            toast.error("Couldn't create the image this turn.");
          }
        } catch (imgErr) {
          console.warn("Chat image generation failed:", imgErr?.message);
          toast.error("Couldn't create the image this turn.");
        }
      }

      // Voice note: [VOICE: …] or "send me a voice note" → a clip in her saved voice.
      let replyVoiceAttachments = [];
      let replySpokenText = null;
      if (activeSession.mode === "solo" && !replyCutOff.reply_interrupted) {
        const mediaCaps = await fetchMediaCapabilities();
        if (mediaCaps.voice_clip) {
          const voiced = await resolveChatVoiceAttachments({
            replyText: result,
            userText: content,
            characterId: activeChar?.id,
            synthesize: (args) => requestVoiceClip(args),
          });
          replyVoiceAttachments = voiced.attachments;
          replySpokenText = voiced.spoken;
          if (voiced.spoken && !voiced.attachments.length) {
            toast.error("Couldn't send the voice note this turn.");
          }
        }
      }

      const strippedResult = replyTextAfterVoice(
        stripVoiceTags(stripImageTags(result.replace(eventTagRegex, ""))).trim(),
        replyVoiceAttachments.length ? replySpokenText : null,
      );
      const eventMessages = [];
      let match;
      const tagScanner = new RegExp(eventTagRegex.source, "gi");
      while (!replyCutOff.reply_interrupted && (match = tagScanner.exec(result)) !== null) {
        const kind = match[1].toLowerCase();
        const value = match[2].trim();
        eventMessages.push({
          role: "assistant",
          type: "event",
          event_type: kind,
          content: value,
          character_name: charName,
          timestamp: new Date().toISOString(),
        });
      }

      if (String(result || "").trim()) {
        trackFirstReplyReceived({
          sessionMode: activeSession?.mode || "solo",
          isAnima: Boolean(activeChar?._isAnima),
          firstWordMs: Number(resultPayload?.first_word_ms),
        });
      }

      // Felt state from the server is authoritative; keyword detectMood is fallback.
      // Retry and edit already counted this turn. Do not shift mood again.
      if (
        !skipAffect &&
        typeof resultPayload?.pulse_heat === "number" &&
        Number.isFinite(resultPayload.pulse_heat)
      ) {
        setLivePulseHeat({ value: resultPayload.pulse_heat, turnId });
      }
      if (!skipAffect) {
        const affectSnapshot = parseAffectSnapshot(resultPayload.companion_affect, emotionsEnabledRef);
        if (affectSnapshot) {
          setCompanionAffect(affectSnapshot);
          setCurrentMood(affectSnapshot.primary);
          applyAffectToHeader(affectSnapshot, activeChar?.id, sendSessionId, turnId);
        } else if (!replyCutOff.reply_interrupted) {
          setCurrentMood(detectMood(result));
        }
        if (emotionsEnabledRef.current) {
          if (activeSession.mode === "group") {
            // Public projection for the whole cast (committed only).
            commitAffectCues(
              groupCuesFromPayload(resultPayload.group_affect, { castIds: affectCastIds(activeSession) }),
              sendSessionId,
              turnId,
            );
          }
          // Listeners in the current cast only; nothing about the speaker.
          commitAffectCues(
            listenerCuesForCast(resultPayload.listener_affect, {
              castIds: affectCastIds(activeSession),
              speakerId: activeChar?.id || null,
              soloCharacterId: activeSession.mode === "group" ? null : activeSession.character_id || null,
            }),
            sendSessionId,
            turnId,
          );
        }
      }
      // The committed snapshot (or the last one) replaces any provisional tint.
      revertProvisionalAffect(sendSessionId);

      // In group mode, parse multi-character **Name:** format into separate bubbles
      let newAiMessages;
      if (activeSession.mode === "group") {
        const groupIdsForParse = activeSession.group_character_ids || [];
        const groupCharsForParse = characters.filter((c) =>
          groupIdsForParse.includes(c.id)
        );
        newAiMessages = parseGroupResponse(strippedResult, groupCharsForParse, charName);
      } else if (isMultiAspect && multiAspectChars.length > 1) {
        // Lover Matrix: split labeled **Aspect:** turns into separate bubbles
        newAiMessages = parseGroupResponse(strippedResult, multiAspectChars, charName);
      } else {
        newAiMessages = [{ role: "assistant", content: strippedResult || result, character_name: charName, timestamp: new Date().toISOString() }];
      }
      // Remember which model spoke so a reply from the steward's own model
      // is marked (and can be taught) after it is saved and reloaded.
      if (resultPayload.brand) {
        newAiMessages = newAiMessages.map((m) => ({ ...m, llm_brand: resultPayload.brand }));
      }
      if (replySpeakerId) {
        newAiMessages = newAiMessages.map((m) => ({
          ...m,
          character_name: m.character_name || charName,
          character_id: m.character_id || replySpeakerId,
        }));
      }
      if (replyCutOff.reply_interrupted) {
        newAiMessages = newAiMessages.map((m) => ({ ...m, ...replyCutOff }));
      }

      if (messageData.correction?.original && newAiMessages[0]) {
        newAiMessages[0] = { ...newAiMessages[0], corrected: true };
      }

      if ((replyImageAttachments.length || replyVoiceAttachments.length) && newAiMessages[0]) {
        newAiMessages[0] = {
          ...newAiMessages[0],
          attachments: [
            ...(newAiMessages[0].attachments || []),
            ...replyImageAttachments,
            ...replyVoiceAttachments,
          ],
        };
      }

      // cleanContent used downstream for background tasks (use first message content as proxy)
      const cleanContent = newAiMessages[0]?.content || strippedResult;

      // Append only the NEW messages this turn (the user message — unless this
      // was a "continue" — plus any event messages and the AI reply) as their own
      // rows. This never rewrites the prior history. `updatedMessages` is the
      // history already on rows plus, for a normal turn, the user message at the
      // end; everything before that already exists as rows.
      const priorHistory = omitUserRow
        ? updatedMessages
        : updatedMessages.slice(0, -1);
      const crisisMessage = crisisCardFromPayload(resultPayload);
      const newMessages = assignTurnMessageIds(
        [
          ...(omitUserRow ? [] : [userMessage]),
          ...eventMessages,
          ...newAiMessages,
          ...(crisisMessage ? [crisisMessage] : []),
        ],
        turnId,
      );

      // Drop is_streaming immediately so the reply resolves even if persist is slow.
      // A reply saved for an earlier turn while this one was generating stays
      // on the thread; this snapshot only replaces rows for this turn.
      applyIfSendSession((prev) => ({
        ...prev,
            messages: stitchThread(prev?.messages, [...priorHistory, ...newMessages], turnId),
      }));

      const storedNew = [];
      let finalMessages = [...priorHistory, ...newMessages];
      try {
        storedNew.push(
          ...(await persistTurn({
            sessionId: sendSessionId,
            turnId,
            messages: newMessages,
            content,
            title: activeSession.title,
          })),
        );
        userMessagePersisted =
          omitUserRow || storedNew.some((message) => message?.role === "user");

        finalMessages = [...priorHistory, ...storedNew];
        applyIfSendSession((prev) => ({
          ...prev,
          messages: stitchThread(prev?.messages, finalMessages, turnId),
        }));
      } catch (persistErr) {
        console.warn("[Anima] Failed to persist reply:", persistErr);
        // Client `turn_*` ids are still on screen. Drop any deferred remote
        // refresh so store history that lacks this turn cannot replace it.
        pendingRemoteSyncRef.current = false;
      }
      if (sceneEventsThisTurn.length) insertSceneEvents(sendSessionId, sceneEventsThisTurn, turnId);
      if (shouldFollowAddressQueue && !replyCutOff.reply_interrupted) {
        addressFollowUpHistory = finalMessages;
      }
      // Group Director: let the room react before handing back to the user —
      // owed "everyone" voices first, then a character another character
      // spoke to, then (sometimes) a bystander. planReaction caps the chain.
      if (
        activeSession.mode === "group" &&
        !shouldFollowAddressQueue &&
        !scenesOnForSend &&
        !scenePlanSeen &&
        !messageData.scenePlan &&
        !replyAction &&
        !replyCutOff.reply_interrupted &&
        (resolvedGroupChars?.length || 0) > 1
      ) {
        const owed = groupVoiceQueueRef.current;
        const castIds = new Set(resolvedGroupChars.map((c) => c.id));
        const queued =
          owed.sessionId === sendSessionId
            ? owed.ids.filter((id) => castIds.has(id))
            : [];
        if (queued.length) {
          directorFollowSpeakerId = queued[0];
          groupVoiceQueueRef.current = { sessionId: sendSessionId, ids: queued.slice(1) };
        } else {
          const reaction = planReaction({
            participants: resolvedGroupChars,
            messages: withoutSceneEvents(finalMessages),
          });
          if (reaction?.character?.id) directorFollowSpeakerId = reaction.character.id;
        }
        if (directorFollowSpeakerId) addressFollowUpHistory = finalMessages;
      }
      if (sceneFollowUp && !replyCutOff.reply_interrupted) {
        addressFollowUpHistory = finalMessages;
      } else {
        sceneFollowUp = null;
      }
      loadSessions().catch(() => {});

      // Retry and edit already wrote mood, memory, and the other once-per-turn
      // side effects. A second pass would double-count affect. A cut-off
      // reply is not sent into these jobs — the half-reply is not a memory.
      if (!skipAffect && !replyCutOff.reply_interrupted) {
      // Story mode — the Narrator's mind reads the log after each exchange and
      // decides whether the story needs a scene update now (after one exchange
      // or ten). Local scene cues only decide when to ask. Never in therapy.
      const narratorCheck = storyModeEnabled(activeSession, { therapy: therapyActive })
        ? narratorConsultation(withoutSceneEvents(finalMessages))
        : null;
      if (narratorCheck?.consult && narratorBusyRef.current !== sendSessionId) {
        narratorBusyRef.current = sendSessionId;
        const castNames =
          activeSession.mode === "group"
            ? characters
                .filter((c) => (activeSession.group_character_ids || []).includes(c.id))
                .map((c) => c.name)
            : [activeChar?.name || charName];
        animaClient.integrations.Core.InvokeLLM({
          sidecar: true,
          max_tokens: 360,
          prompt: buildNarratorPrompt({
            messages: withoutSceneEvents(finalMessages),
            characterNames: castNames,
            userName: user?.full_name || "",
            openingScene: activeSession.opening_scene || "",
            allowMature: adultMode,
            consultation: narratorCheck,
          }),
          response_json_schema: NARRATOR_RESPONSE_SCHEMA,
        })
          .then((res) => {
            const narratorMsg = narratorMessageFromResult(res);
            if (!narratorMsg) return null;
            return appendAmbientMessage({
              appendMessage: animaClient.messages.append,
              sessionId: sendSessionId,
              message: narratorMsg,
              setActiveSession,
            });
          })
          .catch(() => {
            // Narration is ambient; a failed beat never interrupts the chat.
          })
          .finally(() => {
            if (narratorBusyRef.current === sendSessionId) narratorBusyRef.current = null;
          });
      }

      // Update calendar based on elapsed real-world time (every 10 messages)
      if (finalMessages.length % 10 === 0) {
        animaClient.functions.invoke("updateSeasonalContext", {
          session_id: activeSession.id,
          user_message: content,
          ai_response: cleanContent || result,
          message_index: finalMessages.length - 1
        }).then((res) => {
          if (res?.data?.calendar) {
            setCalendar(res.data.calendar);
          }
        }).catch(() => {});
      }

      // Fire relationship & emotional state updates in background (reduced frequency)
      if (activeChar && activeSession.id) {
        // Update character emotion every 4 messages
        if (finalMessages.length % 4 === 0) {
          animaClient.functions.invoke("updateCharacterEmotion", {
            character_id: activeChar.id,
            session_id: activeSession.id,
            character_name: charName,
            user_message: content,
            ai_response: cleanContent || result,
            message_index: finalMessages.length - 1,
          }).then((emotionRes) => {
            if (emotionRes?.data?.created) {
              setCharacterEmotions((prev) => ({
                ...prev,
                [activeChar.id]: {
                  emotion: emotionRes.data.emotion,
                  intensity: emotionRes.data.intensity,
                  trigger: emotionRes.data.trigger
                }
              }));
            }
          }).catch(() => {});
        }

        // Update relationship only every 6 messages
        if (finalMessages.length % 6 === 0) setTimeout(() => {
          animaClient.functions.invoke("updateRelationship", {
            character_id: activeChar.id,
            session_id: activeSession.id,
            character_name: charName,
            user_message: content,
            ai_response: cleanContent || result,
          }).then((relRes) => {
            if (relRes?.data?.score !== undefined) {
              setRelationships((prev) => ({
                ...prev,
                [activeChar.id]: {
                  ...(prev[activeChar.id] || {}),
                  score: relRes.data.score,
                  tier: relRes.data.tier,
                  last_delta: relRes.data.delta,
                }
              }));
            }
          }).catch(() => {});
        }, 800);
      }

      // Fire cross-session memory save in background (solo mode only) - every 6 messages
      if (activeChar && activeSession.mode === "solo" && finalMessages.length % 6 === 0) {
        setTimeout(() => {
          animaClient.functions.invoke("characterMemory", {
            action: "save",
            character_id: activeChar.id,
            session_id: activeSession.id,
            user_message: content,
            ai_response: cleanContent || result,
            existing_memories: characterMemories.map(m => ({ category: m.category, fact: m.fact })),
          }).then((res) => {
            if (res?.data?.created > 0) {
              loadCharacterMemories(activeChar.id);
            }
          }).catch(() => {});
        }, 1200);
      }

      // Fire inventory update in background (solo mode only) - every 8 messages
      if (activeChar && activeSession.mode === "solo" && finalMessages.length % 8 === 0) {
        setTimeout(() => {
          animaClient.functions.invoke("updateInventory", {
            character_id: activeChar.id,
            session_id: activeSession.id,
            user_message: content,
            ai_response: cleanContent || result,
            existing_items: inventoryItems.map(i => ({ name: i.name, type: i.type, quantity: i.quantity, equipped: i.equipped })),
            message_index: finalMessages.length - 1,
          }).then((res) => {
            if (res?.data?.applied > 0) {
              loadInventory(activeChar.id);
            }
          }).catch(() => {});
        }, 1200);
      }

      // Check if Serenity was addressed — fire her response if so (group & solo modes)
      const serenityAddressed = /\bserenity\b/i.test(content) || /\bserenity\b/i.test(cleanContent || result);
      if (serenity && serenityAddressed && activeSession.character_id !== serenity.id) {
        const serenityRelCtx = (() => {
          const rel = relationships[serenity.id];
          if (!rel) return "";
          const tierGuides = {
            hostile: "You deeply distrust or resent the player.",
            cold: "You are guarded and distant.",
            neutral: "You are professionally cordial.",
            warm: "You feel genuine fondness.",
            close: "You trust the player deeply.",
            devoted: "You are wholly devoted to the player.",
          };
          return `\nRELATIONSHIP: Tier "${rel.tier}" (score ${rel.score}/100). ${tierGuides[rel.tier] || ""}\n`;
        })();
        const serenityLength = getDynamicLength({
          messages: finalMessages,
          emotions: characterEmotions,
          userPreference: user?.settings?.ai_response_length,
          messageCount: finalMessages.length || 0,
        });
        const serenityLengthGuide = serenityLength === "short" 
          ? "Keep your response brief (1 sentence max)." 
          : serenityLength === "long" 
            ? "Feel free to write longer, more thoughtful responses (2 paragraphs)." 
            : "Aim for 1-2 sentences, present but not dominating.";
        
        const serenityAdultInstruction = isMultiAspect
          ? `\n\nHIGHEST-PRIORITY RULE: Emotional, psychological, and spiritual presence only. Never produce explicit, sexual, or anatomical content.`
          : adultInstruction;
        const serenityPrompt = buildSerenityAmbientPrompt({
          serenity,
          adultInstruction: serenityAdultInstruction,
          relationshipContext: serenityRelCtx,
          userProfileContext,
          worldKnowledgeContext,
          conversationHistory,
          speakerName: charName,
          speakerReply: cleanContent || result,
          lengthGuide: serenityLengthGuide,
        });

        animaClient.integrations.Core.InvokeLLM({
          prompt: serenityPrompt,
          deepMode: !!activeSession.deep_mode,
          sidecar: true,
        }).then(async (serenityResult) => {
          const raw = String(serenityResult || "");
          if (!raw.trim()) return;
          // The user already sent a newer line; this answers an old one.
          if (sendSeqRef.current !== sendSeq) return;
          let attachments = [];
          try {
            const resolved = await resolveChatImageAttachments({
              replyText: raw,
              userText: content,
              character: serenity,
              generateImage: (args) => animaClient.integrations.Core.GenerateImage(args),
              persistUrl: (dataUrl) => uploadDataUrl(dataUrl),
            });
            attachments = resolved.attachments;
            if (resolved.source && attachments.length) {
              track("image_generated", {
                source: resolved.source,
                is_anima: true,
                session_mode: activeSession.mode || "solo",
              });
            }
          } catch {
            /* Serenity still speaks even if the still fails */
          }
          if (sendSeqRef.current !== sendSeq) return;
          const serenityMsg = {
            role: "assistant",
            content: stripImageTags(raw.replace(/\[(EMOTION|LOCATION):[^\]]+\]/gi, "")).trim(),
            character_name: "Serenity",
            timestamp: new Date().toISOString(),
            ...(attachments.length ? { attachments } : {}),
          };
          // Append only — never ChatSession.update({ messages }) with a stale
          // finalMessages snapshot (replaceMessages would delete newer turns).
          const stored = await appendAmbientMessage({
            appendMessage: animaClient.messages.append,
            sessionId: sendSessionId,
            message: serenityMsg,
            setActiveSession,
          });
          speakMessage(stored.content, "Serenity");
        }).catch(() => {});
      }

      // Suggest guest characters (reduced to every 20 messages, 10% chance)
      const shouldSuggestGuest = finalMessages.length % 20 === 0 && Math.random() < 0.1 && activeSession.mode === "solo" && !serenity;
      if (shouldSuggestGuest) {
        const mainChar = activeSession.character_id ? characters.find(c => c.id === activeSession.character_id) : null;
        setTimeout(() => {
          animaClient.functions.invoke("suggestGuestCharacter", {
            session_id: activeSession.id,
            recent_messages: finalMessages.slice(-8),
            calendar_data: calendar,
            main_character: mainChar ? { name: mainChar.name, universe: mainChar.universe } : null,
            narrative_stage: Math.round((finalMessages.length / 50) * 10),
            story_tone: activeSession.opening_scene || "",
            all_available_characters: characters.slice(0, 20).map(c => ({ name: c.name, universe: c.universe })),
          }).then((res) => {
            if (res?.data?.suggested) {
              setGuestCharacter(res.data.suggested);
              setShowGuestPrompt(true);
            }
          }).catch(() => {});
        }, 2000);
      }

      // Generate group interactions (reduced frequency for group mode)
      groupInteractionCheckRef.current++;
      const shouldGenerateGroupInteraction = 
        activeSession.mode === "group" && 
        activeSession.group_character_ids?.length >= 2 &&
        groupInteractionCheckRef.current >= 8 &&
        Math.random() < 0.2;

      if (shouldGenerateGroupInteraction) {
        groupInteractionCheckRef.current = 0;
        const groupChars = characters.filter((c) =>
          (activeSession.group_character_ids || []).includes(c.id),
        );
        
        setTimeout(() => {
          animaClient.functions.invoke("generateGroupInteraction", {
            characters: groupChars.map(c => ({
              id: c.id,
              name: c.name,
              personality: c.personality,
              speaking_style: c.speaking_style,
              backstory: c.backstory,
            })),
            relationships: relationships,
            character_emotions: characterEmotions,
            recent_messages: finalMessages.slice(-5).map(m => ({
              character_name: m.character_name,
              content: m.content,
            })),
            session_context: activeSession.opening_scene,
            last_speaker_id: activeChar?.id,
          }).then((res) => {
            if (res?.data?.interactions?.length > 0 && sendSeqRef.current === sendSeq) {
              const interaction = res.data.interactions[0];
              const interactionMsg = {
                role: "assistant",
                character_name: interaction.character_name,
                content: interaction.content,
                timestamp: new Date().toISOString(),
              };

              // Append only — never ChatSession.update({ messages }) with a
              // stale finalMessages snapshot (replaceMessages would delete
              // newer turns the user sent while this job ran).
              appendAmbientMessage({
                appendMessage: animaClient.messages.append,
                sessionId: sendSessionId,
                message: interactionMsg,
                setActiveSession,
              }).catch(() => {});
            }
          }).catch(() => {});
        }, 1500);
      }

      // Generate dynamic choices (every 12 messages, 15% chance) - removed world events
      const shouldGenerateChoices = finalMessages.length % 12 === 0 && Math.random() < 0.15 && activeSession.mode === "solo";
      if (shouldGenerateChoices && activeChar) {
        const recentContext = finalMessages
          .slice(-5)
          .map(m => `${m.character_name}: ${m.content}`)
          .join('\n');
        
        animaClient.functions.invoke("generateChoices", {
          session_id: activeSession.id,
          character_name: activeChar.name,
          recent_context: recentContext,
        }).then((res) => {
          if (res?.data?.choices) {
            setChoices(res.data.choices);
          }
        }).catch(() => {});
      }

      // Update persistent narrative arcs (every 25 messages) - removed world evolution and pulse headlines
      const shouldUpdateArcs = finalMessages.length % 25 === 0 && finalMessages.length > 0;
      if (shouldUpdateArcs && activeSession.id) {
        setArcsLoading(true);
        animaClient.entities.NarrativeArc.list("-created_date", 100).then(existingArcs => {
          animaClient.functions.invoke("updateNarrativeArcs", {
            session_id: activeSession.id,
            recent_messages: finalMessages.slice(-12),
            character_emotions: characterEmotions,
            relationships: relationships,
            existing_arcs: existingArcs || [],
          }).then((res) => {
            if (res?.data?.arcs?.length > 0) {
              setNarrativeArcs(res.data.arcs);
            }
            setArcsLoading(false);
          }).catch(() => setArcsLoading(false));
        });
      }

      // Persistent resonance + evolution — the Anima's bond deepens with every
      // exchange and, once it crosses the threshold, crystallizes into a path.
      if (activeChar?._isAnima && activeChar.id && activeSession.mode === "solo") {
        const emo = characterEmotions[activeChar.id];
        const delta = resonanceDelta(emo?.intensity || 0);
        // Accumulate from the freshest value we know — the ref survives rapid
        // sequential sends that fire before `characters` state re-renders.
        const prevRes = Math.max(
          resonanceRef.current[activeChar.id] ?? -Infinity,
          activeChar.resonance || 0,
        );
        const nextRes = prevRes + delta;
        resonanceRef.current[activeChar.id] = nextRes;
        const nextPath = determineEvolution({
          evolution_path: activeChar.evolution_path,
          soulprint: activeChar.soulprint,
          resonance: nextRes,
          personality: activeChar.personality || "",
        });
        const evolved = nextPath !== (activeChar.evolution_path || "Undetermined");
        const patch = { resonance: nextRes };
        if (evolved) patch.evolution_path = nextPath;
        animaClient.entities.Anima.update(activeChar.id, patch).then(() => {
          setCharacters((prev) =>
            prev.map((c) => (c.id === activeChar.id ? { ...c, ...patch } : c)),
          );
          if (evolved) {
            const meta = getPathMeta(nextPath);
            toast.success(`${activeChar.name} has evolved into a ${nextPath}`, {
              description: meta?.blurb || "",
            });
          }
        }).catch(() => {});
      }

      // The First Spark — capture the user's very first words to this Anima,
      // once. Stored on the immutable first_spark field (backfilled for Animas
      // created before the feature existed).
      if (activeChar?._isAnima && activeChar.id && activeSession.mode === "solo") {
        const fsBase = activeChar.first_spark || {
          date: activeChar.awakening_date || activeChar.created_date || new Date().toISOString(),
          awakening_words: activeChar.ceremony?.initial_greeting || "",
          first_words: "",
        };
        if (!fsBase.first_words) {
          const firstWords = finalMessages
            .find((m) => m.role === "user" && (m.content || "").trim())
            ?.content?.replace(/\[[^\]]*\]/g, "")
            .trim();
          if (firstWords) {
            const fs = { ...fsBase, first_words: firstWords.slice(0, 280) };
            animaClient.entities.Anima.update(activeChar.id, { first_spark: fs })
              .then(() => {
                setCharacters((prev) =>
                  prev.map((c) => (c.id === activeChar.id ? { ...c, first_spark: fs } : c)),
                );
              })
              .catch(() => {});
          }
        }
      }

      // Book of Echoes entries are written by the server after the reply
      // (api-server lib/mind/echoJournal.ts), not from here.

      // Trigger narrative analysis every 8 messages (reduced from 4)
      if (finalMessages.length % 8 === 0) setTimeout(() => analyzeNarrative(), 1000);

      // Analyze character evolution (every 12 messages)
      if (activeChar && activeSession.mode === "solo" && finalMessages.length > 5 && finalMessages.length % 12 === 0) {
        animaClient.functions.invoke("evolveCharacter", {
          character_id: activeChar.id,
          character_name: activeChar.name,
          original_personality: activeChar.personality,
          recent_interactions: finalMessages.slice(-8).map((m) => m.content),
          relationship_changes: Object.entries(relationships)
            .filter(([cId]) => cId === activeChar.id)
            .map(([_, rel]) => `Affinity changed to: ${rel.score}/100 (${rel.tier})`),
          emotional_journey: characterEmotions[activeChar.id]
            ? `Current: ${characterEmotions[activeChar.id].emotion} (intensity: ${characterEmotions[activeChar.id].intensity}/10)`
            : "",
        }).then((res) => {
          if (res?.data && res.data.evolved_personality) {
            const evolution = res.data;
            
            // Auto-apply for Animas, require manual for other characters
            if (activeChar._isAnima) {
              let newPersonality = evolution.evolved_personality || activeChar.personality;
              if (evolution.growth_areas?.length) newPersonality += `\nGrowth: ${evolution.growth_areas.join(', ')}`;
              if (evolution.updated_motivations?.length) newPersonality += `\nMotivations: ${evolution.updated_motivations.join(', ')}`;
              if (evolution.new_vulnerabilities?.length) newPersonality += `\nVulnerabilities: ${evolution.new_vulnerabilities.join(', ')}`;
              
              animaClient.entities.Anima.update(activeChar.id, {
                personality: newPersonality,
              });
              toast.success(`${activeChar.name} has evolved based on your interactions.`);
              // Update local state so it's reflected immediately
              setCharacters(prev => prev.map(c => c.id === activeChar.id ? { ...c, personality: newPersonality } : c));
            } else {
              setCharacterEvolutions((prev) => ({
                ...prev,
                [activeChar.id]: evolution,
              }));
            }
          }
        }).catch(() => {});
      }

      // Fire lore extraction (every 10 messages) - removed journal and location context generation
      if (finalMessages.length % 10 === 0) {
        setTimeout(() => {
          animaClient.functions.invoke("extractLore", {
            session_id: activeSession.id,
            user_message: content,
            ai_response: cleanContent || result,
            message_index: finalMessages.length - 1,
            existing_facts: loreEntries.map(e => ({ category: e.category, subject: e.subject, fact: e.fact })),
          }).then((res) => {
            if (res?.data?.created > 0) {
              loadLore(activeSession.id);
            }
          }).catch(() => {});
        }, 1500);
      }
      }
    } catch (err) {
      // Error, abort or retry: drop the provisional tint, keep the last committed cue.
      revertProvisionalAffect(sendSessionId);
      const restorePriorMessages = async () => {
        if (!Array.isArray(messageData.priorMessages)) return;
        let restored = messageData.priorMessages;
        try {
          const saved = await animaClient.entities.ChatSession.update(sendSessionId, {
            messages: messageData.priorMessages,
            keep_arrivals: true,
          });
          if (Array.isArray(saved?.messages)) restored = saved.messages;
        } catch {
          // The pre-trim snapshot is the fallback when the replace fails.
        }
        const restoredPreview = String(restored[restored.length - 1]?.content || "").slice(0, 60);
        applyIfSendSession((prev) => ({ ...prev, messages: restored, last_message: restoredPreview }));
      };
      if (settled) {
        console.error(err);
      } else if (scenesOnForSend && isScenePlanStaleError(err)) {
        // #763 R2: another tab / a PATCH moved the scene. Stop the loop,
        // adopt the current scene, and re-plan the user's turn once.
        lateTurnRef.current = null;
        pendingRemoteSyncRef.current = false;
        if (sceneFromErrorPayload(err)) situational.adopt(sendSessionId, err.payload.scene);
        else situational.refetch(sendSessionId);
        if (!messageData.scenePlan && !messageData.sceneReplanned && !replyAction) {
          applyIfSendSession((prev) => ({
            ...prev,
            messages: omitTurnMessages(prev?.messages, turnId),
          }));
          sceneReplan = { ...messageData, history: threadBeforeTurn, sceneReplanned: true };
        } else {
          applyIfSendSession((prev) => ({
            ...prev,
            messages: (prev.messages || []).filter(
              (m) =>
                m.character_name !== "__typing__" &&
                m.character_name !== "__thinking__" &&
                !(m.is_streaming && m.turn_id === turnId),
            ),
          }));
          if (!omitUserRow && !userMessagePersisted && content.trim()) {
            animaClient.messages.append(sendSessionId, userMessage).catch(() => {});
            userMessagePersisted = true;
          }
        }
      } else if (isConversationBusyError(err)) {
        console.error(err);
        lateTurnRef.current = null;
        skipHeldFlush = true;
        terminalReason = "error";
        pendingRemoteSyncRef.current = false;
        if (replyAction && Array.isArray(messageData.priorMessages)) {
          await restorePriorMessages();
          gateRef.current.release("error", ownerToken);
          syncGate();
        } else {
          applyIfSendSession((prev) => ({
            ...prev,
            messages: omitTurnMessages(prev?.messages, turnId),
          }));
          gateRef.current.noteBusy(sendSessionId, message, ownerToken);
          syncGate();
          armConversationBusyRetry(sendSessionId);
        }
      } else if (replyAction && isReplyReplaceFailed(err)) {
        releaseDiscardedIds(
          supersededTurnIdsRef.current,
          supersededMessageIdsRef.current,
          {
            turnId: messageData.replacedTurnId,
            turnIds: messageData.replacedTurnIds,
            messageIds: messageData.replacedMessageIds,
          },
          supersededCountsRef.current,
        );
        lateTurnRef.current = null;
        skipHeldFlush = true;
        terminalReason = "error";
        pendingRemoteSyncRef.current = false;
        await restorePriorMessages();
        gateRef.current.release("error", ownerToken);
        syncGate();
        return { started: false };
      } else {
      console.error(err);
      terminalReason = composerTerminalReason(err);
      // Remove typing/thinking indicators on error
      applyIfSendSession((prev) => ({
        ...prev,
        messages: (prev.messages || []).filter((m) => m.character_name !== "__typing__" && m.character_name !== "__thinking__"),
      }));
      // Keep any tokens already painted. The old path deleted `is_streaming`
      // bubbles on any post-token failure, which looked like the AI "stopped".
      let retained = null;
      applyIfSendSession((prev) => {
        const { messages, retained: kept } = retainStreamingOnError(prev.messages || []);
        retained = kept;
        // If state was mid-frame and lost the partial, recover from the local
        // accumulator / error.partialContent when available.
        if (!retained) {
          const partial = trimToLastFullSentence(
            finalizeAssistantReply(
              err?.partialContent,
              streamedSoFar,
            ),
          ).trim();
          if (partial) {
            retained = {
              role: "assistant",
              content: partial,
              character_name: replySpeakerName,
              timestamp: new Date().toISOString(),
              is_streaming: false,
              turn_id: turnId,
              id: `${turnId}:assistant`,
              reply_interrupted: true,
              cut_off: true,
            };
            return { ...prev, messages: [...messages, retained] };
          }
        }
        return { ...prev, messages };
      });

      // Best-effort persist so a deferred cross-device sync can't wipe the kept reply
      // (or the optimistic user turn that was never written because persist:false).
      let saveFailed = false;
      if (sendSessionId) {
        try {
          if (!omitUserRow && !userMessagePersisted && content.trim()) {
            await animaClient.messages.append(sendSessionId, userMessage);
            userMessagePersisted = true;
          }
          if (retained) {
            await animaClient.messages.append(sendSessionId, retained);
          }
        } catch (persistErr) {
          console.warn("[Anima] Failed to persist partial reply:", persistErr);
          // Skip the deferred remote refresh — it would replace local state with
          // server history that does not include this unpersisted turn.
          pendingRemoteSyncRef.current = false;
          saveFailed = true;
        }
      }
      const partialKept = replyWasKept({
        retained,
        streamed: streamedSoFar,
        partial: err?.partialContent,
      });
      reportChatClientFailure({
        error: err,
        sessionId: sendSessionId,
        turnId,
        partialKept,
      });
      if (saveFailed) {
        reportChatClientFailure({
          error: err,
          sessionId: sendSessionId,
          turnId,
          partialKept: true,
          saveFailed: true,
        });
      }

      const crisisOnError = crisisCardFromPayload(err);
      if (crisisOnError && sendSessionId) {
        applyIfSendSession((prev) => {
          const already = (prev.messages || []).some(
            (message) => message?.type === "crisis_resource" && message?.turn_id === turnId,
          );
          if (already) return prev;
          return { ...prev, messages: [...(prev.messages || []), { ...crisisOnError, turn_id: turnId }] };
        });
        animaClient.messages.append(sendSessionId, { ...crisisOnError, turn_id: turnId }).catch(() => {});
      }

      const connectionDropped = isConnectionDroppedError(err);
      const recovery = lateReplyRecoveryPlan(err);
      // Chat upgrade 6b: an SSE `resting: true` means the home mind is down
      // now; show it at once rather than on the next mind-status poll.
      if (RICH_PRESENCE_ENABLED && isRestingError(err)) markHomeModelOffline();
      if (!retained && isRestingError(err)) {
        // She's resting (model/tunnel down). The server queued this message;
        // show the in-character state, not an error, and keep the user's turn.
        lateTurnRef.current = null;
        pendingRemoteSyncRef.current = false;
        applyIfSendSession((prev) => ({
          ...prev,
          messages: withRestingNotice(
            prev.messages,
            restingNotice({ name: replySpeakerName, turnId, queued: err.queued, message: err.message }),
          ),
        }));
      } else if (!retained && shouldCheckBackForCompanionReply(err)) {
        // The browser abort already waited out the fetch. Show Retry now and
        // keep a short background check so a reply saved a moment later still
        // lands. A dropped socket or a turn that is still generating keeps
        // the typing bubble until that longer check comes back empty.
        pendingRemoteSyncRef.current = false;
        terminalReason = "recovery_check_ended";
        const toastCouldNotReply = () => {
          toast.error(GENERIC_COMPANION_COULD_NOT_REPLY, {
            id: "companion-could-not-reply",
            duration: 20_000,
            action: {
              label: "Retry",
              onClick: () => {
                retryHungCompanionReply({
                  sessionId: sendSessionId,
                  userContent: isContinue ? "" : content,
                  turnId,
                });
              },
            },
          });
        };
        const adoptLateReply = async (late, watchedTurnId, watch = null) => {
          const lateText = lateReplyText(late?.assistant_content, emotionsEnabledRef);
          if (!lateText || watch?.superseded || supersededTurnIdsRef.current.has(String(watchedTurnId))) {
            return false;
          }
          if (late.persistence_status !== "committed") {
            try {
              await animaApi.chat.retryTurn(watchedTurnId);
            } catch (retryErr) {
              console.warn("[Anima] Late reply persist retry failed:", retryErr);
            }
          }
          if (watch?.superseded) return false;
          const lateAffect = parseAffectSnapshot(late.companion_affect, emotionsEnabledRef);
          let painted = false;
          applyIfSendSession((prev) => {
            const result = paintLateCompanionReply(
              prev?.messages,
              {
                turnId: watchedTurnId,
                userContent: omitUserRow ? "" : content || late.user_content,
                assistantContent: lateText,
                characterName: late.active_character_name || replySpeakerName,
                createdAt: late.created_at,
                ...cutOffReplyFields(late),
              },
              { superseded: Boolean(watch?.superseded) },
            );
            painted = result.painted;
            return { ...prev, messages: result.messages };
          });
          if (!painted || watch?.superseded) return false;
          if (!skipAffect && lateAffect) {
            setCompanionAffect(lateAffect);
            setCurrentMood(lateAffect.primary);
            applyAffectToHeader(lateAffect, affectSpeakerIdFor(late) || replySpeakerId);
          }
          if (lateTurnRef.current?.turnId === watchedTurnId) lateTurnRef.current = null;
          toast.dismiss("companion-could-not-reply");
          return true;
        };
        if (recovery.showRetryImmediately) {
          // Do not reuse this turn id for the toast Retry. A new attempt must
          // not merge with a reply the background check is still adopting.
          lateTurnRef.current = null;
          const watchedTurnId = turnId;
          const watch = createLateReplyWatch({
            turnId: watchedTurnId,
            sessionId: sendSessionId,
            userContent: omitUserRow ? "" : content,
          });
          lateReplyWatchRef.current = watch;
          toastCouldNotReply();
          void (async () => {
            const late = await pollLateCompanionReply({
              fetchTurn: () => animaApi.chat.turnStatus(watchedTurnId),
              timeoutMs: recovery.backgroundMs,
            });
            if (watch.superseded) return;
            await adoptLateReply(late, watchedTurnId, watch);
          })();
        } else {
          applyIfSendSession((prev) => ({
            ...prev,
            messages: [
              ...(prev.messages || []).filter(
                (m) => m.character_name !== "__typing__" && m.character_name !== "__thinking__",
              ),
              {
                role: "assistant",
                content: connectionDropped ? CONNECTION_DROPPED_STATUS : "...",
                character_name: "__typing__",
                late_turn_id: turnId,
                turn_id: turnId,
                timestamp: new Date().toISOString(),
              },
            ],
          }));
          const late = await pollLateCompanionReply({
            fetchTurn: () => animaApi.chat.turnStatus(turnId),
            timeoutMs: LATE_REPLY_POLL_MS,
          });
          const adopted = await adoptLateReply(late, turnId);
          if (!adopted) {
            // Failed, or still no text after the full wait. Either way the
            // bubble comes down. A reply saved later is painted by the
            // live-turn check the next time this chat opens.
            lateTurnRef.current = null;
            applyIfSendSession((prev) => ({
              ...prev,
              messages: dropTurnPlaceholder(
                dropLateTurnPlaceholder(prev.messages, turnId),
                turnId,
              ),
            }));
            toastCouldNotReply();
          }
        }
      } else if (retained) {
        lateTurnRef.current = null;
        toast.error("The reply was interrupted — kept what came through.");
      } else {
        lateTurnRef.current = null;
        toast.error(chatTurnErrorMessage(err));
        // Don't let a deferred sync (armed while isLoading) immediately replace
        // local optimistic state with a server list that lacks this turn.
        pendingRemoteSyncRef.current = false;
      }
      }
    } finally {
      settleTurn(terminalReason, { skipFlush: skipHeldFlush });
    }
    if (
      addressFollowUpHistory &&
      terminalReason === "reply_finished" &&
      sendSessionId &&
      openSessionIdRef.current === sendSessionId
    ) {
      const followHistory = addressFollowUpHistory;
      const followPlan = sceneFollowUp;
      const followSpeakerId = directorFollowSpeakerId;
      queueMicrotask(() => {
        if (openSessionIdRef.current !== sendSessionId) return;
        handleSendMessageRef.current?.({
          text: "",
          history: followHistory,
          ...(followSpeakerId ? { directorSpeakerId: followSpeakerId } : {}),
          // #763: the next queued speaker of the server plan.
          ...(followPlan ? { scenePlan: followPlan } : {}),
        });
      });
    }
    if (sceneReplan && sendSessionId && openSessionIdRef.current === sendSessionId) {
      const replan = sceneReplan;
      setTimeout(() => {
        if (openSessionIdRef.current !== sendSessionId) return;
        handleSendMessageRef.current?.(replan);
      }, 0);
    }
    };
  handleSendMessageRef.current = handleSendMessage;

  // Stable-identity handlers for memoized children (Story Feed, composer).
  const stableSendMessage = useStableCallback(handleSendMessage);
  const stableComposerSend = useStableCallback(handleComposerSend);
  const stableAnalyzeNow = useStableCallback(analyzeNow);
  const stableApplyEvent = useStableCallback(handleApplyEvent);
  const stableLoadInventory = useStableCallback(loadInventory);
  const bumpPdfRevision = useCallback(() => setPdfRevision((n) => n + 1), []);

  useEffect(() => {
    if (!activeSession?.id || composerBusy) return;
    if (hiddenThread.spokeFirst.current) return;
    const ret = hiddenThread.consumeReturn();
    if (!ret.speakFirst && !hiddenThread.hidden.jack_in.speak_first) return;
    hiddenThread.spokeFirst.current = true;
    handleSendMessage("");
    // Anima speaks first after jack-out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id, hiddenThread.hidden.jack_in.speak_first]);

  const cancelHeldOutgoing = () => {
    const sid = activeSession?.id;
    const held = sid ? gateRef.current.snapshot().heldBySession[sid] : null;
    if (!sid || !held) return;
    gateRef.current.cancel(sid, held.id);
    busyRetryTokenRef.current += 1;
    syncGate();
  };

  const heldForThread = activeSession?.id ? gateSnap.heldBySession[activeSession.id] : null;

  const openCueSessionId = activeSession?.id || null;
  const emotionCuesValue = useMemo(() => {
    if (!emotionsEnabled) return EMOTION_CUES_OFF;
    const prefix = `${openCueSessionId}:`;
    const reunionIds = reunionKeys.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    return { enabled: true, cueFor: (id) => shownCue(cueState, id), reunionIds };
  }, [emotionsEnabled, cueState, reunionKeys, openCueSessionId]);

  // #763: scene header rows and the view context (flag off -> OFF value).
  const sceneParticipantIds = activeSession
    ? activeSession.mode === "group"
      ? (activeSession.group_character_ids || []).map(String)
      : activeSession.character_id
        ? [String(activeSession.character_id)]
        : []
    : [];
  const sceneRows =
    situational.enabled && situational.scene
      ? castRows(situational.scene, {
          participantIds: sceneParticipantIds,
          roster: characters,
          aspectName: getAspectName,
        })
      : [];
  const sceneRowsKey = sceneRows.map((r) => `${r.id}:${r.name}:${r.presence}:${r.reach}`).join("|");
  const sceneMentionCandidates = useMemo(
    () => (sceneRowsKey ? sceneRows : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sceneRowsKey],
  );
  const sceneViewValue = useMemo(() => {
    if (!situational.enabled || !situational.scene) return SITUATIONAL_SCENE_OFF;
    return {
      enabled: true,
      narrator: situational.scene.narrator,
      nameOf: (id) => castDisplayName(String(id), characters, getAspectName),
    };
  }, [situational.enabled, situational.scene, characters]);

  return (
    <SituationalSceneContext.Provider value={sceneViewValue}>
    <EmotionCuesContext.Provider value={emotionCuesValue}>
    <div className="app-page-fill flex flex-col w-full overflow-hidden bg-background scanline relative" style={{ minHeight: 0, paddingBottom: "0" }}>
      <ChatBackground theme={bgTheme} imageUrl={bgTheme === "custom" ? bgImage : null} />

      {/* Desktop Sidebar — hidden to use mobile layout everywhere */}
      <div className="hidden">
        <Sidebar
          sessions={sessions}
          activeSessionId={sessionId}
          onNewSession={handleNewSession}
          onDeleteSession={handleDeleteSession}
          mode={mode}
          onModeChange={setMode}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed(prev => !prev)}
          hasMore={hasMoreSessions}
          currentPage={sessionsPage}
          onNextPage={nextSessionsPage}
          onPrevPage={prevSessionsPage}
        />
      </div>

      {/* Session list overlay — available on the hub and inside a thread */}
      {showMobileMenu && (
        <motion.div
          initial={{ x: "-100%" }}
          animate={{ x: 0 }}
          exit={{ x: "-100%" }}
          className="fixed inset-0 z-[9998] flex h-app-viewport"
          style={{ top: 0, left: 0, right: 0, height: "var(--app-height, 100dvh)" }}
        >
          <motion.div
            className="flex-shrink-0 flex flex-col h-app-viewport"
            style={{ width: "min(280px, 85vw)", height: "var(--app-height, 100dvh)", background: "rgb(2,6,10)", borderRight: "1px solid rgba(0,229,229,0.2)" }}
          >
            <Sidebar
              sessions={sessions}
              activeSessionId={sessionId}
              onNewSession={handleNewSession}
              onDeleteSession={handleDeleteSession}
              mode={mode}
              onModeChange={setMode}
              onNavigate={() => setShowMobileMenu(false)}
              hasMore={hasMoreSessions}
              currentPage={sessionsPage}
              onNextPage={nextSessionsPage}
              onPrevPage={prevSessionsPage}
            />
          </motion.div>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} style={{ flex: 1, background: "rgba(0,0,0,0.6)" }} onClick={() => setShowMobileMenu(false)} />
        </motion.div>
      )}

      {/* Main Area */}
      <main className="flex-1 flex flex-col relative overflow-hidden min-w-0">
        {activeSession ? (
          <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {/* Desktop header toolbar */}
            <ChatToolbarSection
              activeSession={activeSession}
              characters={characters}
              currentMood={currentMood}
              companionSpeaking={isCompanionSpeaking}
              actExpression={actExpression}
              moodIntensity={companionAffect?.intensity}
              characterEmotions={characterEmotions}
              replying={isLoading}
              inventoryItems={inventoryItems}
              serenity={serenity}
              showMentalLine={showMentalLine}
              isReadingStory={isReadingStory}
              isPlaying={isPlaying} setIsPlaying={setIsPlaying}
              volume={volume} setVolume={setVolume}
              intensity={intensity} currentSoundscape={currentSoundscape}
              tts={tts} elTTS={elTTS} emotionalTTS={emotionalTTS}
              onShowInventory={() => setShowInventory(true)}
              onToggleMentalLine={() => setShowMentalLine(!showMentalLine)}
              onReadStory={handleReadStory}
              onStopReadingStory={handleStopReadingStory}
              onShowImageGen={() =>
                PHOTO_STUDIO_ENABLED && activeSession?.mode === "solo" && activeSession?.character_id
                  ? setShowPhotoStudio(true)
                  : setShowImageGen(true)
              }
              onShowEditModal={() => setShowEditModal(true)}
              onToggleDeepMode={handleToggleDeepMode}
              onToggleStoryMode={
                isTherapySession(
                  activeSession,
                  authUser,
                  characters.find((c) => c.id === activeSession?.character_id),
                )
                  ? undefined
                  : handleToggleStoryMode
              }
              storyModeOn={storyModeEnabled(activeSession)}
              onOpenRecap={() => openRecap(activeSession.id)}
              onSelectBranch={handleSelectBranch}
              onCreateBranch={() => setShowCreateBranch(true)}
              onShowExport={() => setShowExportArchive(true)}
              onAvatarClick={setBioCharacter}
              llmProvider={llmProvider}
              llmBrand={llmBrand}
              onOpenStage={presenceCast.length > 0 ? openPresenceStage : undefined}
              onOpenHistory={() => setShowMobileMenu(true)}
            />
            {activeSession?.mode === "solo" && activeSession?.character_id && (
              <TalkResonanceSection
                characterId={activeSession.character_id}
                conversationId={activeSession.id}
                resonance={resonance}
                refreshKey={isLoading ? null : activeSession.messages?.length || 0}
                liveSynchroStrength={companionAffect?.synchro_strength ?? null}
                livePulseHeat={livePulseHeat}
              />
            )}
            {situational.enabled && situational.scene && (
              <ScenePanel
                scene={situational.scene}
                rows={sceneRows}
                onPatch={(partial) => situational.patch(activeSession.id, partial)}
              />
            )}
            {isTherapySession(
              activeSession,
              authUser,
              characters.find((c) => c.id === activeSession?.character_id),
            ) && (
              <TherapySessionBanner
                characterName={characters.find((c) => c.id === activeSession?.character_id)?.name}
                country={authUser?.settings?.user_profile?.country}
                topic={activeSession?.therapy_topic}
                crisis={detectTherapyCrisis(
                  [...(activeSession.messages || [])]
                    .reverse()
                    .find((m) => m.role === "user")?.content,
                )}
              />
            )}
            {activeSession?.mode === "solo" &&
              characters.find(c => c.id === activeSession?.character_id)?._isAnima &&
              !isTherapySession(
                activeSession,
                authUser,
                characters.find((c) => c.id === activeSession?.character_id),
              ) && (
              <div className="px-3 py-2 border-b border-primary/10 bg-black/40 backdrop-blur-sm">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-primary/40">Present</span>
                  {activeAspects.map((id) => {
                    const m = ASPECT_META.find(a => a.id === id);
                    if (!m) return null;
                    return (
                      <span key={id} className="font-mono text-[10px] px-2 py-0.5 rounded-full border flex items-center gap-1"
                        style={{ borderColor: `${m.accent}66`, color: m.accent }}>
                        <span>{m.glyph}</span>{m.name}
                      </span>
                    );
                  })}
                  <button
                    onClick={() => setShowAspectPicker(v => !v)}
                    className="ml-auto font-mono text-[10px] uppercase tracking-[0.15em] px-2.5 py-1 rounded-full border border-primary/30 text-primary/70 hover:text-primary hover:border-primary/60 transition-colors"
                  >
                    {showAspectPicker ? "Close" : activeAspects.length > 1 ? "Lover Matrix ✦" : "+ Invite Aspect"}
                  </button>
                </div>
                {showAspectPicker && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {ASPECT_META.map((m) => {
                      const on = activeAspects.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          onClick={() => toggleAspect(m.id)}
                          title={m.essence}
                          className={`font-mono text-[11px] px-3 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 ${on ? "bg-primary/10" : "opacity-60 hover:opacity-100"}`}
                          style={{ borderColor: on ? m.accent : "rgba(255,255,255,0.12)", color: on ? m.accent : undefined }}
                        >
                          <span>{m.glyph}</span>
                          <span>{m.name}</span>
                          {on && <span className="text-[9px]">●</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                {activeAspects.length > 1 && (
                  <p className="mt-1.5 font-mono text-[9px] text-primary/30 leading-relaxed">
                    Multiple aspects share this thread — they respond to you and to each other. Emotional &amp; psychological presence only.
                  </p>
                )}
              </div>
            )}
            <div ref={scrollContainerRef} className={`flex-1 overflow-y-auto p-2 sm:p-4 md:p-6 space-y-2 sm:space-y-4 min-h-0 relative ${presenceCast.length > 0 ? "lg:pr-56 xl:pr-64" : ""}`} data-no-swipe data-scroll-preserve style={{ WebkitOverflowScrolling: 'touch' }}>
              <GoToTopButton containerRef={scrollContainerRef} />
              <ChatWidgetsArea
                activeSession={widgetSession}
                characters={characters}
                narrativeArcs={narrativeArcs}
                arcsLoading={arcsLoading}
                worldStateEvents={worldStateEvents}
                worldElements={worldElements}
                eventSuggestions={eventSuggestions}
                analyzingNarrative={analyzingNarrative}
                characterEvolutions={characterEvolutions}
                characterEmotions={characterEmotions}
                insights={insights}
                insightsLoading={insightsLoading}
                relationships={relationships}
                currentLocationContext={currentLocationContext}
                inventoryItems={inventoryItems}
                loreEntries={loreEntries}
                calendar={calendar}
                pulseHeadlines={pulseHeadlines}
                atmosphericDesc={atmosphericDesc}
                loadingAtmosphere={loadingAtmosphere}
                generatedContent={generatedContent}
                worldEvent={worldEvent}
                analyzeNow={stableAnalyzeNow}
                handleSendMessage={stableSendMessage}
                handleApplyEvent={stableApplyEvent}
                loadInventory={stableLoadInventory}
                setCharacterEvolutions={setCharacterEvolutions}
                setActiveSession={setActiveSession}
                setPulseHeadlines={setPulseHeadlines}
                setGeneratedContent={setGeneratedContent}
                setWorldEvent={setWorldEvent}
              />

              {/* World widget area add-on (inside scrollable message feed) */}
              <div className="w-full" aria-live="polite">
                {activeSession?.mode === "solo" && activeSession?.character_id && (
                  <div className="px-3 py-2 border border-primary/10 bg-black/35 backdrop-blur-sm rounded-lg">
                    <div className="font-mono text-[9px] uppercase tracking-[0.25em] text-primary/40">Thread Signal</div>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span className="font-mono text-[11px] text-primary/75">
                        Resonance: {Math.round(resonance.value)}%
                      </span>
                      <MoodWhyPanel
                        affect={companionAffect}
                        fallbackMood={currentMood}
                        name={characters.find((c) => c.id === activeSession?.character_id)?.name}
                        characterId={activeSession?.character_id || null}
                      />
                    </div>
                  </div>
                )}
              </div>
              {(!activeSession.messages || activeSession.messages.length === 0) && (
                <div className="text-center py-8">
                  <p className="font-mono text-[9px] sm:text-xs text-primary/25 tracking-[0.3em] uppercase">
                    // Begin transmission
                  </p>
                </div>
              )}
              <InteractiveCalendarWidget
                calendar={calendar}
                onAdvanceDay={async (days) => {
                  const res = await animaClient.functions.invoke("updateInGameCalendar", {
                    session_id: activeSession.id,
                    days_passed: days,
                  });
                  if (res?.data?.calendar) {
                    setCalendar(res.data.calendar);
                  }
                }}
              />

              <NarrativeDivergencePanel
                paths={divergentPaths}
                loading={pathsLoading}
                isVisible={showPaths && activeSession.mode === 'solo'}
                onSelectPath={async (path) => {
                  const directive = await handleSelectPath(path);
                  handleSendMessage(directive);
                }}
              />
              {aiNotices.filter((notice) => notice.placement !== "repeat").map((notice) => (
                <SystemDisclosure key={notice.id} tone="info" testId="ai-companion-notice" />
              ))}
              <MessageList
                key={activeSession.id}
                messages={activeSession.messages}
                session={activeSession}
                characters={characters}
                characterMemories={characterMemories}
                loreLinks={loreLinks}
                onLoadOlder={loadOlderMessages}
                scrollContainerRef={scrollContainerRef}
                onRewindToMessage={handleRewindToMessage}
                onSpeak={speakMessage}
                onEditMessage={handleEditMessage}
                onDeleteMessage={handleDeleteMessage}
                onRegenerateMessage={handleRegenerateMessage}
                onSwitchSibling={REPLY_SIBLINGS_ENABLED ? handleSwitchSibling : undefined}
                onReactToMessage={REACTIONS_ENABLED ? handleReactToMessage : undefined}
                actionsDisabled={replyActionsDisabled}
                onAvatarClick={setBioCharacter}
                onRateMessage={async (index, rating, betterReply, extra) => {
                  const payload = buildRatingPayload({
                    session: activeSession,
                    messages: activeSession.messages,
                    characters,
                    index,
                    rating,
                    betterReply,
                    note: extra?.note,
                  });
                  if (!payload) return;
                  await animaApi.ratings.rate(payload);
                  // Keep the pressed thumb when the list re-renders or pages.
                  setActiveSession((prev) => {
                    if (!prev || prev.id !== payload.session_id) return prev;
                    const list = Array.isArray(prev.messages) ? prev.messages : [];
                    const at = list.findIndex(
                      (m, i) => m?.role === "assistant" && messageRatingId(m, prev.id, i) === payload.message_id,
                    );
                    if (at < 0) return prev;
                    const messages = list.slice();
                    messages[at] = { ...messages[at], my_rating: rating };
                    return { ...prev, messages };
                  });
                  // "Correct her": re-render this reply in her voice, guided by the correction.
                  if (extra?.rerender && rating === -1 && (payload.better_reply || payload.note)) {
                    await regenerateMessageFlow(index, {
                      confirm,
                      activeSession,
                      isLoading: () => replyActionsDisabledRef.current,
                      setActiveSession,
                      sendMessage: handleSendMessage,
                      skipConfirm: true,
                      correction: {
                        original: payload.reply,
                        better: payload.better_reply || null,
                        note: payload.note || null,
                      },
                    });
                  }
                }}
                onTeachMessage={
                  modelTutor.isSteward
                    ? (index, subMessage, part) =>
                        setTeachTarget(
                          buildTeachTarget({
                            session: activeSession,
                            messages: activeSession.messages,
                            index,
                            subMessage,
                            part,
                          }),
                        )
                    : undefined
                }
              />
              {TOOLS_UI_ENABLED && (
                <ToolActionsTray
                  actions={toolActions.actions}
                  onConfirm={(id) => void toolActions.decide(id, "confirm")}
                  onDeny={(id) => void toolActions.decide(id, "deny")}
                  onStop={(id) => void toolActions.stop(id)}
                  onStopAll={() => void toolActions.stopAll()}
                  onPreview={toolActions.preview}
                  server={toolActions.server}
                />
              )}
              {aiNotices.filter((notice) => notice.placement === "repeat").map((notice) => (
                <SystemDisclosure key={notice.id} tone="info" testId="ai-companion-notice" />
              ))}
              
              {/* Render quest detection messages inline */}
              <AnimatePresence>
                {questManager.detectedQuests.map((quest, idx) => (
                  <QuestDetectionMessage
                    key={`quest-${idx}`}
                    quest={quest}
                    onAccept={questManager.handleAcceptQuest}
                    onReject={questManager.handleRejectQuest}
                  />
                ))}
              </AnimatePresence>
              {heldForThread ? (
                <HeldOutgoingBubble text={heldForThread.text} onCancel={cancelHeldOutgoing} />
              ) : null}
              <JumpToLatestChip
                visible={stick.hasUnseen}
                streaming={composerBusy}
                onJump={stick.jumpToLatest}
              />
              <div ref={messagesEndRef} className="mb-4 lg:mb-2" />
            </div>
            {/*
              Chat composer (in-flow, not position:fixed). The shell is
              `h-screen-safe` / `--app-height` = visualViewport.height while
              the keyboard is open, and `.app-shell-main` already reserves
              `--tab-bar-height` (bar + home indicator) when it is closed, so
              this row sits flush above the tab bar. Do not add keyboard
              height, 100vh, `--tab-bar-height`, or extra safe-area padding
              here — that was the black gap above the tab bar (and the old
              bar covering the text box). `--tab-bar-height` and
              `--safe-bottom` go to 0 while `html[data-keyboard-open]`.

              lg+ Memory Recall is tall. Keep it in a scrollable extras
              region so ChatInput stays pinned at the bottom of the padded
              column instead of sliding under HOME / CHAT / BOARD / MAP /
              MORE. `flex-shrink-0` on this whole stack was that overflow.
            */}
            <div className="flex min-h-0 flex-col border-t border-primary/10 bg-black/60 sm:pt-0 pt-3" data-testid="chat-composer">
              <div className="min-h-0 space-y-2 overflow-y-auto" data-testid="chat-composer-extras">
                {/* Narrative Choices - Horizontal */}
                {choices.length > 0 && activeSession.mode === "solo" && (
                  <NarrativeChoicesPanel
                    choices={choices}
                    loading={composerBusy}
                    onSelectChoice={handleChoiceMade}
                    sessionId={activeSession.id}
                  />
                )}

                {hiddenThread.gate.offer && !hiddenThread.hidden.jack_in.live ? (
                  <JackInOfferChip
                    entityName={hiddenThread.entity?.name}
                    disabled={isLoading}
                    onAccept={() => {
                      const live = hiddenThread.acceptJackIn();
                      const animaId = threadAnima?.id || "";
                      const sessionPart = activeSession?.id ? `&session=${activeSession.id}` : "";
                      navigate(`/net-battle?anima=${animaId}${sessionPart}&entity=${encodeURIComponent(live.entity?.name || "Halo.Vrs")}`);
                    }}
                  />
                ) : null}
                {hiddenThread.hidden.jack_in.live ? (
                  <JackInOfferChip
                    entityName={hiddenThread.hidden.jack_in.entity?.name}
                    disabled={isLoading}
                    onAccept={() => {
                      const animaId = threadAnima?.id || "";
                      const sessionPart = activeSession?.id ? `&session=${activeSession.id}` : "";
                      navigate(`/net-battle?anima=${animaId}${sessionPart}`);
                    }}
                  />
                ) : null}
                <ChatInputControls
                  onVoiceClick={() => setShowVoiceInput(true)}
                  onContinue={() => handleSendMessage("")}
                  onNarratorExposition={handleNarratorExposition}
                  isLoading={turnControlsLocked}
                  sessionMode={activeSession?.mode}
                  activeCharacter={activeSession.mode === "solo" ? characters.find(c => c.id === activeSession.character_id) : null}
                  onSend={handleSendMessage}
                />
                {activeSession.mode === "solo" && activeSession.character_id && (
                  <QuickActionChips
                    onSelect={(directive) => handleSendMessage(directive)}
                    disabled={turnControlsLocked}
                  />
                )}
                {activeSession.mode === "solo" && activeSession.character_id && (
                  <ResponseSuggestions
                    sessionId={activeSession.id}
                    characterId={activeSession.character_id}
                    recentMessages={activeSession.messages || []}
                    characterEmotions={characterEmotions}
                    onSelectSuggestion={(text) => handleSendMessage(text)}
                    disabled={turnControlsLocked}
                  />
                )}
                {activeSession.mode === "solo" && activeSession.character_id && (
                  <div className="hidden lg:block px-2 pb-1">
                    <MemoryRecallPanel
                      characterId={activeSession.character_id}
                      sessionId={activeSession.id}
                      onMemoriesInjected={setInjectedMemories}
                    />
                  </div>
                )}
              </div>
              <div className="flex-shrink-0" data-testid="chat-input-slot">
                <ChatPdfBar sessionId={activeSession.id} revision={pdfRevision} />
                {showPhotoStudio && activeSession.mode === "solo" && activeSession.character_id && (() => {
                  const photoChar = characters.find((c) => c.id === activeSession.character_id);
                  if (!photoChar) return null;
                  return (
                    <Suspense fallback={null}>
                      <InlinePhotoComposer
                        character={photoChar}
                        sessionId={activeSession.id}
                        onClose={() => setShowPhotoStudio(false)}
                        onShare={async ({ url, imageId, prompt, characterId }) => {
                          await appendAmbientMessage({
                            appendMessage: animaClient.messages.append,
                            sessionId: activeSession.id,
                            message: {
                              role: "assistant",
                              content: prompt ? `*shares a photo: ${String(prompt).slice(0, 180)}*` : "*shares a photo*",
                              character_name: photoChar.name || "Companion",
                              attachments: [{ type: "image", url, name: "Photo", photo_id: imageId, character_id: characterId }],
                              timestamp: new Date().toISOString(),
                            },
                            setActiveSession,
                          });
                          track("image_generated", {
                            source: "photo_studio",
                            is_anima: Boolean(photoChar._isAnima),
                            session_mode: activeSession.mode || "solo",
                          });
                        }}
                      />
                    </Suspense>
                  );
                })()}
                {activeSession.mode === "solo" && activeSession.character_id && (() => {
                  const voiceChar = characters.find((c) => c.id === activeSession.character_id);
                  if (!voiceChar) return null;
                  return (
                    <Suspense fallback={null}>
                      <VoiceLauncher
                        character={voiceChar}
                        sessionId={activeSession.id}
                        onPhoto={async ({ url, imageId, prompt, characterId }) => {
                          await appendAmbientMessage({
                            appendMessage: animaClient.messages.append,
                            sessionId: activeSession.id,
                            message: {
                              role: "assistant",
                              content: prompt ? `*shares a photo: ${String(prompt).slice(0, 180)}*` : "*shares a photo*",
                              character_name: voiceChar.name || "Companion",
                              attachments: [{ type: "image", url, name: "Photo", photo_id: imageId, character_id: characterId }],
                              timestamp: new Date().toISOString(),
                            },
                            setActiveSession,
                          }).catch(() => {});
                          track("image_generated", { source: "voice_tool", is_anima: Boolean(voiceChar._isAnima), session_mode: "solo" });
                        }}
                      />
                    </Suspense>
                  );
                })()}
                {RICH_PRESENCE_ENABLED && (() => {
                  const soloName = activeSession.mode === "group"
                    ? ""
                    : characters.find((c) => c.id === activeSession.character_id)?.name;
                  const presence = describePresence({
                    messages: activeSession.messages,
                    replying: composerBusy,
                    homeModel: homeModelState,
                    deviceOnline,
                    name: soloName,
                  });
                  return isHomeOfflineKind(presence.kind) ? (
                    <HomeModelOfflineStrip
                      presence={presence}
                      onCheckAgain={presence.kind === "home_offline" ? () => checkHomeModel({ force: true }) : undefined}
                    />
                  ) : null;
                })()}
                <WebSearchToggle
                  status={searchStatus}
                  busy={searchBusy || composerBusy}
                  onSearch={(q) => runSearchTurn(q)}
                  saveAsMemory={searchSaveAsMemory}
                  onSaveChange={setSearchSaveAsMemory}
                />
                {LOCAL_VOICE_ENABLED && (
                  <Suspense fallback={null}>
                    <LocalVoiceBar
                      voice={localVoice}
                      characterId={
                        activeSession.character_id ||
                        (activeSession.group_character_ids || [])[0] ||
                        null
                      }
                      companionName={characters.find((c) => c.id === activeSession.character_id)?.name}
                      onTranscript={(text) => stableComposerSend(text)}
                      disabled={composerBusy}
                    />
                  </Suspense>
                )}
                <ChatInput
                  key={activeSession.id}
                  onSend={stableComposerSend}
                  isLoading={composerBusy}
                  composeWhileBusy
                  disabled={false}
                  allowEmpty={activeSession?.mode === "group" || activeSession?.mode === "solo"}
                  sessionId={activeSession.id}
                  onPdfStored={bumpPdfRevision}
                  restoreDraft={
                    composerRestore?.sessionId === activeSession.id ? composerRestore : null
                  }
                  onRestoreDraftApplied={handleHeldDraftRestored}
                  onRestoredDraftSettled={handleRestoredDraftSettled}
                  mentionCandidates={sceneMentionCandidates}
                />
              </div>
            </div>
          </div>
        ) : sessionId && sessionLoad.status === "loading" ? (
          <ChatSkeleton label="Opening conversation..." header={false} />
        ) : sessionId && sessionLoad.status === "missing" ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="font-mono text-sm text-primary/70">
              This conversation could not be found.
            </p>
            <button
              type="button"
              onClick={handleNewSession}
              className="font-mono text-[10px] tracking-widest uppercase text-primary border border-primary/30 px-4 py-2 hover:bg-primary/10"
            >
              Initialize Session
            </button>
          </div>
        ) : sessionId && sessionLoad.status === "error" ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="font-mono text-sm text-primary/70">
              Couldn&apos;t open this conversation.
            </p>
            {sessionLoad.message ? (
              <p className="font-mono text-[10px] text-primary/40 max-w-md">
                {sessionLoad.message}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setSessionLoadNonce((n) => n + 1)}
                className="font-mono text-[10px] tracking-widest uppercase text-primary border border-primary/30 px-4 py-2 hover:bg-primary/10"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={handleNewSession}
                className="font-mono text-[10px] tracking-widest uppercase text-primary/70 border border-primary/20 px-4 py-2 hover:bg-primary/10"
              >
                Initialize Session
              </button>
            </div>
          </div>
        ) : (
          <WelcomeScreen
            onNewSession={handleNewSession}
            mode={mode}
            sessions={sessions}
            characters={characters}
            onOpenHistory={() => setShowMobileMenu(true)}
          />
        )}
      </main>

      {showInventory && activeSession?.character_id && (
        <Suspense fallback={null}>
          <InventoryDrawer
            characterId={activeSession.character_id}
            characterName={characters.find(c => c.id === activeSession.character_id)?.name || "Character"}
            recentMessages={activeSession?.messages?.slice(-10) || []}
            onClose={() => { setShowInventory(false); loadInventory(activeSession.character_id); }}
          />
        </Suspense>
      )}

      <CharacterBioSheet
        character={bioCharacter}
        open={!!bioCharacter}
        onClose={() => setBioCharacter(null)}
      />

      <DeferredMount when={teachTarget}>
        <TeachDialog target={teachTarget} onClose={() => setTeachTarget(null)} />
      </DeferredMount>

      <DeferredMount when={showExportModal}>
        <DataExportModal
          isOpen={showExportModal}
          onClose={() => setShowExportModal(false)}
          session={activeSession}
        />
      </DeferredMount>

      <DeferredMount when={showSummary}>
        <DailySummaryModal
          summary={summary}
          dayInfo={calendar ? { season: calendar.current_season, day_of_season: calendar.day_of_season } : null}
          isOpen={showSummary}
          onClose={closeSummary}
        />
      </DeferredMount>

      {showModal && (
        <Suspense fallback={null}>
          <NewSessionModal
            mode={mode}
            onClose={() => setShowModal(false)}
            onCreate={handleCreateSession}
          />
        </Suspense>
      )}

      <DeferredMount when={showRecap}>
        <SessionRecapModal
          isOpen={showRecap}
          sessionId={recapSessionId}
          onClose={closeRecap}
        />
      </DeferredMount>

      <DeferredMount when={showMentalLine}>
        <MentalLine
          isOpen={showMentalLine}
          onClose={() => setShowMentalLine(false)}
          onSendThought={handleMentalLineThought}
          serenity={serenity}
          loading={mentalLineLoading}
        />
      </DeferredMount>

      <DeferredMount when={showEditModal}>
        <SessionEditModal
          isOpen={showEditModal}
          onClose={() => setShowEditModal(false)}
          session={activeSession}
          onSave={handleSaveSettings}
          saving={savingSettings}
        />
      </DeferredMount>

      <DeferredMount when={voiceChatOpen}>
        <VoiceChatMode
          isOpen={voiceChatOpen}
          onClose={() => setVoiceChatOpen(false)}
          character={activeSession?.character_id ? characters.find((c) => c.id === activeSession.character_id) : null}
          onUserMessage={async (text, speakCallback) => {
            await handleSendMessage(text);
            // Wait a moment for the response to be generated, then speak it
            if (speakCallback && activeSession?.character_id) {
              setTimeout(() => {
                const activeChar = characters.find((c) => c.id === activeSession.character_id);
                const lastMsg = activeSession?.messages?.[activeSession.messages.length - 1];
                if (lastMsg && lastMsg.role === "assistant" && activeChar) {
                  speakCallback(lastMsg.content, activeChar.name);
                }
              }, 500);
            }
          }}
          isLoading={composerBusy}
        />
      </DeferredMount>

      <DeferredMount when={showCreateBranch}>
        <CreateBranchModal
          isOpen={showCreateBranch}
          onClose={() => setShowCreateBranch(false)}
          onCreateBranch={handleCreateBranch}
          loading={creatingBranch}
        />
      </DeferredMount>

      <DeferredMount when={showImageGen}>
        <ImageGenerationModal
          isOpen={showImageGen}
          onClose={() => setShowImageGen(false)}
          characterName={
            activeSession?.mode === "solo"
              ? characters.find((c) => c.id === activeSession.character_id)?.name
              : "Serenity"
          }
          onImageGenerated={async (url, promptText) => {
            if (!activeSession?.id || !url) return;
            const speaker =
              (activeSession.mode === "solo" &&
                characters.find((c) => c.id === activeSession.character_id)) ||
              serenity;
            let persisted = url;
            if (typeof url === "string" && url.startsWith("data:")) {
              try {
                persisted = await uploadDataUrl(url);
              } catch {
                persisted = url;
              }
            }
            await appendAmbientMessage({
              appendMessage: animaClient.messages.append,
              sessionId: activeSession.id,
              message: {
                role: "assistant",
                content: promptText
                  ? `*shares a vision: ${String(promptText).slice(0, 180)}*`
                  : "*shares an image*",
                character_name: speaker?.name || "Serenity",
                attachments: [{ type: "image", url: persisted, name: "Generated scene" }],
                timestamp: new Date().toISOString(),
              },
              setActiveSession,
            });
            track("image_generated", {
              source: "modal",
              is_anima: Boolean(speaker?._isAnima),
              session_mode: activeSession.mode || "solo",
            });
          }}
        />
      </DeferredMount>

      <DeferredMount when={showExportArchive}>
        <ExportArchiveModal
          isOpen={showExportArchive}
          onClose={() => setShowExportArchive(false)}
          session={activeSession}
        />
      </DeferredMount>

      <VoiceInputPanel
        isOpen={showVoiceInput}
        onClose={() => setShowVoiceInput(false)}
        onSubmit={(text) => {
          handleSendMessage(text);
          setShowVoiceInput(false);
        }}
        isLoading={turnControlsLocked}
      />

      {/* Character Presence Panel - Show who's around */}
      {currentLocationContext && (
        <CharacterPresencePanel
          sessionId={activeSession?.id}
          currentLocation={currentLocationContext}
          sessionCharacters={
            activeSession?.mode === "solo"
              ? characters.filter(c => c.id === activeSession.character_id)
              : characters.filter(c => activeSession?.group_character_ids?.includes(c.id))
          }
          characterEmotions={characterEmotions}
        />
      )}

      {/* Living full-body presence — desktop rail */}
      {presenceCast.length > 0 && !immersive && (
        <motion.div
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 20 }}
          className="hidden lg:flex absolute right-0 top-0 h-full flex-col items-center justify-center gap-3 pr-2 py-6 pointer-events-none z-30"
        >
          <div className="pointer-events-auto flex flex-col items-center gap-2 max-h-full overflow-y-auto">
            <Suspense fallback={null}>
            {presenceCast.slice(0, 4).map((character) => {
              const em = characterEmotions[character.id] || {};
              const isLead = character.id === (presenceLeadId || presenceCast[0]?.id);
              return (
                <LivingPresence
                  key={character.id}
                  character={character}
                  emotion={em.emotion || activeCharEmotion?.emotion || "calm"}
                  intensity={em.intensity ?? activeCharEmotion?.intensity ?? 5}
                  resonance={resonance.value}
                  speaking={isCompanionSpeaking && isLead}
                  thinking={composerBusy && isLead}
                  highlighted={isLead}
                  size={presenceCast.length > 1 ? 200 : 320}
                  onExpand={openPresenceStage}
                />
              );
            })}
            </Suspense>
            <button
              type="button"
              onClick={openPresenceStage}
              className="font-mono text-[9px] tracking-[0.25em] uppercase text-primary/60 hover:text-primary border border-primary/30 hover:border-primary/60 rounded px-3 py-1 transition-colors"
            >
              ⛶ Stage
            </button>
          </div>
        </motion.div>
      )}

      {presenceCast.length > 0 && !immersive && (
        <button
          type="button"
          onClick={openPresenceStage}
          className="lg:hidden fixed right-3 z-40 font-mono text-[9px] tracking-[0.22em] uppercase text-primary border border-primary/40 bg-black/70 backdrop-blur-md rounded px-3 py-2 shadow-lg shadow-cyan-900/40"
          style={{ bottom: "calc(var(--tab-bar-height, 56px) + 0.5rem)" }}
        >
          ⛶ Stage
        </button>
      )}

      {immersive ? (
        <Suspense fallback={null}>
      <LivingPresenceStage
        open={Boolean(immersive)}
        onClose={() => setImmersive(false)}
        cast={presenceCast}
        characterEmotions={characterEmotions}
        resonance={resonance}
        speaking={isCompanionSpeaking}
        thinking={composerBusy}
        messages={activeSession?.messages}
        onSend={(text) => handleSendMessage(text)}
        isLoading={turnControlsLocked}
      />
        </Suspense>
      ) : null}
    </div>
    </EmotionCuesContext.Provider>
    </SituationalSceneContext.Provider>
  );
}
