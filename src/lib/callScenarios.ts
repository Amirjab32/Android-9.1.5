import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import {
  CallScenario,
  CallScenarioStore,
  CallStep,
  Habit,
  HabitStore,
  Task,
  TaskStore,
  WeekdayIndex,
  calculateHabitStreak,
  isHabitScheduledForDate,
  markLocalModified,
} from "./store";
import { getGregorianToday, timeToMinutes } from "./shamsi";
import { isValidIsoDate } from "./postpone";
import { flushActiveSubtaskOnTaskTransition } from "./subtaskTiming";
import { ActionTimelineAction, ActionTimelineStore } from "./actionTimeline";
import {
  AppSettingsService,
  type CallRingtoneMode,
  type CallWhitelistedApp,
  normalizeCallWhitelistedApps,
} from "./appSettings";
import type {
  NativeCallLockMetadata,
  NativeCallOverlayAction,
  NativeCallStepSnapshot,
} from "./callEnforcerNative";

export function logCallTimelineEvent(params: {
  action: ActionTimelineAction;
  callId: string;
  callTitle?: string;
  stepIndex?: number;
  stepText?: string;
  timestamp?: number;
  id?: string;
  extraDetail?: string;
  isPreview?: boolean;
}): void {
  const parts: string[] = [];
  if (
    typeof params.stepIndex === "number" &&
    Number.isFinite(params.stepIndex) &&
    params.stepIndex >= 0
  ) {
    const cleanStepText = (params.stepText || "").replace(/\s+/g, " ").trim();
    const shortStep =
      cleanStepText.length > 60 ? `${cleanStepText.slice(0, 59).trimEnd()}…` : cleanStepText;
    parts.push(
      shortStep ? `مرحله ${params.stepIndex + 1}: ${shortStep}` : `مرحله ${params.stepIndex + 1}`
    );
  }
  if (params.extraDetail && params.extraDetail.trim()) {
    parts.push(params.extraDetail.trim());
  }
  if (params.isPreview) {
    parts.push("پیش‌نمایش تست");
  }
  ActionTimelineStore.log({
    ...(params.id ? { id: params.id } : {}),
    ...(typeof params.timestamp === "number" &&
    Number.isFinite(params.timestamp) &&
    params.timestamp > 0
      ? { timestamp: params.timestamp }
      : {}),
    category: "call",
    action: params.action,
    targetId: params.callId,
    title: (params.callTitle || "").trim() || "تماس اجباری",
    detail: parts.length > 0 ? parts.join(" | ") : undefined,
  });
}

export const ACTIVE_CALL_SESSION_KEY = "focusflow_active_call_session";
export const CALL_RUNTIME_META_KEY = "focusflow_call_runtime_meta";
export const CALL_REMOTE_LOCK_KEY = "focusflow_call_remote_lock";
export const PROCESSED_CALL_ACTIONS_KEY = "focusflow_processed_call_actions";
export const ACTIVE_CALL_CHANGED_EVENT = "focusflow-active-call-changed";

export type ActiveCallStepStatus =
  | "ringing"
  | "active_step"
  | "timer_running"
  | "timer_finished"
  | "guided_views"
  | "dismiss_reason";

export interface ActiveCallSession {
  callId: string;
  isPreview?: boolean;
  currentStepIndex: number;
  skippedStepIds: string[];
  stepStatus: ActiveCallStepStatus;
  timerStartedAt?: number;
  timerTargetSec?: number;
  timerElapsedSec?: number;
  timerLastWallAt?: number;
  timerElapsedRealtimeAtStart?: number;
  timerBaselineElapsedSec?: number;
  timerExtended?: boolean;
  snoozedUntil?: number;
  firedKey?: string;
  dateStr: string;
  startedAt: number;
  queue?: string[];
}

export interface CallDismissedLog {
  id: string;
  callId: string;
  callTitle: string;
  dateStr: string;
  timeStr: string;
  snoozeCount: number;
  reason: string;
  timestamp: number;
}

export interface CallRuntimeMeta {
  firedKeysByCallId: Record<string, string>;
  snoozedUntilByCallId: Record<string, number>;
  completedTodayByCallId: Record<string, string>;
  snoozeCountByCallDate?: Record<string, number>;
  dismissedLogs?: CallDismissedLog[];
}

export const DEFAULT_MAX_DAILY_DISMISSALS = 3;
export const MAX_CALL_DISMISSED_LOGS = 60;

export interface RemotePhoneCallLock {
  callId: string;
  title: string;
  stepStatus: ActiveCallStepStatus;
  dateStr: string;
  startedAt: number;
  updated_at: number;
}

export interface WebPendingPhoneCallLock {
  callId: string;
  title: string;
  reason: "active_on_phone" | "due_today";
  timeLabel?: string;
}

const EMPTY_META: CallRuntimeMeta = {
  firedKeysByCallId: {},
  snoozedUntilByCallId: {},
  completedTodayByCallId: {},
  snoozeCountByCallDate: {},
  dismissedLogs: [],
};

let preferencesWriteChain: Promise<void> = Promise.resolve();

function enqueuePreferencesWrite(op: () => Promise<void>): void {
  preferencesWriteChain = preferencesWriteChain
    .then(() => op())
    .catch(() => {
      // ignore native preference write errors
    });
}

export function isAndroidNativeCallRuntime(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

const AI_STUDIO_PREVIEW_HOST_SUFFIXES = [
  "scf.usercontent.goog",
  "usercontent.goog",
  "googleusercontent.com",
  "aistudio.google.com",
  "ai.studio",
  "run.app",
] as const;

const AI_STUDIO_EMBEDDER_DOMAINS = [
  "aistudio.google.com",
  "ai.studio",
] as const;

function matchesDomainOrSubdomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function extractNormalizedHostnameFromUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    return new URL(rawUrl.trim()).hostname.trim().toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

export function isAiStudioPreviewRuntime(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (isAndroidNativeCallRuntime()) {
    return false;
  }

  try {
    const nav = window.navigator as (Navigator & { standalone?: boolean }) | undefined;
    if (nav?.standalone === true) {
      return false;
    }
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)")?.matches
    ) {
      return false;
    }
  } catch {
    // ignore media/navigator errors
  }

  const hostname =
    typeof window.location?.hostname === "string"
      ? window.location.hostname.trim().toLowerCase().replace(/\.$/, "")
      : "";

  if (
    hostname === "studywork.amirjab32.ir" ||
    hostname.endsWith(".studywork.amirjab32.ir") ||
    hostname === "workers.dev" ||
    hostname.endsWith(".workers.dev")
  ) {
    return false;
  }

  if (
    hostname &&
    AI_STUDIO_PREVIEW_HOST_SUFFIXES.some((domain) => matchesDomainOrSubdomain(hostname, domain))
  ) {
    return true;
  }

  let isIframe = false;
  try {
    isIframe = window.self !== window.top;
  } catch {
    isIframe = true;
  }

  if (!isIframe) {
    return false;
  }

  try {
    const ancestors = window.location?.ancestorOrigins;
    if (ancestors && typeof ancestors.length === "number") {
      for (let i = 0; i < ancestors.length; i++) {
        const origin = typeof ancestors.item === "function" ? ancestors.item(i) : ancestors[i];
        const originHost = extractNormalizedHostnameFromUrl(origin);
        if (
          originHost &&
          AI_STUDIO_EMBEDDER_DOMAINS.some((domain) => matchesDomainOrSubdomain(originHost, domain))
        ) {
          return true;
        }
      }
    }
  } catch {
    // ignore ancestorOrigins errors
  }

  try {
    const referrer = typeof document !== "undefined" ? document.referrer : "";
    const referrerHost = extractNormalizedHostnameFromUrl(referrer);
    if (
      referrerHost &&
      AI_STUDIO_EMBEDDER_DOMAINS.some((domain) => matchesDomainOrSubdomain(referrerHost, domain))
    ) {
      return true;
    }
  } catch {
    // ignore document.referrer errors
  }

  return false;
}

