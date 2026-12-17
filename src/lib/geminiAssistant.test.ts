import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_COACH_PERSONA_CACHE_KEY,
  AI_MEMORY_DIRTY_KEY,
  AI_MEMORY_PENDING_UNLOCK_KEY,
  AI_PATCH_REF_MAP_KEY,
  AI_PATCH_REF_TTL_MS,
  AI_SESSION_HANDOFF_CACHE_KEY,
  AiMemoryItem,
  applyExternalAiPatch,
  applyMemoryUpdates,
  buildExternalAiBriefing,
  buildMonthlyAiArchive,
  createAiMemoryAuditEntry,
  extractAllPatchJsonCandidates,
  fetchAiMemory,
  formatHabitCurrentShamsiMonthLine,
  getCachedAiMemory,
  getCachedAiMemoryAudit,
  getCachedCoachPersona,
  getCachedSessionHandoff,
  getNoteFolderPathLabel,
  getPersistedPatchRefMap,
  isMemoryItemLocked,
  mergeExternalAiPatches,
  parseExternalAiPatch,
  resolveBriefingNoteIds,
  sanitizeCoachPersona,
  sanitizeSessionHandoff,
  saveAiMemory,
  savePersistedPatchRefEntries,
  setCachedAiMemory,
  setCachedAiMemoryAudit,
  setCachedCoachPersona,
  setCachedSessionHandoff,
} from "./geminiAssistant";
import { UNFILED_NOTES_FILTER } from "./noteFolders";
import { AppSettingsService } from "./appSettings";
import {
  CallScenarioStore,
  HabitGroupStore,
  HabitStore,
  MotivationStore,
  NoteFolderStore,
  NoteStore,
  PlannerPresetStore,
  PlannerStore,
  RecurringActivityStore,
  TaskStore,
  TimelineEntryStore,
  TopicStore,
  exportDatabase,
  getDeletedItems,
  importDatabase,
} from "./store";
import { addDays, getGregorianToday, gregorianToJalali, jalaliToGregorian } from "./shamsi";
import { TAHARAT_STATE_KEY, TaharatStore } from "./taharat";
import { saveActiveCallSession, saveCallRuntimeMeta, snoozeActiveCallSession } from "./callScenarios";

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
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;
  return mockStorage;
}

test("extractAllPatchJsonCandidates and mergeExternalAiPatches handle multi-block and raw JSON outputs", () => {
  resetStorage();
  const today = getGregorianToday();
  const tomorrow = addDays(today, 1);

  const rawText = [
    "این هم بخش اول پچ شما:",
    "```json",
    JSON.stringify({
      format: "focusflow_patch_v2",
      summary: "بخش اول: ساخت تسک",
      create_tasks: [
        { client_ref: "math_1", title: "مرور حد و پیوستگی", priority: "high", scheduled_date: today },
      ],
      update_planner: [
        {
          date: today,
          slots: [
            { entryId: "slot-1", time_slot: "08:00 - 09:30", plan_main: "90", plan_rest: "15", subject: "قدیمی" },
          ],
        },
      ],
    }),
    "```",
    "و بخش دوم بدون فنس:",
    JSON.stringify({
      format: "focusflow_patch_v2",
      summary: "بخش دوم: پلنر و انگیزه",
      update_planner: [
        {
          date: today,
          slots: [
            {
              entryId: "slot-1",
              time_slot: "08:00 - 09:30",
              plan_main: "90",
              plan_rest: "15",
              subject: "به‌روزرسانی‌شده",
              task_id: "@ref:math_1",
            },
            {
              time_slot: "10:00 - 11:30",
              plan_main: "90",
              plan_rest: "15",
              subject: "فیزیک",
            },
          ],
        },
        {
          date: tomorrow,
          slots: [{ time_slot: "08:00 - 09:30", plan_main: "90", plan_rest: "15", subject: "فردا" }],
        },
      ],
      update_motivation: {
        add_memories: [
          { title: "قول جدید", description: "شروع به موقع" },
          { title: "قول جدید", description: "شروع به موقع" },
        ],
      },
    }),
  ].join("\n\n");

  const candidates = extractAllPatchJsonCandidates(rawText);
  assert.equal(candidates.length, 2);

  const merged = mergeExternalAiPatches(candidates);
  assert.equal(merged.format, "focusflow_patch_v2");
  assert.equal(merged.create_tasks.length, 1);
  assert.equal(merged.update_planner.length, 2);
  // slot-1 should be replaced rather than duplicated
  assert.equal(merged.update_planner[0].slots.length, 2);
  assert.equal(merged.update_planner[0].slots[0].subject, "به‌روزرسانی‌شده");
  assert.equal(merged.update_planner[0].slots[0].task_id, "@ref:math_1");
  // duplicate add_memories should be deduplicated
  assert.equal(merged.update_motivation.add_memories.length, 1);
});

test("create_tasks resolves activity_name case-insensitively and client_ref works both inline and across separate patch applies with TTL", async () => {
  resetStorage();
  const today = getGregorianToday();
  const tomorrow = addDays(today, 1);

  const act = RecurringActivityStore.create({ name: "Math Study", color: "#6366f1" });

  // Part 1 applied separately
  const part1Parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      create_tasks: [
        {
          client_ref: "ref_part1",
          title: "حل تست مشتق",
          priority: "high",
          scheduled_date: today,
          tags: ["#ریاضی", "تست"],
          activity_name: "math study",
          description: "[ ] سری اول\n[x] مرور فرمول",
        },
      ],
    })
  );
  assert.equal(part1Parsed.ok, true);
  assert.equal(part1Parsed.preview.createTasks[0].resolvedActivityId, act.id);

  const apply1 = await applyExternalAiPatch(part1Parsed.patch!);
  assert.equal(apply1.tasksCreated, 1);
  const createdTaskId = apply1.createdTaskRefMap?.ref_part1;
  assert.ok(createdTaskId);

  const createdTask = TaskStore.list().find((t) => t.id === createdTaskId);
  assert.ok(createdTask);
  assert.equal(createdTask.activity_id, act.id);
  assert.deepEqual(createdTask.tags, ["ریاضی", "تست"]);

  // Verify persisted ref map in localStorage works for Part 2 applied later
  const persisted = getPersistedPatchRefMap();
  assert.equal(persisted.ref_part1, createdTaskId);

  const part2Parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      update_planner: [
        {
          date: tomorrow,
          slots: [
            {
              time_slot: "08:00 - 09:30",
              plan_main: "90",
              plan_rest: "15",
              subject: "مشتق",
              task_id: "@ref:ref_part1",
            },
          ],
        },
      ],
    })
  );
  assert.equal(part2Parsed.ok, true);
  assert.equal(part2Parsed.preview.plannerDays[0].slotRefResolutions?.[0]?.found, true);
  assert.equal(part2Parsed.preview.plannerDays[0].slotRefResolutions?.[0]?.resolvedTitle, "حل تست مشتق");

  const apply2 = await applyExternalAiPatch(part2Parsed.patch!);
  assert.equal(apply2.plannerSlotsUpdated, 1);
  const tomorrowSlots = PlannerStore.listByDate(tomorrow);
  assert.ok(tomorrowSlots.some((s) => s.task_id === createdTaskId && s.subject === "مشتق"));

  // Test TTL pruning
  const now = Date.now();
  savePersistedPatchRefEntries({ temp_ref: "task_123" }, now);
  assert.equal(getPersistedPatchRefMap(now + AI_PATCH_REF_TTL_MS - 1000).temp_ref, "task_123");
  assert.equal(getPersistedPatchRefMap(now + AI_PATCH_REF_TTL_MS + 1000).temp_ref, undefined);
  assert.ok(localStorage.getItem(AI_PATCH_REF_MAP_KEY) === null);
});

test("Strict opt-in delete protection for delete_tasks, manage_habits (system habit lock), manage_srs, and update_motivation", async () => {
  resetStorage();
  const today = getGregorianToday();

  const t1 = TaskStore.create({
    title: "تسک قابل حذف",
    priority: "medium",
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });
  const t2 = TaskStore.create({
    title: "تسک محافظت‌شده",
    priority: "low",
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });

  // Ensure system habit exists
  const habits = HabitStore.list();
  const sysHabit = habits.find((h) => h.id === "system-habit-stay-in-study");
  assert.ok(sysHabit);
  const customHabit = HabitStore.create({
    name: "عادت تستی",
    color: "#10b981",
    completed_dates: [],
  });

  const topic = TopicStore.create({
    title: "مبحث آزمون",
    last_reviewed_date: today,
    next_review_date: addDays(today, 2),
    current_interval: 1,
    review_count: 0,
    total_stages: 4,
  });

  const motMem = MotivationStore.addMemory("خاطره تستی", "توضیح");

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      delete_tasks: [
        { taskId: t1.id, reason: "تکراری" },
        { taskId: t2.id, reason: "لغو" },
      ],
      manage_habits: [
        { op: "delete", habitId: "system-habit-stay-in-study" },
        { op: "delete", habitId: customHabit.id },
      ],
      manage_srs: [{ op: "delete", topicId: topic.id }],
      update_motivation: {
        konkur_date: "2027-07-01",
        delete_memory_ids: [motMem.id],
      },
    })
  );
  assert.equal(parsed.ok, true);
  // System habit delete must be marked invalid & protected
  const sysPreview = parsed.preview.manageHabits.find(
    (h) => h.item.habitId === "system-habit-stay-in-study"
  );
  assert.equal(sysPreview?.isSystemProtected, true);
  assert.equal(sysPreview?.valid, false);

  // Apply WITHOUT opt-in flags -> zero deletions must happen, only konkur_date updates
  const safeApply = await applyExternalAiPatch(parsed.patch!);
  assert.equal(safeApply.tasksDeleted, 0);
  assert.equal(safeApply.habitsChanged, 0);
  assert.equal(safeApply.srsChanged, 0);
  assert.equal(TaskStore.list().length, 2);
  assert.equal(HabitStore.list().some((h) => h.id === customHabit.id), true);
  assert.equal(TopicStore.list().length, 1);
  assert.equal(MotivationStore.getMemories().some((m) => m.id === motMem.id), true);
  assert.equal(MotivationStore.getKonkurDate(), "2027-07-01");

  // Apply WITH explicit opt-in & specific IDs (only t1, customHabit, topic, motMem)
  const confirmedApply = await applyExternalAiPatch(parsed.patch!, {
    deleteTasks: true,
    selectedDeleteTaskIds: [t1.id],
    allowHabitDeletes: true,
    selectedDeleteHabitIds: ["system-habit-stay-in-study", customHabit.id],
    allowSrsDeletes: true,
    selectedDeleteTopicIds: [topic.id],
    allowMotivationMemoryDeletes: true,
    selectedDeleteMemoryIds: [motMem.id],
  });
  assert.equal(confirmedApply.tasksDeleted, 1);
  assert.equal(confirmedApply.habitsChanged, 1);
  assert.equal(confirmedApply.srsChanged, 1);
  assert.equal(TaskStore.list().some((t) => t.id === t1.id), false);
  assert.equal(TaskStore.list().some((t) => t.id === t2.id), true);
  assert.equal(HabitStore.list().some((h) => h.id === "system-habit-stay-in-study"), true);
  assert.equal(HabitStore.list().some((h) => h.id === customHabit.id), false);
  assert.equal(TopicStore.list().length, 0);
  assert.equal(MotivationStore.getMemories().some((m) => m.id === motMem.id), false);
  // Verify tombstone recorded for t1
  assert.ok(getDeletedItems().focusflow_tasks?.some((rec) => rec.id === t1.id));
});

test("update_planner_preset updates/activates preset and refreshes untouched future tpl_* days while preserving custom/actual days", async () => {
  resetStorage();
  const today = getGregorianToday();
  const tomorrow = addDays(today, 1);
  const dayAfter = addDays(today, 2);

  // Create initial preset and activate it
  const initialPreset = PlannerPresetStore.save("الگوی اولیه", [
    {
      time_slot: "08:00 - 09:00",
      is_checked: false,
      plan_main: "60",
      plan_rest: "10",
      actual_main: "",
      actual_rest: "",
      subject: "قدیمی",
      order: 0,
    },
  ]);
  PlannerPresetStore.setActivePreset(initialPreset.id);

  // Populate untouched tomorrow tpl_* entries and a custom-applied dayAfter entry
  const tomorrowInitial = PlannerStore.listByDate(tomorrow);
  assert.equal(tomorrowInitial[0].subject, "قدیمی");

  localStorage.setItem(`focusflow_custom_applied_${dayAfter}`, "1");
  PlannerStore.create(dayAfter, {
    time_slot: "10:00 - 11:00",
    plan_main: "45",
    plan_rest: "15",
    subject: "برنامه اختصاصی",
  });

  // Apply update_planner_preset (update_active)
  const patchRes = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      update_planner_preset: {
        mode: "update_active",
        name: "الگوی جدید پاییز",
        activate: true,
        slots: [
          { time_slot: "07:30 - 09:00", plan_main: "90", plan_rest: "15", subject: "ریاضی صبح" },
          { time_slot: "09:15 - 10:45", plan_main: "90", plan_rest: "15", subject: "فیزیک" },
        ],
      },
    })
  );
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.preview.plannerPreset?.currentPresetComparison?.name, "الگوی اولیه");
  assert.equal(patchRes.preview.plannerPreset?.totalPlanMainMinutes, 180);

  const applied = await applyExternalAiPatch(patchRes.patch!);
  assert.equal(applied.plannerPresetUpdated, true);

  const updatedPreset = PlannerPresetStore.list().find((p) => p.id === initialPreset.id);
  assert.equal(updatedPreset?.name, "الگوی جدید پاییز");
  assert.equal(updatedPreset?.slots.length, 2);

  // Untouched tomorrow must now regenerate from the updated preset
  const tomorrowRefreshed = PlannerStore.listByDate(tomorrow);
  assert.equal(tomorrowRefreshed.length, 2);
  assert.equal(tomorrowRefreshed[0].subject, "ریاضی صبح");
  assert.equal(tomorrowRefreshed[1].subject, "فیزیک");

  // Custom dayAfter must remain untouched
  const dayAfterPreserved = PlannerStore.listByDate(dayAfter);
  assert.equal(dayAfterPreserved.length, 1);
  assert.equal(dayAfterPreserved[0].subject, "برنامه اختصاصی");
});

