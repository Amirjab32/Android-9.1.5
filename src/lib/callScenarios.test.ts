import test from "node:test";
import assert from "node:assert/strict";
import {
  CallScenarioStore,
  HabitStore,
  TaskStore,
  WeekdayIndex,
  exportDatabase,
  importDatabase,
} from "./store";
import { AppSettingsService } from "./appSettings";
import { ActionTimelineStore } from "./actionTimeline";
import {
  adoptPendingNativeTrigger,
  advanceCallTimerProgress,
  clearCallCompletionForDate,
  computeRemainingCallTimerSec,
  evaluateDueCalls,
  findNextPendingStepIndex,
  formatLocalIsoDate,
  getActiveCallSessionSync,
  getCallRuntimeMeta,
  getProtectedCallIds,
  getRemotePhoneCallLock,
  getWebPendingPhoneCallLock,
  isAiStudioPreviewRuntime,
  isCallIdProtectedByActiveSession,
  isCallScheduledForDate,
  resolveCallExecutionPlan,
  completeCallStepLinkedItem,
  saveCallRuntimeMeta,
  setRemotePhoneCallLock,
  snoozeActiveCallSession,
  finishActiveCallSession,
  saveActiveCallSession,
  startManualCallPreview,
  getAllowedViewsForActiveCall,
  buildNativeCallLockPayload,
  cancelDismissReasonToActiveStep,
  countValidDismissReasonLines,
  enterDismissReasonForActiveCall,
  getCallDismissCountForDate,
  getCallDismissKey,
  getCallMaxDailyDismissals,
  processNativeCallOverlayAction,
  processNativeCallOverlayActions,
  submitDismissReasonForActiveCall,
  validateDismissReason,
} from "./callScenarios";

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

function resetStorage() {
  (globalThis as any).localStorage = createMockLocalStorage();
}

function makeLocalDate(year: number, month1: number, day: number, hour: number, minute: number): Date {
  return new Date(year, month1 - 1, day, hour, minute, 0, 0);
}

test("isCallScheduledForDate handles daily, weekdays, specific_date, and orphan-safe habit_sync", () => {
  resetStorage();

  // 2026-12-12 is Saturday (weekday 6)
  const sat = "2026-12-12";
  const sun = "2026-12-13";
  const habit = HabitStore.create({
    name: "تمرین زبان",
    color: "#6366f1",
    completed_dates: [],
    target_weekdays: [6, 1] as WeekdayIndex[],
    schedule_history: [{ effective_from: "2026-12-01", weekdays: [6, 1] }],
  });

  const daily = CallScenarioStore.create({
    title: "روزانه",
    enabled: true,
    trigger_mode: "morning_on_open",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "s1", text: "قدم اول", step_type: "confirm" }],
  });
  assert.equal(isCallScheduledForDate(daily, sat, [habit]), true);
  assert.equal(isCallScheduledForDate(daily, sun, [habit]), true);

  const weekdaysCall = CallScenarioStore.create({
    title: "روزهای خاص هفته",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "weekdays",
    weekdays: [0, 3], // Sunday & Wednesday
    allow_snooze: false,
    snooze_minutes: 5,
    steps: [{ id: "s1", text: "قدم اول", step_type: "confirm" }],
  });
  assert.equal(isCallScheduledForDate(weekdaysCall, sat, [habit]), false);
  assert.equal(isCallScheduledForDate(weekdaysCall, sun, [habit]), true);

  const specific = CallScenarioStore.create({
    title: "روز هشتم",
    enabled: true,
    trigger_mode: "scheduled",
    time: "09:00",
    schedule_type: "specific_date",
    target_date: sun,
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "s1", text: "بررسی AI", step_type: "guided_views" }],
  });
  assert.equal(isCallScheduledForDate(specific, sat, [habit]), false);
  assert.equal(isCallScheduledForDate(specific, sun, [habit]), true);

  const habitSynced = CallScenarioStore.create({
    title: "سینک با عادت",
    enabled: true,
    trigger_mode: "scheduled",
    time: "18:00",
    schedule_type: "habit_sync",
    linked_habit_id: habit.id,
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "s1", text: "مرور", step_type: "confirm" }],
  });
  assert.equal(isCallScheduledForDate(habitSynced, sat, [habit]), true);
  assert.equal(isCallScheduledForDate(habitSynced, sun, [habit]), false);

  // Orphan habit_id must not crash and must return false
  assert.equal(isCallScheduledForDate(habitSynced, sat, []), false);
});

test("resolveCallExecutionPlan, findNextPendingStepIndex, and completeCallStepLinkedItem skip completed steps and auto-complete cleanly", () => {
  resetStorage();
  const today = "2026-12-12";

  const doneHabit = HabitStore.create({
    name: "سیر صبح",
    color: "#10b981",
    completed_dates: [today],
  });
  const pendingHabit = HabitStore.create({
    name: "مطالعه کتاب",
    color: "#6366f1",
    completed_dates: [],
  });
  const pendingTask = TaskStore.create({
    title: "مرور درس ۱",
    priority: "high",
    scheduled_date: today,
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });

  const scenario = CallScenarioStore.create({
    title: "روتین صبح",
    enabled: true,
    trigger_mode: "morning_on_open",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [
      { id: "st_done", text: "سیر بخور", step_type: "confirm", linked_habit_id: doneHabit.id },
      {
        id: "st_timer",
        text: "۱۵ دقیقه کتاب بخون",
        step_type: "timer",
        duration_minutes: 15,
        linked_habit_id: pendingHabit.id,
        auto_complete_linked: true,
      },
      {
        id: "st_task",
        text: "مرور درس",
        step_type: "confirm",
        linked_task_id: pendingTask.id,
        auto_complete_linked: false,
      },
      {
        id: "st_orphan",
        text: "مرحله با لینک حذف‌شده",
        step_type: "confirm",
        linked_habit_id: "nonexistent-habit",
        linked_task_id: "nonexistent-task",
        auto_complete_linked: true,
      },
    ],
  });

  const plan = resolveCallExecutionPlan(scenario, today, TaskStore.list(), HabitStore.list());
  assert.deepEqual(plan.skippedStepIds, ["st_done"]);
  assert.equal(plan.firstPendingIndex, 1);
  assert.equal(plan.shouldTriggerCall, true);

  // Completing step 1 ticks pendingHabit because auto_complete_linked=true
  const res1 = completeCallStepLinkedItem(scenario.steps[1], today);
  assert.deepEqual(res1, { habitCompleted: true, taskCompleted: false });
  assert.ok(HabitStore.list().find((h) => h.id === pendingHabit.id)!.completed_dates.includes(today));

  // Step 2 has auto_complete_linked=false -> task stays todo
  const res2 = completeCallStepLinkedItem(scenario.steps[2], today);
  assert.deepEqual(res2, { habitCompleted: false, taskCompleted: false });
  assert.equal(TaskStore.list().find((t) => t.id === pendingTask.id)!.status, "todo");

  // Orphan links do not crash
  const resOrphan = completeCallStepLinkedItem(scenario.steps[3], today);
  assert.deepEqual(resOrphan, { habitCompleted: false, taskCompleted: false });

  // Mark pendingTask done manually and verify findNextPendingStepIndex skips it
  TaskStore.update(pendingTask.id, { status: "done", kanban_column: "done" });
  const next = findNextPendingStepIndex(
    scenario,
    1,
    plan.skippedStepIds,
    today,
    TaskStore.list(),
    HabitStore.list()
  );
  assert.equal(next.nextIndex, 3);
  assert.ok(next.skippedIds.includes("st_task"));

  // If all steps are completed today, call does not trigger at all
  const allDoneScenario = CallScenarioStore.create({
    title: "همه انجام‌شده",
    enabled: true,
    trigger_mode: "morning_on_open",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "only", text: "کار تمام", step_type: "confirm", linked_task_id: pendingTask.id }],
  });
  const emptyPlan = resolveCallExecutionPlan(allDoneScenario, today, TaskStore.list(), HabitStore.list());
  assert.equal(emptyPlan.shouldTriggerCall, false);
});