export function formatLocalIsoDate(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatLocalHHmm(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getIsoWeekdayUtc(dateStr: string): WeekdayIndex | null {
  if (!isValidIsoDate(dateStr)) return null;
  const [y, m, d] = dateStr.split("T")[0].split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() as WeekdayIndex;
}

export function isCallScheduledForDate(
  scenario: CallScenario,
  dateStr: string,
  habits: ReadonlyArray<Habit>
): boolean {
  if (!scenario || !isValidIsoDate(dateStr)) return false;

  if (
    scenario.activate_from_date &&
    isValidIsoDate(scenario.activate_from_date) &&
    dateStr < scenario.activate_from_date
  ) {
    return false;
  }

  if (scenario.schedule_type === "daily") {
    return true;
  }

  if (scenario.schedule_type === "specific_date") {
    return Boolean(scenario.target_date && scenario.target_date === dateStr);
  }

  if (scenario.schedule_type === "weekdays") {
    const weekday = getIsoWeekdayUtc(dateStr);
    if (weekday === null) return false;
    const days = Array.isArray(scenario.weekdays) ? scenario.weekdays : [];
    return days.includes(weekday);
  }

  if (scenario.schedule_type === "habit_sync") {
    if (!scenario.linked_habit_id) return false;
    const habit = habits.find((h) => h.id === scenario.linked_habit_id);
    if (!habit) return false; // Orphan-safe
    return isHabitScheduledForDate(habit, dateStr);
  }

  return false;
}

export function isCallStepCompletedToday(
  step: CallStep,
  dateStr: string,
  tasks: ReadonlyArray<Task>,
  habits: ReadonlyArray<Habit>
): boolean {
  if (!step) return false;

  if (step.linked_habit_id) {
    const habit = habits.find((h) => h.id === step.linked_habit_id);
    if (habit && Array.isArray(habit.completed_dates) && habit.completed_dates.includes(dateStr)) {
      return true;
    }
  }

  if (step.linked_task_id) {
    const task = tasks.find((t) => t.id === step.linked_task_id);
    if (task && task.status === "done") {
      return true;
    }
  }

  return false;
}

export interface CallExecutionPlan {
  skippedStepIds: string[];
  firstPendingIndex: number;
  shouldTriggerCall: boolean;
}

export function resolveCallExecutionPlan(
  scenario: CallScenario,
  dateStr: string,
  tasks: ReadonlyArray<Task>,
  habits: ReadonlyArray<Habit>
): CallExecutionPlan {
  const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
  if (steps.length === 0) {
    return { skippedStepIds: [], firstPendingIndex: -1, shouldTriggerCall: false };
  }

  const skippedStepIds: string[] = [];
  let firstPendingIndex = -1;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (isCallStepCompletedToday(step, dateStr, tasks, habits)) {
      skippedStepIds.push(step.id);
    } else if (firstPendingIndex === -1) {
      firstPendingIndex = i;
    }
  }

  return {
    skippedStepIds,
    firstPendingIndex,
    shouldTriggerCall: firstPendingIndex !== -1,
  };
}

export function findNextPendingStepIndex(
  scenario: CallScenario,
  fromIndexExclusive: number,
  skippedStepIds: ReadonlyArray<string>,
  dateStr: string,
  tasks: ReadonlyArray<Task>,
  habits: ReadonlyArray<Habit>
): { nextIndex: number; skippedIds: string[] } {
  const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
  const nextSkipped = new Set(skippedStepIds);

  for (let i = fromIndexExclusive + 1; i < steps.length; i++) {
    const step = steps[i];
    if (nextSkipped.has(step.id)) continue;
    if (isCallStepCompletedToday(step, dateStr, tasks, habits)) {
      nextSkipped.add(step.id);
      continue;
    }
    return { nextIndex: i, skippedIds: Array.from(nextSkipped) };
  }

  return { nextIndex: -1, skippedIds: Array.from(nextSkipped) };
}

export function completeCallStepLinkedItem(
  step: CallStep,
  dateStr: string = getGregorianToday()
): { habitCompleted: boolean; taskCompleted: boolean } {
  let habitCompleted = false;
  let taskCompleted = false;

  if (!step || step.auto_complete_linked === false) {
    return { habitCompleted, taskCompleted };
  }

  if (step.linked_habit_id) {
    const habit = HabitStore.list().find((h) => h.id === step.linked_habit_id);
    if (habit) {
      const currentDates = Array.isArray(habit.completed_dates) ? habit.completed_dates : [];
      if (!currentDates.includes(dateStr)) {
        const nextDates = [...currentDates, dateStr];
        const { streakCount, lastCompletedDate } = calculateHabitStreak(nextDates, habit);
        HabitStore.update(habit.id, {
          completed_dates: nextDates,
          streakCount,
          lastCompletedDate: lastCompletedDate || undefined,
        });
        habitCompleted = true;
      }
    }
  }

  if (step.linked_task_id) {
    const task = TaskStore.list().find((t) => t.id === step.linked_task_id);
    if (task && task.status !== "done") {
      const now = Date.now();
      const subtaskPatch = flushActiveSubtaskOnTaskTransition(task, "done", now);
      let nextElapsed = task.elapsed_seconds || 0;
      let nextIntervals = task.intervals || [];
      if (task.status === "in_progress" && task.timer_started_at) {
        const elapsed = Math.max(0, Math.floor((now - task.timer_started_at) / 1000));
        nextElapsed += elapsed;
        nextIntervals = [
          ...nextIntervals,
          {
            id: Math.random().toString(36).slice(2, 11) + now.toString(36),
            started_at: task.timer_started_at,
            ended_at: now,
            elapsed_seconds: elapsed,
            status_at_end: "done",
          },
        ];
      }
      TaskStore.update(task.id, {
        ...subtaskPatch,
        status: "done",
        kanban_column: "done",
        elapsed_seconds: nextElapsed,
        timer_started_at: null,
        completed_at: now,
        intervals: nextIntervals,
      });
      taskCompleted = true;
    }
  }

  if (typeof window !== "undefined") {
    if (habitCompleted) {
      window.dispatchEvent(new CustomEvent("focusflow-habits-updated"));
    }
    if (taskCompleted) {
      window.dispatchEvent(new CustomEvent("tasks-updated"));
    }
    if (habitCompleted || taskCompleted) {
      window.dispatchEvent(
        new CustomEvent("focusflow-data-changed", {
          detail: {
            key: habitCompleted ? "focusflow_habits" : "focusflow_tasks",
          },
        })
      );
    }
  }

  return { habitCompleted, taskCompleted };
}

export function computeRemainingCallTimerSec(
  session: Pick<
    ActiveCallSession,
    | "timerStartedAt"
    | "timerTargetSec"
    | "timerElapsedSec"
    | "timerLastWallAt"
    | "timerElapsedRealtimeAtStart"
    | "timerBaselineElapsedSec"
  >,
  nowMs: number = Date.now(),
  currentElapsedRealtimeMs?: number | null
): number {
  const target = Number(session.timerTargetSec);
  if (!Number.isFinite(target) || target <= 0) {
    return 0;
  }

  const storedElapsed = Number.isFinite(Number(session.timerElapsedSec))
    ? Math.max(0, Math.floor(Number(session.timerElapsedSec)))
    : 0;

  const rtStart = Number(session.timerElapsedRealtimeAtStart);
  if (
    typeof currentElapsedRealtimeMs === "number" &&
    Number.isFinite(currentElapsedRealtimeMs) &&
    currentElapsedRealtimeMs > 0 &&
    Number.isFinite(rtStart) &&
    rtStart > 0 &&
    currentElapsedRealtimeMs >= rtStart
  ) {
    const baseline = Number.isFinite(Number(session.timerBaselineElapsedSec))
      ? Math.max(0, Math.floor(Number(session.timerBaselineElapsedSec)))
      : 0;
    const rtElapsed = baseline + Math.max(0, Math.floor((currentElapsedRealtimeMs - rtStart) / 1000));
    const elapsed = Math.max(storedElapsed, rtElapsed);
    return Math.max(0, target - elapsed);
  }

  const started = Number(session.timerStartedAt);
  if ((!Number.isFinite(started) || started <= 0) && storedElapsed <= 0) {
    return 0;
  }

  const lastWall = Number(session.timerLastWallAt);
  const anchor =
    Number.isFinite(lastWall) && lastWall > 0
      ? Math.max(Number.isFinite(started) && started > 0 ? started : 0, lastWall)
      : started;

  const deltaSec =
    Number.isFinite(anchor) && anchor > 0 && nowMs > anchor
      ? Math.floor((nowMs - anchor) / 1000)
      : 0;
  const elapsed = Math.max(0, storedElapsed + deltaSec);
  return Math.max(0, target - elapsed);
}

export function advanceCallTimerProgress(
  session: ActiveCallSession,
  nowMs: number = Date.now(),
  options?: {
    currentElapsedRealtimeMs?: number | null;
    monotonicElapsedSec?: number | null;
  }
): ActiveCallSession {
  const storedElapsed = Number.isFinite(Number(session.timerElapsedSec))
    ? Math.max(0, Math.floor(Number(session.timerElapsedSec)))
    : 0;

  let nextElapsed = storedElapsed;
  const rtNow = options?.currentElapsedRealtimeMs;
  const rtStart = Number(session.timerElapsedRealtimeAtStart);

  if (
    typeof rtNow === "number" &&
    Number.isFinite(rtNow) &&
    rtNow > 0 &&
    Number.isFinite(rtStart) &&
    rtStart > 0 &&
    rtNow >= rtStart
  ) {
    const baseline = Number.isFinite(Number(session.timerBaselineElapsedSec))
      ? Math.max(0, Math.floor(Number(session.timerBaselineElapsedSec)))
      : 0;
    const rtElapsed = baseline + Math.max(0, Math.floor((rtNow - rtStart) / 1000));
    nextElapsed = Math.max(nextElapsed, rtElapsed);
  } else if (
    typeof options?.monotonicElapsedSec === "number" &&
    Number.isFinite(options.monotonicElapsedSec) &&
    options.monotonicElapsedSec >= 0
  ) {
    nextElapsed = Math.max(nextElapsed, Math.floor(options.monotonicElapsedSec));
  } else {
    const started = Number(session.timerStartedAt);
    const lastWall = Number(session.timerLastWallAt);
    const anchor =
      Number.isFinite(lastWall) && lastWall > 0
        ? Math.max(Number.isFinite(started) && started > 0 ? started : 0, lastWall)
        : started;
    if (Number.isFinite(anchor) && anchor > 0 && nowMs > anchor) {
      nextElapsed = Math.max(nextElapsed, storedElapsed + Math.floor((nowMs - anchor) / 1000));
    }
  }

  const prevWall = Number(session.timerLastWallAt) || Number(session.timerStartedAt) || 0;
  const nextWall = Math.max(prevWall, nowMs);

  const shouldBindRealtime =
    typeof rtNow === "number" &&
    Number.isFinite(rtNow) &&
    rtNow > 0 &&
    (!Number.isFinite(rtStart) || rtStart <= 0 || rtNow < rtStart);

  return {
    ...session,
    timerElapsedSec: nextElapsed,
    timerLastWallAt: nextWall,
    ...(shouldBindRealtime
      ? {
          timerElapsedRealtimeAtStart: rtNow,
          timerBaselineElapsedSec: nextElapsed,
        }
      : {}),
  };
}

export function getCallMaxDailyDismissals(
  scenario?: Pick<CallScenario, "max_daily_dismissals"> | null
): number {
  const raw = Number(scenario?.max_daily_dismissals);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(10, Math.max(1, Math.round(raw)));
  }
  return DEFAULT_MAX_DAILY_DISMISSALS;
}

export function getCallDismissKey(callId: string, dateStr: string): string {
  return `${callId}::${dateStr}`;
}