test("formatHabitCurrentShamsiMonthLine and buildExternalAiBriefing include Shamsi matrix, 15 timeline items, all open tasks with subtask timings, 3-day planner, presets, folders, activities, SRS, and v2 contract", () => {
  resetStorage();
  const today = getGregorianToday();
  const [ty, tm, td] = today.split("-").map(Number);
  const [jy, jm, jd] = gregorianToJalali(ty, tm, td);
  const day1Greg = jalaliToGregorian(jy, jm, 1);

  const group = HabitGroupStore.create({ name: "مطالعه", color: "#6366f1" });
  const habit = HabitStore.create({
    name: "تست روزانه",
    color: "#6366f1",
    completed_dates: [day1Greg],
    group_id: group.id,
    is_pinned: true,
  });

  const habitLine = formatHabitCurrentShamsiMonthLine(habit, new Map([[group.id, group.name]]), today);
  assert.ok(habitLine.includes(`habitId=${habit.id}`));
  assert.ok(habitLine.includes("group=مطالعه"));
  assert.ok(habitLine.includes("pinned=true"));
  assert.ok(habitLine.includes("01✓"));
  if (jd >= 2) {
    assert.ok(habitLine.includes("02✗"));
  }
  assert.ok(habitLine.includes(`ماهانه: 1/${jd}`));

  // Seed 18 timeline entries (briefing should keep latest 15)
  const act = RecurringActivityStore.create({ name: "زبان", color: "#10b981" });
  for (let i = 1; i <= 18; i++) {
    TimelineEntryStore.create({
      date: today,
      from_time: `${String(Math.floor(i / 2) + 8).padStart(2, "0")}:${i % 2 === 0 ? "30" : "00"}`,
      to_time: `${String(Math.floor(i / 2) + 8).padStart(2, "0")}:${i % 2 === 0 ? "50" : "20"}`,
      slot_ids: [],
      activity_id: act.id,
      note: `تایم‌لاین شماره ${i}`,
      tags: [],
    });
  }

  // Seed 24 open tasks (first task has subtask with 22m timing; tasks 21-24 appear compactly)
  const tFirst = TaskStore.create({
    title: "تسک اول با زمان ساب‌تسک",
    priority: "high",
    scheduled_date: addDays(today, -1), // overdue so sorted first
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 1320,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: act.id,
    description: "[ ] خواندن فصل اول",
    subtask_timings: {
      "خواندن فصل اول": {
        text: "خواندن فصل اول",
        spent_seconds: 1320,
        completed: false,
        completed_at: null,
        mode: "active",
      },
    },
  });
  for (let i = 2; i <= 24; i++) {
    TaskStore.create({
      title: `تسک باز شماره ${i}`,
      priority: "medium",
      scheduled_date: addDays(today, i),
      status: "todo",
      kanban_column: "todo",
      elapsed_seconds: 0,
      timer_started_at: null,
      timeline_slot: null,
      timeline_date: null,
      intervals: [],
      activity_id: null,
    });
  }

  const folder = NoteFolderStore.create({ name: "فیزیک" });
  const note = NoteStore.create({
    title: "نکات دینامیک",
    content: "متن خلاصه",
    folder: folder.id,
    folder_id: folder.id,
    tags: [],
    is_pinned: true,
  });
  const srs = TopicStore.create({
    title: "الکتریسیته ساکن",
    last_reviewed_date: today,
    next_review_date: today,
    current_interval: 1,
    review_count: 1,
    total_stages: 4,
  });
  const mem = MotivationStore.addMemory("خاطره کنکور", "توضیح مهم");
  const preset = PlannerPresetStore.save("برنامه عادی", [
    {
      time_slot: "08:00 - 09:30",
      is_checked: false,
      plan_main: "90",
      plan_rest: "15",
      actual_main: "",
      actual_rest: "",
      subject: "دینامیک",
      order: 0,
    },
  ]);
  PlannerPresetStore.setActivePreset(preset.id);

  const briefing = buildExternalAiBriefing({ selectedNoteIds: [note.id], strictMode: true });
  assert.ok(briefing.includes("focusflow_patch_v2"));
  assert.ok(briefing.includes("@ref:<client_ref>"));
  assert.ok(briefing.includes("۱۵ فعالیت تایم‌لاین اخیر:"));
  assert.ok(briefing.includes("تایم‌لاین شماره 18"));
  assert.ok(!briefing.includes("تایم‌لاین شماره 1\n"));
  assert.ok(briefing.includes(`[memoryId=${mem.id}`));
  assert.ok(briefing.includes(`[taskId=${tFirst.id}`));
  assert.ok(briefing.includes("[ ] خواندن فصل اول (22د)"));
  assert.ok(briefing.includes("تسک باز شماره 24"));
  assert.ok(briefing.includes("پلنر امروز"));
  assert.ok(briefing.includes("پلنر فردا"));
  assert.ok(briefing.includes("پلنر پس‌فردا"));
  assert.ok(briefing.includes(`presetId=${preset.id}`));
  assert.ok(briefing.includes(`folderId=${folder.id}`));
  assert.ok(briefing.includes(`activityId=${act.id}`));
  assert.ok(briefing.includes(`topicId=${srs.id}`));
});

test("focusflow_patch_v1 backward compatibility and #tag normalization in bulk_reschedule_by_tags", async () => {
  resetStorage();
  const today = getGregorianToday();
  const nextWeek = addDays(today, 7);

  const mathTask = TaskStore.create({
    title: "تمرین ریاضی",
    priority: "medium",
    scheduled_date: today,
    tags: ["ریاضی"],
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });

  const v1Patch = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v1",
      summary: "پچ سازگار نسخه ۱",
      edit_tasks: [{ taskId: mathTask.id, priority: "high" }],
      bulk_reschedule_by_tags: [{ tags: ["#ریاضی"], newScheduledDate: nextWeek }],
    })
  );
  assert.equal(v1Patch.ok, true);
  assert.equal(v1Patch.patch?.format, "focusflow_patch_v1");
  assert.equal(v1Patch.preview.bulkReschedules[0].matchedTaskCount, 1);

  const applied = await applyExternalAiPatch(v1Patch.patch!);
  assert.equal(applied.tasksEdited, 1);
  assert.equal(applied.tasksRescheduled, 1);

  const updated = TaskStore.list().find((t) => t.id === mathTask.id);
  assert.equal(updated?.priority, "high");
  assert.equal(updated?.scheduled_date, nextWeek);
});

test("PlannerStore.replaceDayEntries preserves link/timer metadata and sets custom_applied flag", () => {
  const storage = resetStorage();
  const futureDate = addDays(getGregorianToday(), 3);

  const created = PlannerStore.replaceDayEntries(futureDate, [
    {
      time_slot: "07:00 - 08:30",
      plan_main: "90",
      plan_rest: "15",
      subject: "زیست دهم",
      task_id: "task-bio-1",
      habit_id: "hab-1",
      custom_threshold: 85,
      elapsed_seconds: 1200,
      order: 0,
    },
    {
      time_slot: "09:00 - 10:00",
      plan_main: "60",
      plan_rest: "10",
      subject: "فیزیک",
      order: 1,
    },
  ]);

  assert.equal(created.length, 2);
  assert.equal(storage.getItem(`focusflow_custom_applied_${futureDate}`), "custom");
  assert.equal(created[0].task_id, "task-bio-1");
  assert.equal(created[0].habit_id, "hab-1");
  assert.equal(created[0].custom_threshold, 85);
  assert.equal(created[0].elapsed_seconds, 1200);
  assert.equal(created[1].task_id, null);
  assert.equal(created[1].habit_id, null);
  assert.equal(created[1].custom_threshold, null);
  assert.equal(created[1].elapsed_seconds, 0);

  // Even when a future day is replaced cleanly, listing it must keep the rebuilt custom slots instead of preset fallback
  const emptyDayAfterReplace = PlannerStore.replaceDayEntries(addDays(futureDate, 1), [
    {
      time_slot: "10:00 - 11:00",
      plan_main: "",
      plan_rest: "",
      subject: "",
    },
  ]);
  assert.equal(emptyDayAfterReplace.length, 1);
  const listed = PlannerStore.listByDate(addDays(futureDate, 1));
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, emptyDayAfterReplace[0].id);
});

test("update_planner merge mode preserves existing actuals/rows, honors explicit actuals/checks, and scopes delete_entry_ids", async () => {
  resetStorage();
  const today = getGregorianToday();
  const tomorrow = addDays(today, 1);

  const morningSlot = PlannerStore.create(today, {
    time_slot: "07:00 - 08:30",
    plan_main: "90",
    plan_rest: "15",
    actual_main: "85",
    actual_rest: "10",
    is_checked: true,
    subject: "مطالعه صبح",
  });
  const afternoonSlot = PlannerStore.create(today, {
    time_slot: "14:00 - 15:30",
    plan_main: "90",
    plan_rest: "15",
    actual_main: "40",
    actual_rest: "5",
    is_checked: false,
    subject: "شیمی قدیمی",
  });
  const extraSlotToDelete = PlannerStore.create(today, {
    time_slot: "18:00 - 19:00",
    plan_main: "60",
    plan_rest: "10",
    subject: "پارت اضافه",
  });
  const otherDaySlot = PlannerStore.create(tomorrow, {
    time_slot: "08:00 - 09:00",
    plan_main: "60",
    plan_rest: "10",
    subject: "پارت فردا",
  });

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      summary: "ویرایش جزئی عصر امروز و حذف پارت اضافه",
      create_tasks: [
        { client_ref: "chem_new", title: "تست اسید و باز", priority: "high", scheduled_date: today },
      ],
      update_planner: [
        {
          date: today,
          mode: "merge",
          delete_entry_ids: [extraSlotToDelete.id, otherDaySlot.id],
          slots: [
            {
              entryId: afternoonSlot.id,
              time_slot: "14:00 - 15:30",
              plan_main: "90",
              plan_rest: "15",
              subject: "شیمی اسید و باز",
              task_id: "@ref:chem_new",
            },
            {
              time_slot: "16:00 - 17:00",
              plan_main: "50",
              plan_rest: "10",
              subject: "مرور فرمول‌ها",
              actual_main: "50",
              actual_rest: "10",
              is_checked: true,
            },
          ],
        },
      ],
    })
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.plannerDays.length, 1);
  assert.equal(parsed.preview.plannerDays[0].mode, "merge");
  assert.equal(parsed.preview.plannerDays[0].deleteEntryInfos.length, 2);
  assert.equal(parsed.preview.plannerDays[0].deleteEntryInfos[0].found, true);
  assert.equal(parsed.preview.plannerDays[0].deleteEntryInfos[1].found, false);
  assert.ok(parsed.warnings.some((w) => w.includes(otherDaySlot.id)));

  assert.deepEqual(parsed.patch!.update_planner[0].delete_entry_ids, [extraSlotToDelete.id]);

  const applied = await applyExternalAiPatch(parsed.patch!);
  assert.equal(applied.warnings.length, 0);

  // Calling applyExternalAiPatch directly with a foreign entryId also refuses to delete it and emits a warning
  const directGuard = await applyExternalAiPatch({
    format: "focusflow_patch_v2",
    edit_tasks: [],
    reschedule_overdue: [],
    bulk_reschedule_by_tags: [],
    update_planner: [{ date: today, mode: "merge", delete_entry_ids: [otherDaySlot.id], slots: [] }],
    format_notes: [],
    memory_updates: [],
  });
  assert.ok(directGuard.warnings.some((w) => w.includes(otherDaySlot.id)));
  assert.equal(PlannerStore.listByDate(tomorrow).some((s) => s.id === otherDaySlot.id), true);

  const todaySlotsAfter = PlannerStore.listByDate(today);
  assert.equal(todaySlotsAfter.length, 3);

  // Morning untouched slot remains intact
  const keptMorning = todaySlotsAfter.find((s) => s.id === morningSlot.id);
  assert.ok(keptMorning);
  assert.equal(keptMorning!.subject, "مطالعه صبح");
  assert.equal(keptMorning!.actual_main, "85");
  assert.equal(keptMorning!.is_checked, true);

  // Edited afternoon slot preserves its pre-existing actuals/check because patch omitted them, and resolves @ref
  const updatedAfternoon = todaySlotsAfter.find((s) => s.id === afternoonSlot.id);
  assert.ok(updatedAfternoon);
  assert.equal(updatedAfternoon!.subject, "شیمی اسید و باز");
  assert.equal(updatedAfternoon!.actual_main, "40");
  assert.equal(updatedAfternoon!.actual_rest, "5");
  assert.equal(updatedAfternoon!.is_checked, false);
  assert.equal(updatedAfternoon!.task_id, applied.createdTaskRefMap?.chem_new);

  // Deleted slot on today is gone, while otherDaySlot remains untouched
  assert.equal(todaySlotsAfter.some((s) => s.id === extraSlotToDelete.id), false);
  assert.equal(PlannerStore.listByDate(tomorrow).some((s) => s.id === otherDaySlot.id), true);

  // Newly created slot honors explicit actual_* & is_checked
  const createdEvening = todaySlotsAfter.find((s) => s.subject === "مرور فرمول‌ها");
  assert.ok(createdEvening);
  assert.equal(createdEvening!.actual_main, "50");
  assert.equal(createdEvening!.actual_rest, "10");
  assert.equal(createdEvening!.is_checked, true);

  // Delete-only merge (slots: []) works cleanly
  const deleteOnly = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      update_planner: [
        {
          date: today,
          mode: "merge",
          delete_entry_ids: [createdEvening!.id],
          slots: [],
        },
      ],
    })
  );
  assert.equal(deleteOnly.ok, true);
  assert.equal(deleteOnly.preview.plannerDays[0].valid, true);
  await applyExternalAiPatch(deleteOnly.patch!);
  assert.equal(PlannerStore.listByDate(today).some((s) => s.id === createdEvening!.id), false);
});

