// @ts-check
import { useCallback, useEffect, useRef, useState } from "react";
import { dispatchAct } from "@/lib/actTags";

/**
 * The companion's expression from ACT tags in the reply stream.
 *
 * `applyAct(act, characterId)` shows `act.expression` for `act.duration`
 * seconds, then lets the settled mood take over again. Every act (with or
 * without an expression) is also sent as the `anima:act` window event, so
 * world bodies can play the same gesture.
 *
 * @returns {{
 *   actExpression: { characterId: string | null, expression: string } | null,
 *   applyAct: (act: import("@/lib/actTags").Act, characterId?: string | null) => void,
 *   clearAct: () => void,
 * }}
 */
export function useActExpression() {
  const [actExpression, setActExpression] = useState(
    /** @type {{ characterId: string | null, expression: string } | null} */ (null),
  );
  const timerRef = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null));

  const clearTimer = () => {
    if (timerRef.current != null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  const clearAct = useCallback(() => {
    clearTimer();
    setActExpression(null);
  }, []);

  const applyAct = useCallback((act, characterId = null) => {
    if (!act) return;
    dispatchAct(act, { characterId });
    if (!act.expression) return;
    clearTimer();
    setActExpression({ characterId: characterId ?? null, expression: act.expression });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setActExpression(null);
    }, Math.round(act.duration * 1000));
  }, []);

  useEffect(() => clearTimer, []);

  return { actExpression, applyAct, clearAct };
}