export function getCallDismissCountForDate(
  callId: string,
  dateStr: string,
  meta?: CallRuntimeMeta
): number {
  if (!callId || !dateStr) return 0;
  const targetMeta = meta ?? getCallRuntimeMeta();
  const val = Number(targetMeta.snoozeCountByCallDate?.[getCallDismissKey(callId, dateStr)]);
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

export function countValidDismissReasonLines(reason: string): number {
  if (typeof reason !== "string" || !reason.trim()) return 0;
  return reason
    .split(/\r?\n/)
    .filter((line) => line.trim().length >= 5).length;
}

export function validateDismissReason(reason: string): {
  valid: boolean;
  validLines: number;
  totalTrimmedChars: number;
  error?: string;
} {
  const raw = typeof reason === "string" ? reason : "";
  const lines = raw.split(/\r?\n/);
  const validLines = lines.filter((line) => line.trim().length >= 5).length;
  const totalTrimmedChars = lines.reduce((sum, line) => sum + line.trim().length, 0);

  if (validLines < 3) {
    return {
      valid: false,
      validLines,
      totalTrimmedChars,
      error: "حداقل ۳ خط غیرخالی و معتبر (هر خط حداقل ۵ کاراکتر) درباره علت لغو بنویسید.",
    };
  }
  if (totalTrimmedChars < 30) {
    return {
      valid: false,
      validLines,
      totalTrimmedChars,
      error: "توضیح باید در مجموع حداقل ۳۰ کاراکتر متن واقعی داشته باشد.",
    };
  }
  return { valid: true, validLines, totalTrimmedChars };
}

function sanitizeDismissedLogsList(rawLogs: unknown): CallDismissedLog[] {
  if (!Array.isArray(rawLogs)) return [];
  const byId = new Map<string, CallDismissedLog>();
  for (const raw of rawLogs) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
    const callId = typeof obj.callId === "string" && obj.callId.trim() ? obj.callId.trim() : "";
    const dateStr = typeof obj.dateStr === "string" ? obj.dateStr.trim() : "";
    const reason = typeof obj.reason === "string" ? obj.reason.trim() : "";
    if (!id || !callId || !isValidIsoDate(dateStr) || !reason) continue;
    const ts = Number(obj.timestamp);
    const snoozeCount = Number(obj.snoozeCount);
    const entry: CallDismissedLog = {
      id,
      callId,
      callTitle:
        typeof obj.callTitle === "string" && obj.callTitle.trim()
          ? obj.callTitle.trim()
          : "تماس اجباری",
      dateStr,
      timeStr: typeof obj.timeStr === "string" && obj.timeStr.trim() ? obj.timeStr.trim() : "00:00",
      snoozeCount: Number.isFinite(snoozeCount) && snoozeCount > 0 ? Math.round(snoozeCount) : 3,
      reason,
      timestamp: Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
    };
    const prev = byId.get(id);
    if (!prev || entry.timestamp >= prev.timestamp) {
      byId.set(id, entry);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_CALL_DISMISSED_LOGS);
}

function sanitizeSnoozeCountMap(rawMap: unknown): Record<string, number> {
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return {};
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
    const num = Number(v);
    if (k && k.includes("::") && Number.isFinite(num) && num > 0) {
      result[k] = Math.floor(num);
    }
  }
  return result;
}

export function getCallRuntimeMeta(): CallRuntimeMeta {
  if (typeof localStorage === "undefined") {
    return {
      firedKeysByCallId: {},
      snoozedUntilByCallId: {},
      completedTodayByCallId: {},
      snoozeCountByCallDate: {},
      dismissedLogs: [],
    };
  }
  try {
    const raw = localStorage.getItem(CALL_RUNTIME_META_KEY);
    if (!raw) {
      return {
        firedKeysByCallId: {},
        snoozedUntilByCallId: {},
        completedTodayByCallId: {},
        snoozeCountByCallDate: {},
        dismissedLogs: [],
      };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return {
        firedKeysByCallId: {},
        snoozedUntilByCallId: {},
        completedTodayByCallId: {},
        snoozeCountByCallDate: {},
        dismissedLogs: [],
      };
    }
    return {
      firedKeysByCallId:
        parsed.firedKeysByCallId && typeof parsed.firedKeysByCallId === "object"
          ? parsed.firedKeysByCallId
          : {},
      snoozedUntilByCallId:
        parsed.snoozedUntilByCallId && typeof parsed.snoozedUntilByCallId === "object"
          ? parsed.snoozedUntilByCallId
          : {},
      completedTodayByCallId:
        parsed.completedTodayByCallId && typeof parsed.completedTodayByCallId === "object"
          ? parsed.completedTodayByCallId
          : {},
      snoozeCountByCallDate: sanitizeSnoozeCountMap(parsed.snoozeCountByCallDate),
      dismissedLogs: sanitizeDismissedLogsList(parsed.dismissedLogs),
    };
  } catch {
    return { ...EMPTY_META, snoozeCountByCallDate: {}, dismissedLogs: [] };
  }
}

export function saveCallRuntimeMeta(
  meta: CallRuntimeMeta,
  silent: boolean = false
): void {
  const serialized = JSON.stringify(meta);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(CALL_RUNTIME_META_KEY, serialized);
    } catch {
      // ignore storage errors
    }
  }
  if (Capacitor.isNativePlatform()) {
    enqueuePreferencesWrite(() =>
      Preferences.set({
        key: CALL_RUNTIME_META_KEY,
        value: serialized,
      })
    );
  }
  if (!silent) {
    markLocalModified(CALL_RUNTIME_META_KEY);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("focusflow-data-changed", {
          detail: { key: CALL_RUNTIME_META_KEY },
        })
      );
    }
  }
}

export function clearCallCompletionForDate(
  callId: string,
  dateStr: string = getGregorianToday()
): void {
  if (!callId || !isValidIsoDate(dateStr)) return;
  const meta = getCallRuntimeMeta();
  let changed = false;

  if (meta.completedTodayByCallId[callId] === dateStr) {
    delete meta.completedTodayByCallId[callId];
    changed = true;
  }

  const firedKey = meta.firedKeysByCallId[callId];
  if (
    typeof firedKey === "string" &&
    (firedKey === `morning_${dateStr}` ||
      firedKey.startsWith(`${dateStr}_`) ||
      firedKey.startsWith(`snooze_${dateStr}_`))
  ) {
    delete meta.firedKeysByCallId[callId];
    changed = true;
  }

  if (changed) {
    saveCallRuntimeMeta(meta);
  }
}

export function getRemotePhoneCallLock(): RemotePhoneCallLock | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(CALL_REMOTE_LOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const callId = typeof obj.callId === "string" ? obj.callId.trim() : "";
    const dateStr = typeof obj.dateStr === "string" ? obj.dateStr.trim() : "";
    if (!callId || !isValidIsoDate(dateStr)) return null;
    const validStatuses: ActiveCallStepStatus[] = [
      "ringing",
      "active_step",
      "timer_running",
      "timer_finished",
      "guided_views",
      "dismiss_reason",
    ];
    const stepStatus = validStatuses.includes(obj.stepStatus as ActiveCallStepStatus)
      ? (obj.stepStatus as ActiveCallStepStatus)
      : "ringing";
    return {
      callId,
      title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "تماس اجباری",
      stepStatus,
      dateStr,
      startedAt:
        typeof obj.startedAt === "number" && Number.isFinite(obj.startedAt)
          ? obj.startedAt
          : Date.now(),
      updated_at:
        typeof obj.updated_at === "number" && Number.isFinite(obj.updated_at)
          ? obj.updated_at
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export function setRemotePhoneCallLock(
  lock: RemotePhoneCallLock | null,
  silent: boolean = false
): void {
  if (typeof localStorage !== "undefined") {
    try {
      if (lock) {
        localStorage.setItem(CALL_REMOTE_LOCK_KEY, JSON.stringify(lock));
      } else {
        localStorage.removeItem(CALL_REMOTE_LOCK_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
  if (!silent) {
    markLocalModified(CALL_REMOTE_LOCK_KEY);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("focusflow-data-changed", {
          detail: { key: CALL_REMOTE_LOCK_KEY },
        })
      );
    }
  }
}

function normalizeActiveSession(raw: unknown): ActiveCallSession | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const callId = typeof obj.callId === "string" ? obj.callId.trim() : "";
  if (!callId) return null;

  const validStatuses: ActiveCallStepStatus[] = [
    "ringing",
    "active_step",
    "timer_running",
    "timer_finished",
    "guided_views",
    "dismiss_reason",
  ];
  const stepStatus = validStatuses.includes(obj.stepStatus as ActiveCallStepStatus)
    ? (obj.stepStatus as ActiveCallStepStatus)
    : "ringing";

  return {
    callId,
    ...(obj.isPreview === true ? { isPreview: true } : {}),
    currentStepIndex:
      typeof obj.currentStepIndex === "number" && Number.isFinite(obj.currentStepIndex)
        ? Math.max(0, Math.round(obj.currentStepIndex))
        : 0,
    skippedStepIds: Array.isArray(obj.skippedStepIds)
      ? obj.skippedStepIds.filter((x): x is string => typeof x === "string")
      : [],
    stepStatus,
    ...(typeof obj.timerStartedAt === "number" && Number.isFinite(obj.timerStartedAt)
      ? { timerStartedAt: obj.timerStartedAt }
      : {}),
    ...(typeof obj.timerTargetSec === "number" && Number.isFinite(obj.timerTargetSec)
      ? { timerTargetSec: obj.timerTargetSec }
      : {}),
    ...(typeof obj.timerElapsedSec === "number" &&
    Number.isFinite(obj.timerElapsedSec) &&
    obj.timerElapsedSec >= 0
      ? { timerElapsedSec: Math.floor(obj.timerElapsedSec) }
      : {}),
    ...(typeof obj.timerLastWallAt === "number" &&
    Number.isFinite(obj.timerLastWallAt) &&
    obj.timerLastWallAt > 0
      ? { timerLastWallAt: obj.timerLastWallAt }
      : {}),
    ...(typeof obj.timerElapsedRealtimeAtStart === "number" &&
    Number.isFinite(obj.timerElapsedRealtimeAtStart) &&
    obj.timerElapsedRealtimeAtStart > 0
      ? { timerElapsedRealtimeAtStart: obj.timerElapsedRealtimeAtStart }
      : {}),
    ...(typeof obj.timerBaselineElapsedSec === "number" &&
    Number.isFinite(obj.timerBaselineElapsedSec) &&
    obj.timerBaselineElapsedSec >= 0
      ? { timerBaselineElapsedSec: Math.floor(obj.timerBaselineElapsedSec) }
      : {}),
    ...(obj.timerExtended === true ? { timerExtended: true } : {}),
    ...(typeof obj.snoozedUntil === "number" && Number.isFinite(obj.snoozedUntil)
      ? { snoozedUntil: obj.snoozedUntil }
      : {}),
    ...(typeof obj.firedKey === "string" ? { firedKey: obj.firedKey } : {}),
    dateStr: typeof obj.dateStr === "string" && isValidIsoDate(obj.dateStr)
      ? obj.dateStr
      : getGregorianToday(),
    startedAt:
      typeof obj.startedAt === "number" && Number.isFinite(obj.startedAt)
        ? obj.startedAt
        : Date.now(),
    ...(Array.isArray(obj.queue)
      ? { queue: obj.queue.filter((x): x is string => typeof x === "string" && x.trim().length > 0) }
      : {}),
  };
}

function dispatchActiveCallChanged(session: ActiveCallSession | null): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ACTIVE_CALL_CHANGED_EVENT, { detail: session }));
  }
}