test("computeRemainingCallTimerSec preserves accurate countdown across app close and restart", () => {
  const startedAt = 1_700_000_000_000;
  // 15 minutes = 900s; after 5m 20s (320s), 580s must remain
  const rem = computeRemainingCallTimerSec(
    { timerStartedAt: startedAt, timerTargetSec: 900 },
    startedAt + 320_000
  );
  assert.equal(rem, 580);

  // Never goes negative after deadline
  assert.equal(
    computeRemainingCallTimerSec({ timerStartedAt: startedAt, timerTargetSec: 900 }, startedAt + 1_200_000),
    0
  );
});

test("evaluateDueCalls blocks auto-trigger on web, enforces morning start time, deduplicates, queues concurrent calls, and honors snooze rules", () => {
  resetStorage();

  const morning = CallScenarioStore.create({
    title: "تماس صبح",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "07:00",
    schedule_type: "daily",
    allow_snooze: false,
    snooze_minutes: 10,
    allowed_views: ["ai", "planner"],
    steps: [{ id: "m1", text: "کاپشن بپوش", step_type: "confirm" }],
  });

  const timed1 = CallScenarioStore.create({
    title: "تماس اول ساعت ۸",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "t1", text: "شروع کار", step_type: "confirm" }],
  });

  const timed2 = CallScenarioStore.create({
    title: "تماس دوم ساعت ۸",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 5,
    steps: [{ id: "t2", text: "بررسی برنامه", step_type: "guided_views" }],
  });

  const sameDayAsSnoozeWake = new Date(Date.now() + 11 * 60_000);
  const morningAt8 = makeLocalDate(
    sameDayAsSnoozeWake.getFullYear(),
    sameDayAsSnoozeWake.getMonth() + 1,
    sameDayAsSnoozeWake.getDate(),
    8,
    2
  );

  // Without forceNative (web environment), evaluateDueCalls MUST NEVER auto-trigger
  assert.equal(evaluateDueCalls(morningAt8), null);
  assert.equal(getActiveCallSessionSync(), null);

  // Before morning start time (06:30 < 07:00), morning call does not fire even on Android
  const earlyAt630 = makeLocalDate(
    sameDayAsSnoozeWake.getFullYear(),
    sameDayAsSnoozeWake.getMonth() + 1,
    sameDayAsSnoozeWake.getDate(),
    6,
    30
  );
  assert.equal(evaluateDueCalls(earlyAt630, { forceNative: true }), null);

  // At 08:02 on Android, all 3 are due: first starts and remaining 2 enter queue
  const session = evaluateDueCalls(morningAt8, { forceNative: true });
  assert.ok(session);
  assert.equal(session.callId, morning.id);
  assert.deepEqual(session.queue, [timed1.id, timed2.id]);
  assert.equal(session.stepStatus, "ringing");

  // Morning call has allow_snooze=false -> snooze must be blocked
  assert.equal(snoozeActiveCallSession(10), null);
  assert.equal(getActiveCallSessionSync()?.callId, morning.id);

  // guided_views helper respects scenario.allowed_views when stepStatus === "guided_views"
  saveActiveCallSession({ ...session, stepStatus: "guided_views" });
  assert.deepEqual(getAllowedViewsForActiveCall(getActiveCallSessionSync(), morning), ["ai", "planner"]);

  // Finishing morning call immediately advances to timed1 with timed2 still queued
  const secondSession = finishActiveCallSession();
  assert.ok(secondSession);
  assert.equal(secondSession.callId, timed1.id);
  assert.deepEqual(secondSession.queue, [timed2.id]);

  // Deduplication: re-evaluating at 08:02 must not re-fire any already-fired scenario
  const reEvaluated = evaluateDueCalls(morningAt8, { forceNative: true });
  assert.equal(reEvaluated?.callId, timed1.id);
  assert.deepEqual(reEvaluated?.queue, [timed2.id]);

  // Snoozing timed1 advances immediately to queued timed2 while storing snoozedUntil in meta
  const snoozeRes = snoozeActiveCallSession(10);
  assert.ok(snoozeRes?.snoozedUntil);
  assert.ok(getCallRuntimeMeta().snoozedUntilByCallId[timed1.id] > Date.now() - 1000);
  assert.equal(getActiveCallSessionSync()?.callId, timed2.id);

  // Finishing timed2 leaves no active call until timed1 snooze expires
  assert.equal(finishActiveCallSession(), null);
  assert.equal(getActiveCallSessionSync(), null);

  // 11 minutes later (snooze expired), timed1 rings again via evaluateDueCalls
  const futureAfterSnooze = new Date(snoozeRes!.snoozedUntil + 60_000);
  const woken = evaluateDueCalls(futureAfterSnooze, { forceNative: true });
  assert.ok(woken);
  assert.equal(woken.callId, timed1.id);
  assert.equal(woken.dateStr, formatLocalIsoDate(futureAfterSnooze));
});

test("morning_on_open is never marked completed until finished and preview/orphan-snooze stay locked", () => {
  resetStorage();

  const morning = CallScenarioStore.create({
    title: "روتین اجباری صبح",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "06:00",
    schedule_type: "daily",
    allow_snooze: false,
    snooze_minutes: 10,
    steps: [
      { id: "s1", text: "مرحله ۱", step_type: "confirm" },
      { id: "s2", text: "مرحله ۲", step_type: "confirm" },
    ],
  });

  const morningAt9 = makeLocalDate(2026, 12, 12, 9, 0);
  const s1 = evaluateDueCalls(morningAt9, { forceNative: true });
  assert.ok(s1);
  assert.equal(s1.callId, morning.id);

  // Starting a manual test preview while a real call is active must be rejected
  assert.equal(startManualCallPreview(morning.id), null);

  // Simulate incomplete interruption (session cleared without finishing): must NOT be in completedTodayByCallId
  assert.equal(getCallRuntimeMeta().completedTodayByCallId[morning.id], undefined);
  saveActiveCallSession(null);

  // Re-evaluating later on the same morning must re-trigger morning_on_open
  const morningAt915 = makeLocalDate(2026, 12, 12, 9, 15);
  const retriggered = evaluateDueCalls(morningAt915, { forceNative: true });
  assert.ok(retriggered);
  assert.equal(retriggered.callId, morning.id);

  // Orphan scenario snooze must be rejected (never silently bypasses)
  CallScenarioStore.delete(morning.id);
  assert.equal(snoozeActiveCallSession(10), null);
  assert.equal(getActiveCallSessionSync()?.callId, morning.id);

  // Restore scenario and finish properly -> completedTodayByCallId is set and no longer re-triggers today
  const recreated = CallScenarioStore.create({
    title: "دوم",
    enabled: true,
    trigger_mode: "morning_on_open",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 5,
    steps: [{ id: "x1", text: "تایید", step_type: "confirm" }],
  });
  saveActiveCallSession({
    callId: recreated.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "active_step",
    dateStr: formatLocalIsoDate(morningAt915),
    startedAt: morningAt915.getTime(),
  });
  finishActiveCallSession();
  assert.equal(getCallRuntimeMeta().completedTodayByCallId[recreated.id], formatLocalIsoDate(morningAt915));
  assert.equal(evaluateDueCalls(morningAt915, { forceNative: true }), null);
});