test("update_planner replace_day replaces whole day cleanly, preserves order/task_id/@ref, and sets custom flag", async () => {
  const storage = resetStorage();
  const tomorrow = addDays(getGregorianToday(), 1);

  const existingTask = TaskStore.create({
    title: "تمرین فیزیک",
    priority: "high",
    scheduled_date: tomorrow,
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });

  PlannerStore.create(tomorrow, {
    time_slot: "08:00 - 09:00",
    plan_main: "60",
    plan_rest: "10",
    actual_main: "55",
    is_checked: true,
    subject: "سطر قبلی فردا",
  });

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      create_tasks: [
        { client_ref: "bio_day", title: "مرور ژنتیک", priority: "medium", scheduled_date: tomorrow },
      ],
      update_planner: [
        {
          date: tomorrow,
          mode: "replace_day",
          slots: [
            {
              time_slot: "07:00 - 08:30",
              plan_main: "90",
              plan_rest: "15",
              subject: "فیزیک",
              task_id: existingTask.id,
            },
            {
              time_slot: "09:00 - 10:30",
              plan_main: "90",
              plan_rest: "15",
              subject: "زیست",
              task_id: "@ref:bio_day",
              actual_main: "20",
              is_checked: false,
            },
          ],
        },
      ],
    })
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.plannerDays[0].mode, "replace_day");
  assert.equal(parsed.preview.plannerDays[0].hasExistingActualData, true);

  const applied = await applyExternalAiPatch(parsed.patch!);
  const slotsAfter = PlannerStore.listByDate(tomorrow);
  assert.equal(slotsAfter.length, 2);
  assert.equal(slotsAfter[0].subject, "فیزیک");
  assert.equal(slotsAfter[0].task_id, existingTask.id);
  assert.equal(slotsAfter[0].order, 0);
  assert.equal(slotsAfter[1].subject, "زیست");
  assert.equal(slotsAfter[1].task_id, applied.createdTaskRefMap?.bio_day);
  assert.equal(slotsAfter[1].actual_main, "20");
  assert.equal(slotsAfter[1].order, 1);
  assert.equal(storage.getItem(`focusflow_custom_applied_${tomorrow}`), "custom");
});

test("buildExternalAiBriefing prints 7-day slot history, elapsed_min/running, Task.intervals, and read-only Taharat state", () => {
  const storage = resetStorage();
  const today = getGregorianToday();
  const twoDaysAgo = addDays(today, -2);

  // 7-day planner history (twoDaysAgo)
  PlannerStore.replaceDayEntries(twoDaysAgo, [
    {
      time_slot: "07:00 - 08:00",
      plan_main: "50",
      plan_rest: "10",
      actual_main: "45",
      actual_rest: "15",
      subject: "فیزیک",
    },
    {
      time_slot: "08:00 - 09:00",
      plan_main: "",
      plan_rest: "",
      actual_main: "",
      actual_rest: "",
      subject: "",
    },
  ]);

  // Today running & stopped slots
  const todaySlot = PlannerStore.create(today, {
    time_slot: "10:00 - 11:30",
    plan_main: "90",
    plan_rest: "15",
    subject: "ریاضی",
  });
  PlannerStore.update(todaySlot.id, {
    elapsed_seconds: 1500, // 25m
    timer_started_at: Date.now() - 60_000,
  });

  // Intervals on completed and open tasks
  const ivStart = new Date(2026, 2, 10, 14, 30, 0).getTime();
  const ivEnd = new Date(2026, 2, 10, 15, 10, 0).getTime();
  const doneTask = TaskStore.create({
    title: "تست تمام‌شده شیمی",
    priority: "high",
    scheduled_date: twoDaysAgo,
    status: "done",
    kanban_column: "done",
    elapsed_seconds: 2400,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [{ id: "iv-1", started_at: ivStart, ended_at: ivEnd, elapsed_seconds: 2400, status_at_end: "done" }],
    activity_id: null,
  });
  TaskStore.update(doneTask.id, { completed_at: ivEnd });

  TaskStore.create({
    title: "تسک باز دارای بازه",
    priority: "medium",
    scheduled_date: today,
    status: "in_progress",
    kanban_column: "in_progress",
    elapsed_seconds: 1800,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [{ id: "iv-2", started_at: ivStart, ended_at: ivEnd, elapsed_seconds: 1800, status_at_end: "in_progress" }],
    activity_id: null,
  });

  // Read-only Taharat state with recent transition
  const t1 = Date.now() - 3 * 3600 * 1000;
  const t2 = Date.now() - 90 * 60 * 1000;
  storage.setItem(
    TAHARAT_STATE_KEY,
    JSON.stringify({
      currentStatus: "pak",
      currentStartedAt: t2,
      history: [{ id: "tah-1", status: "janabat", startedAt: t1, endedAt: t2 }],
      updatedAt: t2,
    })
  );
  assert.equal(TaharatStore.getState().currentStatus, "pak");

  const briefing = buildExternalAiBriefing();

  // Section A rules
  assert.ok(briefing.includes('"mode": "merge" | "replace_day"'));
  assert.ok(briefing.includes("actual_main"));
  assert.ok(briefing.includes("پرهیز کن و عنوان را ساده بنویس"));

  // Section B 7-day hourly history (excludes today's slot from 7-day history)
  assert.ok(briefing.includes("تاریخچه ساعتی ۷ روز اخیر پلنر (تا دیروز):"));
  assert.ok(briefing.includes("07:00-08:00 [برنامه 50د | واقعی 45د | استراحت 15د]"));
  assert.ok(!briefing.includes("08:00-09:00 ["));

  // Task intervals in both done & open task lists
  assert.ok(briefing.includes("تست تمام‌شده شیمی: 40د"));
  assert.ok(briefing.includes("[14:30-15:10]"));
  assert.ok(briefing.includes("intervals=14:30-15:10"));

  // Read-only Taharat summary in Section B
  assert.ok(briefing.includes("وضعیت طهارت (فقط خواندنی — بدون امکان تغییر در پچ): pak (پاک)"));
  assert.ok(briefing.includes("۵ رویداد اخیر: janabat"));

  // Section C elapsed_min and running flags
  assert.ok(briefing.includes("elapsed_min=25 | running=true"));
});

test("PlannerStore and PlannerPresetStore persist plan_extra/actual_extra across create, insertAt, replaceDayEntries, and untouched future refresh", () => {
  resetStorage();
  const today = getGregorianToday();
  const futureDate = addDays(today, 4);

  const preset = PlannerPresetStore.save("الگوی مغازه و درس", [
    {
      time_slot: "09:00 - 13:00",
      is_checked: false,
      plan_main: "",
      plan_extra: "240",
      plan_rest: "0",
      actual_main: "",
      actual_extra: "",
      actual_rest: "",
      subject: "مغازه صبح",
      order: 0,
    },
  ]);
  PlannerPresetStore.setActivePreset(preset.id);

  // Future day generated from preset inherits plan_extra
  const futureRows = PlannerStore.listByDate(futureDate);
  assert.equal(futureRows.length, 1);
  assert.equal(futureRows[0].plan_extra, "240");
  assert.equal(futureRows[0].actual_extra, "");

  // Update preset and verify untouched future day refreshes plan_extra while touched day stays preserved
  PlannerPresetStore.update(preset.id, {
    slots: [
      {
        time_slot: "09:00 - 14:00",
        is_checked: false,
        plan_main: "",
        plan_extra: "300",
        plan_rest: "0",
        actual_main: "",
        actual_extra: "",
        actual_rest: "",
        subject: "مغازه آپدیت‌شده",
        order: 0,
      },
    ],
  });
  PlannerStore.refreshUntouchedFutureDays(today);
  const refreshedFuture = PlannerStore.listByDate(futureDate);
  assert.equal(refreshedFuture[0].plan_extra, "300");

  // Touch today with create + insertAt + replaceDayEntries
  const created = PlannerStore.create(today, {
    time_slot: "08:00 - 09:00",
    plan_extra: "60",
    actual_extra: "55",
    subject: "کار صبح",
  });
  assert.equal(created.plan_extra, "60");
  assert.equal(created.actual_extra, "55");

  const inserted = PlannerStore.insertAt(today, 0, {
    time_slot: "07:00 - 08:00",
    plan_extra: "45",
    actual_extra: "40",
    subject: "پارت قبلی",
  });
  assert.equal(inserted.plan_extra, "45");
  assert.equal(inserted.actual_extra, "40");

  // Putting actual_extra on future day protects it from clearUntouchedFutureDays
  const protectedDate = addDays(today, 5);
  PlannerStore.replaceDayEntries(protectedDate, [
    {
      time_slot: "10:00 - 12:00",
      plan_extra: "120",
      actual_extra: "90",
      subject: "ثبت‌شده",
    },
  ]);
  PlannerStore.clearUntouchedFutureDays(today);
  const afterClear = PlannerStore.listByDate(protectedDate);
  assert.equal(afterClear[0].actual_extra, "90");
});

test("buildExternalAiBriefing and buildMonthlyAiArchive separate custom third column label, meaning, and metrics from core study", () => {
  resetStorage();
  const today = getGregorianToday();
  const yesterday = addDays(today, -1);
  const [yy, ym] = yesterday.split("-").map(Number);
  const [jy, jm] = gregorianToJalali(yy, ym, Number(yesterday.split("-")[2]));

  AppSettingsService.update({
    plannerExtraColumnLabel: "فروشگاه",
    plannerExtraColumnMeaning: "ساعات حضور در فروشگاه خانوادگی خارج از برنامه درس",
  });

  PlannerStore.replaceDayEntries(yesterday, [
    {
      time_slot: "07:00 - 09:00",
      plan_main: "120",
      plan_extra: "",
      plan_rest: "0",
      actual_main: "90",
      actual_extra: "",
      actual_rest: "30",
      subject: "ریاضی",
    },
    {
      time_slot: "09:00 - 16:00",
      plan_main: "",
      plan_extra: "420",
      plan_rest: "0",
      actual_main: "",
      actual_extra: "420",
      actual_rest: "0",
      subject: "فروشگاه",
    },
  ]);

  const archive = buildMonthlyAiArchive(jy, jm);
  assert.ok(archive.includes('ستون سوم پلنر ("فروشگاه"): ساعات حضور در فروشگاه خانوادگی خارج از برنامه درس'));
  assert.ok(archive.includes("فروشگاه 420د از برنامه 420د (تحقق 100%)"));
  assert.ok(archive.includes("اصلی: 90د/120د (75%) | فروشگاه: 420د/420د (100%) | استراحت: 30د"));
  assert.ok(archive.includes("برنامه فروشگاه 420د"));
  assert.ok(archive.includes("واقعی فروشگاه 420د"));

  // Live slot today with running timer on extra-only lane (elapsed_seconds = 900 -> 15m extra)
  const todayExtraSlot = PlannerStore.create(today, {
    time_slot: "10:00 - 13:00",
    plan_main: "",
    plan_extra: "180",
    plan_rest: "0",
    subject: "شیفت امروز",
  });
  PlannerStore.update(todayExtraSlot.id, { elapsed_seconds: 900 });

  const briefing = buildExternalAiBriefing();
  assert.ok(briefing.includes('ستون سوم پلنر ("فروشگاه"): ساعات حضور در فروشگاه خانوادگی خارج از برنامه درس'));
  assert.ok(briefing.includes("باید زمان برنامه‌ریزی را در فیلد اختیاری `plan_extra` بگذاری"));
  assert.ok(briefing.includes("فیلدهای `actual_main`، `actual_extra`، `actual_rest`"));
  assert.ok(briefing.includes("اصلی: 90د/120د (75%) | فروشگاه: 420د/420د (100%) | استراحت: 30د"));
  assert.ok(briefing.includes("09:00-16:00 [فروشگاه: 420د/420د]"));
  assert.ok(briefing.includes('plan_extra="180"'));
  assert.ok(briefing.includes("فروشگاه: 15د/180د"));
});

test("focusflow_patch_v2 update_planner and update_planner_preset apply plan_extra and preserve omitted actual_extra", async () => {
  resetStorage();
  const today = getGregorianToday();
  const tomorrow = addDays(today, 1);

  const existingShopRow = PlannerStore.create(today, {
    time_slot: "09:00 - 14:00",
    plan_main: "",
    plan_extra: "300",
    plan_rest: "0",
    actual_main: "",
    actual_extra: "250",
    actual_rest: "10",
    subject: "مغازه",
  });

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      update_planner_preset: {
        mode: "create_and_activate",
        name: "الگوی جدید با ستون سوم",
        activate: true,
        slots: [
          { time_slot: "07:00 - 08:30", plan_main: "90", plan_rest: "15", subject: "فیزیک" },
          { time_slot: "09:00 - 13:00", plan_main: "", plan_extra: "240", plan_rest: "0", subject: "مغازه" },
        ],
      },
      update_planner: [
        {
          date: today,
          mode: "merge",
          slots: [
            {
              entryId: existingShopRow.id,
              time_slot: "09:00 - 15:00",
              plan_main: "",
              plan_extra: "360",
              plan_rest: "0",
              subject: "مغازه شیفت کامل",
            },
            {
              time_slot: "18:00 - 20:00",
              plan_main: "",
              plan_extra: "120",
              plan_rest: "0",
              actual_extra: "110",
              subject: "کمک به کار",
            },
          ],
        },
        {
          date: tomorrow,
          mode: "replace_day",
          slots: [
            {
              time_slot: "10:00 - 14:00",
              plan_main: "",
              plan_extra: "240",
              plan_rest: "0",
              subject: "فروشگاه فردا",
            },
          ],
        },
      ],
    })
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.plannerPreset?.totalPlanMainMinutes, 90);
  assert.equal(parsed.preview.plannerPreset?.totalPlanExtraMinutes, 240);

  const applied = await applyExternalAiPatch(parsed.patch!);
  assert.equal(applied.plannerPresetUpdated, true);
  assert.equal(applied.plannerSlotsUpdated, 3);

  const activePreset = PlannerPresetStore.list().find((p) => p.name === "الگوی جدید با ستون سوم");
  assert.ok(activePreset);
  assert.equal(activePreset!.slots[1].plan_extra, "240");

  const todayAfter = PlannerStore.listByDate(today);
  const editedRow = todayAfter.find((s) => s.id === existingShopRow.id);
  assert.ok(editedRow);
  assert.equal(editedRow!.plan_extra, "360");
  assert.equal(editedRow!.actual_extra, "250"); // Preserved when omitted in merge

  const addedRow = todayAfter.find((s) => s.subject === "کمک به کار");
  assert.ok(addedRow);
  assert.equal(addedRow!.plan_extra, "120");
  assert.equal(addedRow!.actual_extra, "110");

  const tomorrowAfter = PlannerStore.listByDate(tomorrow);
  assert.equal(tomorrowAfter.length, 1);
  assert.equal(tomorrowAfter[0].plan_extra, "240");
  assert.equal(tomorrowAfter[0].actual_extra, "");
});

