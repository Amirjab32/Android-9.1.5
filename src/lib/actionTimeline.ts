import { gregorianToJalali } from "./shamsi";
import { markLocalModified } from "./store";

export const ACTION_TIMELINE_KEY = "focusflow_action_timeline";
export const ACTION_TIMELINE_MAX_ENTRIES = 500;
export const ACTION_TIMELINE_RETENTION_DAYS = 30;
export const ACTION_TIMELINE_RETENTION_MS = ACTION_TIMELINE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const ACTION_TIMELINE_RAPID_DEDUP_MS = 1500;

export type ActionTimelineCategory = "task" | "subtask" | "planner" | "call";

export type ActionTimelineAction =
  | "task_checked"
  | "task_unchecked"
  | "task_started"
  | "task_paused"
  | "subtask_checked"
  | "subtask_unchecked"
  | "subtask_focused"
  | "planner_timer_started"
  | "planner_timer_stopped"
  | "planner_timer_canceled"
  | "planner_slot_checked"
  | "planner_slot_unchecked"
  | "call_answered"
  | "call_snoozed"
  | "call_enter_dismiss_reason"
  | "call_cancel_dismiss_reason"
  | "call_dismiss_submitted"
  | "call_timer_started"
  | "call_timer_extended"
  | "call_timer_finished"
  | "call_step_completed"
  | "call_guided_views_entered"
  | "whitelist_app_opened";

export interface ActionTimelineEvent {
  id: string;
  timestamp: number;
  dateStr: string;
  shamsiDateTime: string;
  category: ActionTimelineCategory;
  action: ActionTimelineAction;
  targetId: string;
  title: string;
  detail?: string;
}

export interface LogActionTimelineInput {
  id?: string;
  timestamp?: number;
  now?: number;
  category: ActionTimelineCategory;
  action: ActionTimelineAction;
  targetId: string;
  title: string;
  detail?: string;
  dedupWindowMs?: number;
}

const VALID_CATEGORIES = new Set<ActionTimelineCategory>([
  "task",
  "subtask",
  "planner",
  "call",
]);

const VALID_ACTIONS = new Set<ActionTimelineAction>([
  "task_checked",
  "task_unchecked",
  "task_started",
  "task_paused",
  "subtask_checked",
  "subtask_unchecked",
  "subtask_focused",
  "planner_timer_started",
  "planner_timer_stopped",
  "planner_timer_canceled",
  "planner_slot_checked",
  "planner_slot_unchecked",
  "call_answered",
  "call_snoozed",
  "call_enter_dismiss_reason",
  "call_cancel_dismiss_reason",
  "call_dismiss_submitted",
  "call_timer_started",
  "call_timer_extended",
  "call_timer_finished",
  "call_step_completed",
  "call_guided_views_entered",
  "whitelist_app_opened",
]);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function clipText(raw: string, maxLen: number): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

let eventSeqCounter = 0;

function generateEventId(ts: number): string {
  eventSeqCounter = (eventSeqCounter + 1) % 1679616;
  const seq = eventSeqCounter.toString(36).padStart(4, "0");
  const rand = Math.random().toString(36).slice(2, 6);
  return `act_${ts.toString(36)}_${seq}_${rand}`;
}