test("advanceCallTimerProgress and computeRemainingCallTimerSec resist backward/forward clock manipulation and survive reboot", () => {
  const startWall = 1_700_000_000_000;
  const startRt = 500_000;

  let session = {
    callId: "c1",
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "timer_running" as const,
    timerStartedAt: startWall,
    timerTargetSec: 600,
    timerElapsedSec: 0,
    timerLastWallAt: startWall,
    timerBaselineElapsedSec: 0,
    timerElapsedRealtimeAtStart: startRt,
    dateStr: "2026-12-12",
    startedAt: startWall,
  };

  // Advance 120s normally via elapsedRealtime -> 480s remaining
  session = advanceCallTimerProgress(session, startWall + 120_000, {
    currentElapsedRealtimeMs: startRt + 120_000,
  }) as typeof session;
  assert.equal(session.timerElapsedSec, 120);
  assert.equal(
    computeRemainingCallTimerSec(session, startWall + 120_000, startRt + 120_000),
    480
  );

  // User sets system wall clock FORWARD by 2 hours, while elapsedRealtime only moved +130s
  const jumpedWallForward = startWall + 7_200_000;
  const remOnForwardTamper = computeRemainingCallTimerSec(
    session,
    jumpedWallForward,
    startRt + 130_000
  );
  assert.equal(remOnForwardTamper, 470);

  // User sets system wall clock BACKWARD by 3 hours -> saved progress and timerLastWallAt never shrink
  const jumpedWallBackward = startWall - 10_800_000;
  const afterBack = advanceCallTimerProgress(session, jumpedWallBackward, {
    monotonicElapsedSec: 120,
  });
  assert.equal(afterBack.timerElapsedSec, 120);
  assert.equal(afterBack.timerLastWallAt, startWall + 120_000);
  assert.equal(computeRemainingCallTimerSec(afterBack, jumpedWallBackward), 480);

  // Device reboots (elapsedRealtime resets below rtStart, e.g. 40_000 < 500_000) after 200s real wall time
  const remAfterReboot = computeRemainingCallTimerSec(
    afterBack,
    startWall + 320_000,
    40_000
  );
  assert.equal(remAfterReboot, 280);
});

test("getProtectedCallIds protects active, queued, and snoozed calls while ignoring previews", () => {
  resetStorage();
  const c1 = CallScenarioStore.create({
    title: "فعال",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "1", text: "قدم", step_type: "confirm" }],
  });
  const c2 = CallScenarioStore.create({
    title: "در صف",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "2", text: "قدم", step_type: "confirm" }],
  });
  const c3 = CallScenarioStore.create({
    title: "آزاد",
    enabled: true,
    trigger_mode: "scheduled",
    time: "18:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "3", text: "قدم", step_type: "confirm" }],
  });

  const morningAt8 = makeLocalDate(2026, 12, 12, 8, 5);
  evaluateDueCalls(morningAt8, { forceNative: true });
  const ids = getProtectedCallIds();
  assert.equal(ids.has(c1.id), true);
  assert.equal(ids.has(c2.id), true);
  assert.equal(ids.has(c3.id), false);

  // Snooze c1 -> advances to c2, yet c1 stays protected while snoozed
  snoozeActiveCallSession(10);
  assert.equal(isCallIdProtectedByActiveSession(c1.id), true);
  assert.equal(isCallIdProtectedByActiveSession(c2.id), true);
  assert.equal(isCallIdProtectedByActiveSession(c3.id), false);

  // Preview session never locks scenario
  finishActiveCallSession();
  saveActiveCallSession({
    callId: c3.id,
    isPreview: true,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "guided_views",
    dateStr: "2026-12-12",
    startedAt: Date.now(),
  });
  assert.equal(isCallIdProtectedByActiveSession(c3.id), false);
});

test("linking a habit created after saving an unlinked call scenario defaults auto_complete_linked to true and completes habit while respecting explicit false", () => {
  resetStorage();
  const today = "2026-12-12";
  const prevWindow = (globalThis as any).window;
  const dispatchedEvents: Array<{ type: string; detail?: unknown }> = [];
  (globalThis as any).window = {
    dispatchEvent(evt: { type: string; detail?: unknown }) {
      dispatchedEvents.push({ type: evt.type, detail: evt.detail });
      return true;
    },
  };

  try {
    // 1. Create call with unlinked steps (even if auto_complete_linked: false was passed) and save
    const created = CallScenarioStore.create({
      title: "تماس قبل از ساخت عادت",
      enabled: true,
      trigger_mode: "scheduled",
      time: "09:00",
      schedule_type: "daily",
      allow_snooze: true,
      snooze_minutes: 10,
      steps: [
        {
          id: "step_unlinked_1",
          text: "عادت جدید را انجام بده",
          step_type: "confirm",
          linked_habit_id: null,
          linked_task_id: null,
          auto_complete_linked: false,
        },
        {
          id: "step_unlinked_2",
          text: "مرحله بدون تیک خودکار",
          step_type: "confirm",
          linked_habit_id: null,
          linked_task_id: null,
        },
      ],
    });

    // sanitizeCallSteps must omit auto_complete_linked when unlinked
    assert.equal(created.steps[0].auto_complete_linked, undefined);
    assert.equal("auto_complete_linked" in created.steps[0], false);
    assert.equal(created.steps[1].auto_complete_linked, undefined);

    // 2. Create habits AFTER the call was saved
    const habitAuto = HabitStore.create({
      name: "عادت جدید خودکار",
      color: "#6366f1",
      completed_dates: [],
    });
    const habitManual = HabitStore.create({
      name: "عادت با تیک غیرفعال",
      color: "#10b981",
      completed_dates: [],
    });

    // 3. Edit steps to link the newly created habits
    const updated = CallScenarioStore.update(created.id, {
      steps: [
        {
          ...created.steps[0],
          linked_habit_id: habitAuto.id,
        },
        {
          ...created.steps[1],
          linked_habit_id: habitManual.id,
          auto_complete_linked: false,
        },
      ],
    });
    assert.ok(updated);
    assert.equal(updated.steps[0].auto_complete_linked, true);
    assert.equal(updated.steps[1].auto_complete_linked, false);

    // 4. Completing step 0 checks off habitAuto for today and fires events
    dispatchedEvents.length = 0;
    const autoResult = completeCallStepLinkedItem(updated.steps[0], today);
    assert.deepEqual(autoResult, { habitCompleted: true, taskCompleted: false });
    assert.ok(
      HabitStore.list()
        .find((h) => h.id === habitAuto.id)!
        .completed_dates.includes(today)
    );
    assert.ok(dispatchedEvents.some((e) => e.type === "focusflow-habits-updated"));
    assert.ok(dispatchedEvents.some((e) => e.type === "focusflow-data-changed"));

    // 5. Completing step 1 with explicit auto_complete_linked: false does NOT check off habitManual
    const manualResult = completeCallStepLinkedItem(updated.steps[1], today);
    assert.deepEqual(manualResult, { habitCompleted: false, taskCompleted: false });
    assert.equal(
      HabitStore.list()
        .find((h) => h.id === habitManual.id)!
        .completed_dates.includes(today),
      false
    );

    // 6. Direct step object with undefined auto_complete_linked also auto-completes
    const habitDirect = HabitStore.create({
      name: "عادت با مقدار نامشخص",
      color: "#f59e0b",
      completed_dates: [],
    });
    const directResult = completeCallStepLinkedItem(
      {
        id: "step_direct",
        text: "انجام بده",
        step_type: "confirm",
        linked_habit_id: habitDirect.id,
      },
      today
    );
    assert.deepEqual(directResult, { habitCompleted: true, taskCompleted: false });
    assert.ok(
      HabitStore.list()
        .find((h) => h.id === habitDirect.id)!
        .completed_dates.includes(today)
    );
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
  }
});