export function getActiveCallSessionSync(): ActiveCallSession | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(ACTIVE_CALL_SESSION_KEY);
    if (!raw) return null;
    return normalizeActiveSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveActiveCallSession(
  session: ActiveCallSession | null,
  silent: boolean = false
): void {
  const serialized = session ? JSON.stringify(session) : null;

  if (typeof localStorage !== "undefined") {
    try {
      if (serialized !== null) {
        localStorage.setItem(ACTIVE_CALL_SESSION_KEY, serialized);
      } else {
        localStorage.removeItem(ACTIVE_CALL_SESSION_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  if (Capacitor.isNativePlatform()) {
    if (serialized !== null) {
      enqueuePreferencesWrite(() =>
        Preferences.set({
          key: ACTIVE_CALL_SESSION_KEY,
          value: serialized,
        })
      );
    } else {
      enqueuePreferencesWrite(() =>
        Preferences.remove({ key: ACTIVE_CALL_SESSION_KEY })
      );
    }
  }

  if (isAndroidNativeCallRuntime()) {
    if (session && !session.isPreview && !session.snoozedUntil) {
      const existingLock = getRemotePhoneCallLock();
      const lockChanged =
        !existingLock ||
        existingLock.callId !== session.callId ||
        existingLock.stepStatus !== session.stepStatus ||
        existingLock.dateStr !== session.dateStr ||
        existingLock.startedAt !== session.startedAt;
      if (lockChanged) {
        const scenario = CallScenarioStore.get(session.callId);
        setRemotePhoneCallLock(
          {
            callId: session.callId,
            title: scenario?.title || "تماس اجباری",
            stepStatus: session.stepStatus,
            dateStr: session.dateStr,
            startedAt: session.startedAt,
            updated_at: Date.now(),
          },
          silent
        );
      }
    } else if (!session || session.snoozedUntil) {
      if (getRemotePhoneCallLock() !== null) {
        setRemotePhoneCallLock(null, silent);
      }
    }
  }

  if (!silent) {
    dispatchActiveCallChanged(session);
  }
}

export async function loadPersistedActiveCallSession(): Promise<ActiveCallSession | null> {
  if (Capacitor.isNativePlatform()) {
    try {
      const localMetaRaw =
        typeof localStorage !== "undefined" ? localStorage.getItem(CALL_RUNTIME_META_KEY) : null;
      if (!localMetaRaw) {
        const metaRes = await Preferences.get({ key: CALL_RUNTIME_META_KEY });
        if (metaRes.value && typeof localStorage !== "undefined") {
          localStorage.setItem(CALL_RUNTIME_META_KEY, metaRes.value);
        }
      }
    } catch {
      // ignore preference errors
    }
  }

  const local = getActiveCallSessionSync();
  if (local) return local;

  if (Capacitor.isNativePlatform()) {
    try {
      const res = await Preferences.get({ key: ACTIVE_CALL_SESSION_KEY });
      if (res.value) {
        const parsed = normalizeActiveSession(JSON.parse(res.value));
        if (parsed) {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(ACTIVE_CALL_SESSION_KEY, JSON.stringify(parsed));
          }
          return parsed;
        }
      }
    } catch {
      // ignore preference errors
    }
  }

  return null;
}

function isTimeFormatHHmm(value?: string): value is string {
  return typeof value === "string" && /^\d{1,2}:\d{2}$/.test(value.trim());
}

export function evaluateDueCalls(
  now: Date = new Date(),
  options?: { forceNative?: boolean }
): ActiveCallSession | null {
  if (!options?.forceNative && !isAndroidNativeCallRuntime()) {
    return null;
  }

  const nowMs = now.getTime();
  const dateStr = formatLocalIsoDate(now);
  const hhmm = formatLocalHHmm(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const scenarios = CallScenarioStore.list().filter((c) => c.enabled);
  const scenarioById = new Map(scenarios.map((c) => [c.id, c]));
  const tasks = TaskStore.list();
  const habits = HabitStore.list();
  const meta = getCallRuntimeMeta();
  let metaChanged = false;

  const existing = getActiveCallSessionSync();

  // Validate existing active call session (orphan / snooze expiry check)
  if (existing) {
    const existingScenario =
      CallScenarioStore.get(existing.callId) || scenarioById.get(existing.callId) || null;
    if (!existingScenario) {
      saveActiveCallSession(null);
      return null;
    }

    if (existing.snoozedUntil && !existing.isPreview) {
      if (nowMs >= existing.snoozedUntil) {
        const plan = resolveCallExecutionPlan(existingScenario, dateStr, tasks, habits);
        if (!plan.shouldTriggerCall) {
          meta.completedTodayByCallId[existingScenario.id] = dateStr;
          delete meta.snoozedUntilByCallId[existingScenario.id];
          saveCallRuntimeMeta(meta);
          return advanceOrClearCallQueue(existing.queue || [], dateStr, tasks, habits, meta);
        }
        const woken: ActiveCallSession = {
          ...existing,
          stepStatus: "ringing",
          currentStepIndex: plan.firstPendingIndex,
          skippedStepIds: plan.skippedStepIds,
          dateStr,
          startedAt: nowMs,
        };
        delete woken.snoozedUntil;
        delete meta.snoozedUntilByCallId[existingScenario.id];
        saveCallRuntimeMeta(meta);
        saveActiveCallSession(woken);
        return woken;
      }
      // Still snoozed -> allow checking other due calls, or return null while waiting
    } else {
      // Currently active non-snoozed session: do not interrupt, only append newly due calls to queue
      const dueNowIds: string[] = [];
      for (const sc of scenarios) {
        if (sc.id === existing.callId) continue;
        if (existing.queue?.includes(sc.id)) continue;
        const firedKey = findDueFiredKeyForScenario(sc, dateStr, hhmm, nowMin, nowMs, meta, habits);
        if (!firedKey) continue;
        const plan = resolveCallExecutionPlan(sc, dateStr, tasks, habits);
        if (!plan.shouldTriggerCall) {
          meta.firedKeysByCallId[sc.id] = firedKey;
          meta.completedTodayByCallId[sc.id] = dateStr;
          metaChanged = true;
          continue;
        }
        meta.firedKeysByCallId[sc.id] = firedKey;
        delete meta.snoozedUntilByCallId[sc.id];
        metaChanged = true;
        dueNowIds.push(sc.id);
      }

      if (dueNowIds.length > 0) {
        const updated: ActiveCallSession = {
          ...existing,
          queue: Array.from(new Set([...(existing.queue || []), ...dueNowIds])),
        };
        if (metaChanged) saveCallRuntimeMeta(meta);
        saveActiveCallSession(updated);
        return updated;
      }

      if (metaChanged) saveCallRuntimeMeta(meta);
      return existing;
    }
  }

  // No active (non-snoozed) session -> evaluate all due scenarios
  const dueScenarios: Array<{ scenario: CallScenario; firedKey: string; plan: CallExecutionPlan }> = [];
  for (const sc of scenarios) {
    if (existing?.callId === sc.id && existing.snoozedUntil && nowMs < existing.snoozedUntil) {
      continue;
    }
    const firedKey = findDueFiredKeyForScenario(sc, dateStr, hhmm, nowMin, nowMs, meta, habits);
    if (!firedKey) continue;

    const plan = resolveCallExecutionPlan(sc, dateStr, tasks, habits);
    if (!plan.shouldTriggerCall) {
      meta.firedKeysByCallId[sc.id] = firedKey;
      meta.completedTodayByCallId[sc.id] = dateStr;
      delete meta.snoozedUntilByCallId[sc.id];
      metaChanged = true;
      continue;
    }

    dueScenarios.push({ scenario: sc, firedKey, plan });
  }

  if (dueScenarios.length === 0) {
    if (metaChanged) saveCallRuntimeMeta(meta);
    return null;
  }

  for (const item of dueScenarios) {
    meta.firedKeysByCallId[item.scenario.id] = item.firedKey;
    delete meta.snoozedUntilByCallId[item.scenario.id];
  }
  saveCallRuntimeMeta(meta);

  const first = dueScenarios[0];
  const queueIds = dueScenarios.slice(1).map((d) => d.scenario.id);
  if (existing?.snoozedUntil && existing.callId !== first.scenario.id) {
    queueIds.push(existing.callId);
  }

  const nextSession: ActiveCallSession = {
    callId: first.scenario.id,
    currentStepIndex: first.plan.firstPendingIndex,
    skippedStepIds: first.plan.skippedStepIds,
    stepStatus: "ringing",
    firedKey: first.firedKey,
    dateStr,
    startedAt: nowMs,
    ...(queueIds.length > 0 ? { queue: Array.from(new Set(queueIds)) } : {}),
  };

  saveActiveCallSession(nextSession);
  return nextSession;
}

function findDueFiredKeyForScenario(
  sc: CallScenario,
  dateStr: string,
  _hhmm: string,
  nowMin: number,
  nowMs: number,
  meta: CallRuntimeMeta,
  habits: ReadonlyArray<Habit>
): string | null {
  if (!sc.enabled) return null;
  if (!isCallScheduledForDate(sc, dateStr, habits)) return null;

  const snoozeTs = meta.snoozedUntilByCallId[sc.id];
  if (typeof snoozeTs === "number" && snoozeTs > 0) {
    if (nowMs < snoozeTs) {
      return null;
    }
    return `snooze_${dateStr}_${Math.floor(snoozeTs / 60000)}`;
  }

  if (sc.trigger_mode === "morning_on_open") {
    const startMin = isTimeFormatHHmm(sc.time) ? timeToMinutes(sc.time) : 0;
    const morningKey = `morning_${dateStr}`;
    const isActivatedForDate =
      !sc.activate_from_date ||
      !isValidIsoDate(sc.activate_from_date) ||
      dateStr >= sc.activate_from_date;
    // morning_on_open must never be skipped for today unless every step is completed today
    if (
      isActivatedForDate &&
      nowMin >= startMin &&
      meta.completedTodayByCallId[sc.id] !== dateStr
    ) {
      return morningKey;
    }
    return null;
  }

  if (sc.trigger_mode === "scheduled") {
    if (!isTimeFormatHHmm(sc.time)) return null;
    const schedMin = timeToMinutes(sc.time);
    const cleanTime = sc.time.trim();
    const key = `${dateStr}_${cleanTime}`;
    if (meta.firedKeysByCallId[sc.id] === key) return null;
    // Allow 15-minute catch-up window if Android woke up slightly late
    if (nowMin >= schedMin && nowMin <= schedMin + 15) {
      return key;
    }
  }

  return null;
}

export function getWebPendingPhoneCallLock(
  now: Date = new Date()
): WebPendingPhoneCallLock | null {
  if (isAndroidNativeCallRuntime() || isAiStudioPreviewRuntime()) {
    return null;
  }

  const nowMs = now.getTime();
  const dateStr = formatLocalIsoDate(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const meta = getCallRuntimeMeta();
  const scenarios = CallScenarioStore.list().filter((c) => c.enabled);
  const tasks = TaskStore.list();
  const habits = HabitStore.list();
  const remoteLock = getRemotePhoneCallLock();

  if (
    remoteLock &&
    remoteLock.dateStr === dateStr &&
    meta.completedTodayByCallId[remoteLock.callId] !== dateStr
  ) {
    const snoozeTs = meta.snoozedUntilByCallId[remoteLock.callId];
    const isSnoozed = typeof snoozeTs === "number" && snoozeTs > nowMs;
    if (!isSnoozed) {
      const sc = scenarios.find((c) => c.id === remoteLock.callId);
      if (sc && resolveCallExecutionPlan(sc, dateStr, tasks, habits).shouldTriggerCall) {
        return {
          callId: remoteLock.callId,
          title: sc.title || remoteLock.title || "تماس اجباری",
          reason: "active_on_phone",
          ...(isTimeFormatHHmm(sc.time) ? { timeLabel: sc.time.trim() } : {}),
        };
      }
    }
  }

  for (const sc of scenarios) {
    if (!isCallScheduledForDate(sc, dateStr, habits)) continue;
    if (meta.completedTodayByCallId[sc.id] === dateStr) continue;

    const snoozeTs = meta.snoozedUntilByCallId[sc.id];
    if (typeof snoozeTs === "number" && snoozeTs > nowMs) {
      continue;
    }

    if (sc.trigger_mode === "morning_on_open") {
      const startMin = isTimeFormatHHmm(sc.time) ? timeToMinutes(sc.time) : 0;
      if (nowMin < startMin) continue;
    } else if (sc.trigger_mode === "scheduled") {
      if (!isTimeFormatHHmm(sc.time)) continue;
      const schedMin = timeToMinutes(sc.time);
      if (nowMin < schedMin || nowMin > schedMin + 15) continue;
    } else {
      continue;
    }

    const plan = resolveCallExecutionPlan(sc, dateStr, tasks, habits);
    if (plan.shouldTriggerCall) {
      return {
        callId: sc.id,
        title: sc.title || "تماس اجباری",
        reason: "due_today",
        ...(isTimeFormatHHmm(sc.time) ? { timeLabel: sc.time.trim() } : {}),
      };
    }
  }

  return null;
}

function advanceOrClearCallQueue(
  queue: string[],
  dateStr: string,
  tasks: ReadonlyArray<Task>,
  habits: ReadonlyArray<Habit>,
  meta: CallRuntimeMeta
): ActiveCallSession | null {
  for (let i = 0; i < queue.length; i++) {
    const nextId = queue[i];
    const nextScenario = CallScenarioStore.get(nextId);
    if (!nextScenario || !nextScenario.enabled) continue;
    const plan = resolveCallExecutionPlan(nextScenario, dateStr, tasks, habits);
    if (!plan.shouldTriggerCall) {
      meta.completedTodayByCallId[nextScenario.id] = dateStr;
      continue;
    }
    const remaining = queue.slice(i + 1);
    const nextSession: ActiveCallSession = {
      callId: nextScenario.id,
      currentStepIndex: plan.firstPendingIndex,
      skippedStepIds: plan.skippedStepIds,
      stepStatus: "ringing",
      dateStr,
      startedAt: Date.now(),
      ...(remaining.length > 0 ? { queue: remaining } : {}),
    };
    saveCallRuntimeMeta(meta);
    saveActiveCallSession(nextSession);
    return nextSession;
  }

  saveCallRuntimeMeta(meta);
  saveActiveCallSession(null);
  return null;
}

export function startManualCallPreview(callId: string): ActiveCallSession | null {
  const current = getActiveCallSessionSync();
  if (current && !current.isPreview) {
    return null;
  }
  const scenario = CallScenarioStore.get(callId);
  if (!scenario || scenario.steps.length === 0) return null;
  const session: ActiveCallSession = {
    callId: scenario.id,
    isPreview: true,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: getGregorianToday(),
    startedAt: Date.now(),
  };
  saveActiveCallSession(session);
  return session;
}

export function triggerCallFromNotification(callId: string): ActiveCallSession | null {
  if (!isAndroidNativeCallRuntime()) return null;
  const scenario = CallScenarioStore.get(callId);
  if (!scenario || !scenario.enabled) return null;

  const current = getActiveCallSessionSync();
  if (current && current.callId === callId && !current.snoozedUntil) {
    return current;
  }

  const dateStr = getGregorianToday();
  const tasks = TaskStore.list();
  const habits = HabitStore.list();
  const plan = resolveCallExecutionPlan(scenario, dateStr, tasks, habits);
  if (!plan.shouldTriggerCall) return null;

  if (current && !current.snoozedUntil && current.callId !== callId) {
    const updated: ActiveCallSession = {
      ...current,
      queue: Array.from(new Set([...(current.queue || []), callId])),
    };
    saveActiveCallSession(updated);
    return updated;
  }

  const meta = getCallRuntimeMeta();
  delete meta.snoozedUntilByCallId[callId];
  saveCallRuntimeMeta(meta);

  const session: ActiveCallSession = {
    callId: scenario.id,
    currentStepIndex: plan.firstPendingIndex,
    skippedStepIds: plan.skippedStepIds,
    stepStatus: "ringing",
    dateStr,
    startedAt: Date.now(),
  };
  saveActiveCallSession(session);
  return session;
}

export interface NativeTriggeredCallPayload {
  callId: string;
  firedKey?: string;
  dateStr?: string;
  isSnooze?: boolean;
  currentStepIndex?: number;
  stepStatus?: ActiveCallStepStatus;
  triggeredAtMs?: number;
  skippedStepIds?: string[];
  queuedCallIds?: string[];
}

export function adoptPendingNativeTrigger(
  rawTrigger: NativeTriggeredCallPayload | null,
  options?: { forceNative?: boolean }
): ActiveCallSession | null {
  if (!options?.forceNative && !isAndroidNativeCallRuntime()) {
    return null;
  }
  if (!rawTrigger || typeof rawTrigger.callId !== "string") {
    return null;
  }
  const callId = rawTrigger.callId.trim();
  if (!callId) return null;

  const scenario = CallScenarioStore.get(callId);
  const dateStr =
    typeof rawTrigger.dateStr === "string" && isValidIsoDate(rawTrigger.dateStr)
      ? rawTrigger.dateStr
      : getGregorianToday();
  const tasks = TaskStore.list();
  const habits = HabitStore.list();
  const meta = getCallRuntimeMeta();

  const extraQueued = Array.isArray(rawTrigger.queuedCallIds)
    ? rawTrigger.queuedCallIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0 && id !== callId
      )
    : [];

  if (!scenario || !scenario.enabled) {
    if (extraQueued.length > 0) {
      return advanceOrClearCallQueue(extraQueued, dateStr, tasks, habits, meta);
    }
    return null;
  }

  if (typeof rawTrigger.firedKey === "string" && rawTrigger.firedKey.trim()) {
    meta.firedKeysByCallId[scenario.id] = rawTrigger.firedKey.trim();
  }
  delete meta.snoozedUntilByCallId[scenario.id];

  const existing = getActiveCallSessionSync();
  if (existing && !existing.snoozedUntil && !existing.isPreview) {
    const additions = existing.callId === scenario.id ? extraQueued : [scenario.id, ...extraQueued];
    if (additions.length > 0) {
      const updated: ActiveCallSession = {
        ...existing,
        queue: Array.from(new Set([...(existing.queue || []), ...additions])),
      };
      saveCallRuntimeMeta(meta);
      saveActiveCallSession(updated);
      return updated;
    }
    saveCallRuntimeMeta(meta);
    return existing;
  }

  const plan = resolveCallExecutionPlan(scenario, dateStr, tasks, habits);
  if (!plan.shouldTriggerCall) {
    meta.completedTodayByCallId[scenario.id] = dateStr;
    saveCallRuntimeMeta(meta);
    if (extraQueued.length > 0) {
      return advanceOrClearCallQueue(extraQueued, dateStr, tasks, habits, meta);
    }
    if (existing?.snoozedUntil) {
      saveActiveCallSession(null);
    }
    return null;
  }

  const combinedQueue = Array.from(
    new Set(
      [
        ...extraQueued,
        ...(existing?.snoozedUntil && existing.callId !== scenario.id ? [existing.callId] : []),
        ...(existing?.snoozedUntil && Array.isArray(existing.queue) ? existing.queue : []),
      ].filter((id) => id && id !== scenario.id)
    )
  );

  saveCallRuntimeMeta(meta);
  const nextSession: ActiveCallSession = {
    callId: scenario.id,
    currentStepIndex: plan.firstPendingIndex,
    skippedStepIds: plan.skippedStepIds,
    stepStatus: "ringing",
    ...(typeof rawTrigger.firedKey === "string" && rawTrigger.firedKey.trim()
      ? { firedKey: rawTrigger.firedKey.trim() }
      : {}),
    dateStr,
    startedAt:
      typeof rawTrigger.triggeredAtMs === "number" && Number.isFinite(rawTrigger.triggeredAtMs)
        ? rawTrigger.triggeredAtMs
        : Date.now(),
    ...(combinedQueue.length > 0 ? { queue: combinedQueue } : {}),
  };
  saveActiveCallSession(nextSession);
  return nextSession;
}

export function snoozeActiveCallSession(
  minutes?: number,
  options?: {
    snoozedUntilOverride?: number;
    snoozeCountOverride?: number;
    timestamp?: number;
    logId?: string;
  }
): { snoozedUntil: number; snoozeCount: number } | null {
  const session = getActiveCallSessionSync();
  if (!session) return null;
  const scenario = CallScenarioStore.get(session.callId);

  if (session.isPreview) {
    logCallTimelineEvent({
      action: "call_snoozed",
      callId: session.callId,
      callTitle: scenario?.title,
      stepIndex: session.currentStepIndex,
      stepText: scenario?.steps?.[session.currentStepIndex]?.text,
      timestamp: options?.timestamp,
      id: options?.logId,
      isPreview: true,
    });
    saveActiveCallSession(null);
    return null;
  }

  if (!scenario || !scenario.allow_snooze) {
    return null;
  }

  const snoozeMin = Math.max(1, Math.round(minutes ?? scenario.snooze_minutes ?? 10));
  const snoozedUntil =
    typeof options?.snoozedUntilOverride === "number" &&
    Number.isFinite(options.snoozedUntilOverride) &&
    options.snoozedUntilOverride > 0
      ? options.snoozedUntilOverride
      : Date.now() + snoozeMin * 60 * 1000;

  const dateStr = isValidIsoDate(session.dateStr) ? session.dateStr : getGregorianToday();
  const dismissKey = getCallDismissKey(session.callId, dateStr);
  const meta = getCallRuntimeMeta();
  const prevCount = getCallDismissCountForDate(session.callId, dateStr, meta);
  const nextCount =
    typeof options?.snoozeCountOverride === "number" &&
    Number.isFinite(options.snoozeCountOverride) &&
    options.snoozeCountOverride > 0
      ? Math.max(prevCount, Math.round(options.snoozeCountOverride))
      : prevCount + 1;

  meta.snoozedUntilByCallId[session.callId] = snoozedUntil;
  meta.snoozeCountByCallDate = {
    ...(meta.snoozeCountByCallDate || {}),
    [dismissKey]: nextCount,
  };
  saveCallRuntimeMeta(meta);

  logCallTimelineEvent({
    action: "call_snoozed",
    callId: session.callId,
    callTitle: scenario.title,
    stepIndex: session.currentStepIndex,
    stepText: scenario.steps?.[session.currentStepIndex]?.text,
    timestamp: options?.timestamp,
    id: options?.logId,
    extraDetail: `تعویق ${snoozeMin}د (نوبت ${nextCount})`,
  });

  const nextQueue = session.queue || [];
  if (nextQueue.length > 0) {
    const tasks = TaskStore.list();
    const habits = HabitStore.list();
    const advanced = advanceOrClearCallQueue(nextQueue, session.dateStr, tasks, habits, meta);
    if (advanced) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
      }
      return { snoozedUntil, snoozeCount: nextCount };
    }
  }

  saveActiveCallSession({
    ...session,
    stepStatus: "ringing",
    snoozedUntil,
    timerStartedAt: undefined,
    timerTargetSec: undefined,
    timerElapsedSec: undefined,
    timerLastWallAt: undefined,
    timerElapsedRealtimeAtStart: undefined,
    timerBaselineElapsedSec: undefined,
    timerExtended: undefined,
  });

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
  }
  return { snoozedUntil, snoozeCount: nextCount };
}

export function enterDismissReasonForActiveCall(options?: {
  timestamp?: number;
  logId?: string;
}): ActiveCallSession | null {
  const session = getActiveCallSessionSync();
  if (!session) return null;
  const scenario = CallScenarioStore.get(session.callId);
  logCallTimelineEvent({
    action: "call_enter_dismiss_reason",
    callId: session.callId,
    callTitle: scenario?.title,
    stepIndex: session.currentStepIndex,
    stepText: scenario?.steps?.[session.currentStepIndex]?.text,
    timestamp: options?.timestamp,
    id: options?.logId,
    isPreview: session.isPreview,
  });
  if (session.isPreview) {
    saveActiveCallSession(null);
    return null;
  }
  const next: ActiveCallSession = {
    ...session,
    stepStatus: "dismiss_reason",
    snoozedUntil: undefined,
    timerStartedAt: undefined,
    timerTargetSec: undefined,
    timerElapsedSec: undefined,
    timerLastWallAt: undefined,
    timerElapsedRealtimeAtStart: undefined,
    timerBaselineElapsedSec: undefined,
    timerExtended: undefined,
  };
  saveActiveCallSession(next);
  return next;
}

export function cancelDismissReasonToActiveStep(options?: {
  timestamp?: number;
  logId?: string;
}): ActiveCallSession | null {
  const session = getActiveCallSessionSync();
  if (!session || session.stepStatus !== "dismiss_reason") return session;
  const scenario = CallScenarioStore.get(session.callId);
  const next: ActiveCallSession = {
    ...session,
    stepStatus: "active_step",
  };
  saveActiveCallSession(next);
  logCallTimelineEvent({
    action: "call_cancel_dismiss_reason",
    callId: session.callId,
    callTitle: scenario?.title,
    stepIndex: session.currentStepIndex,
    stepText: scenario?.steps?.[session.currentStepIndex]?.text,
    timestamp: options?.timestamp,
    id: options?.logId,
    isPreview: session.isPreview,
  });
  return next;
}

export function submitDismissReasonForActiveCall(
  reason: string,
  options?: {
    callId?: string;
    dateStr?: string;
    snoozeCount?: number;
    timestamp?: number;
    logId?: string;
  }
): { ok: boolean; error?: string; nextSession: ActiveCallSession | null } {
  const validation = validateDismissReason(reason);
  if (!validation.valid) {
    return {
      ok: false,
      error: validation.error,
      nextSession: getActiveCallSessionSync(),
    };
  }

  const cur = getActiveCallSessionSync();
  const callId = (options?.callId || cur?.callId || "").trim();
  if (!callId) {
    return {
      ok: false,
      error: "تماس فعالی برای ثبت علت لغو پیدا نشد.",
      nextSession: cur,
    };
  }

  const scenario = CallScenarioStore.get(callId);
  const activeStepIndex = cur?.callId === callId ? cur.currentStepIndex : undefined;
  const activeStepText =
    typeof activeStepIndex === "number" ? scenario?.steps?.[activeStepIndex]?.text : undefined;

  if (cur?.isPreview && cur.callId === callId) {
    logCallTimelineEvent({
      action: "call_dismiss_submitted",
      callId,
      callTitle: scenario?.title,
      stepIndex: activeStepIndex,
      stepText: activeStepText,
      timestamp: options?.timestamp,
      id: options?.logId ? `call_act_${options.logId}` : undefined,
      extraDetail: `علت: ${reason.trim()}`,
      isPreview: true,
    });
    saveActiveCallSession(null);
    return { ok: true, nextSession: null };
  }

  const dateStr =
    options?.dateStr && isValidIsoDate(options.dateStr)
      ? options.dateStr
      : cur?.dateStr && isValidIsoDate(cur.dateStr)
        ? cur.dateStr
        : getGregorianToday();
  const maxDaily = getCallMaxDailyDismissals(scenario);
  const meta = getCallRuntimeMeta();
  const dismissKey = getCallDismissKey(callId, dateStr);
  const prevCount = getCallDismissCountForDate(callId, dateStr, meta);
  const finalSnoozeCount =
    typeof options?.snoozeCount === "number" &&
    Number.isFinite(options.snoozeCount) &&
    options.snoozeCount > 0
      ? Math.max(prevCount, Math.round(options.snoozeCount))
      : Math.max(prevCount + 1, maxDaily);

  const ts =
    typeof options?.timestamp === "number" &&
    Number.isFinite(options.timestamp) &&
    options.timestamp > 0
      ? options.timestamp
      : Date.now();

  const logId =
    options?.logId?.trim() ||
    `dismiss_${callId}_${dateStr}_${ts.toString(36)}`;

  const newEntry: CallDismissedLog = {
    id: logId,
    callId,
    callTitle: scenario?.title || "تماس اجباری",
    dateStr,
    timeStr: formatLocalHHmm(new Date(ts)),
    snoozeCount: finalSnoozeCount,
    reason: reason.trim(),
    timestamp: ts,
  };

  meta.snoozeCountByCallDate = {
    ...(meta.snoozeCountByCallDate || {}),
    [dismissKey]: finalSnoozeCount,
  };
  const existingLogs = Array.isArray(meta.dismissedLogs) ? meta.dismissedLogs : [];
  meta.dismissedLogs = sanitizeDismissedLogsList([newEntry, ...existingLogs]);
  meta.completedTodayByCallId[callId] = dateStr;
  delete meta.snoozedUntilByCallId[callId];
  saveCallRuntimeMeta(meta);

  logCallTimelineEvent({
    action: "call_dismiss_submitted",
    callId,
    callTitle: newEntry.callTitle,
    stepIndex: activeStepIndex,
    stepText: activeStepText,
    timestamp: ts,
    id: `call_act_${logId}`,
    extraDetail: `نوبت ${finalSnoozeCount} | علت: ${newEntry.reason}`,
  });

  if (cur && cur.callId === callId) {
    const nextSession = finishActiveCallSession();
    return { ok: true, nextSession };
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
  }
  return { ok: true, nextSession: cur };
}

export function finishActiveCallSession(): ActiveCallSession | null {
  const session = getActiveCallSessionSync();
  if (!session) return null;

  if (session.isPreview) {
    saveActiveCallSession(null);
    return null;
  }

  const meta = getCallRuntimeMeta();
  meta.completedTodayByCallId[session.callId] = session.dateStr || getGregorianToday();
  delete meta.snoozedUntilByCallId[session.callId];

  const queue = session.queue || [];
  if (queue.length > 0) {
    const next = advanceOrClearCallQueue(
      queue,
      session.dateStr || getGregorianToday(),
      TaskStore.list(),
      HabitStore.list(),
      meta
    );
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
    }
    return next;
  }

  saveCallRuntimeMeta(meta);
  saveActiveCallSession(null);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
  }
  return null;
}

