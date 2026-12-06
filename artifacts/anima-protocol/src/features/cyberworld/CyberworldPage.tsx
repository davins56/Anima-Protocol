/**
 * /cyberworld — explorable Battle Network-style cyberspace made of areas of
 * the net: the hub plaza (one "homepage" per Anima, linked by glowing data
 * paths) plus portal-linked areas such as the Errand Desk and the Data Bazaar.
 * Areas are data (./layout, ./areas), collision/routing is pure
 * (./collision), residents come from the companion store with a demo fallback.
 * HUD: minimap (./Minimap) and procedural ambience with a persisted mute.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { animaClient } from "@/api/animaClient";
import { companionLookHref, updateCompanionRecord } from "@/lib/listPersonalAnimas";
import { GLHost } from "./gl/GLHost";
import { areaById, buildWorld, travel } from "./areas";
import { homeZoneId, type Area, type Portal, type Vec2, type WorldAnima } from "./layout";
import Minimap from "./Minimap";
import { clearTalking, markTalking } from "./residentTalk";
import { useCyberworldAnimas } from "./useCyberworldAnimas";
import { useCyberworldAudio } from "./useCyberworldAudio";
import type { MoveInput, PlayerTelemetry, SceneCommands } from "./CyberworldScene";
import { ACTIONS, type ActionId } from "./explore/actions";
import { biomeTint, BIOMES } from "./explore/biomes";
import { companionLine, systemLine } from "./explore/companion";
import { ActionBar, InspectCard, LocationExplainer, LogPanel, RegionChip, SpeechBubble } from "./explore/ExploreHud";
import { useJourneys } from "./journey/useJourneys";
import { useExploration } from "./explore/useExploration";
import { cosmeticsOf, give, giftName, SHOP_BY_ID } from "./market/economy";
import { MarketPanel } from "./market/MarketPanel";
import { ErrandDesk } from "./errands/ErrandDesk";
import { useActiveErrands } from "./errands/useActiveErrands";
import { useGamepadButtons } from "./input/useGamepadButtons";
import type { Progress } from "./explore/progress";
import { useRegionContext } from "./explore/useRegionContext";
import { NetHudFrame } from "@/components/hud/NetHud";
import { useCharacterVessel } from "@/hooks/useCharacterVessel";
import { PerfOverlay, usePerfSession } from "./perf/PerfOverlay";

const CyberworldScene = lazy(() => import("./CyberworldScene"));

const DPAD: ReadonlyArray<readonly [string, string, MoveInput]> = [
  ["▲", "col-start-2", { x: 0, z: 1 }],
  ["◀", "col-start-1 row-start-2", { x: -1, z: 0 }],
  ["▶", "col-start-3 row-start-2", { x: 1, z: 0 }],
  ["▼", "col-start-2 row-start-3", { x: 0, z: -1 }],
];

export default function CyberworldPage() {
  const navigate = useNavigate();
  const { animas, source } = useCyberworldAnimas();
  const world = useMemo(() => buildWorld(animas), [animas]);
  // Current area + where we arrived (null = that area's own spawn).
  // `?area=sprawl` (any area id) starts there instead of the plaza; unknown ids fall back to the plaza.
  const [params] = useSearchParams();
  const [visit, setVisit] = useState<{ areaId: string; spawn: Vec2 | null }>(() => {
    const asked = params.get("area");
    return { areaId: asked && areaById(world, asked) ? asked : world.start, spawn: null };
  });
  const area = areaById(world, visit.areaId) ?? world.areas[0];
  // Streamed areas (Neon Sprawl): the scene reports the loaded districts so the minimap can show them.
  const [streamed, setStreamed] = useState<Area | null>(null);
  const mapArea = streamed && streamed.id === area.id ? streamed : area;
  const spawn = visit.spawn ?? area.spawn;
  const [nearId, setNearId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const touchMove = useRef<MoveInput>({ x: 0, z: 0 });
  // Touch RUN toggle (Shift on a keyboard).
  const touchRun = useRef(false);
  const [running, setRunning] = useState(false);
  const telemetry = useRef<PlayerTelemetry>({ x: spawn[0], z: spawn[1], heading: Math.PI, moving: false });
  const commands = useRef<SceneCommands>({ walkTo: null });
  const { muted, toggleMuted, sfx } = useCyberworldAudio();
  const glTierName = useRef("webgl2");
  const areaIdRef = useRef(area.id);
  areaIdRef.current = area.id;
  const perf = usePerfSession({ tier: () => glTierName.current, area: () => areaIdRef.current });

  // ── Exploration: real-world region → daily data nodes, actions, progress.
  const { region, status: regionStatus, choice, enableLocation, chooseTimezone } = useRegionContext();
  const [companionId, setCompanionId] = useState<string | null>(null);
  const companion = useMemo(() => animas.find((a) => a.id === companionId) ?? null, [animas, companionId]);
  // A companion with a realistic body can be played: you walk / run as her vessel.
  const { vessel: companionVessel } = useCharacterVessel(companion && !companion.mock ? companion.id : null);
  const canEmbody = companionVessel?.config.model.kind === "human";
  const [embody, setEmbody] = useState(false);
  const playerVessel = embody && canEmbody ? companionVessel.config : null;
  const explore = useExploration({ area, region, telemetry, commands, hasCompanion: animas.length > 0 });
  const [explainerOpen, setExplainerOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [marketOpen, setMarketOpen] = useState(false);
  const [deskOpen, setDeskOpen] = useState(false);
  const [bubble, setBubble] = useState<{ text: string; speaker?: string; color: string } | null>(null);
  const pendingScan = useRef(false);
  const tint = useMemo(() => biomeTint(region.biome, region.timeOfDay), [region.biome, region.timeOfDay]);
  const { state: exploreState, scan, collect, inspect, closeInspect, jack } = explore;

  // ── Journeys: residents travel on purpose (motives → destination → activity), on- and off-screen.
  const errands = useActiveErrands();
  // Residents walk the streamed districts while the player is in the Sprawl.
  const liveArea = useRef<Area | null>(null);
  liveArea.current = streamed && streamed.id === area.id ? streamed : null;
  const { travellers, views: journeyViews, gift: giveToTraveller } = useJourneys({ world, animas, areaId: area.id, dayKey: region.dayKey, telemetry, companionId, errands, liveArea });
  const areaLabels = useMemo(() => Object.fromEntries(world.areas.map((a) => [a.id, a.label])), [world]);
  const thoughts = useMemo(() => Object.fromEntries(journeyViews.map((v) => [v.id, v.thought])), [journeyViews]);

  const near: WorldAnima | null = useMemo(() => animas.find((a) => a.id === nearId) ?? null, [animas, nearId]);
  // Home zone lives in the hub even when the companion is met elsewhere on a journey.
  const nearZone = near ? world.areas.flatMap((a) => a.zones).find((z) => z.id === homeZoneId(near.id)) : null;
  const nearStatus = near ? journeyViews.find((v) => v.id === near.id)?.status : null;

  // ── Data Bazaar: cosmetics on the player navi; gifts go to the companion you're with (or the one beside you).
  const cosmetics = cosmeticsOf(exploreState.progress);
  const playerStyle = useMemo(
    () => ({ visor: SHOP_BY_ID[cosmetics.equipped.visor ?? ""]?.color, trail: SHOP_BY_ID[cosmetics.equipped.trail ?? ""]?.color }),
    [cosmetics.equipped.visor, cosmetics.equipped.trail],
  );
  const giftTarget = companion ?? near;
  const { setProgress } = explore;
  const onGift = useCallback(
    (itemId: string) => {
      if (!giftTarget) return;
      const r = give(exploreState.progress, itemId);
      if (!r.ok) return;
      setProgress(r.progress);
      const itemName = giftName(itemId);
      giveToTraveller(giftTarget.id, { itemId, itemName, areaId: area.id, strength: r.strength });
      sfx.collect(1);
      setBubble({ text: `For me? ${itemName}… thank you. ♡`, speaker: giftTarget.name, color: giftTarget.color || "#F472B6" });
    },
    [giftTarget, exploreState.progress, setProgress, giveToTraveller, area.id, sfx],
  );
  const onMarketChange = useCallback(
    (progress: Progress, message: string) => {
      setProgress(progress);
      sfx.blip();
      setToast(message);
    },
    [setProgress, sfx],
  );

  useEffect(() => {
    if (nearId) sfx.near();
  }, [nearId, sfx]);

  // Lines in flight end with the page, so a quick return never shows a mouth moving without its voice.
  useEffect(() => clearTalking, []);

  // Residents "speak" in 3D when a new thought appears or they turn to greet you: heard from where they stand.
  const lastThought = useRef<Record<string, string | null>>({});
  const greeting = useRef<Set<string>>(new Set());
  useEffect(() => {
    const p = telemetry.current;
    const ear = { x: p.x, z: p.z, fx: p.view?.x ?? -1, fz: p.view?.z ?? -1 };
    for (const v of journeyViews) {
      const newThought = !!v.thought && v.thought !== lastThought.current[v.id];
      lastThought.current[v.id] = v.thought;
      const greets = v.mode === "greet";
      const newGreet = greets && !greeting.current.has(v.id);
      if (greets) greeting.current.add(v.id);
      else greeting.current.delete(v.id);
      if (v.areaId === area.id && (newThought || newGreet)) {
        const line = v.thought ?? "hello there";
        if (sfx.voice(v.id, { x: v.pos[0], z: v.pos[1] }, ear, line)) markTalking(v.id, line, performance.now());
      }
    }
  }, [journeyViews, area.id, telemetry, sfx]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(t);
  }, [toast]);

  const onPortal = useCallback(
    (portal: Portal) => {
      const hop = travel(world, portal);
      if (!hop) return;
      sfx.portal();
      setNearId(null);
      setVisit({ areaId: hop.area.id, spawn: hop.spawn });
      setToast(`Jacked into ${hop.area.label}`);
    },
    [world, sfx],
  );

  const onPick = useCallback(
    (point: Vec2) => {
      sfx.blip();
      commands.current.walkTo = point;
    },
    [sfx],
  );
  const onStep = useCallback(() => sfx.step(), [sfx]);

  // Same flow as Animas → Talk: make this companion the active one, then open chat.
  const talk = useCallback(
    async (anima: WorldAnima) => {
      if (anima.mock || !anima.record || busy) return;
      setBusy(true);
      try {
        const me = await animaClient.auth.me().catch(() => null);
        if (me?.email && anima.record.assigned_user !== me.email) {
          await updateCompanionRecord(anima.record, { assigned_user: me.email });
        }
      } finally {
        setBusy(false);
      }
      navigate("/chat");
    },
    [busy, navigate],
  );

  // Feedback for each explore event: sound + companion (or system) line.
  useEffect(() => {
    const ev = exploreState.last;
    if (!ev) return;
    if (ev.type === "scan") sfx.scan();
    else if (ev.type === "collect") sfx.collect(explore.rarityTier[ev.loot.rarity]);
    else sfx.blip();
    const said = companion ? companionLine(companion.name, ev, region) : null;
    const text = said ?? systemLine(ev);
    if (text) setBubble({ text, speaker: said && companion ? companion.name : undefined, color: said ? companion?.color || "#F472B6" : BIOMES[region.biome].accent });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exploreState.last]);

  useEffect(() => {
    if (!bubble) return;
    const t = setTimeout(() => setBubble(null), 3800);
    return () => clearTimeout(t);
  }, [bubble]);

  const finishExplainer = useCallback(
    (pick: "geo" | "timezone" | null) => {
      if (pick === "geo") enableLocation();
      else if (pick === "timezone") chooseTimezone();
      setExplainerOpen(false);
      if (pendingScan.current) {
        pendingScan.current = false;
        scan();
      }
    },
    [enableLocation, chooseTimezone, scan],
  );

  const runAction = useCallback(
    (id: ActionId) => {
      const av = explore.availability[id];
      if (!av.enabled) return;
      switch (id) {
        case "scan":
          if (choice === null && !pendingScan.current && regionStatus === "timezone") {
            // First scan: explain real-world sync before anything asks for location.
            pendingScan.current = true;
            setExplainerOpen(true);
            return;
          }
          scan();
          break;
        case "collect":
          collect();
          break;
        case "inspect":
          // At the Bazaar vendor terminal, Inspect opens the market instead;
          // at the Errand Desk terminal it opens the desk.
          if (explore.nearVendor) {
            sfx.blip();
            setDeskOpen(false);
            setMarketOpen(true);
          } else if (explore.nearDesk) {
            sfx.blip();
            setMarketOpen(false);
            setDeskOpen(true);
          } else inspect();
          break;
        case "jack":
          sfx.blip();
          jack();
          break;
        case "accompany": {
          sfx.blip();
          if (companionId) {
            setBubble({ text: `${companion?.name ?? "Your Anima"} heads home.`, color: "#F472B6" });
            setCompanionId(null);
          } else {
            const pick = near ?? animas[0];
            if (!pick) return;
            setCompanionId(pick.id);
            setBubble({ text: `I'm with you. Let's see what the ${BIOMES[region.biome].label} hides.`, speaker: pick.name, color: pick.color || "#F472B6" });
          }
          break;
        }
        case "log":
          sfx.blip();
          setLogOpen((o) => !o);
          break;
      }
    },
    [explore.availability, explore.nearVendor, explore.nearDesk, choice, regionStatus, scan, collect, inspect, jack, sfx, companionId, companion, near, animas, region.biome],
  );

  // Action-bar shortcut by key code; keyboard and gamepad buttons both land here (WASD stays movement).
  const pressCode = useCallback(
    (code: string): boolean => {
      if (code === "Escape") {
        setLogOpen(false);
        setMarketOpen(false);
        setDeskOpen(false);
        closeInspect();
        if (explainerOpen) finishExplainer(null);
        return false;
      }
      if (explainerOpen || marketOpen || deskOpen) return false;
      const a = ACTIONS.find((x) => x.code === code);
      if (!a || (logOpen && a.id !== "log")) return false;
      runAction(a.id);
      return true;
    },
    [runAction, logOpen, marketOpen, deskOpen, explainerOpen, finishExplainer, closeInspect],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.repeat || (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable))) return;
      if (pressCode(e.code)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pressCode]);
  useGamepadButtons(pressCode);

  const press = (v: MoveInput) => () => {
    touchMove.current = v;
  };
  const release = () => {
    touchMove.current = { x: 0, z: 0 };
  };

  return (
    // data-no-swipe: walking, orbiting and the d-pad are drags, so the app-wide
    // swipe-back / swipe-home gesture must not fire anywhere in the world.
    <div className="relative flex-1 min-h-0 flex flex-col bg-black text-foreground" data-net-hud="cyberworld" data-no-swipe>
      <div className="relative flex-1 min-h-[60vh]">
        <GLHost>
          {(gl) => {
            glTierName.current = gl.tier.name;
            return (
            <Suspense fallback={<div className="absolute inset-0 grid place-items-center font-mono text-xs text-cyan-300/60">Jacking in…</div>}>
              <CyberworldScene
                area={area}
                onStreamedArea={setStreamed}
                spawn={spawn}
                animas={animas}
                touchMove={touchMove}
                touchRun={touchRun}
                playerVessel={playerVessel}
                telemetry={telemetry}
                commands={commands}
                onPortal={onPortal}
                onStep={onStep}
                nearAnimaId={nearId}
                onNearChange={setNearId}
                tint={tint}
                nodes={explore.sceneNodes}
                scanPulseAt={exploreState.last?.type === "scan" ? exploreState.last.at : 0}
                companion={companion}
                travellers={travellers}
                thoughts={thoughts}
                playerStyle={playerStyle}
                glTier={gl.tier}
                onGLLost={gl.onLost}
                perf={perf.shared}
              />
            </Suspense>
            );
          }}
        </GLHost>
        {perf.open && <PerfOverlay shared={perf.shared} className="absolute bottom-[172px] right-2 z-20 sm:bottom-auto sm:right-2 sm:top-[16.5rem]" />}
        <NetHudFrame surface="cyberworld" detail={area.label} />

        <div className="pointer-events-none absolute top-2 left-2 right-2 flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest">
          <button type="button" onClick={() => navigate(-1)} className="pointer-events-auto border border-cyan-300/40 bg-black/60 px-2 py-1.5 text-cyan-200">
            ✕ Jack out
          </button>
          <span className="truncate" style={{ color: area.theme.accent }}>
            Cyberworld · {area.label}
          </span>
          <span className="ml-auto hidden text-muted-foreground sm:inline">
            {source === "store" ? `${animas.length} resident${animas.length === 1 ? "" : "s"}` : source === "loading" ? "syncing residents…" : "demo residents"}
          </span>
          {canEmbody && companion && (
            <button
              type="button"
              onClick={() => {
                sfx.blip();
                setEmbody((v) => !v);
              }}
              aria-pressed={embody}
              title={embody ? "Back to your navi" : `Walk and run as ${companion.name}'s vessel`}
              className="pointer-events-auto ml-auto border border-pink-300/50 bg-black/60 px-2 py-1.5 text-pink-200 sm:ml-0"
            >
              {embody ? "◇ Navi" : `◆ Play as ${companion.name}`}
            </button>
          )}
          <button
            type="button"
            onClick={toggleMuted}
            aria-pressed={!muted}
            aria-label={muted ? "Unmute ambience" : "Mute ambience"}
            className="pointer-events-auto ml-auto border border-cyan-300/40 bg-black/60 px-2 py-1.5 text-cyan-200 sm:ml-0"
          >
            {muted ? "♪ off" : "♪ on"}
          </button>
        </div>

        {/* Minimap: top-right under the bar, clear of the bottom-right d-pad. */}
        <Minimap
          area={mapArea}
          animas={animas}
          travellers={journeyViews}
          areaLabels={areaLabels}
          telemetry={telemetry}
          nearAnimaId={nearId}
          nodes={explore.sceneNodes}
          onPick={onPick}
          className="absolute right-2 top-11 w-[112px] sm:w-[176px]"
        />

        {toast && (
          <p data-net-hud-panel className="pointer-events-none absolute left-1/2 top-11 -translate-x-1/2 border border-cyan-300/40 bg-black/70 px-3 py-1 font-mono text-[10px] uppercase tracking-widest text-cyan-200">
            {toast}
          </p>
        )}

        <div className="pointer-events-none absolute left-2 top-11 flex max-w-[calc(100%-136px)] flex-col items-start gap-1 sm:max-w-xs">
          <RegionChip region={region} status={regionStatus} onClick={() => setExplainerOpen(true)} />
          <p className="hidden font-mono text-[9px] uppercase tracking-widest text-cyan-300/50 sm:block">
            WASD move · Shift run · click floor/map to walk · drag orbit · gates travel
          </p>
        </div>

        <SpeechBubble
          text={bubble?.text ?? null}
          speaker={bubble?.speaker}
          color={bubble?.color ?? "#00EAFF"}
          className="absolute left-2 right-[124px] top-[5.5rem] sm:bottom-[4.75rem] sm:left-1/2 sm:right-auto sm:top-auto sm:max-w-md sm:-translate-x-1/2"
        />

        <InspectCard
          lootId={exploreState.inspecting}
          progress={exploreState.progress}
          onClose={closeInspect}
          className="absolute bottom-[108px] left-3 right-[172px] z-10 sm:bottom-auto sm:left-2 sm:right-auto sm:top-28 sm:w-72"
        />

        <ActionBar
          availability={explore.availability}
          onAction={runAction}
          accompanying={!!companionId}
          className="absolute bottom-3 left-3 sm:left-1/2 sm:-translate-x-1/2"
        />

        {explore.nearVendor && !marketOpen && (
          <button
            type="button"
            onClick={() => {
              setDeskOpen(false);
              setMarketOpen(true);
            }}
            className="absolute bottom-[64px] left-3 z-10 border border-orange-300/60 bg-black/80 px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-orange-200 sm:bottom-[4.5rem] sm:left-1/2 sm:-translate-x-1/2"
          >
            ⌂ Vendor · press F to trade
          </button>
        )}
        {explore.nearDesk && !deskOpen && (
          <button
            type="button"
            onClick={() => {
              setMarketOpen(false);
              setDeskOpen(true);
            }}
            className="absolute bottom-[64px] left-3 z-10 border border-pink-300/60 bg-black/80 px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-pink-200 sm:bottom-[4.5rem] sm:left-1/2 sm:-translate-x-1/2"
            data-testid="errand-desk-open"
          >
            ✉ Errand desk · press F to open
          </button>
        )}
        <ErrandDesk open={deskOpen} animas={animas} companionId={companionId} onClose={() => setDeskOpen(false)} />
        <MarketPanel
          open={marketOpen}
          progress={exploreState.progress}
          dayKey={region.dayKey}
          giftTarget={giftTarget ? { name: giftTarget.name, color: giftTarget.color } : null}
          onChange={onMarketChange}
          onGift={onGift}
          onClose={() => setMarketOpen(false)}
        />

        <LogPanel
          open={logOpen}
          progress={exploreState.progress}
          region={region}
          onClose={() => setLogOpen(false)}
          onInspect={(id) => {
            setLogOpen(false);
            inspect(id);
          }}
        />
        <LocationExplainer
          open={explainerOpen}
          status={regionStatus}
          onGeo={() => finishExplainer("geo")}
          onTimezone={() => finishExplainer("timezone")}
          onClose={() => finishExplainer(null)}
        />

        {near && nearZone && (
          <div
            role="dialog"
            aria-label={`${near.name} homepage`}
            data-net-hud-panel
            className="absolute bottom-[108px] left-3 right-[172px] border bg-black/80 p-3 font-mono backdrop-blur-sm sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-12 sm:w-[320px] sm:-translate-x-1/2"
            style={{ borderColor: nearZone.color, boxShadow: `0 0 18px ${nearZone.color}55` }}
          >
            <p className="text-[10px] uppercase tracking-[0.3em] text-muted-foreground">Homepage</p>
            <p className="text-base tracking-widest" style={{ color: nearZone.color }} data-hud-character>
              {nearZone.label}
            </p>
            {nearStatus && <p className="mt-1 text-[11px] text-cyan-100/80" data-journey-status>{nearStatus}</p>}
            {near.mock ? (
              <div className="mt-2 space-y-2">
                <p className="text-[11px] text-muted-foreground">Demo resident. Sign in or wake a companion to move them in here.</p>
                <button type="button" onClick={() => { sfx.blip(); navigate("/animas"); }} className="min-h-[40px] w-full border border-border text-[11px] uppercase tracking-widest">
                  Meet your companions
                </button>
              </div>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    sfx.blip();
                    void talk(near);
                  }}
                  className="min-h-[40px] border text-[11px] uppercase tracking-widest disabled:opacity-50"
                  style={{ borderColor: nearZone.color, color: nearZone.color }}
                >
                  {busy ? "Linking…" : "Talk"}
                </button>
                <button type="button" onClick={() => navigate(companionLookHref(near.id))} className="min-h-[40px] border border-border text-[11px] uppercase tracking-widest">
                  Customise
                </button>
              </div>
            )}
          </div>
        )}

        {/* Touch fallback: hold-to-move d-pad (tap-to-walk also works). */}
        <div className="absolute bottom-3 right-3 grid grid-cols-3 grid-rows-3 gap-1 [@media(pointer:fine)]:hidden" aria-label="Move">
          {DPAD.map(([label, cls, v]) => (
            <button
              key={label}
              type="button"
              aria-label={`Move ${label}`}
              className={`${cls} h-12 w-12 border border-cyan-300/50 bg-black/60 font-mono text-cyan-200 active:bg-cyan-400/20`}
              onPointerDown={press(v)}
              onPointerUp={release}
              onPointerLeave={release}
              onPointerCancel={release}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            aria-label="Run"
            aria-pressed={running}
            className={`col-start-2 row-start-2 h-12 w-12 border font-mono text-[10px] uppercase tracking-widest ${running ? "border-pink-300 bg-pink-400/25 text-pink-100" : "border-cyan-300/50 bg-black/60 text-cyan-200"}`}
            onClick={() => {
              touchRun.current = !touchRun.current;
              setRunning(touchRun.current);
            }}
          >
            Run
          </button>
        </div>
      </div>
    </div>
  );
}