test("adoptPendingNativeTrigger enforces native runtime guard, adopts cold-start alarm trigger without duplication, and queues concurrent calls", () => {
  resetStorage();
  const today = "2026-12-12";

  const first = CallScenarioStore.create({
    title: "آلارم صبح",
    enabled: true,
    trigger_mode: "scheduled",
    time: "07:30",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "f1", text: "بیدار شو", step_type: "confirm" }],
  });

  const second = CallScenarioStore.create({
    title: "تماس دوم",
    enabled: true,
    trigger_mode: "scheduled",
    time: "07:35",
    schedule_type: "daily",
    allow_snooze: false,
    snooze_minutes: 10,
    steps: [{ id: "s1", text: "مرور هدف", step_type: "confirm" }],
  });

  // Without forceNative, web/desktop never adopts native triggers
  assert.equal(
    adoptPendingNativeTrigger({
      callId: first.id,
      firedKey: `${today}_07:30`,
      dateStr: today,
    }),
    null
  );
  assert.equal(getActiveCallSessionSync(), null);

  // Adopt trigger from native alarm receiver
  const adopted = adoptPendingNativeTrigger(
    {
      callId: first.id,
      firedKey: `${today}_07:30`,
      dateStr: today,
      triggeredAtMs: 1_700_000_000_000,
    },
    { forceNative: true }
  );
  assert.ok(adopted);
  assert.equal(adopted.callId, first.id);
  assert.equal(adopted.stepStatus, "ringing");
  assert.equal(adopted.firedKey, `${today}_07:30`);
  assert.equal(getCallRuntimeMeta().firedKeysByCallId[first.id], `${today}_07:30`);

  // Subsequent evaluateDueCalls at 07:31 must NOT duplicate or reset the adopted session
  const at731 = makeLocalDate(2026, 12, 12, 7, 31);
  const reEvaluated = evaluateDueCalls(at731, { forceNative: true });
  assert.equal(reEvaluated?.callId, first.id);

  // Adopting a second trigger while first is active appends second to queue without interrupting first
  const queued = adoptPendingNativeTrigger(
    {
      callId: second.id,
      firedKey: `${today}_07:35`,
      dateStr: today,
    },
    { forceNative: true }
  );
  assert.ok(queued);
  assert.equal(queued.callId, first.id);
  assert.deepEqual(queued.queue, [second.id]);
});

test("processNativeCallOverlayActions handles answer, timer lifecycle, snooze, complete_step, idempotency, and post-clear linked completion", () => {
  resetStorage();
  const today = "2026-12-12";

  const habit1 = HabitStore.create({
    name: "ورزش صبح",
    color: "#10b981",
    completed_dates: [],
  });
  const task2 = TaskStore.create({
    title: "مطالعه مقاله",
    priority: "high",
    scheduled_date: today,
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });

  const scenario = CallScenarioStore.create({
    title: "روتین ترکیبی",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [
      {
        id: "st1",
        text: "۱۰ دقیقه نرمش",
        step_type: "timer",
        duration_minutes: 10,
        linked_habit_id: habit1.id,
        auto_complete_linked: true,
      },
      {
        id: "st2",
        text: "مقاله را بخوان",
        step_type: "confirm",
        linked_task_id: task2.id,
        auto_complete_linked: true,
      },
    ],
  });

  const initialSession = {
    callId: scenario.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing" as const,
    dateStr: today,
    startedAt: 1_700_000_000_000,
  };
  saveActiveCallSession(initialSession);

  // Verify buildNativeCallLockPayload builds stepsJson and hasStepAudio accurately
  const payload = buildNativeCallLockPayload(initialSession, scenario, "xiaomi", "");
  assert.equal(payload.metadata.callId, scenario.id);
  assert.equal(payload.metadata.hasNextStep, true);
  assert.equal(payload.metadata.allowSnooze, true);
  assert.equal(payload.metadata.hasStepAudio, false);
  const parsedSteps = JSON.parse(payload.metadata.stepsJson || "[]");
  assert.equal(parsedSteps.length, 2);
  assert.equal(parsedSteps[0].stepType, "timer");
  assert.equal(parsedSteps[0].hasStepAudio, false);
  assert.equal(parsedSteps[1].stepType, "confirm");
  assert.equal(parsedSteps[1].hasStepAudio, false);

  const scenarioWithAudio = {
    ...scenario,
    steps: [
      { ...scenario.steps[0], local_audio_ref: "ref_step_0" },
      scenario.steps[1],
    ],
  };
  const audioPayload = buildNativeCallLockPayload(
    initialSession,
    scenarioWithAudio,
    "xiaomi",
    "",
    null,
    { ref_step_0: true }
  );
  assert.equal(audioPayload.metadata.hasStepAudio, true);
  const parsedAudioSteps = JSON.parse(audioPayload.metadata.stepsJson || "[]");
  assert.equal(parsedAudioSteps[0].hasStepAudio, true);
  assert.equal(parsedAudioSteps[1].hasStepAudio, false);

  // 1. Answer + start_timer + extend_timer + timer_finished
  const startedAt = 1_700_000_010_000;
  let updated = processNativeCallOverlayActions([
    { id: "act-1", type: "answer", callId: scenario.id, stepIndex: 0, dateStr: today },
    {
      id: "act-2",
      type: "start_timer",
      callId: scenario.id,
      stepIndex: 0,
      dateStr: today,
      timerTargetSec: 600,
      timerStartedAt: startedAt,
      timerElapsedRealtimeAtStart: 50_000,
    },
  ]);
  assert.equal(updated?.stepStatus, "timer_running");
  assert.equal(updated?.timerTargetSec, 600);
  assert.equal(updated?.timerElapsedRealtimeAtStart, 50_000);

  updated = processNativeCallOverlayAction({
    id: "act-3",
    type: "timer_finished",
    callId: scenario.id,
    stepIndex: 0,
    dateStr: today,
    timerTargetSec: 600,
  });
  assert.equal(updated?.stepStatus, "timer_finished");
  assert.ok(HabitStore.list().find((h) => h.id === habit1.id)!.completed_dates.includes(today));

  // Complete step 0 (advances to step 1). Duplicate action ID must NOT skip step 1!
  updated = processNativeCallOverlayActions([
    { id: "act-4", type: "complete_step", callId: scenario.id, stepIndex: 0, dateStr: today },
    { id: "act-4", type: "complete_step", callId: scenario.id, stepIndex: 0, dateStr: today },
  ]);
  assert.equal(updated?.currentStepIndex, 1);
  assert.equal(updated?.stepStatus, "active_step");

  // Extend check on separate session -> snooze override check
  const snoozeOverride = Date.now() + 7 * 60_000;
  const snoozed = processNativeCallOverlayAction({
    id: "act-5",
    type: "snooze",
    callId: scenario.id,
    snoozeMinutes: 7,
    snoozedUntil: snoozeOverride,
    dateStr: today,
  });
  assert.equal(snoozed?.snoozedUntil, snoozeOverride);
  assert.equal(getCallRuntimeMeta().snoozedUntilByCallId[scenario.id], snoozeOverride);

  // Even if active session was cleared natively before JS resumed, complete_step on step 1 MUST tick linked task2 & mark completedTodayByCallId
  saveActiveCallSession(null);
  processNativeCallOverlayAction({
    id: "act-6",
    type: "complete_step",
    callId: scenario.id,
    stepIndex: 1,
    dateStr: today,
  });
  assert.equal(TaskStore.list().find((t) => t.id === task2.id)!.status, "done");
  assert.equal(getCallRuntimeMeta().completedTodayByCallId[scenario.id], today);
});

