import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_TIMELINE_KEY,
  ACTION_TIMELINE_MAX_ENTRIES,
  ACTION_TIMELINE_RETENTION_DAYS,
  ActionTimelineStore,
  formatTimelineShamsiDateTime,
  mergeActionTimelineEvents,
} from "./actionTimeline";
import {
  CallScenarioStore,
  PlannerStore,
  exportDatabase,
  getModuleMtimes,
  importDatabase,
} from "./store";
import {
  buildMergedDatabase,
  calculateEffectiveItemCount,
  isEffectivelyEmptyForSync,
} from "./sync";
import {
  getActiveCallSessionSync,
  processNativeCallOverlayAction,
  saveActiveCallSession,
  snoozeActiveCallSession,
} from "./callScenarios";
import { PlannerTimerService } from "./plannerTimer";
import { buildExternalAiBriefing } from "./geminiAssistant";
import { getGregorianToday } from "./shamsi";

function createMockLocalStorage() {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function resetEnv() {
  const storage = createMockLocalStorage();
  (globalThis as any).localStorage = storage;
  (globalThis as any).window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
  };
  return storage;
}

test("ActionTimelineStore enforces 500-entry cap, 30-day retention, and rapid deduplication", () => {
  resetEnv();
  const baseNow = new Date(2026, 11, 17, 14, 30, 45).getTime();
  const oldTs = baseNow - (ACTION_TIMELINE_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000;

  // Event older than 30 days is rejected
  const dropped = ActionTimelineStore.log({
    timestamp: oldTs,
    now: baseNow,
    category: "task",
    action: "task_checked",
    targetId: "task-old",
    title: "تسک منقضی",
  });
  assert.equal(dropped, null);

  // Rapid identical event deduplication within 1500ms
  const first = ActionTimelineStore.log({
    timestamp: baseNow,
    now: baseNow,
    category: "subtask",
    action: "subtask_checked",
    targetId: "task-1",
    title: "مرور زیست",
    detail: "گفتار اول",
  });
  assert.ok(first);
  assert.equal(first.shamsiDateTime, formatTimelineShamsiDateTime(baseNow));
  assert.match(first.shamsiDateTime, /^\d{4}\/\d{2}\/\d{2} 14:30:45$/);

  const rapidDup = ActionTimelineStore.log({
    timestamp: baseNow + 400,
    now: baseNow + 400,
    category: "subtask",
    action: "subtask_checked",
    targetId: "task-1",
    title: "مرور زیست",
    detail: "گفتار اول",
  });
  assert.equal(rapidDup, null);

  // Different detail or outside dedup window logs normally
  const distinct = ActionTimelineStore.log({
    timestamp: baseNow + 400,
    now: baseNow + 400,
    category: "subtask",
    action: "subtask_checked",
    targetId: "task-1",
    title: "مرور زیست",
    detail: "گفتار دوم",
  });
  assert.ok(distinct);
  assert.ok(getModuleMtimes()[ACTION_TIMELINE_KEY] > 0);

  // Seed 520 events -> capped at 500 newest
  ActionTimelineStore.clear();
  for (let i = 0; i < 520; i++) {
    ActionTimelineStore.log({
      id: `ev-${String(i).padStart(4, "0")}`,
      timestamp: baseNow - (520 - i) * 1000,
      now: baseNow,
      category: "task",
      action: "task_started",
      targetId: `task-${i}`,
      title: `تسک شماره ${i}`,
    });
  }

  const all = ActionTimelineStore.list(baseNow);
  assert.equal(all.length, ACTION_TIMELINE_MAX_ENTRIES);
  assert.equal(all[0].id, "ev-0519");
  assert.equal(all[all.length - 1].id, "ev-0020");
});

test("buildMergedDatabase merges focusflow_action_timeline by unique id union newest-first and round-trips export/import", () => {
  resetEnv();
  const now = Date.now();
  const evLocal1 = {
    id: "act-shared",
    timestamp: now - 5_000,
    dateStr: "2026-12-17",
    shamsiDateTime: formatTimelineShamsiDateTime(now - 5_000),
    category: "task" as const,
    action: "task_started" as const,
    targetId: "t1",
    title: "ریاضی",
  };
  const evLocal2 = {
    id: "act-local-only",
    timestamp: now - 1_000,
    dateStr: "2026-12-17",
    shamsiDateTime: formatTimelineShamsiDateTime(now - 1_000),
    category: "planner" as const,
    action: "planner_slot_checked" as const,
    targetId: "p1",
    title: "پارت صبح",
  };
  const evServerOnly = {
    id: "act-server-only",
    timestamp: now - 3_000,
    dateStr: "2026-12-17",
    shamsiDateTime: formatTimelineShamsiDateTime(now - 3_000),
    category: "call" as const,
    action: "call_answered" as const,
    targetId: "c1",
    title: "تماس صبح",
  };
  const evExpired = {
    id: "act-expired",
    timestamp: now - 35 * 24 * 60 * 60 * 1000,
    dateStr: "2026-11-10",
    shamsiDateTime: "1405/08/19 10:00:00",
    category: "task" as const,
    action: "task_checked" as const,
    targetId: "t-old",
    title: "قدیمی",
  };

  const mergedDirect = mergeActionTimelineEvents(
    [evLocal1, evLocal2],
    [evLocal1, evServerOnly, evExpired],
    now
  );
  assert.deepEqual(
    mergedDirect.map((e) => e.id),
    ["act-local-only", "act-server-only", "act-shared"]
  );

  const mergedDb = buildMergedDatabase(
    { [ACTION_TIMELINE_KEY]: [evLocal1, evLocal2] },
    { [ACTION_TIMELINE_KEY]: [evLocal1, evServerOnly, evExpired] },
    now
  );
  assert.deepEqual(
    mergedDb[ACTION_TIMELINE_KEY].map((e: any) => e.id),
    ["act-local-only", "act-server-only", "act-shared"]
  );
  assert.equal(isEffectivelyEmptyForSync(mergedDb), false);
  assert.equal(calculateEffectiveItemCount(mergedDb), 3);

  // Backup export/import preserves focusflow_action_timeline cleanly outside _extra_focusflow_keys
  ActionTimelineStore.log({
    id: "act-roundtrip",
    timestamp: now - 2000,
    now,
    category: "subtask",
    action: "subtask_focused",
    targetId: "t9",
    title: "فیزیک",
    detail: "فصل دوم",
  });
  const exportedRaw = exportDatabase({ includeAiMemory: false });
  const exportedParsed = JSON.parse(exportedRaw);
  assert.equal(exportedParsed[ACTION_TIMELINE_KEY].length, 1);
  assert.equal(
    exportedParsed._extra_focusflow_keys?.[ACTION_TIMELINE_KEY],
    undefined
  );

  resetEnv();
  assert.equal(importDatabase(exportedRaw, true), true);
  assert.equal(ActionTimelineStore.list(now)[0]?.id, "act-roundtrip");
});

test("PlannerTimerService logs startTimer, stopTimer, and cancelTimer actions", () => {
  resetEnv();
  const today = getGregorianToday();
  const entry = PlannerStore.create(today, {
    time_slot: "08:00 - 09:00",
    is_checked: false,
    plan_main: "60",
    plan_rest: "0",
    actual_main: "",
    actual_rest: "",
    subject: "شیمی دهم",
    order: 0,
  });

  PlannerTimerService.startTimer(entry, 60);
  PlannerTimerService.stopTimer(entry.id);

  const entry2 = PlannerStore.create(today, {
    time_slot: "09:00 - 10:00",
    is_checked: false,
    plan_main: "45",
    plan_rest: "0",
    actual_main: "",
    actual_rest: "",
    subject: "ریاضی",
    order: 1,
  });
  PlannerTimerService.startTimer(entry2, 45);
  PlannerTimerService.cancelTimer(entry2.id);

  const events = ActionTimelineStore.list();
  const actionsChronological = events.slice().reverse().map((e) => e.action);
  assert.deepEqual(actionsChronological, [
    "planner_timer_started",
    "planner_timer_stopped",
    "planner_timer_started",
    "planner_timer_canceled",
  ]);
  const stopEv = events.find((e) => e.action === "planner_timer_stopped")!;
  assert.equal(stopEv.title, "شیمی دهم");
  assert.match(stopEv.detail || "", /0د \(0% از هدف 60د\)/);
});

test("callScenarios logs JS snooze and Android native call actions with exact native timestamps and no double-logging", () => {
  resetEnv();
  const today = getGregorianToday();
  const call = CallScenarioStore.create({
    title: "تماس مطالعه صبح",
    enabled: true,
    trigger_mode: "scheduled",
    time: "07:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    max_daily_dismissals: 3,
    allowed_views: ["planner"],
    steps: [
      { id: "s1", text: "دفتر پلنر را باز کن", step_type: "confirm", auto_complete_linked: false },
      { id: "s2", text: "تایمر ۳ دقیقه شروع", step_type: "timer", duration_minutes: 3, auto_complete_linked: false },
    ],
  });

  saveActiveCallSession({
    callId: call.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: Date.now() - 60_000,
  });

  const tsAnswer = Date.now() - 50_000;
  const tsSnooze = Date.now() - 40_000;
  const tsDismiss = Date.now() - 30_000;
  const tsCompleteKilled = Date.now() - 20_000;

  processNativeCallOverlayAction({
    id: "native-ans-1",
    type: "answer",
    callId: call.id,
    dateStr: today,
    timestamp: tsAnswer,
  });

  // Duplicate native action id must not double-log
  processNativeCallOverlayAction({
    id: "native-ans-1",
    type: "answer",
    callId: call.id,
    dateStr: today,
    timestamp: tsAnswer,
  });

  // Snooze through processNativeCallOverlayAction (delegates to snoozeActiveCallSession -> single log with native timestamp)
  processNativeCallOverlayAction({
    id: "native-snz-1",
    type: "snooze",
    callId: call.id,
    dateStr: today,
    snoozeMinutes: 10,
    snoozeCount: 1,
    snoozedUntil: tsSnooze + 600_000,
    timestamp: tsSnooze,
  });

  // Direct JS snoozeActiveCallSession helper also logs once
  saveActiveCallSession({
    callId: call.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: Date.now() - 35_000,
  });
  snoozeActiveCallSession(10, { timestamp: tsSnooze + 1000 });

  // Killed-app native dismiss reason submission (cur === null or active)
  processNativeCallOverlayAction({
    id: "native-dismiss-1",
    type: "submit_dismiss_reason",
    callId: call.id,
    dateStr: today,
    snoozeCount: 3,
    reason: "خط اول علت واقعی\nخط دوم توضیح کامل\nخط سوم تعهد جبران",
    timestamp: tsDismiss,
  });
  assert.equal(getActiveCallSessionSync(), null);

  // Killed-app native step completion when cur === null still preserves action.timestamp
  processNativeCallOverlayAction({
    id: "native-comp-1",
    type: "complete_step",
    callId: call.id,
    dateStr: today,
    stepIndex: 1,
    timestamp: tsCompleteKilled,
  });

  const logs = ActionTimelineStore.list();
  const ansLogs = logs.filter((e) => e.action === "call_answered");
  assert.equal(ansLogs.length, 1);
  assert.equal(ansLogs[0].timestamp, tsAnswer);

  const snzLogs = logs.filter((e) => e.action === "call_snoozed");
  assert.equal(snzLogs.length, 2);
  assert.ok(snzLogs.some((e) => e.timestamp === tsSnooze));

  const dismissLogs = logs.filter((e) => e.action === "call_dismiss_submitted");
  assert.equal(dismissLogs.length, 1);
  assert.equal(dismissLogs[0].timestamp, tsDismiss);
  assert.match(dismissLogs[0].detail || "", /نوبت 3/);

  const stepLogs = logs.filter((e) => e.action === "call_step_completed");
  assert.equal(stepLogs.length, 1);
  assert.equal(stepLogs[0].timestamp, tsCompleteKilled);
  assert.match(stepLogs[0].detail || "", /مرحله 2: تایمر ۳ دقیقه شروع/);
});

test("buildExternalAiBriefing Section B renders chronological action timeline with Shamsi date and HH:MM:SS time", () => {
  resetEnv();
  const t1 = Date.now() - 120_000;
  const t2 = Date.now() - 60_000;
  const t3 = Date.now() - 10_000;

  ActionTimelineStore.log({
    timestamp: t1,
    category: "task",
    action: "task_started",
    targetId: "task-1",
    title: "مطالعه زیست",
    detail: "شروع تسک",
  });
  ActionTimelineStore.log({
    timestamp: t2,
    category: "subtask",
    action: "subtask_checked",
    targetId: "task-1",
    title: "مطالعه زیست",
    detail: "فصل اول",
  });
  ActionTimelineStore.log({
    timestamp: t3,
    category: "call",
    action: "call_answered",
    targetId: "call-1",
    title: "تماس نماز",
    detail: "مرحله 1: بیداری",
  });

  const briefing = buildExternalAiBriefing();
  assert.match(briefing, /تاریخچه زمانی عمل‌های کاربر/);
  const s1 = formatTimelineShamsiDateTime(t1);
  const s2 = formatTimelineShamsiDateTime(t2);
  const s3 = formatTimelineShamsiDateTime(t3);

  const idx1 = briefing.indexOf(`[${s1}] [شروع تسک | task_started] مطالعه زیست — شروع تسک`);
  const idx2 = briefing.indexOf(`[${s2}] [تیک ساب‌تسک | subtask_checked] مطالعه زیست — فصل اول`);
  const idx3 = briefing.indexOf(`[${s3}] [پاسخ به تماس | call_answered] تماس نماز — مرحله 1: بیداری`);

  assert.ok(idx1 !== -1, "Missing first chronological event in briefing");
  assert.ok(idx2 !== -1, "Missing second chronological event in briefing");
  assert.ok(idx3 !== -1, "Missing third chronological event in briefing");
  assert.ok(idx1 < idx2 && idx2 < idx3, "Events in Section B must be sorted chronologically");
});
