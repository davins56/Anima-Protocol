import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "test/recallLedgerWorker.test.ts",
      "test/clerkDiagnostics.test.ts",
      "test/imageUploads.test.ts",
      "test/generatedImageStorage.test.ts",
      "test/companionPhotos.test.ts",
      "test/sceneImages.test.ts",
      "test/consumeLlmStream.test.ts",
      "test/chatTelemetry.test.ts",
      "test/chatFailureTypes.sync.test.ts",
      "test/chatClientFailureRoute.test.ts",
      "test/localEnsemble.test.ts",
      "test/chatStreamError.test.ts",
      "test/localLlmWarm.test.ts",
      "test/llmWarmRoute.test.ts",
      "test/llmFailover.test.ts",
      "test/wranglerConfig.test.ts",
      "test/cronJournals.test.ts",
      "test/webPushImport.test.ts",
      "test/localLlmLive.test.ts",
      "test/localModelCatalog.test.ts",
      "test/modelRouter.test.ts",
      "test/openaiClientKey.test.ts",
      "test/openaiClientCloudHost.test.ts",
      "test/protocolUpgradeRoute.test.ts",
      "test/protocolUpgrade.test.ts",
      "test/repoCodespace.test.ts",
      "test/githubArchive.test.ts",
      "test/supermemory.test.ts",
      // Pure eval-case drift check; run by .github/workflows/llm-eval.yml,
      // which has no Postgres (the default config's setup-db needs one).
      "test/identityEvals.test.ts",
      // Pure prompt helper + client/server parity; no Postgres needed.
      "test/voiceFingerprint.test.ts",
      // Chat mind: pure ranking / parsing / guards / prompt sizing.
      "test/mindRecall.test.ts",
      // Sacred Space reward math (pure; the DB path is covered by sacredSpaceRoute.test.ts).
      "test/sacredSpaceResonance.test.ts",
      "test/synchroEngine.test.ts",
      "test/synchroDelta.test.ts",
      // Header Feeling / Level / energy per turn and quiet-time drift (pure).
      "test/companionAffect.test.ts",
      "test/companionAffectShift.test.ts",
      // Chat-turn memory_events.emotional_weight scale (0..100 intensity -> 0..1).
      "test/turnMoodWrite.test.ts",
      "test/mindFactsSummary.test.ts",
      "test/mindGuards.test.ts",
      "test/mindPrompt.test.ts",
      "test/sacredSpaceMemory.test.ts",
      "test/mindSharedFacts.test.ts",
      "test/mindIdentity.test.ts",
      // Long replies: hosted output room, Workers AI cap detection, clean ends.
      "test/replyCutoff.test.ts",
      // /openai/invoke must not use AsyncLocalStorage.enterWith (Workers lacks it).
      "test/invokeAsyncScope.test.ts",
      // Deleting a message: what the mind forgets (mocked pool).
      "test/mindForgetMessage.test.ts",
      "test/chatStyle.test.ts",
      "test/chatModeRegistry.test.ts",
      "test/promptBuilder.test.ts",
      "test/companionPromptBudget.test.ts",
      "test/safetyGates.test.ts",
      "test/intimacyEngine.test.ts",
      "test/heatIntensity.test.ts",
      "test/characterResearch.test.ts",
      "test/dialogueVariety.test.ts",
      "test/replyFormatting.test.ts",
      "test/actTags.test.ts",
      "test/turnEnd.test.ts",
      // Deepnet slice rules (#757): pure, no Postgres.
      "test/deepnetCore.test.ts",
      "test/deepnetRoute.test.ts",
      "test/toolsRoute.test.ts",
      "test/toolSchemaSql.test.ts",
      // Bot bridge: HMAC, schemas, fence, limits and the flag-gated routes (no DB).
      "test/botBridge.test.ts",
      "test/botBridgeRoute.test.ts",
      // Bug Squasher: scrubbing, fingerprints, ingest validation and routes (mocked store).
      "test/bugSquasherCore.test.ts",
      "test/bugSquasherRoute.test.ts",
    ],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30000,
  },
});