test("activate_from_date blocks triggering today and waits until tomorrow at configured start time", () => {
  resetStorage();
  const today = "2026-12-13";
  const tomorrow = "2026-12-14";

  const morning = CallScenarioStore.create({
    title: "تماس صبحگاهی ۵ صبح",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "05:00",
    schedule_type: "daily",
    activate_from_date: tomorrow,
    allow_snooze: false,
    snooze_minutes: 10,
    steps: [{ id: "m1", text: "بیدار شو", step_type: "confirm" }],
  });

  const scheduled = CallScenarioStore.create({
    title: "مرور عصر",
    enabled: true,
    trigger_mode: "scheduled",
    time: "14:00",
    schedule_type: "daily",
    activate_from_date: tomorrow,
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "s1", text: "مرور کن", step_type: "confirm" }],
  });

  assert.equal(isCallScheduledForDate(morning, today, []), false);
  assert.equal(isCallScheduledForDate(scheduled, today, []), false);
  assert.equal(isCallScheduledForDate(morning, tomorrow, []), true);
  assert.equal(isCallScheduledForDate(scheduled, tomorrow, []), true);

  // Later today (14:05): neither fires because activate_from_date is tomorrow
  const todayAfternoon = makeLocalDate(2026, 12, 13, 14, 5);
  assert.equal(evaluateDueCalls(todayAfternoon, { forceNative: true }), null);

  // Tomorrow at 04:55 (before 05:00): morning_on_open still waits
  const tomorrowEarly = makeLocalDate(2026, 12, 14, 4, 55);
  assert.equal(evaluateDueCalls(tomorrowEarly, { forceNative: true }), null);

  // Tomorrow at 05:01: morning_on_open fires cleanly
  const tomorrowDue = makeLocalDate(2026, 12, 14, 5, 1);
  const fired = evaluateDueCalls(tomorrowDue, { forceNative: true });
  assert.ok(fired);
  assert.equal(fired.callId, morning.id);
});

test("getWebPendingPhoneCallLock locks Web/PWA for active remote phone lock or uncompleted due calls and unlocks on completion", () => {
  resetStorage();
  const today = "2026-12-13";
  const nowDue = makeLocalDate(2026, 12, 13, 8, 5);
  const nowBeforeDue = makeLocalDate(2026, 12, 13, 7, 30);

  const habit = HabitStore.create({
    name: "روتین صبح",
    color: "#6366f1",
    completed_dates: [],
  });

  const morning = CallScenarioStore.create({
    title: "تماس صبح",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "st1", text: "تکمیل عادت", step_type: "confirm", linked_habit_id: habit.id }],
  });

  // Before 08:00 and no remote lock -> unlocked
  assert.equal(getWebPendingPhoneCallLock(nowBeforeDue), null);

  // Remote lock active on phone even before local check -> locked with active_on_phone
  setRemotePhoneCallLock({
    callId: morning.id,
    title: morning.title,
    stepStatus: "ringing",
    dateStr: today,
    startedAt: nowBeforeDue.getTime(),
    updated_at: nowBeforeDue.getTime(),
  });
  const remoteLocked = getWebPendingPhoneCallLock(nowBeforeDue);
  assert.ok(remoteLocked);
  assert.equal(remoteLocked.reason, "active_on_phone");
  assert.equal(remoteLocked.callId, morning.id);

  // Snoozing unlocks Web until snooze expires
  saveCallRuntimeMeta({
    firedKeysByCallId: {},
    snoozedUntilByCallId: { [morning.id]: nowDue.getTime() + 10 * 60_000 },
    completedTodayByCallId: {},
  });
  assert.equal(getWebPendingPhoneCallLock(nowDue), null);

  // Clearing remoteLock & snooze at 08:05 -> still locks Web as due_today until completed
  setRemotePhoneCallLock(null);
  saveCallRuntimeMeta({
    firedKeysByCallId: { [morning.id]: `morning_${today}` },
    snoozedUntilByCallId: {},
    completedTodayByCallId: {},
  });
  const dueLocked = getWebPendingPhoneCallLock(nowDue);
  assert.ok(dueLocked);
  assert.equal(dueLocked.reason, "due_today");

  // Completing on phone syncs completedTodayByCallId -> unlocks Web immediately
  saveCallRuntimeMeta({
    firedKeysByCallId: { [morning.id]: `morning_${today}` },
    snoozedUntilByCallId: {},
    completedTodayByCallId: { [morning.id]: today },
  });
  assert.equal(getWebPendingPhoneCallLock(nowDue), null);
});

test("exportDatabase and importDatabase sync call runtime meta & remote lock and exclude focusflow_active_call_session", () => {
  resetStorage();
  const today = "2026-12-13";
  saveActiveCallSession({
    callId: "c1",
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: 1_700_000_000_000,
  });
  saveCallRuntimeMeta({
    firedKeysByCallId: { c1: `morning_${today}` },
    snoozedUntilByCallId: {},
    completedTodayByCallId: { c1: today },
  });
  setRemotePhoneCallLock({
    callId: "c1",
    title: "تماس تست",
    stepStatus: "active_step",
    dateStr: today,
    startedAt: 1_700_000_000_000,
    updated_at: 1_700_000_001_000,
  });

  const exported = JSON.parse(exportDatabase({ includeAiMemory: false }));
  assert.equal(exported.focusflow_call_runtime_meta.completedTodayByCallId.c1, today);
  assert.equal(exported.focusflow_call_remote_lock.callId, "c1");
  assert.equal(exported._extra_focusflow_keys?.focusflow_active_call_session, undefined);

  // Clearing remote lock -> exports null and removes localStorage key on import
  setRemotePhoneCallLock(null);
  const exportedCleared = JSON.parse(exportDatabase({ includeAiMemory: false }));
  assert.equal(exportedCleared.focusflow_call_remote_lock, null);

  // Simulate another browser having stale lock and importing cleared state
  setRemotePhoneCallLock({
    callId: "c1",
    title: "قدیمی",
    stepStatus: "ringing",
    dateStr: today,
    startedAt: 1_700_000_000_000,
    updated_at: 1_700_000_000_500,
  });
  assert.equal(importDatabase(JSON.stringify(exportedCleared), false), true);
  assert.equal(getRemotePhoneCallLock(), null);
});

test("clearCallCompletionForDate clears today completion and firedKey so rescheduled or overridden calls can trigger today", () => {
  resetStorage();
  const today = "2026-12-14";
  const otherDay = "2026-12-13";

  const morning = CallScenarioStore.create({
    title: "صبحگاهی",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "07:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "m1", text: "بیدار شو", step_type: "confirm" }],
  });

  const untouched = CallScenarioStore.create({
    title: "سایر",
    enabled: true,
    trigger_mode: "scheduled",
    time: "12:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "u1", text: "مرور", step_type: "confirm" }],
  });

  saveCallRuntimeMeta({
    firedKeysByCallId: {
      [morning.id]: `morning_${today}`,
      [untouched.id]: `${today}_12:00`,
    },
    snoozedUntilByCallId: {},
    completedTodayByCallId: {
      [morning.id]: today,
      [untouched.id]: otherDay,
    },
  });

  clearCallCompletionForDate(morning.id, today);

  const meta = getCallRuntimeMeta();
  assert.equal(meta.completedTodayByCallId[morning.id], undefined);
  assert.equal(meta.firedKeysByCallId[morning.id], undefined);
  assert.equal(meta.completedTodayByCallId[untouched.id], otherDay);
  assert.equal(meta.firedKeysByCallId[untouched.id], `${today}_12:00`);

  const dueNow = makeLocalDate(2026, 12, 14, 10, 0);
  const triggered = evaluateDueCalls(dueNow, { forceNative: true });
  assert.ok(triggered);
  assert.equal(triggered.callId, morning.id);
});