test("buildExternalAiBriefing enforces task-to-planner linking, anchor-only travel planning, and tags missed auto-rest vs verified rest slots", () => {
  resetStorage();
  const today = getGregorianToday();
  const yesterday = addDays(today, -1);

  PlannerStore.replaceDayEntries(yesterday, [
    {
      time_slot: "07:00 - 08:00",
      plan_main: "60",
      plan_extra: "",
      plan_rest: "0",
      actual_main: "",
      actual_extra: "",
      actual_rest: "60",
      is_checked: false,
      subject: "استراحت",
    },
    {
      time_slot: "13:00 - 14:00",
      plan_main: "",
      plan_extra: "",
      plan_rest: "60",
      actual_main: "",
      actual_extra: "",
      actual_rest: "60",
      is_checked: true,
      subject: "ناهار",
    },
  ]);

  PlannerStore.replaceDayEntries(today, [
    {
      time_slot: "00:00 - 00:15",
      plan_main: "15",
      plan_extra: "",
      plan_rest: "0",
      actual_main: "",
      actual_extra: "",
      actual_rest: "15",
      is_checked: false,
      subject: "مطالعه ازدست‌رفته",
    },
    {
      time_slot: "00:15 - 00:30",
      plan_main: "",
      plan_extra: "",
      plan_rest: "15",
      actual_main: "",
      actual_extra: "",
      actual_rest: "15",
      is_checked: true,
      subject: "روتین صبح",
    },
  ]);

  const briefing = buildExternalAiBriefing();

  // Section A new rules
  assert.ok(briefing.includes("[CRITICAL TASK-TO-PLANNER LINKING RULE]"));
  assert.ok(briefing.includes("WRONG ❌"));
  assert.ok(briefing.includes("RIGHT ✅"));
  assert.ok(briefing.includes("[ANCHOR-ONLY PLANNING FOR TRAVEL / UNPREDICTABLE DAYS]"));
  assert.ok(briefing.includes("تایم آزاد / منعطف"));
  assert.ok(briefing.includes("[MEANING OF checked=true / ✓]"));
  assert.ok(briefing.includes("به معنای انجام ۱۰۰٪ زمان برنامه‌ریزی‌شده نیست"));
  assert.ok(briefing.includes("manually verified / logged by the user"));
  assert.ok(briefing.includes("مقادیر عددی `actual_main` / `actual_extra` را با `plan_main` / `plan_extra` مقایسه کن"));

  // Section B 7-day hourly logs (yesterday)
  assert.ok(briefing.includes("07:00-08:00 [برنامه 60د | واقعی 0د | استراحت 60د | [MISSED / AUTO-REST]]"));
  assert.ok(briefing.includes("13:00-14:00 [برنامه استراحت 60د | استراحت 60د | ✓]"));

  // Section C today's slots
  assert.ok(briefing.includes('subject="مطالعه ازدست‌رفته"') && briefing.includes("running=false | [MISSED / AUTO-REST]"));
  assert.ok(briefing.includes('subject="روتین صبح"') && briefing.includes("running=false | ✓"));
});

test("buildExternalAiBriefing and buildMonthlyAiArchive preserve missed slot subject, #tags, linked task/subtask/habit, and avoid false auto-rest on unchecked pure rest", () => {
  resetStorage();
  const today = getGregorianToday();
  const yesterday = addDays(today, -1);
  const [yy, ym, yd] = yesterday.split("-").map(Number);
  const [jy, jm] = gregorianToJalali(yy, ym, yd);

  const task = TaskStore.create({
    title: "مرور زیست فصل ۴",
    priority: "high",
    scheduled_date: yesterday,
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
    description: "[ ] تست زمان‌دار گفتار ۱\n[ ] خلاصه‌نویسی شکل‌ها",
  });
  const habit = HabitStore.create({ name: "مرور روزانه نکات", color: "#10b981", completed_dates: [] });

  PlannerStore.replaceDayEntries(yesterday, [
    {
      time_slot: "08:00 - 09:30",
      plan_main: "60",
      plan_extra: "15",
      plan_rest: "15",
      actual_main: "",
      actual_extra: "",
      actual_rest: "90",
      is_checked: false,
      subject: "زیست #فصل_۴ #تست",
      task_id: task.id,
      habit_id: habit.id,
    },
    {
      time_slot: "13:00 - 14:00",
      plan_main: "",
      plan_extra: "",
      plan_rest: "60",
      actual_main: "",
      actual_extra: "",
      actual_rest: "60",
      is_checked: false,
      subject: "استراحت بدون تیک",
    },
  ]);

  PlannerStore.replaceDayEntries(today, [
    {
      time_slot: "00:00 - 00:15",
      plan_main: "15",
      plan_extra: "",
      plan_rest: "0",
      actual_main: "",
      actual_extra: "",
      actual_rest: "15",
      is_checked: false,
      subject: "مطالعه ازدست‌رفته #فوری",
      task_id: task.id,
      habit_id: habit.id,
    },
  ]);

  const briefing = buildExternalAiBriefing();

  // 7-day history reports subject, hashtags, linked task, pending subtask, and habit
  assert.ok(
    briefing.includes(
      '08:00-09:30 [اصلی: 0د/60د | امور جانبی: 0د/15د | استراحت: 90د | [MISSED / AUTO-REST]] — "زیست #فصل_۴ #تست" (تسک: مرور زیست فصل ۴ · ساب‌تسک: تست زمان‌دار گفتار ۱ · عادت: مرور روزانه نکات)'
    )
  );
  // Pure plan_rest slot without is_checked must not be tagged [MISSED / AUTO-REST]
  assert.ok(briefing.includes('13:00-14:00 [برنامه استراحت 60د | استراحت 60د] — "استراحت بدون تیک"'));

  // 3-day planner reports subject, plans, and linked task/subtask/habit
  assert.ok(
    briefing.includes(
      `subject="مطالعه ازدست‌رفته #فوری" | plan_main="15" | plan_extra="" | plan_rest="0" | actual_main="" | actual_extra="" | actual_rest="15" | task_id="${task.id}" | task="مرور زیست فصل ۴" | subtask="تست زمان‌دار گفتار ۱" | habit_id="${habit.id}" | habit="مرور روزانه نکات" | checked=false | elapsed_min=0 | running=false | [MISSED / AUTO-REST]`
    )
  );

  // Monthly archive reports linked task/subtask/habit and missed auto-rest status
  const archive = buildMonthlyAiArchive(jy, jm);
  assert.ok(
    archive.includes(
      "- 08:00 - 09:30 [○] زیست #فصل_۴ #تست [تسک: مرور زیست فصل ۴ · ساب‌تسک: تست زمان‌دار گفتار ۱ | عادت: مرور روزانه نکات] (برنامه اصلی 60د | برنامه امور جانبی 15د | برنامه استراحت 15د | واقعی 0د | استراحت خودکار 90د — انجام‌نشده)"
    )
  );
});

test("focusflow_patch_v2 merge restoration updates actuals without wiping omitted subject, plans, or task/habit links", async () => {
  resetStorage();
  const today = getGregorianToday();
  const tomorrow = addDays(today, 1);

  const task = TaskStore.create({
    title: "تمرین شیمی آلی",
    priority: "medium",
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
  const habit = HabitStore.create({ name: "حل تست روزانه", color: "#6366f1", completed_dates: [] });

  const missedEntry = PlannerStore.create(today, {
    time_slot: "08:00 - 09:30",
    plan_main: "75",
    plan_extra: "15",
    plan_rest: "0",
    actual_main: "",
    actual_extra: "",
    actual_rest: "90",
    is_checked: false,
    subject: "شیمی آلی #فصل_۲",
    task_id: task.id,
    habit_id: habit.id,
  });

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      update_planner: [
        {
          date: today,
          mode: "merge",
          slots: [
            {
              entryId: missedEntry.id,
              actual_main: "70",
              actual_rest: "20",
              is_checked: true,
            },
          ],
        },
        {
          date: tomorrow,
          mode: "replace_day",
          slots: [
            {
              time_slot: "10:00 - 11:00",
              plan_main: "60",
              plan_rest: "0",
              subject: "مرور شیمی",
              task_id: task.id,
              habit_id: habit.id,
            },
          ],
        },
      ],
    })
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.plannerDays.length, 2);
  assert.equal(parsed.preview.plannerDays[0].item.slots[0].subject, undefined);
  assert.equal(parsed.preview.plannerDays[0].item.slots[0].plan_main, undefined);

  const res = await applyExternalAiPatch(parsed.patch!);
  assert.equal(res.plannerSlotsUpdated, 2);

  const restored = PlannerStore.get(missedEntry.id)!;
  assert.equal(restored.subject, "شیمی آلی #فصل_۲");
  assert.equal(restored.time_slot, "08:00 - 09:30");
  assert.equal(restored.plan_main, "75");
  assert.equal(restored.plan_extra, "15");
  assert.equal(restored.plan_rest, "0");
  assert.equal(restored.task_id, task.id);
  assert.equal(restored.habit_id, habit.id);
  assert.equal(restored.actual_main, "70");
  assert.equal(restored.actual_rest, "20");
  assert.equal(restored.is_checked, true);

  const tomorrowSlots = PlannerStore.listByDate(tomorrow);
  assert.equal(tomorrowSlots[0].habit_id, habit.id);
  assert.equal(tomorrowSlots[0].task_id, task.id);
});

test("buildExternalAiBriefing includes manage_calls docs and live call scenarios without exposing binary audio", () => {
  resetStorage();
  const scenario = CallScenarioStore.create({
    title: "تماس مرور روز هشتم",
    enabled: true,
    trigger_mode: "scheduled",
    time: "09:30",
    schedule_type: "specific_date",
    target_date: "2026-12-20",
    allow_snooze: false,
    snooze_minutes: 10,
    allowed_views: ["ai", "planner"],
    ringtone_local_ref: "audio_ring_1.webm",
    ringtone_local_label: "زنگ بیدارباش",
    steps: [
      {
        id: "st_talk",
        text: "با هوش مصنوعی درباره پله دوم صحبت کن",
        step_type: "guided_views",
        local_audio_ref: "audio_step_1.webm",
        local_audio_label: "صدای خودم",
      },
    ],
  });

  const briefing = buildExternalAiBriefing();
  assert.ok(briefing.includes("قانون تماس‌های اجباری اندروید (`manage_calls`"));
  assert.ok(briefing.includes("تماس مرور روز هشتم"));
  assert.ok(briefing.includes(`callId=${scenario.id}`));
  assert.ok(briefing.includes("stepId=st_talk"));
  assert.ok(briefing.includes("type=guided_views"));
  assert.ok(!briefing.includes("audio_ring_1.webm"));
  assert.ok(!briefing.includes("audio_step_1.webm"));
});

