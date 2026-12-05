/**
 * Errand Desk (Cyberworld): pure helpers for handing an Anima a web errand
 * and for the extra review step before anything that changes the world.
 *
 * Rule from docs/tools-guardrails.md: only an explicit chat command or button
 * on a user turn may start a tool. So the desk never starts an errand itself.
 * It writes the command (for example `/read <url>`) into the chat box with the
 * chosen companion, and the person sends it there. The desk then shows the
 * action log and lets the person confirm, say no, or stop.
 */
import { isConfirmableTool, TERMINAL_EVENTS, type ToolAction } from "@/lib/tools/toolFrames";
import { dreamJournalChatPath } from "@/lib/dreamJournal";

export type ErrandKind = "read" | "search" | "webhook" | "browse";

export interface ErrandKindInfo {
  id: ErrandKind;
  label: string;
  hint: string;
  /** True when the server will always ask before it runs (webhook, browser). */
  changes: boolean;
  /**
   * GUESS: `/browse` is not a command any server serves yet. The browser tool
   * exists in the schema (and is confirmable), but its chat command name is a
   * placeholder until the errands server picks one.
   */
  guess?: boolean;
}

export const ERRAND_KINDS: readonly ErrandKindInfo[] = [
  { id: "read", label: "Read a page", hint: "Your Anima reads one web page and tells you what it says.", changes: false },
  { id: "search", label: "Look something up", hint: "Your Anima searches the web and cites what it found.", changes: false },
  { id: "webhook", label: "Run a saved webhook", hint: "Sends to a webhook you set up in Settings. You confirm first.", changes: true },
  {
    id: "browse",
    label: "Do something on a site",
    hint: "Fill a form, book or buy. Nothing is submitted or paid until you confirm.",
    changes: true,
    guess: true,
  },
];

export const ERRAND_KIND_BY_ID: Record<ErrandKind, ErrandKindInfo> = Object.fromEntries(ERRAND_KINDS.map((k) => [k.id, k])) as Record<
  ErrandKind,
  ErrandKindInfo
>;

export interface ErrandFields {
  url?: string;
  query?: string;
  name?: string;
  note?: string;
}

export type ErrandCommand = { ok: true; command: string } | { ok: false; reason: string };

/** The chat prefill keeps 500 characters (consumeComposePrefill), so stay under it. */
export const MAX_COMMAND_LENGTH = 480;

function oneLine(s: string | undefined): string {
  return String(s ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** http(s) only, no credentials in the URL. */
export function errandUrl(raw: string | undefined): string | null {
  const s = oneLine(raw);
  if (!s) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Build the chat command for an errand, or say what is missing. */
export function buildErrandCommand(kind: ErrandKind, fields: ErrandFields): ErrandCommand {
  let command: string;
  switch (kind) {
    case "read": {
      const url = errandUrl(fields.url);
      if (!url) return { ok: false, reason: "Add a web address that starts with http or https." };
      command = `/read ${url}`;
      break;
    }
    case "search": {
      const q = oneLine(fields.query);
      if (!q) return { ok: false, reason: "Say what to look up." };
      command = `/search ${q}`;
      break;
    }
    case "webhook": {
      const name = oneLine(fields.name);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) return { ok: false, reason: "Use the webhook's saved name (letters, numbers, - or _)." };
      const note = oneLine(fields.note);
      command = note ? `/webhook ${name} ${note}` : `/webhook ${name}`;
      break;
    }
    case "browse": {
      const url = errandUrl(fields.url);
      if (!url) return { ok: false, reason: "Add the site's web address." };
      const note = oneLine(fields.note);
      if (!note) return { ok: false, reason: "Say what your Anima should do there." };
      command = `/browse ${url} ${note}`;
      break;
    }
    default:
      return { ok: false, reason: "Pick an errand." };
  }
  if (command.length > MAX_COMMAND_LENGTH) return { ok: false, reason: "That's too long for one errand. Shorten the note." };
  return { ok: true, command };
}

/**
 * Where "Hand to <Anima>" goes: that companion's own chat, with the command
 * waiting in the box. Never sent from here. A session id is required, since
 * the bare /chat page would put the command in whatever chat opens next.
 */
export function errandChatPath(command: string, characterId: string, sessionId: string): string {
  return dreamJournalChatPath({ sessionId, characterId, prompt: command });
}

// ── The review step before Confirm ─────────────────────────────────────────

export type ReviewKind = "purchase" | "change";

export interface ConfirmReview {
  kind: ReviewKind;
  title: string;
  /** What the person is agreeing to, one fact per line. */
  lines: string[];
  /** Text next to the tick box that unlocks Confirm. */
  approveLabel: string;
  /** Set when Confirm must stay locked whatever the person ticks. */
  blocked: string | null;
}

export function formatAmount(amount: number, currency: string | null | undefined): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(amount);
  } catch {
    return `${amount} ${currency || ""}`.trim();
  }
}