export function getAllowedViewsForActiveCall(
  session: ActiveCallSession | null,
  scenario: CallScenario | null
): string[] | null {
  if (!session || !scenario) return null;
  if (session.stepStatus !== "guided_views") return null;
  const views = Array.isArray(scenario.allowed_views)
    ? scenario.allowed_views.filter((v) => typeof v === "string" && v.trim())
    : [];
  return views.length > 0 ? views : ["ai", "planner"];
}

export function getProtectedCallIds(
  session: ActiveCallSession | null = getActiveCallSessionSync(),
  nowMs: number = Date.now()
): Set<string> {
  const protectedIds = new Set<string>();
  if (session && !session.isPreview) {
    protectedIds.add(session.callId);
    if (Array.isArray(session.queue)) {
      for (const qId of session.queue) {
        if (qId) protectedIds.add(qId);
      }
    }
  }
  const meta = getCallRuntimeMeta();
  for (const [id, snoozeTs] of Object.entries(meta.snoozedUntilByCallId || {})) {
    if (typeof snoozeTs === "number" && snoozeTs > nowMs) {
      protectedIds.add(id);
    }
  }
  return protectedIds;
}

export function isCallIdProtectedByActiveSession(
  callId?: string | null,
  session: ActiveCallSession | null = getActiveCallSessionSync(),
  nowMs: number = Date.now()
): boolean {
  if (!callId) return false;
  return getProtectedCallIds(session, nowMs).has(callId);
}