test("focusflow_patch_v2 manage_calls resolves @ref links, preserves device-local audio refs on update, and enforces opt-in delete", async () => {
  resetStorage();
  const today = getGregorianToday();

  const existing = CallScenarioStore.create({
    title: "روتین صبحگاهی",
    enabled: true,
    trigger_mode: "morning_on_open",
    time: "07:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    ringtone_local_ref: "ring_local_123.mp3",
    ringtone_local_label: "زنگ ملایم",
    steps: [
      {
        id: "step_keep_audio",
        text: "سیرتو بخور",
        step_type: "confirm",
        local_audio_ref: "step_audio_abc.webm",
        local_audio_label: "ویس صبحانه",
      },
      {
        id: "step_remove_me",
        text: "مرحله قدیمی",
        step_type: "confirm",
      },
    ],
  });

  const toDeleteLater = CallScenarioStore.create({
    title: "تماس قابل حذف",
    enabled: false,
    trigger_mode: "scheduled",
    time: "22:00",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 5,
    steps: [{ id: "del_s1", text: "تست", step_type: "confirm" }],
  });

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      summary: "مدیریت تماس‌ها",
      create_tasks: [
        {
          client_ref: "day8_review",
          title: "بازبینی برنامه با AI",
          priority: "high",
          scheduled_date: today,
        },
      ],
      manage_calls: [
        {
          op: "add",
          title: "تماس روز هشتم",
          enabled: true,
          trigger_mode: "scheduled",
          time: "10:00",
          schedule_type: "specific_date",
          target_date: today,
          allow_snooze: false,
          snooze_minutes: 10,
          allowed_views: ["ai", "planner"],
          steps: [
            {
              text: "با AI درباره پله دوم صحبت کن",
              step_type: "guided_views",
              linked_task_id: "@ref:day8_review",
              auto_complete_linked: true,
            },
          ],
        },
        {
          op: "update",
          callId: existing.id,
          title: "روتین صبحگاهی جدید",
          steps: [
            {
              id: "step_keep_audio",
              text: "سیر و آب گرم بخور",
              step_type: "confirm",
            },
            {
              id: "step_new_timer",
              text: "۱۵ دقیقه کتاب بخون",
              step_type: "timer",
              duration_minutes: 15,
            },
          ],
        },
        {
          op: "delete",
          callId: toDeleteLater.id,
        },
      ],
    })
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.manageCalls.length, 3);
  assert.equal(parsed.preview.manageCalls[0].stepRefResolutions?.[0]?.found, true);
  assert.equal(parsed.preview.manageCalls[1].preservedAudioCount, 2);

  // Default apply (allowCallDeletes omitted/false) must NOT delete toDeleteLater
  const firstApply = await applyExternalAiPatch(parsed.patch!);
  assert.equal(firstApply.callsChanged, 2);
  assert.ok(CallScenarioStore.get(toDeleteLater.id));

  const createdDay8 = CallScenarioStore.list().find((c) => c.title === "تماس روز هشتم")!;
  assert.ok(createdDay8);
  assert.equal(createdDay8.allow_snooze, false);
  assert.deepEqual(createdDay8.allowed_views, ["ai", "planner"]);
  const createdTask = TaskStore.list().find((t) => t.title === "بازبینی برنامه با AI")!;
  assert.equal(createdDay8.steps[0].linked_task_id, createdTask.id);
  assert.equal(createdDay8.steps[0].auto_complete_linked, true);

  const updatedExisting = CallScenarioStore.get(existing.id)!;
  assert.equal(updatedExisting.title, "روتین صبحگاهی جدید");
  assert.equal(updatedExisting.ringtone_local_ref, "ring_local_123.mp3");
  assert.equal(updatedExisting.ringtone_local_label, "زنگ ملایم");
  assert.equal(updatedExisting.steps.length, 2);
  assert.equal(updatedExisting.steps[0].local_audio_ref, "step_audio_abc.webm");
  assert.equal(updatedExisting.steps[0].local_audio_label, "ویس صبحانه");
  assert.equal(updatedExisting.steps[1].step_type, "timer");
  assert.equal(updatedExisting.steps[1].duration_minutes, 15);

  // Opt-in delete deletes only when allowCallDeletes + selectedDeleteCallIds approve it
  const secondApply = await applyExternalAiPatch(parsed.patch!, {
    createTasks: false,
    manageCalls: false,
    allowCallDeletes: true,
    selectedDeleteCallIds: [toDeleteLater.id],
  });
  assert.equal(secondApply.callsChanged, 1);
  assert.equal(CallScenarioStore.get(toDeleteLater.id), null);
});

test("AI patches in manage_calls cannot update, disable, or delete currently active or snoozed calls", async () => {
  resetStorage();
  const today = getGregorianToday();

  const runningCall = CallScenarioStore.create({
    title: "تماس قفل تمرکز",
    enabled: true,
    trigger_mode: "morning_on_open",
    schedule_type: "daily",
    allow_snooze: true,
    snooze_minutes: 10,
    allowed_views: ["ai"],
    steps: [{ id: "st_ai", text: "با AI مشورت کن", step_type: "guided_views" }],
  });

  // Active call in guided_views (AiChatView open)
  saveActiveCallSession({
    callId: runningCall.id,
    currentStepIndex: 0,
    skippedStepIds: [],
    stepStatus: "guided_views",
    dateStr: today,
    startedAt: Date.now(),
  });

  const patchJson = {
    format: "focusflow_patch_v2",
    manage_calls: [
      {
        op: "update",
        callId: runningCall.id,
        enabled: false,
        title: "تغییر قفل‌شده",
      },
      {
        op: "delete",
        callId: runningCall.id,
      },
      {
        op: "add",
        title: "تماس جدید مجاز",
        enabled: true,
        trigger_mode: "scheduled",
        time: "21:00",
        schedule_type: "daily",
        allow_snooze: true,
        snooze_minutes: 10,
        steps: [{ text: "جمع‌بندی شب", step_type: "confirm" }],
      },
    ],
  };

  const parsed = parseExternalAiPatch(JSON.stringify(patchJson));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.manageCalls.length, 3);
  assert.equal(parsed.preview.manageCalls[0].valid, false);
  assert.equal(parsed.preview.manageCalls[0].isActiveCallProtected, true);
  assert.equal(parsed.preview.manageCalls[1].valid, false);
  assert.equal(parsed.preview.manageCalls[1].isActiveCallProtected, true);
  assert.equal(parsed.preview.manageCalls[2].valid, true);
  assert.equal(parsed.patch?.manage_calls?.length, 1);
  assert.equal(parsed.patch?.manage_calls?.[0].op, "add");

  // Even if someone passes an unfiltered patch directly to applyExternalAiPatch, active call stays untouched
  const directApply = await applyExternalAiPatch(patchJson as any, {
    manageCalls: true,
    allowCallDeletes: true,
    selectedDeleteCallIds: [runningCall.id],
  });
  assert.equal(directApply.callsChanged, 1); // Only the "add" succeeded
  assert.ok(directApply.warnings.length >= 2);
  const stillRunning = CallScenarioStore.get(runningCall.id);
  assert.ok(stillRunning);
  assert.equal(stillRunning.enabled, true);
  assert.equal(stillRunning.title, "تماس قفل تمرکز");

  // Also verify snoozed call remains protected against AI deletion/update
  snoozeActiveCallSession(10);
  const parsedDuringSnooze = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      manage_calls: [{ op: "delete", callId: runningCall.id }],
    })
  );
  assert.equal(parsedDuringSnooze.preview.manageCalls[0].valid, false);
  assert.equal(parsedDuringSnooze.preview.manageCalls[0].isActiveCallProtected, true);
});

test("anti_cheat locked memories survive 100-item cap eviction while unlocked hypotheses and confirmed items drop first", () => {
  resetStorage();

  const lockedItems: AiMemoryItem[] = [
    {
      id: "mem_locked_1",
      category: "anti_cheat",
      date: "1405/09/10",
      text: "کاربر نباید تسک‌های مرور را بدون ثبت تست واقعی تیک بزند",
      confidence: 10,
      status: "confirmed",
      sensitive: true,
      locked: true,
      lock_reason: "الگوی تکرارشونده دور زدن گزارش",
      updatedAt: 1000, // Very old timestamp, still must survive!
    },
    {
      id: "mem_locked_2",
      category: "excuse",
      date: "1405/09/10",
      text: "بهانه خستگی بعد از ساعت ۱۰ شب بدون ثبت وقفه پذیرفته نیست",
      confidence: 9,
      status: "confirmed",
      locked: true,
      updatedAt: 2000,
    },
  ];

  const unlockedConfirmed: AiMemoryItem[] = Array.from({ length: 60 }, (_, idx) => ({
    id: `mem_conf_${idx}`,
    category: "insight",
    date: "1405/09/15",
    text: `نکته تاییدشده ${idx}`,
    confidence: 9,
    status: "confirmed",
    updatedAt: 10000 + idx * 100,
  }));

  const unlockedHypotheses: AiMemoryItem[] = Array.from({ length: 45 }, (_, idx) => ({
    id: `mem_hyp_${idx}`,
    category: "timing",
    date: "1405/09/18",
    text: `حدس اولیه ${idx}`,
    confidence: 5,
    status: "hypothesis",
    updatedAt: 50000 + idx * 100,
  }));

  // Total 107 items: add via applyMemoryUpdates so enforceMemoryCap runs
  const result = applyMemoryUpdates([...lockedItems, ...unlockedConfirmed, ...unlockedHypotheses], [
    {
      op: "add",
      category: "anti_cheat",
      text: "قانون ضدتقلب جدید در تست",
      confidence: 10,
      status: "confirmed",
      lock_reason: "تست قفل",
    },
  ]);

  assert.equal(result.nextItems.length, 100);
  // All 3 locked items must still be present
  assert.ok(result.nextItems.some((m) => m.id === "mem_locked_1"));
  assert.ok(result.nextItems.some((m) => m.id === "mem_locked_2"));
  const addedLocked = result.nextItems.find((m) => m.text === "قانون ضدتقلب جدید در تست");
  assert.ok(addedLocked);
  assert.equal(isMemoryItemLocked(addedLocked), true);
  assert.equal(addedLocked.sensitive, true);
  // Only oldest 8 hypotheses should have been dropped; all 60 confirmed unlocked items should remain
  assert.equal(result.nextItems.filter((m) => m.id.startsWith("mem_conf_")).length, 60);
  assert.equal(result.nextItems.filter((m) => m.id.startsWith("mem_hyp_")).length, 37);
  assert.equal(result.auditEntries.length, 1);
  assert.equal(result.auditEntries[0].action, "locked_created");
  assert.equal(result.auditEntries[0].source, "ai_patch");
});

test("locked anti-cheat rules reject removal/update without proof and require strict opt-in + audit log in applyExternalAiPatch", async () => {
  const storage = resetStorage();
  const originalFetch = globalThis.fetch;
  const fetchCalls: Array<{ url: string; method: string; body?: any }> = [];

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    fetchCalls.push({ url, method, body });
    return {
      ok: true,
      json: async () => ({
        success: true,
        items: body?.items ?? [],
        auditLog: body?.auditEntries ?? [],
        updatedAt: Date.now(),
      }),
    } as any;
  }) as any;

  try {
    const lockedItem: AiMemoryItem = {
      id: "mem_anti_1",
      category: "anti_cheat",
      date: "1405/09/12",
      text: "کاربر بدون ثبت بازه زمانی واقعی اجازه تایید تسک سنگین ندارد",
      confidence: 10,
      status: "confirmed",
      sensitive: true,
      locked: true,
      lock_reason: "تقلب مکرر در تیک زدن سریع تسک‌ها",
      updatedAt: 5000,
    };
    const regularItem: AiMemoryItem = {
      id: "mem_reg_1",
      category: "timing",
      date: "1405/09/12",
      text: "بازه صبح راندمان بیشتری دارد",
      confidence: 7,
      status: "hypothesis",
      updatedAt: 6000,
    };
    setCachedAiMemory([lockedItem, regularItem]);

    // 1. Direct applyMemoryUpdates without human_error_confirmed & >=30 chars unlock_reason must skip
    const blockedUpdate = applyMemoryUpdates([lockedItem, regularItem], [
      {
        op: "remove",
        targetId: lockedItem.id,
        category: "anti_cheat",
        text: "",
        confidence: 10,
        status: "confirmed",
        human_error_confirmed: false,
        unlock_reason: "دلیل کوتاه",
      },
      {
        op: "update",
        targetId: lockedItem.id,
        category: "anti_cheat",
        text: "تغییر متن قفل‌شده",
        confidence: 3,
        status: "hypothesis",
        human_error_confirmed: true,
        unlock_reason: "خیلی کوتاه است",
      },
    ]);
    assert.equal(blockedUpdate.changes.length, 0);
    assert.equal(blockedUpdate.auditEntries.length, 0);
    assert.equal(blockedUpdate.nextItems.length, 2);
    assert.equal(blockedUpdate.nextItems[0].text, lockedItem.text);

    // 2. parseExternalAiPatch marks locked op invalid if proof is missing/short
    const badPatch = parseExternalAiPatch(
      JSON.stringify({
        format: "focusflow_patch_v2",
        memory_updates: [
          {
            op: "remove",
            targetId: lockedItem.id,
            category: "anti_cheat",
            text: "",
            confidence: 10,
            status: "confirmed",
            unlock_reason: "کمتر از سی کاراکتر",
            human_error_confirmed: true,
          },
          {
            op: "update",
            targetId: regularItem.id,
            category: "timing",
            text: "بازه ۶ تا ۹ صبح بهترین راندمان را دارد",
            confidence: 9,
            status: "confirmed",
          },
        ],
      })
    );
    assert.equal(badPatch.ok, true);
    assert.equal(badPatch.preview.memoryUpdates.length, 2);
    assert.equal(badPatch.preview.memoryUpdates[0].valid, false);
    assert.equal(badPatch.preview.memoryUpdates[0].isLockedTarget, true);
    assert.equal(badPatch.preview.memoryUpdates[1].valid, true);
    assert.equal(badPatch.preview.memoryUpdates[1].isLockedTarget, undefined);
    assert.equal(badPatch.patch?.memory_updates.length, 1); // Only unlocked op survived

    // 3. Valid proof passes parsing, but applyExternalAiPatch keeps it blocked unless allowLockedMemoryChanges + selectedLockedMemoryIds opt in
    const validProofReason =
      "ثبت اولیه به اشتباه رخ داده و کاربر مدارک زمان‌سنجی سه روز اخیر و تایید خطای انسانی را ارائه کرده است";
    const goodPatch = parseExternalAiPatch(
      JSON.stringify({
        format: "focusflow_patch_v2",
        memory_updates: [
          {
            op: "update",
            targetId: lockedItem.id,
            category: "anti_cheat",
            text: "بازبینی‌شده: برای تسک‌های بالای ۳۰ دقیقه ثبت تایمر الزامی است",
            confidence: 9,
            status: "confirmed",
            human_error_confirmed: true,
            unlock_reason: validProofReason,
          },
        ],
      })
    );
    assert.equal(goodPatch.ok, true);
    assert.equal(goodPatch.preview.memoryUpdates[0].valid, true);
    assert.equal(goodPatch.preview.memoryUpdates[0].isLockedTarget, true);
    assert.equal(goodPatch.preview.memoryUpdates[0].unlockReason, validProofReason);

    // Without strict opt-in -> skipped with warning!
    const skippedApply = await applyExternalAiPatch(goodPatch.patch!, {
      memoryUpdates: true,
    });
    assert.equal(skippedApply.memoryChangesCount, 0);
    assert.ok(skippedApply.warnings.length >= 1);
    assert.equal(getCachedAiMemory().find((m) => m.id === lockedItem.id)?.text, lockedItem.text);

    // With strict opt-in -> applied, locked preserved unless locked: false, audit entry sent with allowLockedMutation: true
    const approvedApply = await applyExternalAiPatch(goodPatch.patch!, {
      memoryUpdates: false,
      allowLockedMemoryChanges: true,
      selectedLockedMemoryIds: [lockedItem.id],
    });
    assert.equal(approvedApply.memoryChangesCount, 1);
    const updatedLocked = getCachedAiMemory().find((m) => m.id === lockedItem.id)!;
    assert.equal(updatedLocked.text, "بازبینی‌شده: برای تسک‌های بالای ۳۰ دقیقه ثبت تایمر الزامی است");
    assert.equal(updatedLocked.locked, true);

    const postCall = fetchCalls.find((c) => c.method === "POST");
    assert.ok(postCall);
    assert.equal(postCall.body.allowLockedMutation, true);
    assert.equal(postCall.body.auditEntries.length, 1);
    assert.equal(postCall.body.auditEntries[0].action, "locked_updated");
    assert.equal(postCall.body.auditEntries[0].memoryId, lockedItem.id);
    assert.equal(postCall.body.auditEntries[0].reason, validProofReason);

    // 4. Test offline pending unlock queue & replay in fetchAiMemory
    fetchCalls.length = 0;
    const removePatch = parseExternalAiPatch(
      JSON.stringify({
        format: "focusflow_patch_v2",
        memory_updates: [
          {
            op: "remove",
            targetId: lockedItem.id,
            category: "anti_cheat",
            text: "",
            confidence: 10,
            status: "confirmed",
            human_error_confirmed: true,
            unlock_reason: validProofReason,
          },
        ],
      })
    );
    assert.equal(removePatch.ok, true);

    // Simulate offline failure on POST
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as any;

    await applyExternalAiPatch(removePatch.patch!, {
      allowLockedMemoryChanges: true,
      selectedLockedMemoryIds: [lockedItem.id],
    });
    assert.equal(storage.getItem(AI_MEMORY_DIRTY_KEY), "true");
    const pendingRaw = storage.getItem(AI_MEMORY_PENDING_UNLOCK_KEY);
    assert.ok(pendingRaw);
    const pendingParsed = JSON.parse(pendingRaw!);
    assert.equal(pendingParsed.allowLockedMutation, true);
    assert.equal(pendingParsed.auditEntries[0].action, "locked_removed");

    // Reconnect and verify fetchAiMemory replays allowLockedMutation + auditEntries and clears pending key
    const replayCalls: any[] = [];
    globalThis.fetch = (async (input: any, init?: any) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      replayCalls.push({ url: String(input), method: init?.method || "GET", body });
      return {
        ok: true,
        json: async () => ({
          success: true,
          items: body?.items ?? [],
          auditLog: body?.auditEntries ?? [],
          updatedAt: Date.now(),
        }),
      } as any;
    }) as any;

    await fetchAiMemory();
    assert.equal(replayCalls.length, 1);
    assert.equal(replayCalls[0].method, "POST");
    assert.equal(replayCalls[0].body.allowLockedMutation, true);
    assert.equal(replayCalls[0].body.auditEntries[0].action, "locked_removed");
    assert.equal(storage.getItem(AI_MEMORY_PENDING_UNLOCK_KEY), null);
    assert.equal(storage.getItem(AI_MEMORY_DIRTY_KEY), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildExternalAiBriefing injects LOCKED_ANTI_CHEAT tags, Audit Log entries, interrogation protocol, and patch anti-bypass rules", () => {
  resetStorage();

  const lockedRule: AiMemoryItem = {
    id: "mem_ac_brief",
    category: "anti_cheat",
    date: "1405/09/18",
    text: "هرگونه ثبت مطالعه شبانه بدون لاگ زمان‌سنج ممنوع است",
    confidence: 10,
    status: "confirmed",
    sensitive: true,
    locked: true,
    lock_reason: "جلوگیری از آمارسازی شبانه",
    updatedAt: Date.now(),
  };
  setCachedAiMemory([lockedRule]);
  setCachedAiMemoryAudit([
    createAiMemoryAuditEntry({
      action: "tamper_blocked",
      memoryId: lockedRule.id,
      category: "anti_cheat",
      text: lockedRule.text,
      reason: "تلاش برای حذف بدون تایید مربی مسدود شد",
      source: "server_guard",
      timestamp: Date.now(),
    }),
  ]);

  assert.equal(getCachedAiMemoryAudit().length, 1);

  const briefing = buildExternalAiBriefing();
  assert.ok(briefing.includes("LOCKED_ANTI_CHEAT"));
  assert.ok(briefing.includes('lock_reason="جلوگیری از آمارسازی شبانه"'));
  assert.ok(briefing.includes("[سابقه امنیتی و ممیزی حافظه ضدتقلب — Audit Log]"));
  assert.ok(briefing.includes("tamper_blocked"));
  assert.ok(briefing.includes("تلاش برای حذف بدون تایید مربی مسدود شد"));
  assert.ok(briefing.includes("[ANTI-CHEAT MEMORY PROTECTION & EXHAUSTIVE INTERROGATION PROTOCOL]"));
  assert.ok(briefing.includes("[ANTI-BYPASS: PATCH MODIFICATION REQUESTS]"));
  assert.ok(briefing.includes("human_error_confirmed"));
  assert.ok(briefing.includes("unlock_reason"));
});