export function formatLocalIsoDateFromMs(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatTimelineShamsiDateTime(ts: number): string {
  const d = new Date(ts);
  const [jy, jm, jd] = gregorianToJalali(d.getFullYear(), d.getMonth() + 1, d.getDate());
  return `${jy}/${pad2(jm)}/${pad2(jd)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function sanitizeActionTimelineEvent(
  raw: unknown,
  now: number = Date.now()
): ActionTimelineEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const category =
    typeof obj.category === "string" && VALID_CATEGORIES.has(obj.category as ActionTimelineCategory)
      ? (obj.category as ActionTimelineCategory)
      : null;
  const action =
    typeof obj.action === "string" && VALID_ACTIONS.has(obj.action as ActionTimelineAction)
      ? (obj.action as ActionTimelineAction)
      : null;
  if (!category || !action) return null;

  const tsNum = Number(obj.timestamp);
  if (!Number.isFinite(tsNum) || tsNum <= 0) return null;
  const timestamp = Math.round(tsNum);
  const cutoff = now - ACTION_TIMELINE_RETENTION_MS;
  if (timestamp < cutoff) return null;

  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
  if (!id) return null;

  const titleRaw = typeof obj.title === "string" ? clipText(obj.title, 120) : "";
  if (!titleRaw) return null;

  const targetId = typeof obj.targetId === "string" ? obj.targetId.trim() : "";
  const dateStr =
    typeof obj.dateStr === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateStr.trim())
      ? obj.dateStr.trim()
      : formatLocalIsoDateFromMs(timestamp);
  const shamsiDateTime =
    typeof obj.shamsiDateTime === "string" && obj.shamsiDateTime.trim()
      ? obj.shamsiDateTime.trim()
      : formatTimelineShamsiDateTime(timestamp);
  const detail =
    typeof obj.detail === "string" && obj.detail.trim()
      ? clipText(obj.detail, 180)
      : undefined;

  return {
    id,
    timestamp,
    dateStr,
    shamsiDateTime,
    category,
    action,
    targetId,
    title: titleRaw,
    ...(detail ? { detail } : {}),
  };
}

export function sanitizeActionTimelineEvents(
  raw: unknown,
  now: number = Date.now()
): ActionTimelineEvent[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, ActionTimelineEvent>();

  for (const item of raw) {
    const clean = sanitizeActionTimelineEvent(item, now);
    if (!clean) continue;
    const prev = byId.get(clean.id);
    if (!prev || clean.timestamp > prev.timestamp) {
      byId.set(clean.id, clean);
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, ACTION_TIMELINE_MAX_ENTRIES);
}

export function mergeActionTimelineEvents(
  localRaw: unknown,
  serverRaw: unknown,
  now: number = Date.now()
): ActionTimelineEvent[] {
  const combined: unknown[] = [];
  if (Array.isArray(serverRaw)) combined.push(...serverRaw);
  if (Array.isArray(localRaw)) combined.push(...localRaw);
  return sanitizeActionTimelineEvents(combined, now);
}

function readRawTimelineFromStorage(now: number = Date.now()): ActionTimelineEvent[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(ACTION_TIMELINE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return sanitizeActionTimelineEvents(parsed, now);
  } catch {
    return [];
  }
}

export const ActionTimelineStore = {
  list(now: number = Date.now()): ActionTimelineEvent[] {
    return readRawTimelineFromStorage(now);
  },

  listRecent(options?: {
    days?: number;
    limit?: number;
    now?: number;
  }): ActionTimelineEvent[] {
    const now =
      typeof options?.now === "number" && Number.isFinite(options.now)
        ? options.now
        : Date.now();
    const days =
      typeof options?.days === "number" && Number.isFinite(options.days) && options.days > 0
        ? Math.min(ACTION_TIMELINE_RETENTION_DAYS, options.days)
        : 14;
    const limit =
      typeof options?.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
        ? Math.min(ACTION_TIMELINE_MAX_ENTRIES, Math.floor(options.limit))
        : 120;
    const minTs = now - days * 24 * 60 * 60 * 1000;
    return readRawTimelineFromStorage(now)
      .filter((ev) => ev.timestamp >= minTs)
      .slice(0, limit);
  },

  log(input: LogActionTimelineInput): ActionTimelineEvent | null {
    if (typeof localStorage === "undefined") return null;
    if (!input || !VALID_CATEGORIES.has(input.category) || !VALID_ACTIONS.has(input.action)) {
      return null;
    }

    const title = clipText(String(input.title || ""), 120);
    if (!title) return null;

    const ts =
      typeof input.timestamp === "number" && Number.isFinite(input.timestamp) && input.timestamp > 0
        ? Math.round(input.timestamp)
        : Date.now();
    const refNow =
      typeof input.now === "number" && Number.isFinite(input.now) && input.now > 0
        ? Math.round(input.now)
        : Math.max(Date.now(), ts);

    const existing = readRawTimelineFromStorage(refNow);
    const explicitId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : "";
    if (explicitId && existing.some((ev) => ev.id === explicitId)) {
      return null;
    }

    const targetId = String(input.targetId || "").trim();
    const detail =
      typeof input.detail === "string" && input.detail.trim()
        ? clipText(input.detail, 180)
        : undefined;

    const dedupWindowMs =
      typeof input.dedupWindowMs === "number" && Number.isFinite(input.dedupWindowMs)
        ? Math.max(0, input.dedupWindowMs)
        : ACTION_TIMELINE_RAPID_DEDUP_MS;

    if (!explicitId && dedupWindowMs > 0) {
      const duplicate = existing.find(
        (ev) =>
          ev.category === input.category &&
          ev.action === input.action &&
          ev.targetId === targetId &&
          ev.title === title &&
          (ev.detail || "") === (detail || "") &&
          Math.abs(ev.timestamp - ts) <= dedupWindowMs
      );
      if (duplicate) {
        return null;
      }
    }

    const event: ActionTimelineEvent = {
      id: explicitId || generateEventId(ts),
      timestamp: ts,
      dateStr: formatLocalIsoDateFromMs(ts),
      shamsiDateTime: formatTimelineShamsiDateTime(ts),
      category: input.category,
      action: input.action,
      targetId,
      title,
      ...(detail ? { detail } : {}),
    };

    if (event.timestamp < refNow - ACTION_TIMELINE_RETENTION_MS) {
      return null;
    }

    const next = sanitizeActionTimelineEvents([event, ...existing], refNow);
    try {
      localStorage.setItem(ACTION_TIMELINE_KEY, JSON.stringify(next));
      markLocalModified(ACTION_TIMELINE_KEY);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("focusflow-data-changed", {
            detail: { key: ACTION_TIMELINE_KEY },
          })
        );
      }
    } catch {
      return null;
    }

    return event;
  },

  clear(): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.removeItem(ACTION_TIMELINE_KEY);
      markLocalModified(ACTION_TIMELINE_KEY);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("focusflow-data-changed", {
            detail: { key: ACTION_TIMELINE_KEY },
          })
        );
      }
    } catch {
      // ignore storage errors
    }
  },
};