export function buildCallStepsSnapshot(
  scenario: CallScenario | null | undefined,
  skippedStepIds: ReadonlyArray<string> = [],
  stepAudioStatuses?: Record<string, boolean>
): NativeCallStepSnapshot[] {
  const steps = Array.isArray(scenario?.steps) ? scenario.steps : [];
  return steps.map((st, idx) => ({
    id: st.id,
    stepIndex: idx,
    text: st.text || "",
    stepType: st.step_type || "confirm",
    durationMinutes: Math.max(1, Math.round(st.duration_minutes || 5)),
    skipped: skippedStepIds.includes(st.id),
    hasStepAudio: Boolean(st.local_audio_ref && stepAudioStatuses?.[st.local_audio_ref]),
  }));
}

export function buildNativeCallLockPayload(
  session: ActiveCallSession,
  scenario: CallScenario | null | undefined,
  ringtoneMode: CallRingtoneMode,
  ringtoneLocalPath: string,
  currentElapsedRealtimeMs?: number | null,
  stepAudioStatuses?: Record<string, boolean> | boolean,
  whitelistedApps?: ReadonlyArray<CallWhitelistedApp>
): { title: string; body: string; metadata: NativeCallLockMetadata } {
  const steps = Array.isArray(scenario?.steps) ? scenario.steps : [];
  const safeIndex =
    steps.length > 0 ? Math.min(Math.max(0, session.currentStepIndex), steps.length - 1) : 0;
  const step = steps[safeIndex];
  const hasNextStep = steps
    .slice(safeIndex + 1)
    .some((st) => !session.skippedStepIds.includes(st.id));
  const timerRemainingSec =
    session.stepStatus === "timer_running"
      ? computeRemainingCallTimerSec(session, Date.now(), currentElapsedRealtimeMs)
      : undefined;
  const statusesMap =
    stepAudioStatuses && typeof stepAudioStatuses === "object" ? stepAudioStatuses : undefined;
  const hasStepAudio =
    typeof stepAudioStatuses === "boolean"
      ? stepAudioStatuses
      : Boolean(step?.local_audio_ref && statusesMap?.[step.local_audio_ref]);

  const meta = getCallRuntimeMeta();
  const snoozeCountToday = getCallDismissCountForDate(session.callId, session.dateStr, meta);
  const maxDailyDismissals = getCallMaxDailyDismissals(scenario);
  const safeWhitelist = normalizeCallWhitelistedApps(
    whitelistedApps ?? AppSettingsService.get().callWhitelistedApps
  );

  return {
    title: scenario?.title || "تماس صوتی فعال FocusFlow",
    body: "حالت تمرکز فعال است",
    metadata: {
      callId: session.callId,
      stepStatus: session.stepStatus,
      currentStepIndex: safeIndex,
      totalSteps: steps.length,
      stepText: step?.text || "",
      stepType: step?.step_type || "confirm",
      durationMinutes: Math.max(1, Math.round(step?.duration_minutes || 5)),
      timerTargetSec: session.timerTargetSec || 0,
      timerStartedAt: session.timerStartedAt || 0,
      timerElapsedRealtimeAtStart: session.timerElapsedRealtimeAtStart || 0,
      timerBaselineElapsedSec: session.timerBaselineElapsedSec || 0,
      timerElapsedSec: session.timerElapsedSec || 0,
      ...(typeof timerRemainingSec === "number" ? { timerRemainingSec } : {}),
      allowSnooze: Boolean(scenario?.allow_snooze),
      snoozeMinutes: Math.max(1, Math.round(scenario?.snooze_minutes || 10)),
      snoozeCountToday,
      maxDailyDismissals,
      hasNextStep,
      dateStr: session.dateStr,
      isPreview: Boolean(session.isPreview),
      stepsJson: JSON.stringify(
        buildCallStepsSnapshot(scenario, session.skippedStepIds, statusesMap)
      ),
      hasStepAudio,
      ringtoneMode,
      ringtoneLocalPath,
      whitelistedAppsJson: JSON.stringify(safeWhitelist),
    },
  };
}