test("buildExternalAiBriefing with includeAllTaskSubtasks=true removes 20-task and 15-subtask caps while preserving default limits", () => {
  resetStorage();
  const today = getGregorianToday();

  const manySubtasks = Array.from({ length: 18 }, (_, idx) => `[ ] ساب‌تسک شماره ${idx + 1}`).join(
    "\n"
  );
  TaskStore.create({
    title: "تسک اول پرجزئیات",
    priority: "high",
    scheduled_date: addDays(today, -1),
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
    description: manySubtasks,
  });

  for (let i = 2; i <= 24; i++) {
    TaskStore.create({
      title: `تسک میانی ${i}`,
      priority: "medium",
      scheduled_date: addDays(today, i),
      status: "todo",
      kanban_column: "todo",
      elapsed_seconds: 0,
      timer_started_at: null,
      timeline_slot: null,
      timeline_date: null,
      intervals: [],
      activity_id: null,
      description: `[ ] مورد میانی ${i}`,
    });
  }

  TaskStore.create({
    title: "تسک بیست‌وپنجم",
    priority: "low",
    scheduled_date: addDays(today, 25),
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
    description: "[ ] آخرین ساب‌تسک ۱\n[x] آخرین ساب‌تسک ۲",
  });

  const defaultBriefing = buildExternalAiBriefing();
  assert.ok(
    defaultBriefing.includes("تسک‌های باز و معوق (25 مورد — ۲۰ مورد اول با جزئیات سابتسک و بقیه فشرده):")
  );
  assert.ok(defaultBriefing.includes("ساب‌تسک شماره 15"));
  assert.ok(!defaultBriefing.includes("ساب‌تسک شماره 18"));
  assert.ok(defaultBriefing.includes("تسک بیست‌وپنجم"));
  assert.ok(!defaultBriefing.includes("آخرین ساب‌تسک ۱"));

  const fullBriefing = buildExternalAiBriefing({ includeAllTaskSubtasks: true });
  assert.ok(
    fullBriefing.includes("تسک‌های باز و معوق (25 مورد — همه موارد با جزئیات سابتسک):")
  );
  assert.ok(fullBriefing.includes("ساب‌تسک شماره 18"));
  assert.ok(fullBriefing.includes("[ ] آخرین ساب‌تسک ۱"));
  assert.ok(fullBriefing.includes("[x] آخرین ساب‌تسک ۲"));
});

test("edit_tasks partial subtask ops preserve non-checkable headers, checkmarks, timings, flush removed active subtask, and preview accurately", async () => {
  resetStorage();
  const today = getGregorianToday();
  const now = Date.now();

  const task = TaskStore.create({
    title: "پکیج مطالعه زیست",
    priority: "high",
    scheduled_date: today,
    status: "in_progress",
    kanban_column: "in_progress",
    elapsed_seconds: 600,
    timer_started_at: now - 120_000,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
    active_subtask_key: "مرور فصل ۳",
    active_subtask_started_at: now - 120_000,
    description: [
      "⏱️ سهم زمان امروز: ۴۵ دقیقه",
      "یادداشت راهنما: کتاب درسی فراموش نشود",
      "[x] خلاصه‌نویسی فصل ۱",
      "[ ] حل تست‌های فصل ۲",
      "[ ] مرور فصل ۳",
      "[x] جمع‌بندی نکات",
    ].join("\n"),
    subtask_timings: {
      "خلاصه‌نویسی فصل ۱": {
        text: "خلاصه‌نویسی فصل ۱",
        spent_seconds: 900,
        completed: true,
        completed_at: now - 500_000,
        mode: "active",
      },
      "مرور فصل ۳": {
        text: "مرور فصل ۳",
        spent_seconds: 300,
        completed: false,
        completed_at: null,
        mode: "active",
      },
    },
  });

  const parsed = parseExternalAiPatch(
    JSON.stringify({
      format: "focusflow_patch_v2",
      edit_tasks: [
        {
          taskId: task.id,
          replace_subtasks: [
            { match: "فصل ۲", replacement: "حل ۲۰ تست زمان‌دار فصل ۲" },
            { match: "جمع‌بندی نکات", replacement: "جمع‌بندی نهایی نکات" },
            { match: "خلاصه‌نویسی فصل ۱", replacement: "[ ] بازخوانی فصل ۱" },
            { match: "سهم زمان", replacement: "نباید خط غیچک‌باکسی تغییر کند" },
          ],
          remove_subtasks_matching: ["مرور فصل ۳", "سهم زمان"],
          add_subtasks: ["تحلیل آزمون آزمایشی", "[x] بررسی پاسخنامه"],
        },
      ],
    })
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.editTasks.length, 1);
  assert.ok(parsed.preview.editTasks[0].previewDetail?.includes("به‌روزرسانی توضیحات/سابتسک‌ها"));
  assert.deepEqual(parsed.preview.editTasks[0].parsedSubtasks, [
    { text: "بازخوانی فصل ۱", isChecked: false },
    { text: "حل ۲۰ تست زمان‌دار فصل ۲", isChecked: false },
    { text: "جمع‌بندی نهایی نکات", isChecked: true },
    { text: "تحلیل آزمون آزمایشی", isChecked: false },
    { text: "بررسی پاسخنامه", isChecked: true },
  ]);

  const applied = await applyExternalAiPatch(parsed.patch!);
  assert.equal(applied.tasksEdited, 1);

  const updated = TaskStore.list().find((t) => t.id === task.id)!;
  assert.equal(
    updated.description,
    [
      "⏱️ سهم زمان امروز: ۴۵ دقیقه",
      "یادداشت راهنما: کتاب درسی فراموش نشود",
      "[ ] بازخوانی فصل ۱",
      "[ ] حل ۲۰ تست زمان‌دار فصل ۲",
      "[x] جمع‌بندی نهایی نکات",
      "[ ] تحلیل آزمون آزمایشی",
      "[x] بررسی پاسخنامه",
    ].join("\n")
  );
  assert.equal(updated.active_subtask_key, null);
  assert.equal(updated.active_subtask_started_at, null);
  assert.equal(updated.subtask_timings?.["خلاصه‌نویسی فصل ۱"]?.spent_seconds, 900);
  assert.ok((updated.subtask_timings?.["مرور فصل ۳"]?.spent_seconds ?? 0) >= 415);
});

test("buildExternalAiBriefing exports selected/pinned notes > 12,000 chars untruncated and reports 14-day call dismissedLogs", () => {
  resetStorage();
  const today = getGregorianToday();
  const yesterday = addDays(today, -1);
  const older20 = addDays(today, -20);
  const now = Date.now();

  const longMarkerTail = "انتهای-کامل-یادداشت-بدون-کوتاه‌سازی";
  const longNoteContent = "الف".repeat(14_950) + "\n" + longMarkerTail;
  const longNote = NoteStore.create({
    title: "جزوه جامع زیست‌شناسی",
    content: longNoteContent,
    is_pinned: true,
    note_type: "text",
  });

  saveCallRuntimeMeta({
    firedKeysByCallId: {},
    snoozedUntilByCallId: {},
    completedTodayByCallId: {},
    snoozeCountByCallDate: { [`call_1::${today}`]: 3 },
    dismissedLogs: [
      {
        id: "log_today",
        callId: "call_1",
        callTitle: "بیدارباش صبح",
        dateStr: today,
        timeStr: "07:45",
        snoozeCount: 3,
        reason: "خط اول علت امروز با جزئیات کامل\nخط دوم خستگی شب گذشته\nخط سوم جبران در پارت دوم",
        timestamp: now,
      },
      {
        id: "log_yesterday",
        callId: "call_2",
        callTitle: "شروع مطالعه عصر",
        dateStr: yesterday,
        timeStr: "16:30",
        snoozeCount: 3,
        reason: "خط اول کار فوری پیش آمد\nخط دوم هماهنگی با خانواده\nخط سوم جایگزینی با تایم شب",
        timestamp: now - 86_400_000,
      },
      {
        id: "log_old",
        callId: "call_3",
        callTitle: "تماس قدیمی بیست روز پیش",
        dateStr: older20,
        timeStr: "10:00",
        snoozeCount: 3,
        reason: "قدیمی نباید داخل گزارش ۱۴ روزه بیاید\nخط دوم قدیمی\nخط سوم قدیمی",
        timestamp: now - 20 * 86_400_000,
      },
    ],
  });

  const briefing = buildExternalAiBriefing({ selectedNoteIds: [longNote.id] });
  assert.ok(briefing.includes(longMarkerTail));
  assert.ok(!briefing.includes("...(متن کوتاه شد)"));

  assert.ok(briefing.includes("گزارش لغو تماس‌های اجباری (۱۴ روز اخیر"));
  assert.ok(briefing.includes("[امروز |"));
  assert.ok(briefing.includes("بیدارباش صبح"));
  assert.ok(briefing.includes("خط اول علت امروز با جزئیات کامل"));
  assert.ok(briefing.includes("شروع مطالعه عصر"));
  assert.ok(!briefing.includes("تماس قدیمی بیست روز پیش"));
});