/** A three-letter ISO 4217 code that Intl knows. */
export function isCurrencyCode(raw: string | null | undefined): raw is string {
  const code = String(raw ?? "").trim();
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try {
    new Intl.NumberFormat("en", { style: "currency", currency: code });
    return true;
  } catch {
    return false;
  }
}

/** A purchase, by kind or by carrying an amount. Either way it gets the money wording. */
export function isPurchase(action: ToolAction): boolean {
  const c = action.confirmation;
  if (!c) return false;
  return c.action_kind === "purchase" || c.amount != null;
}

/**
 * Every confirmable errand changes something outside Anima (sends, submits or
 * pays), so each one gets a second, explicit "yes" at the desk: the person
 * reads the exact request and ticks a box before Confirm unlocks. A purchase
 * with no amount is never confirmable from the desk.
 */
export function confirmReview(action: ToolAction, now = Date.now()): ConfirmReview | null {
  const c = action.confirmation;
  if (!c || action.event !== "confirmation_required" || !isConfirmableTool(action.tool)) return null;
  const purchase = isPurchase(action);
  const target = c.target || "an unnamed site";
  const verb = c.action_kind.replace(/_/g, " ") || "submit";
  const lines: string[] = [];
  lines.push(`Where: ${target}`);
  if (c.payload_summary) lines.push(`What gets sent: ${c.payload_summary}`);
  let blocked: string | null = null;
  let approveLabel: string;
  if (purchase) {
    if (c.amount == null || !Number.isFinite(c.amount) || c.amount < 0) {
      blocked = "This purchase has no amount, so it can't be confirmed. Say no and ask again.";
      approveLabel = "I approve this purchase";
    } else if (!isCurrencyCode(c.currency)) {
      // Never guess the currency of a payment.
      blocked = "This purchase doesn't say which currency it's in, so it can't be confirmed. Say no and ask again.";
      approveLabel = "I approve this purchase";
    } else {
      const money = formatAmount(c.amount, c.currency);
      lines.push(`Amount: ${money}`);
      approveLabel = `I approve paying ${money} to ${target}`;
    }
  } else {
    approveLabel = `I approve this ${verb} to ${target}`;
  }
  const exp = Date.parse(c.expires_at);
  if (!Number.isFinite(exp)) blocked = "This request has no valid expiry, so it can't be confirmed. Say no and ask again.";
  else if (exp <= now) blocked = "This request expired. Ask again if you still want it.";
  return {
    kind: purchase ? "purchase" : "change",
    title: purchase ? "Confirm purchase" : `Confirm ${verb}`,
    lines,
    approveLabel,
    blocked,
  };
}

// ── Log ordering ───────────────────────────────────────────────────────────

/** Waiting-for-you first, then running, then finished; newest first within each. */
export function sortErrandLog(actions: readonly ToolAction[], order: readonly string[]): ToolAction[] {
  const pos = new Map(order.map((id, i) => [id, i]));
  const rank = (a: ToolAction) => (a.event === "confirmation_required" ? 0 : TERMINAL_EVENTS.has(a.event) ? 2 : 1);
  return [...actions].sort((a, b) => rank(a) - rank(b) || (pos.get(a.action_id) ?? 1e9) - (pos.get(b.action_id) ?? 1e9));
}