test("validateDismissReason, countValidDismissReasonLines, and getCallMaxDailyDismissals enforce strict rules", () => {
  assert.equal(getCallMaxDailyDismissals(undefined), 3);
  assert.equal(getCallMaxDailyDismissals({ max_daily_dismissals: 0 }), 3);
  assert.equal(getCallMaxDailyDismissals({ max_daily_dismissals: 15 }), 10);
  assert.equal(getCallMaxDailyDismissals({ max_daily_dismissals: 2 }), 2);

  assert.equal(countValidDismissReasonLines("الف\nببببب\nججججج"), 2);
  assert.equal(validateDismissReason("خط۱\nخط۲").valid, false);
  assert.equal(validateDismissReason("خط اول\nخط دوم\nخط سوم").valid, false); // < 30 trimmed chars
  const ok = validateDismissReason(
    "خط اول توضیح کامل درباره دلیل توقف\nخط دوم جبران برنامه در ادامه روز\nخط سوم ثبت وضعیت خستگی"
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.validLines, 3);
  assert.ok(ok.totalTrimmedChars >= 30);
});

test("3-dismiss limit tracks daily snoozes, handles dismiss_reason transitions, logs reason, marks completed today, and advances queue", () => {
  resetStorage();
  const today = "2026-12-14";

  const callA = CallScenarioStore.create({
    title: "تماس اول",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    max_daily_dismissals: 3,
    steps: [{ id: "a1", text: "شروع کار اول", step_type: "confirm" }],
  });
  const callB = CallScenarioStore.create({
    title: "تماس دوم صف",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:05",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "b1", text: "کار دوم", step_type: "confirm" }],
  });

  saveActiveCallSession({
    callId: callA.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: 1_700_000_000_000,
    queue: [callB.id],
  });

  // 1st snooze -> count = 1, advances to queued callB while snoozing callA
  const sn1 = snoozeActiveCallSession(10);
  assert.equal(sn1?.snoozeCount, 1);
  assert.equal(getCallDismissCountForDate(callA.id, today), 1);
  assert.equal(getActiveCallSessionSync()?.callId, callB.id);

  // Restore callA as ringing (simulating snooze wake-up) -> 2nd snooze -> count = 2
  saveActiveCallSession({
    callId: callA.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: 1_700_000_600_000,
    queue: [callB.id],
  });

  // Native payload must expose snoozeCountToday=1 & maxDailyDismissals=3 before 2nd snooze
  const payloadBefore2 = buildNativeCallLockPayload(
    getActiveCallSessionSync()!,
    callA,
    "system",
    ""
  );
  assert.equal(payloadBefore2.metadata.snoozeCountToday, 1);
  assert.equal(payloadBefore2.metadata.maxDailyDismissals, 3);

  const sn2 = snoozeActiveCallSession(10);
  assert.equal(sn2?.snoozeCount, 2);
  assert.equal(getCallDismissCountForDate(callA.id, today), 2);

  // Wake callA again on 3rd attempt -> enter dismiss_reason silently
  saveActiveCallSession({
    callId: callA.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: 1_700_001_200_000,
    queue: [callB.id],
  });

  const entered = enterDismissReasonForActiveCall();
  assert.equal(entered?.stepStatus, "dismiss_reason");
  assert.deepEqual(entered?.queue, [callB.id]);

  // Fallback ("منصرف شدم، انجام می‌دهم") transitions back to active_step
  const cancelled = cancelDismissReasonToActiveStep();
  assert.equal(cancelled?.stepStatus, "active_step");

  // Re-enter via native overlay action
  const reEntered = processNativeCallOverlayAction({
    id: "act_enter_1",
    type: "enter_dismiss_reason",
    callId: callA.id,
    dateStr: today,
  });
  assert.equal(reEntered?.stepStatus, "dismiss_reason");

  // Invalid reason rejected
  const invalidSubmit = submitDismissReasonForActiveCall("کوتاه");
  assert.equal(invalidSubmit.ok, false);
  assert.equal(getActiveCallSessionSync()?.stepStatus, "dismiss_reason");

  // Valid 3-line reason logs to dismissedLogs, marks callA completed today, clears snooze, and advances to callB
  const validReason = [
    "جلسه اضطراری خارج از برنامه پیش آمد",
    "زمان مطالعه جبرانی برای ساعت ۲۱ تنظیم شد",
    "تعهد کامل برای جبران صددرصدی امروز",
  ].join("\n");
  const submitted = processNativeCallOverlayActions([
    {
      id: "act_submit_1",
      type: "submit_dismiss_reason",
      callId: callA.id,
      dateStr: today,
      snoozeCount: 3,
      reason: validReason,
      timestamp: 1_700_001_250_000,
    },
  ]);

  assert.equal(submitted?.callId, callB.id);
  assert.equal(submitted?.stepStatus, "ringing");

  const meta = getCallRuntimeMeta();
  assert.equal(meta.completedTodayByCallId[callA.id], today);
  assert.equal(meta.snoozedUntilByCallId[callA.id], undefined);
  assert.equal(meta.snoozeCountByCallDate?.[getCallDismissKey(callA.id, today)], 3);
  assert.equal(meta.dismissedLogs?.length, 1);
  assert.equal(meta.dismissedLogs?.[0].callId, callA.id);
  assert.equal(meta.dismissedLogs?.[0].snoozeCount, 3);
  assert.equal(meta.dismissedLogs?.[0].reason, validReason);
});