test("append_notes merges, parses, preserves note_type & ledger_items, handles default/custom separators, and supports max_daily_dismissals", async () => {
  resetStorage();

  const textNote = NoteStore.create({
    title: "یادداشت روزانه",
    content: "متن قبلی بدون تغییر",
    note_type: "text",
  });
  const emptyNote = NoteStore.create({
    title: "یادداشت خالی",
    content: "",
    note_type: "text",
  });
  const singleNewlineNote = NoteStore.create({
    title: "یادداشت با یک خط جدید",
    content: "خط موجود\n",
    note_type: "text",
  });
  const debtNote = NoteStore.create({
    title: "دفترچه بدهی",
    content: "توضیح اولیه بدهی",
    note_type: "debt",
    ledger_items: [
      {
        id: "led_1",
        kind: "income",
        amount: 250000,
        description: "طلب اول",
        settled: false,
        timestamp: "۱۴۰۵/۰۹/۲۴ 10:00",
      },
    ],
  });

  const mergedRaw = mergeExternalAiPatches([
    {
      format: "focusflow_patch_v2",
      append_notes: [
        {
          noteId: textNote.id,
          appendContent: "بند الحاقی اول",
          newTitle: "یادداشت روزانه به‌روز",
        },
        {
          noteId: emptyNote.id,
          appendContent: "شروع روی یادداشت خالی",
        },
      ],
    },
    {
      format: "focusflow_patch_v2",
      append_notes: [
        {
          noteId: singleNewlineNote.id,
          appendContent: "سطر بعدی",
        },
        {
          noteId: debtNote.id,
          appendContent: "جمع‌بندی مالی جدید",
          separator: "\n---\n",
        },
      ],
      manage_calls: [
        {
          op: "add",
          title: "تماس محدود ۵ بار",
          enabled: true,
          trigger_mode: "scheduled",
          time: "18:00",
          schedule_type: "daily",
          allow_snooze: true,
          snooze_minutes: 10,
          max_daily_dismissals: 15, // clamped to 10
          steps: [{ text: "شروع مطالعه", step_type: "confirm" }],
        },
      ],
    },
  ]);

  const parsed = parseExternalAiPatch(JSON.stringify(mergedRaw));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.appendNotes.length, 4);
  assert.equal(parsed.preview.appendNotes[0].existingTitle, "یادداشت روزانه");
  assert.equal(parsed.preview.appendNotes[0].item.newTitle, "یادداشت روزانه به‌روز");
  assert.equal(parsed.preview.appendNotes[0].item.appendContent.length, "بند الحاقی اول".length);
  assert.equal(parsed.preview.manageCalls[0].item.max_daily_dismissals, 10);

  const applied = await applyExternalAiPatch(parsed.patch!);
  assert.equal(applied.notesAppended, 4);
  assert.equal(applied.callsChanged, 1);

  const updatedText = NoteStore.list().find((n) => n.id === textNote.id)!;
  assert.equal(updatedText.title, "یادداشت روزانه به‌روز");
  assert.equal(updatedText.content, "متن قبلی بدون تغییر\n\nبند الحاقی اول");

  const updatedEmpty = NoteStore.list().find((n) => n.id === emptyNote.id)!;
  assert.equal(updatedEmpty.content, "شروع روی یادداشت خالی");

  const updatedSingleNl = NoteStore.list().find((n) => n.id === singleNewlineNote.id)!;
  assert.equal(updatedSingleNl.content, "خط موجود\n\nسطر بعدی");

  const updatedDebt = NoteStore.list().find((n) => n.id === debtNote.id)!;
  assert.equal(updatedDebt.note_type, "debt");
  assert.equal(updatedDebt.ledger_items?.length, 1);
  assert.equal(updatedDebt.ledger_items?.[0].id, "led_1");
  assert.equal(updatedDebt.content, "توضیح اولیه بدهی\n---\nجمع‌بندی مالی جدید");

  const createdCall = CallScenarioStore.list().find((c) => c.title === "تماس محدود ۵ بار")!;
  assert.equal(createdCall.max_daily_dismissals, 10);
});

test("buildExternalAiBriefing resolves selectedFolderIds (with/without subfolders), deduplicates against selectedNoteIds, and prints folder paths", () => {
  resetStorage();

  const rootStudy = NoteFolderStore.create({ name: "مطالعه" });
  const physicsFolder = NoteFolderStore.create({ name: "فیزیک", parent_id: rootStudy.id });
  const dynamicsFolder = NoteFolderStore.create({ name: "دینامیک", parent_id: physicsFolder.id });
  const personalFolder = NoteFolderStore.create({ name: "شخصی" });

  const studyNote = NoteStore.create({
    title: "برنامه کلی مطالعه",
    content: "متن مطالعه مادر",
    folder_id: rootStudy.id,
    is_pinned: false,
  });
  const physicsNote = NoteStore.create({
    title: "فرمول‌های فیزیک",
    content: "متن فیزیک",
    folder_id: physicsFolder.id,
    is_pinned: false,
  });
  const dynamicsNote = NoteStore.create({
    title: "جزوه دینامیک",
    content: "متن دینامیک",
    folder_id: dynamicsFolder.id,
    is_pinned: false,
  });
  const personalPinnedNote = NoteStore.create({
    title: "یادداشت شخصی پین‌شده",
    content: "متن شخصی پین",
    folder_id: personalFolder.id,
    is_pinned: true,
  });
  const unfiledNote = NoteStore.create({
    title: "یادداشت بدون پوشه",
    content: "متن ریشه",
    folder_id: null,
    is_pinned: false,
  });

  // 1. Default omitted options -> backward-compatible pinned notes only, with folder path header
  const defaultBriefing = buildExternalAiBriefing();
  assert.ok(
    defaultBriefing.includes(
      `--- [noteId=${personalPinnedNote.id}] یادداشت شخصی پین‌شده (پوشه: شخصی) ---`
    )
  );
  assert.ok(!defaultBriefing.includes(`--- [noteId=${studyNote.id}]`));
  assert.ok(!defaultBriefing.includes(`--- [noteId=${dynamicsNote.id}]`));

  // 2. Folder-only selection (parent folder includes subfolders by default; unrelated pinned note excluded)
  const folderBriefing = buildExternalAiBriefing({
    selectedFolderIds: [rootStudy.id],
  });
  assert.ok(
    folderBriefing.includes(`--- [noteId=${studyNote.id}] برنامه کلی مطالعه (پوشه: مطالعه) ---`)
  );
  assert.ok(
    folderBriefing.includes(
      `--- [noteId=${physicsNote.id}] فرمول‌های فیزیک (پوشه: مطالعه / فیزیک) ---`
    )
  );
  assert.ok(
    folderBriefing.includes(
      `--- [noteId=${dynamicsNote.id}] جزوه دینامیک (پوشه: مطالعه / فیزیک / دینامیک) ---`
    )
  );
  assert.ok(!folderBriefing.includes(`--- [noteId=${personalPinnedNote.id}]`));
  assert.ok(!folderBriefing.includes(`--- [noteId=${unfiledNote.id}]`));

  // 3. includeSubfolders = false excludes child folders
  const directOnlyBriefing = buildExternalAiBriefing({
    selectedFolderIds: [rootStudy.id],
    includeSubfolders: false,
  });
  assert.ok(directOnlyBriefing.includes(`--- [noteId=${studyNote.id}]`));
  assert.ok(!directOnlyBriefing.includes(`--- [noteId=${physicsNote.id}]`));
  assert.ok(!directOnlyBriefing.includes(`--- [noteId=${dynamicsNote.id}]`));

  // 4. Deduplication when note is selected both explicitly and via overlapping parent+child folders
  const combinedBriefing = buildExternalAiBriefing({
    selectedNoteIds: [dynamicsNote.id, unfiledNote.id],
    selectedFolderIds: [rootStudy.id, dynamicsFolder.id],
  });
  const dynamicsOccurrences = combinedBriefing.split(`--- [noteId=${dynamicsNote.id}]`).length - 1;
  assert.equal(dynamicsOccurrences, 1);
  assert.ok(
    combinedBriefing.includes(
      `--- [noteId=${unfiledNote.id}] یادداشت بدون پوشه (پوشه: همه یادداشت‌ها) ---`
    )
  );
  assert.ok(combinedBriefing.includes('folderPath="مطالعه / فیزیک / دینامیک"'));

  // 5. Direct helper checks (UNFILED_NOTES_FILTER + getNoteFolderPathLabel)
  const resolved = resolveBriefingNoteIds({
    notes: NoteStore.list(),
    folders: NoteFolderStore.list(),
    selectedNoteIds: [physicsNote.id],
    selectedFolderIds: [UNFILED_NOTES_FILTER, physicsFolder.id],
  });
  assert.equal(resolved.selectedNoteIdSet.has(physicsNote.id), true);
  assert.equal(resolved.selectedNoteIdSet.has(dynamicsNote.id), true);
  assert.equal(resolved.selectedNoteIdSet.has(unfiledNote.id), true);
  assert.equal(resolved.selectedNoteIdSet.has(studyNote.id), false);
  assert.equal(resolved.resolvedNoteIds.filter((id) => id === physicsNote.id).length, 1);
  assert.equal(getNoteFolderPathLabel(dynamicsNote, NoteFolderStore.list()), "مطالعه / فیزیک / دینامیک");
  assert.equal(getNoteFolderPathLabel(unfiledNote, NoteFolderStore.list()), "همه یادداشت‌ها");
});

test("focusflow_patch_v2 parses, merges, previews, and non-destructively applies coach_persona_update and session_handoff_update", async () => {
  const storage = resetStorage();
  const originalFetch = globalThis.fetch;
  const postedBodies: any[] = [];

  (globalThis as any).fetch = async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const parsedBody = JSON.parse(String(init.body || "{}"));
      postedBodies.push(parsedBody);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: parsedBody.items || [],
          auditLog: [],
          ...(parsedBody.coachPersona !== undefined ? { coachPersona: parsedBody.coachPersona } : {}),
          ...(parsedBody.sessionHandoff !== undefined
            ? { sessionHandoff: parsedBody.sessionHandoff }
            : {}),
          updatedAt: 1700000100000,
        }),
      } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ items: [], auditLog: [], updatedAt: 1700000000000 }),
    } as Response;
  };

  try {
    // Seed an existing partial coachPersona to test non-destructive merge
    setCachedCoachPersona({
      identity: "مربی استراتژیک کنکور و بهره‌وری با سابقه ۱۵ جلسه همکاری مستمر",
      tone: "جدی اما رفیق‌طور و بدون تعارف",
      userProfile: "کاربر شب‌کار است و صبح‌ها شروع کندی دارد",
      coreRules: "بدون برنامه مکتوب اجازه تغییر هدف روز را ندارد",
      updatedAt: 1700000000000,
    });

    // Multi-part patch with camelCase in part 1 and snake_case refinement in part 2
    const part1 = JSON.stringify({
      format: "focusflow_patch_v2",
      summary: "بخش اول: به‌روزرسانی پروفایل مربی",
      coach_persona_update: {
        tone: "قاطع، صمیمی و نتیجه‌محور با پیگیری دقیق اعداد",
        userProfile: "بیشترین تمرکز کاربر بین ساعت ۱۷ تا ۲۱ است.",
      },
      session_handoff_update: {
        whereWeLeftOff: "بخش ۱ فصل دینامیک مرور شد و ۳۰ تست باقی مانده است.",
        activePlanFocus: "جمع‌بندی دینامیک و تثبیت عادت خواب",
      },
    });

    const part2 = JSON.stringify({
      format: "focusflow_patch_v2",
      summary: "بخش دوم: تکمیل نقطه شروع جلسه بعد",
      coach_persona_update: {
        user_profile: "بیشترین تمرکز کاربر بین ۱۷ تا ۲۱ است و به بهانه خستگی شب تعویق می‌اندازد.",
      },
      session_handoff_update: {
        open_agreements: "تعهد ۴۵ دقیقه شروع مطالعه قبل از گوشی صبحگاهی",
        next_session_start: "با چک‌کردن ۳۰ تست باقی‌مانده دینامیک و تایم صبح شروع کن.",
      },
    });

    const combinedText = `${part1}\n\n${part2}`;
    const candidates = extractAllPatchJsonCandidates(combinedText);
    assert.equal(candidates.length, 2);

    const mergedObj = mergeExternalAiPatches(candidates);
    const parsed = parseExternalAiPatch(JSON.stringify(mergedObj));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.patch?.format, "focusflow_patch_v2");
    assert.ok(parsed.preview.coachPersonaUpdate?.valid);
    assert.deepEqual(
      parsed.preview.coachPersonaUpdate?.updatedFields.sort(),
      ["tone", "userProfile"].sort()
    );
    assert.equal(
      parsed.preview.coachPersonaUpdate?.existingPersona?.identity,
      "مربی استراتژیک کنکور و بهره‌وری با سابقه ۱۵ جلسه همکاری مستمر"
    );
    assert.ok(parsed.preview.sessionHandoffUpdate?.valid);
    assert.deepEqual(
      parsed.preview.sessionHandoffUpdate?.updatedFields.sort(),
      ["activePlanFocus", "nextSessionStart", "openAgreements", "whereWeLeftOff"].sort()
    );

    // Apply with coachPersonaUpdate=true & sessionHandoffUpdate=true
    const applied = await applyExternalAiPatch(parsed.patch!);
    assert.equal(applied.coachPersonaUpdated, true);
    assert.equal(applied.sessionHandoffUpdated, true);
    assert.equal(postedBodies.length, 1);
    assert.equal(storage.getItem(AI_MEMORY_DIRTY_KEY), null);

    // Verify existing identity & coreRules were preserved while tone & userProfile updated
    const savedPersona = getCachedCoachPersona()!;
    assert.equal(
      savedPersona.identity,
      "مربی استراتژیک کنکور و بهره‌وری با سابقه ۱۵ جلسه همکاری مستمر"
    );
    assert.equal(savedPersona.tone, "قاطع، صمیمی و نتیجه‌محور با پیگیری دقیق اعداد");
    assert.equal(
      savedPersona.userProfile,
      "بیشترین تمرکز کاربر بین ۱۷ تا ۲۱ است و به بهانه خستگی شب تعویق می‌اندازد."
    );
    assert.equal(savedPersona.coreRules, "بدون برنامه مکتوب اجازه تغییر هدف روز را ندارد");

    const savedHandoff = getCachedSessionHandoff()!;
    assert.equal(
      savedHandoff.whereWeLeftOff,
      "بخش ۱ فصل دینامیک مرور شد و ۳۰ تست باقی مانده است."
    );
    assert.equal(savedHandoff.activePlanFocus, "جمع‌بندی دینامیک و تثبیت عادت خواب");
    assert.equal(savedHandoff.openAgreements, "تعهد ۴۵ دقیقه شروع مطالعه قبل از گوشی صبحگاهی");
    assert.equal(
      savedHandoff.nextSessionStart,
      "با چک‌کردن ۳۰ تست باقی‌مانده دینامیک و تایم صبح شروع کن."
    );

    // Opt-out via selection flags must skip applying handoff while applying only persona
    const skipHandoffParsed = parseExternalAiPatch(
      JSON.stringify({
        format: "focusflow_patch_v2",
        coach_persona_update: { coreRules: "قانون جدید: گزارش شبانه الزامی است" },
        session_handoff_update: { whereWeLeftOff: "نباید اعمال شود" },
      })
    );
    assert.equal(skipHandoffParsed.ok, true);
    const partialApplied = await applyExternalAiPatch(skipHandoffParsed.patch!, {
      coachPersonaUpdate: true,
      sessionHandoffUpdate: false,
    });
    assert.equal(partialApplied.coachPersonaUpdated, true);
    assert.equal(partialApplied.sessionHandoffUpdated, false);
    assert.equal(getCachedCoachPersona()?.coreRules, "قانون جدید: گزارش شبانه الزامی است");
    assert.equal(
      getCachedSessionHandoff()?.whereWeLeftOff,
      "بخش ۱ فصل دینامیک مرور شد و ۳۰ تست باقی مانده است."
    );
  } finally {
    (globalThis as any).fetch = originalFetch;
  }
});