function readProcessedCallActionIds(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(PROCESSED_CALL_ACTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
  } catch {
    return [];
  }
}

function writeProcessedCallActionIds(ids: string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PROCESSED_CALL_ACTIONS_KEY, JSON.stringify(ids.slice(-150)));
  } catch {
    // ignore storage errors
  }
}

export function processNativeCallOverlayAction(
  action: NativeCallOverlayAction
): ActiveCallSession | null {
  if (!action || typeof action.type !== "string") {
    return getActiveCallSessionSync();
  }

  const actionId = typeof action.id === "string" ? action.id.trim() : "";
  if (actionId) {
    const processed = readProcessedCallActionIds();
    if (processed.includes(actionId)) {
      return getActiveCallSessionSync();
    }
    processed.push(actionId);
    writeProcessedCallActionIds(processed);
  }

  const cur = getActiveCallSessionSync();
  const callId =
    (typeof action.callId === "string" && action.callId.trim()) || cur?.callId || "";
  const scenario = callId ? CallScenarioStore.get(callId) : null;
  const resolvedDateStr =
    typeof action.dateStr === "string" && isValidIsoDate(action.dateStr)
      ? action.dateStr
      : cur?.dateStr || getGregorianToday();

  const nativeTs =
    typeof action.timestamp === "number" &&
    Number.isFinite(action.timestamp) &&
    action.timestamp > 0
      ? action.timestamp
      : undefined;
  const nativeLogId = actionId ? `call_act_${actionId}` : undefined;
  const resolvedStepIndex =
    typeof action.stepIndex === "number" && Number.isFinite(action.stepIndex)
      ? Math.max(0, Math.floor(action.stepIndex))
      : cur?.currentStepIndex ?? 0;
  const resolvedStep = scenario?.steps?.[resolvedStepIndex];

  switch (action.type) {
    case "answer": {
      if (cur && cur.callId === callId && (cur.stepStatus === "ringing" || Boolean(cur.snoozedUntil))) {
        const meta = getCallRuntimeMeta();
        if (meta.snoozedUntilByCallId && callId in meta.snoozedUntilByCallId) {
          delete meta.snoozedUntilByCallId[callId];
          saveCallRuntimeMeta(meta);
        }
        const next: ActiveCallSession = {
          ...cur,
          stepStatus: "active_step",
          snoozedUntil: undefined,
        };
        saveActiveCallSession(next);
        logCallTimelineEvent({
          action: "call_answered",
          callId,
          callTitle: scenario?.title,
          stepIndex: cur.currentStepIndex,
          stepText: scenario?.steps?.[cur.currentStepIndex]?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
        return next;
      }
      if (callId) {
        logCallTimelineEvent({
          action: "call_answered",
          callId,
          callTitle: scenario?.title,
          stepIndex: resolvedStepIndex,
          stepText: resolvedStep?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
      }
      return cur;
    }

    case "snooze": {
      if (cur && cur.callId === callId && !cur.snoozedUntil) {
        snoozeActiveCallSession(action.snoozeMinutes, {
          snoozedUntilOverride: action.snoozedUntil,
          snoozeCountOverride: action.snoozeCount,
          timestamp: nativeTs,
          logId: nativeLogId,
        });
        return getActiveCallSessionSync();
      }
      if (callId && !(cur && cur.callId === callId && cur.isPreview) && scenario?.allow_snooze) {
        const snoozeMin = Math.max(1, Math.round(action.snoozeMinutes ?? scenario.snooze_minutes ?? 10));
        const snoozedUntil =
          typeof action.snoozedUntil === "number" &&
          Number.isFinite(action.snoozedUntil) &&
          action.snoozedUntil > 0
            ? action.snoozedUntil
            : Date.now() + snoozeMin * 60 * 1000;
        const dismissKey = getCallDismissKey(callId, resolvedDateStr);
        const meta = getCallRuntimeMeta();
        const prevCount = getCallDismissCountForDate(callId, resolvedDateStr, meta);
        const nextCount =
          typeof action.snoozeCount === "number" &&
          Number.isFinite(action.snoozeCount) &&
          action.snoozeCount > 0
            ? Math.max(prevCount, Math.round(action.snoozeCount))
            : prevCount + 1;
        if (meta.completedTodayByCallId[callId] !== resolvedDateStr) {
          meta.snoozedUntilByCallId[callId] = snoozedUntil;
        }
        meta.snoozeCountByCallDate = {
          ...(meta.snoozeCountByCallDate || {}),
          [dismissKey]: nextCount,
        };
        saveCallRuntimeMeta(meta);

        logCallTimelineEvent({
          action: "call_snoozed",
          callId,
          callTitle: scenario.title,
          stepIndex: resolvedStepIndex,
          stepText: resolvedStep?.text,
          timestamp: nativeTs,
          id: nativeLogId,
          extraDetail: `تعویق ${snoozeMin}د (نوبت ${nextCount})`,
        });

        if (cur && cur.callId === callId) {
          saveActiveCallSession({
            ...cur,
            stepStatus: "ringing",
            snoozedUntil,
            timerStartedAt: undefined,
            timerTargetSec: undefined,
            timerElapsedSec: undefined,
            timerLastWallAt: undefined,
            timerElapsedRealtimeAtStart: undefined,
            timerBaselineElapsedSec: undefined,
            timerExtended: undefined,
          });
        }
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
        }
        return getActiveCallSessionSync();
      }
      return cur;
    }

    case "enter_dismiss_reason": {
      if (cur && cur.callId === callId) {
        const meta = getCallRuntimeMeta();
        if (meta.snoozedUntilByCallId && callId in meta.snoozedUntilByCallId) {
          delete meta.snoozedUntilByCallId[callId];
          saveCallRuntimeMeta(meta);
        }
        return enterDismissReasonForActiveCall({
          timestamp: nativeTs,
          logId: nativeLogId,
        });
      }
      if (callId) {
        logCallTimelineEvent({
          action: "call_enter_dismiss_reason",
          callId,
          callTitle: scenario?.title,
          stepIndex: resolvedStepIndex,
          stepText: resolvedStep?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
      }
      return cur;
    }

    case "cancel_dismiss_reason": {
      if (cur && cur.callId === callId && cur.stepStatus === "dismiss_reason") {
        return cancelDismissReasonToActiveStep({
          timestamp: nativeTs,
          logId: nativeLogId,
        });
      }
      if (callId) {
        logCallTimelineEvent({
          action: "call_cancel_dismiss_reason",
          callId,
          callTitle: scenario?.title,
          stepIndex: resolvedStepIndex,
          stepText: resolvedStep?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
      }
      return cur;
    }

    case "submit_dismiss_reason": {
      const res = submitDismissReasonForActiveCall(action.reason || "", {
        callId,
        dateStr: resolvedDateStr,
        snoozeCount: action.snoozeCount,
        timestamp: action.timestamp,
        logId: actionId ? `native_${actionId}` : undefined,
      });
      return res.nextSession;
    }

    case "start_timer":
    case "extend_timer": {
      const stepIdx = resolvedStepIndex;
      const step = scenario?.steps?.[stepIdx];
      const defaultSec =
        action.type === "extend_timer"
          ? 5 * 60
          : Math.max(1, Math.round(step?.duration_minutes || 5)) * 60;
      const targetSec =
        typeof action.timerTargetSec === "number" &&
        Number.isFinite(action.timerTargetSec) &&
        action.timerTargetSec > 0
          ? Math.round(action.timerTargetSec)
          : defaultSec;
      const durationMin = Math.max(1, Math.round(targetSec / 60));

      if (!cur || cur.callId !== callId) {
        if (callId) {
          logCallTimelineEvent({
            action: action.type === "extend_timer" ? "call_timer_extended" : "call_timer_started",
            callId,
            callTitle: scenario?.title,
            stepIndex: stepIdx,
            stepText: step?.text,
            timestamp: nativeTs,
            id: nativeLogId,
            extraDetail:
              action.type === "extend_timer" ? `تمدید ${durationMin}د` : `تایمر ${durationMin}د`,
          });
        }
        return cur;
      }
      const startedAt =
        typeof action.timerStartedAt === "number" &&
        Number.isFinite(action.timerStartedAt) &&
        action.timerStartedAt > 0
          ? action.timerStartedAt
          : Date.now();
      const rtStart =
        typeof action.timerElapsedRealtimeAtStart === "number" &&
        Number.isFinite(action.timerElapsedRealtimeAtStart) &&
        action.timerElapsedRealtimeAtStart > 0
          ? action.timerElapsedRealtimeAtStart
          : cur.timerElapsedRealtimeAtStart;

      const next: ActiveCallSession = {
        ...cur,
        currentStepIndex: stepIdx,
        stepStatus: "timer_running",
        snoozedUntil: undefined,
        timerTargetSec: targetSec,
        timerStartedAt: startedAt,
        timerElapsedSec: 0,
        timerLastWallAt: startedAt,
        timerBaselineElapsedSec: 0,
        ...(rtStart ? { timerElapsedRealtimeAtStart: rtStart } : {}),
        timerExtended: action.type === "extend_timer",
      };
      saveActiveCallSession(next);
      logCallTimelineEvent({
        action: action.type === "extend_timer" ? "call_timer_extended" : "call_timer_started",
        callId,
        callTitle: scenario?.title,
        stepIndex: stepIdx,
        stepText: step?.text,
        timestamp: nativeTs ?? startedAt,
        id: nativeLogId,
        extraDetail:
          action.type === "extend_timer" ? `تمدید ${durationMin}د` : `تایمر ${durationMin}د`,
      });
      return next;
    }

    case "timer_finished": {
      if (!cur || cur.callId !== callId) {
        if (callId) {
          logCallTimelineEvent({
            action: "call_timer_finished",
            callId,
            callTitle: scenario?.title,
            stepIndex: resolvedStepIndex,
            stepText: resolvedStep?.text,
            timestamp: nativeTs,
            id: nativeLogId,
          });
        }
        return cur;
      }
      const stepIdx = resolvedStepIndex;
      const step = scenario?.steps?.[stepIdx];
      const shouldLogFinish = cur.stepStatus === "timer_running";
      if (step && !cur.isPreview) {
        completeCallStepLinkedItem(step, resolvedDateStr);
      }
      const targetSec = Math.max(
        1,
        Number(action.timerTargetSec) || Number(cur.timerTargetSec) || 1
      );
      const next: ActiveCallSession = {
        ...cur,
        currentStepIndex: stepIdx,
        timerElapsedSec: Math.max(cur.timerElapsedSec || 0, targetSec),
        timerLastWallAt: Math.max(cur.timerLastWallAt || 0, Date.now()),
        stepStatus: "timer_finished",
      };
      saveActiveCallSession(next);
      if (shouldLogFinish) {
        logCallTimelineEvent({
          action: "call_timer_finished",
          callId,
          callTitle: scenario?.title,
          stepIndex: stepIdx,
          stepText: step?.text,
          timestamp: nativeTs,
          id: nativeLogId,
          extraDetail: `${Math.max(1, Math.round(targetSec / 60))}د`,
        });
      }
      return next;
    }

    case "enter_guided_views": {
      if (cur && cur.callId === callId) {
        const next: ActiveCallSession = {
          ...cur,
          stepStatus: "guided_views",
          snoozedUntil: undefined,
        };
        saveActiveCallSession(next);
        logCallTimelineEvent({
          action: "call_guided_views_entered",
          callId,
          callTitle: scenario?.title,
          stepIndex: cur.currentStepIndex,
          stepText: scenario?.steps?.[cur.currentStepIndex]?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
        return next;
      }
      if (callId) {
        logCallTimelineEvent({
          action: "call_guided_views_entered",
          callId,
          callTitle: scenario?.title,
          stepIndex: resolvedStepIndex,
          stepText: resolvedStep?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
      }
      return cur;
    }

    case "complete_step": {
      const stepIdx = resolvedStepIndex;
      const step = scenario?.steps?.[stepIdx] ?? null;

      if (step && !(cur?.isPreview)) {
        completeCallStepLinkedItem(step, resolvedDateStr);
      }

      if (cur && cur.callId === callId) {
        if (!scenario) {
          logCallTimelineEvent({
            action: "call_step_completed",
            callId,
            stepIndex: stepIdx,
            timestamp: nativeTs,
            id: nativeLogId,
            extraDetail: "پایان تماس",
          });
          return finishActiveCallSession();
        }
        const { nextIndex, skippedIds } = findNextPendingStepIndex(
          scenario,
          stepIdx,
          cur.skippedStepIds,
          cur.dateStr || resolvedDateStr,
          TaskStore.list(),
          HabitStore.list()
        );
        logCallTimelineEvent({
          action: "call_step_completed",
          callId,
          callTitle: scenario.title,
          stepIndex: stepIdx,
          stepText: step?.text,
          timestamp: nativeTs,
          id: nativeLogId,
          extraDetail: nextIndex === -1 ? "پایان تماس" : `رفتن به مرحله ${nextIndex + 1}`,
        });
        if (nextIndex === -1) {
          return finishActiveCallSession();
        }
        const next: ActiveCallSession = {
          ...cur,
          currentStepIndex: nextIndex,
          skippedStepIds: skippedIds,
          stepStatus: "active_step",
          snoozedUntil: undefined,
          timerStartedAt: undefined,
          timerTargetSec: undefined,
          timerElapsedSec: undefined,
          timerLastWallAt: undefined,
          timerElapsedRealtimeAtStart: undefined,
          timerBaselineElapsedSec: undefined,
          timerExtended: undefined,
        };
        saveActiveCallSession(next);
        return next;
      }

      if (callId) {
        logCallTimelineEvent({
          action: "call_step_completed",
          callId,
          callTitle: scenario?.title,
          stepIndex: stepIdx,
          stepText: step?.text,
          timestamp: nativeTs,
          id: nativeLogId,
        });
      }

      if (scenario) {
        const { nextIndex } = findNextPendingStepIndex(
          scenario,
          stepIdx,
          [],
          resolvedDateStr,
          TaskStore.list(),
          HabitStore.list()
        );
        if (nextIndex === -1) {
          const meta = getCallRuntimeMeta();
          meta.completedTodayByCallId[scenario.id] = resolvedDateStr;
          delete meta.snoozedUntilByCallId[scenario.id];
          saveCallRuntimeMeta(meta);
        }
      }
      return cur;
    }

    case "whitelist_app_opened": {
      const pkg = typeof action.packageName === "string" ? action.packageName.trim() : "";
      const appLabel = typeof action.appLabel === "string" ? action.appLabel.trim() : "";
      const detail = appLabel && pkg && appLabel !== pkg
        ? `${appLabel} (${pkg})`
        : appLabel || pkg || undefined;
      logCallTimelineEvent({
        action: "whitelist_app_opened",
        callId: callId || pkg || "whitelist",
        callTitle: scenario?.title,
        stepIndex: cur?.callId === callId ? cur.currentStepIndex : resolvedStepIndex,
        stepText: cur?.callId === callId ? scenario?.steps?.[cur.currentStepIndex]?.text : resolvedStep?.text,
        timestamp: nativeTs,
        id: nativeLogId,
        extraDetail: detail,
        isPreview: Boolean(cur?.isPreview),
      });
      return cur;
    }

    default:
      return cur;
  }
}

export function processNativeCallOverlayActions(
  actions: ReadonlyArray<NativeCallOverlayAction>
): ActiveCallSession | null {
  for (const action of actions) {
    processNativeCallOverlayAction(action);
  }
  return getActiveCallSessionSync();
}