test("processNativeCallOverlayActions replays multi-snooze batches across process kill, snooze->answer, null-session snooze, and idempotency", () => {
  resetStorage();
  const today = "2026-12-14";

  const callA = CallScenarioStore.create({
    title: "تماس چندتعویقی",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    max_daily_dismissals: 4,
    steps: [{ id: "s1", text: "شروع کار", step_type: "confirm" }],
  });

  saveActiveCallSession({
    callId: callA.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: 1_700_000_000_000,
  });

  const t1 = 1_700_000_600_000;
  const t2 = 1_700_001_200_000;
  const dismissKey = getCallDismissKey(callA.id, today);

  // Batch replay when WebView was killed across 2 native snoozes before opening
  const afterTwoSnoozes = processNativeCallOverlayActions([
    {
      id: "kill_sn_1",
      type: "snooze",
      callId: callA.id,
      dateStr: today,
      snoozeMinutes: 10,
      snoozedUntil: t1,
      snoozeCount: 1,
    },
    {
      id: "kill_sn_2",
      type: "snooze",
      callId: callA.id,
      dateStr: today,
      snoozeMinutes: 10,
      snoozedUntil: t2,
      snoozeCount: 2,
    },
  ]);

  assert.equal(afterTwoSnoozes?.callId, callA.id);
  assert.equal(afterTwoSnoozes?.snoozedUntil, t2);
  assert.equal(getCallDismissCountForDate(callA.id, today), 2);
  assert.equal(getCallRuntimeMeta().snoozedUntilByCallId[callA.id], t2);

  // If user subsequently answered on native wakeup in the same replay stream, answer clears snoozedUntil
  const afterAnswer = processNativeCallOverlayActions([
    {
      id: "kill_ans_1",
      type: "answer",
      callId: callA.id,
      dateStr: today,
      stepIndex: 0,
    },
  ]);
  assert.equal(afterAnswer?.stepStatus, "active_step");
  assert.equal(afterAnswer?.snoozedUntil, undefined);
  assert.equal(getCallRuntimeMeta().snoozedUntilByCallId[callA.id], undefined);

  // Replay snooze -> enter_dismiss_reason -> submit_dismiss_reason in one killed-WebView batch
  const validReason = [
    "خط اول دلیل موجه لغو اضطراری",
    "خط دوم برنامه جایگزین برای ساعت ۲۱",
    "خط سوم تایید کامل مسئولیت امروز",
  ].join("\n");
  const afterFullBatch = processNativeCallOverlayActions([
    {
      id: "kill_sn_3",
      type: "snooze",
      callId: callA.id,
      dateStr: today,
      snoozeMinutes: 10,
      snoozedUntil: t2 + 600_000,
      snoozeCount: 3,
    },
    {
      id: "kill_enter_dr",
      type: "enter_dismiss_reason",
      callId: callA.id,
      dateStr: today,
    },
    {
      id: "kill_submit_dr",
      type: "submit_dismiss_reason",
      callId: callA.id,
      dateStr: today,
      snoozeCount: 4,
      reason: validReason,
      timestamp: t2 + 650_000,
    },
  ]);

  assert.equal(afterFullBatch, null);
  const metaAfter = getCallRuntimeMeta();
  assert.equal(metaAfter.snoozeCountByCallDate?.[dismissKey], 4);
  assert.equal(metaAfter.completedTodayByCallId[callA.id], today);
  assert.equal(metaAfter.snoozedUntilByCallId[callA.id], undefined);
  assert.equal(metaAfter.dismissedLogs?.length, 1);

  // Replaying the same action IDs must be strictly idempotent (no duplicate logs)
  processNativeCallOverlayActions([
    {
      id: "kill_submit_dr",
      type: "submit_dismiss_reason",
      callId: callA.id,
      dateStr: today,
      snoozeCount: 4,
      reason: validReason,
      timestamp: t2 + 650_000,
    },
  ]);
  assert.equal(getCallRuntimeMeta().dismissedLogs?.length, 1);

  // Even when active session is null (e.g. cleared/overwritten), native snooze replay increments count
  const callB = CallScenarioStore.create({
    title: "تماس بدون سشن فعال",
    enabled: true,
    trigger_mode: "scheduled",
    time: "10:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 15,
    max_daily_dismissals: 2,
    steps: [{ id: "b1", text: "مرور", step_type: "confirm" }],
  });
  saveActiveCallSession(null);
  const tB = 1_700_002_000_000;
  processNativeCallOverlayAction({
    id: "null_cur_snooze_1",
    type: "snooze",
    callId: callB.id,
    dateStr: today,
    snoozeMinutes: 15,
    snoozedUntil: tB,
    snoozeCount: 1,
  });
  assert.equal(getCallDismissCountForDate(callB.id, today), 1);
  assert.equal(getCallRuntimeMeta().snoozedUntilByCallId[callB.id], tB);
});

test("buildNativeCallLockPayload includes whitelistedAppsJson and preserves 3-minute Fajr timer duration", () => {
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;
  const today = formatLocalIsoDate(new Date());

  AppSettingsService.update({
    callWhitelistedApps: [
      { packageName: "com.xiaomi.smarthome", label: "نور قرمز لامپ" },
      { packageName: "com.focusflow.app", label: "Self Ignored" },
    ],
  });

  const fajrCall = CallScenarioStore.create({
    title: "نماز صبح",
    enabled: true,
    trigger_mode: "scheduled",
    time: "05:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 5,
    max_daily_dismissals: 2,
    steps: [
      {
        id: "fajr_step_1",
        text: "بیدار شو و نماز صبح بخوان",
        step_type: "timer",
        duration_minutes: 3,
      },
    ],
  });

  // Verify CallScenarioStore.list preserves duration_minutes: 3
  const storedFajr = CallScenarioStore.get(fajrCall.id);
  assert.equal(storedFajr?.steps[0]?.duration_minutes, 3);

  const session = startManualCallPreview(fajrCall.id);
  assert.ok(session);
  const payload = buildNativeCallLockPayload(session!, storedFajr, "system", "");
  assert.equal(payload.metadata.durationMinutes, 3);
  const stepsSnapshot = JSON.parse(payload.metadata.stepsJson || "[]");
  assert.equal(stepsSnapshot[0]?.durationMinutes, 3);

  const parsedWhitelist = JSON.parse(payload.metadata.whitelistedAppsJson || "[]");
  assert.deepEqual(parsedWhitelist, [
    { packageName: "com.xiaomi.smarthome", label: "نور قرمز لامپ" },
  ]);

  finishActiveCallSession();

  // processNativeCallOverlayAction logs whitelist_app_opened for real sessions without clearing them
  saveActiveCallSession({
    callId: fajrCall.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "ringing",
    dateStr: today,
    startedAt: Date.now() - 90_000,
  });
  const logTs = Date.now() - 60_000;
  const afterWhitelistOpen = processNativeCallOverlayAction({
    id: "wl_open_1",
    type: "whitelist_app_opened",
    callId: fajrCall.id,
    stepIndex: 0,
    dateStr: today,
    packageName: "com.xiaomi.smarthome",
    appLabel: "نور قرمز لامپ",
    timestamp: logTs,
  });

  assert.equal(afterWhitelistOpen?.callId, fajrCall.id);
  assert.equal(afterWhitelistOpen?.stepStatus, "ringing");

  const events = ActionTimelineStore.list();
  const wlEvent = events.find((ev) => ev.id === "call_act_wl_open_1");
  assert.ok(wlEvent);
  assert.equal(wlEvent.action, "whitelist_app_opened");
  assert.equal(wlEvent.timestamp, logTs);
  assert.ok(wlEvent.detail?.includes("نور قرمز لامپ (com.xiaomi.smarthome)"));

  finishActiveCallSession();
});