test("buildExternalAiBriefing places AI CONTINUITY & PERSONA near top with empty template and populated instructions", () => {
  resetStorage();

  // 1. Empty state renders structured template near top before section الف
  const emptyBriefing = buildExternalAiBriefing();
  const continuityHeader = "=== تداوم جلسه قبل و شخصیت ثابت مربی (AI CONTINUITY & PERSONA) ===";
  const sectionAHeader = "=== الف) دستورالعمل نقش، قانون اطمینان و قرارداد پچ FocusFlow (نسخه ۲) ===";
  const continuityIdx = emptyBriefing.indexOf(continuityHeader);
  const sectionAIdx = emptyBriefing.indexOf(sectionAHeader);
  assert.ok(continuityIdx > 0);
  assert.ok(sectionAIdx > continuityIdx);
  assert.ok(emptyBriefing.includes("[شخصیت ثابت مربی هنوز ثبت نشده است"));
  assert.ok(emptyBriefing.includes("[نقطه تداوم جلسه قبل هنوز ثبت نشده است"));
  assert.ok(emptyBriefing.includes('"coach_persona_update"'));
  assert.ok(emptyBriefing.includes('"session_handoff_update"'));
  assert.ok(emptyBriefing.includes("با سلام کلیشه‌ای، معرفی خودت یا لحن غریبه شروع نکن"));

  // 2. Populated state renders exact saved persona + handoff fields and zero-cold-start directive
  setCachedCoachPersona({
    identity: "همراه سخت‌کوش کنکور پزشکی",
    tone: "مستقیم، بدون تعارف ولی حامی واقعی",
    userProfile: "بهترین راندمان صبح زود؛ نقطه ضعف گوشی در استراحت ظهر",
    coreRules: "هیچ قولی بدون عدد دقیقه و زمان مشخص پذیرفته نیست",
    updatedAt: 1700000500000,
  });
  setCachedSessionHandoff({
    whereWeLeftOff: "تست‌های فصل نوسان تا سوال ۴۵ زده شد و غلط‌ها علامت خورد.",
    activePlanFocus: "تکمیل ۶۰ تست باقی‌مانده فیزیک و مرور زیست",
    openAgreements: "قرار شد امشب ساعت ۲۳ گوشی خارج از اتاق بماند.",
    nextSessionStart: "مستقیماً درصد ۳۰ تست بعدی نوسان و خواب دیشب را پیگیری کن.",
    updatedAt: 1700000600000,
  });

  const populatedBriefing = buildExternalAiBriefing();
  assert.ok(populatedBriefing.includes("همراه سخت‌کوش کنکور پزشکی"));
  assert.ok(populatedBriefing.includes("مستقیم، بدون تعارف ولی حامی واقعی"));
  assert.ok(populatedBriefing.includes("بهترین راندمان صبح زود؛ نقطه ضعف گوشی در استراحت ظهر"));
  assert.ok(populatedBriefing.includes("هیچ قولی بدون عدد دقیقه و زمان مشخص پذیرفته نیست"));
  assert.ok(populatedBriefing.includes("تست‌های فصل نوسان تا سوال ۴۵ زده شد و غلط‌ها علامت خورد."));
  assert.ok(populatedBriefing.includes("تکمیل ۶۰ تست باقی‌مانده فیزیک و مرور زیست"));
  assert.ok(populatedBriefing.includes("قرار شد امشب ساعت ۲۳ گوشی خارج از اتاق بماند."));
  assert.ok(populatedBriefing.includes("مستقیماً درصد ۳۰ تست بعدی نوسان و خواب دیشب را پیگیری کن."));
  assert.ok(!populatedBriefing.includes("[شخصیت ثابت مربی هنوز ثبت نشده است"));
  assert.ok(!populatedBriefing.includes("[نقطه تداوم جلسه قبل هنوز ثبت نشده است"));
});

test("fetchAiMemory and saveAiMemory preserve backward compatibility with legacy payloads and sync coachPersona & sessionHandoff", async () => {
  const storage = resetStorage();
  const originalFetch = globalThis.fetch;

  const sampleItem: AiMemoryItem = {
    id: "mem_legacy_1",
    date: getGregorianToday(),
    category: "routine",
    text: "بازه طلایی مطالعه بین ساعت ۱۶ تا ۲۰ است.",
    status: "confirmed",
    confidence: 9,
    updatedAt: 1700000000000,
  };

  try {
    // 1. Legacy server GET payload without coachPersona / sessionHandoff
    (globalThis as any).fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          items: [sampleItem],
          auditLog: [],
          updatedAt: 1700000000000,
        }),
      }) as Response;

    setCachedCoachPersona({
      identity: "مربی محلی فعلی",
      tone: "دوستانه و دقیق",
      userProfile: "",
      coreRules: "",
      updatedAt: 1700000000000,
    });

    const fetchedLegacy = await fetchAiMemory();
    assert.equal(fetchedLegacy.length, 1);
    assert.equal(fetchedLegacy[0].id, "mem_legacy_1");
    // Must not crash or wipe local persona when legacy server payload omits those keys
    assert.equal(getCachedCoachPersona()?.identity, "مربی محلی فعلی");

    // 2. Modern server GET payload populates both coachPersona and sessionHandoff caches
    (globalThis as any).fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          items: [sampleItem],
          auditLog: [],
          coachPersona: {
            identity: "مربی مدرن همگام‌سازی‌شده",
            tone: "تحلیلی و شفاف",
            userProfile: "متمرکز روی آزمون جامع",
            coreRules: "شروع سریع صبحگاهی",
            updatedAt: 1700000200000,
          },
          sessionHandoff: {
            whereWeLeftOff: "تحلیل کارنامه آزمون دیروز کامل شد.",
            activePlanFocus: "جبران نقاط ضعف شیمی آلی",
            openAgreements: "ثبت تایمر واقعی در پلنر",
            nextSessionStart: "بررسی پیشرفت ۲ روزه شیمی آلی",
            updatedAt: 1700000300000,
          },
          updatedAt: 1700000300000,
        }),
      }) as Response;

    await fetchAiMemory();
    assert.equal(getCachedCoachPersona()?.identity, "مربی مدرن همگام‌سازی‌شده");
    assert.equal(getCachedSessionHandoff()?.whereWeLeftOff, "تحلیل کارنامه آزمون دیروز کامل شد.");

    // 3. Offline dirty sync pushes cached coachPersona & sessionHandoff to server POST
    setCachedSessionHandoff({
      whereWeLeftOff: "تغییر آفلاین در نقطه ادامه",
      activePlanFocus: "مرور فیزیک",
      openAgreements: "",
      nextSessionStart: "ادامه از تست ۵۰",
      updatedAt: 1700000400000,
    });
    storage.setItem(AI_MEMORY_DIRTY_KEY, "true");

    let capturedDirtyPost: any = null;
    (globalThis as any).fetch = async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        capturedDirtyPost = JSON.parse(String(init.body || "{}"));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: capturedDirtyPost.items,
            auditLog: [],
            coachPersona: capturedDirtyPost.coachPersona,
            sessionHandoff: capturedDirtyPost.sessionHandoff,
            updatedAt: 1700000500000,
          }),
        } as Response;
      }
      throw new Error("Unexpected GET while dirty");
    };

    await fetchAiMemory();
    assert.ok(capturedDirtyPost);
    assert.equal(capturedDirtyPost.coachPersona?.identity, "مربی مدرن همگام‌سازی‌شده");
    assert.equal(capturedDirtyPost.sessionHandoff?.whereWeLeftOff, "تغییر آفلاین در نقطه ادامه");
    assert.equal(storage.getItem(AI_MEMORY_DIRTY_KEY), null);

    // 4. saveAiMemory without explicit persona/handoff omits them (preserving server state),
    // while passing them sends them cleanly
    let capturedSaveBody: any = null;
    (globalThis as any).fetch = async (_url: string, init?: RequestInit) => {
      capturedSaveBody = JSON.parse(String(init?.body || "{}"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: capturedSaveBody.items,
          auditLog: [],
          coachPersona: capturedDirtyPost.coachPersona,
          sessionHandoff: capturedDirtyPost.sessionHandoff,
          updatedAt: 1700000600000,
        }),
      } as Response;
    };

    await saveAiMemory([sampleItem]);
    assert.equal("coachPersona" in capturedSaveBody, false);
    assert.equal("sessionHandoff" in capturedSaveBody, false);
  } finally {
    (globalThis as any).fetch = originalFetch;
  }
});

test("exportDatabase and importDatabase sanitize and preserve coachPersona and sessionHandoff", () => {
  const storage = resetStorage();
  setCachedAiMemory([
    {
      id: "mem_b1",
      date: getGregorianToday(),
      category: "insight",
      text: "نکته مهم پشتیبان‌گیری",
      status: "confirmed",
      confidence: 10,
      updatedAt: 1700000000000,
    },
  ]);
  setCachedCoachPersona({
    identity: "مربی شخصی همیشگی",
    tone: "دلسوز اما دقیق",
    userProfile: "برنامه فشرده روزانه",
    coreRules: "گزارش صادقانه",
    updatedAt: 1700000001000,
  });
  setCachedSessionHandoff({
    whereWeLeftOff: "پایان مرور فصل ۳",
    activePlanFocus: "فصل ۴",
    openAgreements: "خواب راس ۲۳:۳۰",
    nextSessionStart: "شروع با تست فصل ۴",
    updatedAt: 1700000002000,
  });

  // 1. Export without AI memory excludes coachPersona & sessionHandoff (and _extra_focusflow_keys)
  const dbOnlyExport = JSON.parse(exportDatabase({ includeAiMemory: false }));
  assert.equal(AI_COACH_PERSONA_CACHE_KEY in dbOnlyExport, false);
  assert.equal(AI_SESSION_HANDOFF_CACHE_KEY in dbOnlyExport, false);
  assert.equal(
    Boolean(dbOnlyExport._extra_focusflow_keys?.[AI_COACH_PERSONA_CACHE_KEY]),
    false
  );
  assert.equal(
    Boolean(dbOnlyExport._extra_focusflow_keys?.[AI_SESSION_HANDOFF_CACHE_KEY]),
    false
  );

  // 2. Full export includes both structured objects
  const fullExportStr = exportDatabase();
  const fullExport = JSON.parse(fullExportStr);
  assert.equal(fullExport[AI_COACH_PERSONA_CACHE_KEY]?.identity, "مربی شخصی همیشگی");
  assert.equal(fullExport[AI_SESSION_HANDOFF_CACHE_KEY]?.whereWeLeftOff, "پایان مرور فصل ۳");

  // 3. Import onto clean storage restores & sanitizes snake_case/whitespace payloads and marks dirty
  resetStorage();
  const restoredPayload = {
    ...fullExport,
    [AI_COACH_PERSONA_CACHE_KEY]: {
      identity: "  مربی بازیابی‌شده  ",
      user_profile: "پروفایل کامل‌شده",
      updatedAt: 1700000010000,
    },
    [AI_SESSION_HANDOFF_CACHE_KEY]: {
      where_we_left_off: "  از وسط تمرین ۳  ",
      next_session_start: "ادامه تمرین ۳",
      updatedAt: 1700000020000,
    },
  };
  const ok = importDatabase(JSON.stringify(restoredPayload), true);
  assert.equal(ok, true);
  assert.equal(getCachedCoachPersona()?.identity, "مربی بازیابی‌شده");
  assert.equal(getCachedCoachPersona()?.userProfile, "پروفایل کامل‌شده");
  assert.equal(getCachedSessionHandoff()?.whereWeLeftOff, "از وسط تمرین ۳");
  assert.equal(getCachedSessionHandoff()?.nextSessionStart, "ادامه تمرین ۳");
  assert.equal(localStorage.getItem(AI_MEMORY_DIRTY_KEY), "true");

  // Sanitization helpers ignore empty objects
  assert.equal(sanitizeCoachPersona({ identity: "   ", tone: "" }), null);
  assert.equal(sanitizeSessionHandoff({ whereWeLeftOff: "  " }), null);
  assert.ok(storage);
});








