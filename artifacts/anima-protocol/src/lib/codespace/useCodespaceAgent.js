// Client-side orchestrator for the agentic Codespace build loop.
//
// Supports both character companions and direct Jules API (AI Engineer).
// The backend / julesApi runs model turns with file/run/scan tool schemas and
// returns the assistant's next turn (narration + tool calls). This hook owns the
// loop: it executes requested tools against the in-browser virtual file system
// and sandbox (via caller-supplied executeTool), feeds results back, and iterates
// until the turn ends with no tool calls.

import { useRef, useState, useCallback, useEffect } from "react";
import { animaClient } from "@/api/animaClient";
import { JULES_PERSONA, executeAgentStep as executeJulesStep } from "./julesApi";
import { toCodespaceAgentCharacter } from "./companionPicker";

const MAX_STEPS = 30;

export function useCodespaceAgent({
  character,
  codingLevel,
  executeTool,
  getFiles,
  onAssistantMessage,
  onToolEvent,
  onError,
  onGoalStart,
}) {
  const [running, setRunning] = useState(false);
  // Which backend answered the latest step ({ provider, brand }), for the chat header.
  const [engine, setEngine] = useState(null);
  const stopRef = useRef(false);

  // A new companion has not answered yet, so drop the previous engine label.
  useEffect(() => { setEngine(null); }, [character?.id]);

  const stop = useCallback(() => {
    stopRef.current = true;
  }, []);

  const runGoal = useCallback(
    async (goal) => {
      if (!goal || !goal.trim()) return;
      stopRef.current = false;
      onGoalStart?.(goal);
      setRunning(true);

      const messages = [{ role: "user", content: goal.trim() }];
      const isJules = character?.id === JULES_PERSONA.id;

      try {
        for (let step = 0; step < MAX_STEPS; step += 1) {
          if (stopRef.current) {
            onAssistantMessage?.("(Build paused.)");
            break;
          }

          const currentFiles = (getFiles?.() || []).map((f) => (typeof f === "string" ? f : f.path));

          let assistant;
          if (isJules) {
            assistant = await executeJulesStep(messages, getFiles?.() || [], { mode: "debug" });
          } else {
            const res = await animaClient.functions.codespaceAgentStep.invoke({
              messages,
              character: toCodespaceAgentCharacter(character, codingLevel),
              files: currentFiles,
            });
            assistant = res && res.message;
            if (res && (res.provider || res.brand)) setEngine({ provider: res.provider || null, brand: res.brand || null });
          }

          if (!assistant) {
            onError?.("The agent couldn't respond. Try again in a moment.");
            break;
          }

          messages.push({
            role: "assistant",
            content: assistant.content || "",
            ...(assistant.tool_calls && assistant.tool_calls.length
              ? { tool_calls: assistant.tool_calls }
              : {}),
          });

          if (assistant.content && assistant.content.trim()) {
            onAssistantMessage?.(assistant.content.trim());
          }

          const calls = assistant.tool_calls || [];
          if (!calls.length) break; // turn ended with no tools => done

          for (const tc of calls) {
            if (stopRef.current) break;
            let args = {};
            try {
              args = JSON.parse(tc.function?.arguments || "{}");
            } catch {
              args = {};
            }
            const name = tc.function?.name || "unknown";
            onToolEvent?.({ status: "start", name, args });

            let out;
            try {
              out = await executeTool(name, args);
            } catch (err) {
              out = { error: err instanceof Error ? err.message : String(err) };
            }
            onToolEvent?.({ status: "done", name, args, result: out });

            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: JSON.stringify(out ?? {}).slice(0, 8000),
            });
          }
        }
      } catch (err) {
        onError?.(err instanceof Error ? err.message : String(err));
      } finally {
        setRunning(false);
        stopRef.current = false;
      }
    },
    [character, codingLevel, executeTool, getFiles, onAssistantMessage, onToolEvent, onError, onGoalStart],
  );

  return { running, runGoal, stop, engine };
}

export default useCodespaceAgent;