test("getWebPendingPhoneCallLock bypasses lock only in Google AI Studio preview without modifying call storage and enforces normally on production, workers.dev, localhost, and standalone PWA", () => {
  resetStorage();
  const today = "2026-12-15";
  const nowDue = makeLocalDate(2026, 12, 15, 9, 30);

  const scenario = CallScenarioStore.create({
    title: "تماس اجباری تست پیش‌نمایش",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "08:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    steps: [{ id: "s1", text: "قدم اول", step_type: "confirm" }],
  });

  setRemotePhoneCallLock({
    callId: scenario.id,
    title: scenario.title,
    stepStatus: "ringing",
    dateStr: today,
    startedAt: nowDue.getTime() - 60_000,
    updated_at: nowDue.getTime() - 30_000,
  });
  saveCallRuntimeMeta({
    firedKeysByCallId: { [scenario.id]: `morning_${today}` },
    snoozedUntilByCallId: {},
    completedTodayByCallId: {},
  });

  const beforeScenariosRaw = localStorage.getItem("focusflow_call_scenarios");
  const beforeMetaRaw = localStorage.getItem("focusflow_call_runtime_meta");
  const beforeRemoteLockRaw = localStorage.getItem("focusflow_call_remote_lock");

  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;

  const setMockEnv = (opts: {
    hostname: string;
    isIframe?: boolean;
    ancestorOrigins?: string[];
    referrer?: string;
    standaloneNav?: boolean;
    standaloneMedia?: boolean;
  }) => {
    const winSelf = { id: "self" };
    const winTop = opts.isIframe ? { id: "top" } : winSelf;
    (globalThis as any).window = {
      self: winSelf,
      top: winTop,
      navigator: {
        ...(opts.standaloneNav ? { standalone: true } : {}),
      },
      matchMedia: (query: string) => ({
        matches: query === "(display-mode: standalone)" ? Boolean(opts.standaloneMedia) : false,
      }),
      location: {
        hostname: opts.hostname,
        ...(opts.ancestorOrigins ? { ancestorOrigins: opts.ancestorOrigins } : {}),
      },
    };
    (globalThis as any).document = {
      referrer: opts.referrer ?? "",
    };
  };

  try {
    // Node / undefined window -> not AI Studio preview, enforces lock
    delete (globalThis as any).window;
    delete (globalThis as any).document;
    assert.equal(isAiStudioPreviewRuntime(), false);
    assert.ok(getWebPendingPhoneCallLock(nowDue));

    // AI Studio & Cloud Run preview hostnames -> bypasses lock & leaves storage untouched
    for (const host of [
      "abc.scf.usercontent.goog",
      "preview.usercontent.goog",
      "xyz.googleusercontent.com",
      "aistudio.google.com",
      "ai.studio",
      "ais-dev-u24s2rs37a5zlszbmwvjux-76890631953.europe-west2.run.app",
    ]) {
      setMockEnv({ hostname: host });
      assert.equal(isAiStudioPreviewRuntime(), true, `Expected preview true for ${host}`);
      assert.equal(getWebPendingPhoneCallLock(nowDue), null, `Expected lock null for ${host}`);
    }

    // Iframe embedded in AI Studio via ancestorOrigins or document.referrer -> bypasses lock
    setMockEnv({
      hostname: "localhost",
      isIframe: true,
      ancestorOrigins: ["https://aistudio.google.com"],
    });
    assert.equal(isAiStudioPreviewRuntime(), true);
    assert.equal(getWebPendingPhoneCallLock(nowDue), null);

    setMockEnv({
      hostname: "localhost",
      isIframe: true,
      referrer: "https://ai.studio/apps/drive/123",
    });
    assert.equal(isAiStudioPreviewRuntime(), true);
    assert.equal(getWebPendingPhoneCallLock(nowDue), null);

    // Storage keys MUST remain intact and un-erased after preview bypass
    assert.equal(localStorage.getItem("focusflow_call_scenarios"), beforeScenariosRaw);
    assert.equal(localStorage.getItem("focusflow_call_runtime_meta"), beforeMetaRaw);
    assert.equal(localStorage.getItem("focusflow_call_remote_lock"), beforeRemoteLockRaw);

    // Production / cloud hosts MUST enforce lock even if embedded or spoofing referrer
    for (const prodHost of [
      "studywork.amirjab32.ir",
      "focusflow.amirjab32.workers.dev",
    ]) {
      setMockEnv({
        hostname: prodHost,
        isIframe: true,
        ancestorOrigins: ["https://aistudio.google.com"],
        referrer: "https://aistudio.google.com/",
      });
      assert.equal(isAiStudioPreviewRuntime(), false, `Expected preview false for ${prodHost}`);
      const lock = getWebPendingPhoneCallLock(nowDue);
      assert.ok(lock, `Expected lock enforced for ${prodHost}`);
      assert.equal(lock?.callId, scenario.id);
    }

    // Localhost & top-level web browsers MUST enforce lock normally
    for (const webHost of ["localhost", "127.0.0.1", "my-custom-desktop.local"]) {
      setMockEnv({ hostname: webHost, isIframe: false });
      assert.equal(isAiStudioPreviewRuntime(), false, `Expected preview false for ${webHost}`);
      const lock = getWebPendingPhoneCallLock(nowDue);
      assert.ok(lock, `Expected lock enforced for ${webHost}`);
      assert.equal(lock?.callId, scenario.id);
    }

    // Non-AI-Studio iframe on localhost MUST still enforce lock
    setMockEnv({
      hostname: "localhost",
      isIframe: true,
      ancestorOrigins: ["https://example.com"],
      referrer: "https://example.com/frame",
    });
    assert.equal(isAiStudioPreviewRuntime(), false);
    assert.ok(getWebPendingPhoneCallLock(nowDue));

    // Standalone PWA mode MUST enforce lock even if hostname matches preview domain
    setMockEnv({
      hostname: "ais-dev-demo.europe-west2.run.app",
      standaloneMedia: true,
    });
    assert.equal(isAiStudioPreviewRuntime(), false);
    assert.ok(getWebPendingPhoneCallLock(nowDue));

    setMockEnv({
      hostname: "ais-dev-demo.europe-west2.run.app",
      standaloneNav: true,
    });
    assert.equal(isAiStudioPreviewRuntime(), false);
    assert.ok(getWebPendingPhoneCallLock(nowDue));
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
    if (prevDocument === undefined) {
      delete (globalThis as any).document;
    } else {
      (globalThis as any).document = prevDocument;
    }
  }
});

test("3-minute (180s) Fajr timer start/countdown and idempotent whitelist_app_opened logging work accurately", () => {
  resetStorage();
  const today = formatLocalIsoDate(new Date());

  const fajr = CallScenarioStore.create({
    title: "نماز صبح",
    enabled: true,
    trigger_mode: "scheduled",
    time: "05:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 5,
    max_daily_dismissals: 2,
    steps: [
      {
        id: "fajr_3m",
        text: "بیدار شو و نماز صبح را بخوان",
        step_type: "timer",
        duration_minutes: 3,
      },
    ],
  });

  const baseNow = Date.now();
  saveActiveCallSession({
    callId: fajr.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "active_step",
    dateStr: today,
    startedAt: baseNow - 60_000,
  });

  const exactWlTimestamp = baseNow - 35_000;
  // Replaying same whitelist_app_opened action ID must log exactly once
  processNativeCallOverlayActions([
    {
      id: "wl_dedup_1",
      type: "whitelist_app_opened",
      callId: fajr.id,
      stepIndex: 0,
      dateStr: today,
      packageName: "com.xiaomi.smarthome",
      appLabel: "نور قرمز لامپ",
      timestamp: exactWlTimestamp,
    },
    {
      id: "wl_dedup_1",
      type: "whitelist_app_opened",
      callId: fajr.id,
      stepIndex: 0,
      dateStr: today,
      packageName: "com.xiaomi.smarthome",
      appLabel: "نور قرمز لامپ",
      timestamp: exactWlTimestamp + 5000,
    },
  ]);

  const wlLogs = ActionTimelineStore.list(baseNow).filter((e) => e.action === "whitelist_app_opened");
  assert.equal(wlLogs.length, 1);
  assert.equal(wlLogs[0].timestamp, exactWlTimestamp);

  // Starting timer on Fajr 3-minute step must use 180s (not default 5m=300s or 10m=600s)
  const startWallMs = baseNow - 20_000;
  const started = processNativeCallOverlayAction({
    id: "fajr_start_3m",
    type: "start_timer",
    callId: fajr.id,
    stepIndex: 0,
    dateStr: today,
    timerStartedAt: startWallMs,
    timestamp: startWallMs,
  });

  assert.equal(started?.stepStatus, "timer_running");
  assert.equal(started?.timerTargetSec, 180);
  assert.equal(computeRemainingCallTimerSec(started!, startWallMs + 60_000), 120);
  assert.equal(computeRemainingCallTimerSec(started!, startWallMs + 180_000), 0);

  finishActiveCallSession();
});



