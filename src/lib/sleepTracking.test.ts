import test from "node:test";
import assert from "node:assert/strict";
import {
  SLEEP_LOGS_KEY,
  SLEEP_SYNC_NOTE_MARKER,
  SLEEP_SYNC_NOTE_TAG,
  SLEEP_SYNC_NOTE_TITLE,
  SleepStore,
  classifySleepExperimentGroup,
  computeBedtimeFromWakeTimeAndDuration,
  computeDurationFromBedtimeAndWakeTime,
  computeSleepExperimentCorrelation,
  computeWakeTimeFromBedtimeAndDuration,
  findOpenSleepAnalysisTasks,
  findStructuredSleepSyncNote,
  formatSleepBriefingSection,
  parseAutomateSleepPayload,
  parseSleepAsAndroidCsv,
  parseSleepDurationInput,
} from "./sleepTracking";
import {
  NoteFolderStore,
  NoteStore,
  PlannerStore,
  TaskStore,
  exportDatabase,
  getDeletedItems,
  importDatabase,
} from "./store";
import { buildMergedDatabase, isEffectivelyEmptyForSync } from "./sync";
import { buildExternalAiBriefing } from "./geminiAssistant";
import { addDays, getGregorianToday } from "./shamsi";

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

test("Time math, duration input parsing, and 6h vs 7h experiment classification", () => {
  assert.equal(parseSleepDurationInput("6:30"), 390);
  assert.equal(parseSleepDurationInput("6.5"), 390);
  assert.equal(parseSleepDurationInput("390 دقیقه"), 390);
  assert.equal(parseSleepDurationInput("۷ ساعت و ۱۵ دقیقه"), 435);
  assert.equal(parseSleepDurationInput("۰۶:۴۵"), 405);
  assert.equal(parseSleepDurationInput(""), null);

  assert.equal(computeWakeTimeFromBedtimeAndDuration("23:30", 390), "06:00");
  assert.equal(computeBedtimeFromWakeTimeAndDuration("06:30", 420), "23:30");
  assert.equal(computeDurationFromBedtimeAndWakeTime("23:45", "06:15"), 390);

  assert.equal(classifySleepExperimentGroup(360), "6h");
  assert.equal(classifySleepExperimentGroup(390), "6h");
  assert.equal(classifySleepExperimentGroup(391), "7h");
  assert.equal(classifySleepExperimentGroup(420), "7h");
  assert.equal(classifySleepExperimentGroup(480), "7h");
  assert.equal(classifySleepExperimentGroup(510), "other");
});

test("parseSleepAsAndroidCsv handles comma & semicolon delimiters, BOM, repeated headers, DeepSleep variants, and deduplication", () => {
  const csvComma = [
    '\uFEFF"Id","Tz","From","To","Sched","Hours","Rating","Comment","Framerate","Snore","Noise","Cycles","DeepSleep","LenAdjust","Geo"',
    '"1","Asia/Tehran","14. 12. 2026 23:30","15. 12. 2026 06:00","06:00","6.5","4.5","خواب منظم, بدون بیداری | alertness:8","10002","0","0.1","4","0.40","0",""',
    '"2","Asia/Tehran","14. 12. 2026 23:30","15. 12. 2026 06:00","06:00","6.5","5.0","رکورد تکراری با امتیاز جدیدتر","10002","0","0.1","4","42%","0",""',
    '"3","Asia/Tehran","2026-12-15T23:00:00","2026-12-16T06:15:00","06:15","7.25","4.8","","10002","0","0.1","5","110","0",""',
  ].join("\n");

  const parsedComma = parseSleepAsAndroidCsv(csvComma);
  assert.equal(parsedComma.errors.length, 0);
  assert.equal(parsedComma.logs.length, 2);

  const dec15 = parsedComma.logs.find((l) => l.date === "2026-12-15");
  assert.ok(dec15);
  assert.equal(dec15!.bedtime, "23:30");
  assert.equal(dec15!.wakeTime, "06:00");
  assert.equal(dec15!.durationMinutes, 390);
  assert.equal(dec15!.cycles, 4);
  assert.equal(dec15!.sleepAsRating, 5);
  assert.equal(dec15!.deepSleepMinutes, Math.round(390 * 0.42));
  assert.equal(dec15!.experimentGroup, "6h");
  assert.equal(dec15!.source, "sleep_as_android_csv");

  const dec16 = parsedComma.logs.find((l) => l.date === "2026-12-16");
  assert.ok(dec16);
  assert.equal(dec16!.durationMinutes, 435);
  assert.equal(dec16!.deepSleepMinutes, 110);
  assert.equal(dec16!.experimentGroup, "7h");

  // Semicolon CSV with repeated Sleep as Android header block
  const csvSemicolon = [
    "From;To;Hours;Rating;Cycles;DeepSleep;Comment",
    "16. 12. 2026 23:45;17. 12. 2026 06:00;6.25;4.2;4;0.36;سرحالی:7",
    "From;To;Hours;Rating;Cycles;DeepSleep;Comment",
    "17. 12. 2026 23:15;18. 12. 2026 06:30;7.25;4.9;5;38%;",
  ].join("\n");

  const parsedSemi = parseSleepAsAndroidCsv(csvSemicolon);
  assert.equal(parsedSemi.errors.length, 0);
  assert.equal(parsedSemi.logs.length, 2);
  assert.equal(parsedSemi.logs[0].morningAlertness, 7);
  assert.equal(parsedSemi.logs[0].durationMinutes, 375);
  assert.equal(parsedSemi.logs[0].experimentGroup, "6h");
  assert.equal(parsedSemi.logs[1].deepSleepMinutes, Math.round(435 * 0.38));
  assert.equal(parsedSemi.logs[1].experimentGroup, "7h");
});

test("parseAutomateSleepPayload handles JSON object, wrapped logs array, and key=value query payload", () => {
  const singleJson = parseAutomateSleepPayload(
    JSON.stringify({
      date: "2026-12-16",
      bedtime: "23:40",
      hours: 6.5,
      morningAlertness: 8,
      cycles: 4,
      deepSleep: "35%",
      note: "از Automate",
    })
  );
  assert.equal(singleJson.errors.length, 0);
  assert.equal(singleJson.logs.length, 1);
  assert.equal(singleJson.logs[0].wakeTime, "06:10");
  assert.equal(singleJson.logs[0].durationMinutes, 390);
  assert.equal(singleJson.logs[0].source, "automate");
  assert.equal(singleJson.logs[0].experimentGroup, "6h");

  const wrappedJson = parseAutomateSleepPayload(
    JSON.stringify({
      logs: [
        { from: "2026-12-14T23:00:00", to: "2026-12-15T06:15:00", alertness: 9 },
        { date: "2026-12-16", bedtime: "23:10", durationMinutes: 430, alertness: 8 },
      ],
    })
  );
  assert.equal(wrappedJson.errors.length, 0);
  assert.equal(wrappedJson.logs.length, 2);
  assert.equal(wrappedJson.logs[0].durationMinutes, 435);
  assert.equal(wrappedJson.logs[0].experimentGroup, "7h");

  const queryPayload = parseAutomateSleepPayload(
    "focusflow://sleep?date=2026-12-17&bedtime=23:30&durationMinutes=380&morningAlertness=7"
  );
  assert.equal(queryPayload.errors.length, 0);
  assert.equal(queryPayload.logs.length, 1);
  assert.equal(queryPayload.logs[0].wakeTime, "05:50");
  assert.equal(queryPayload.logs[0].morningAlertness, 7);
});

test("SleepStore CRUD & importLogs auto-sync structured FocusFlow note and preserve user renames/folder moves/pins", () => {
  resetStorage();

  const folder = NoteFolderStore.create({ name: "آزمایش خواب" });

  // 1. Creating a manual log auto-creates the structured sleep note
  const first = SleepStore.create({
    date: "2026-12-15",
    bedtime: "23:30",
    durationMinutes: 375,
    morningAlertness: 7,
    source: "manual",
    note: "از روی ساعت هوشمند",
  });
  assert.ok(first);

  const initialSyncNote = findStructuredSleepSyncNote(NoteStore.list());
  assert.ok(initialSyncNote);
  assert.equal(initialSyncNote!.title, SLEEP_SYNC_NOTE_TITLE);
  assert.equal(initialSyncNote!.note_type, "text");
  assert.ok((initialSyncNote!.tags || []).includes(SLEEP_SYNC_NOTE_TAG));
  assert.ok(initialSyncNote!.content.includes(SLEEP_SYNC_NOTE_MARKER));
  assert.ok(initialSyncNote!.content.includes("2026-12-15"));

  // 2. User renames the note, moves it to a folder, pins it, and adds a custom tag
  NoteStore.update(initialSyncNote!.id, {
    title: "دفترچه خواب ۲۸ روزه من",
    folder: folder.id,
    folder_id: folder.id,
    is_pinned: true,
    tags: [SLEEP_SYNC_NOTE_TAG, "پروژه_خواب"],
  });

  // 3. Importing Sleep as Android CSV updates the SAME note without reverting title/folder/pin/tags
  const csvResult = SleepStore.importLogs([
    {
      date: "2026-12-15",
      bedtime: "23:30",
      durationMinutes: 375,
      morningAlertness: 7,
      source: "manual",
    },
    {
      date: "2026-12-16",
      bedtime: "23:00",
      durationMinutes: 430,
      deepSleepMinutes: 145,
      cycles: 5,
      sleepAsRating: 4.7,
      morningAlertness: 9,
      source: "sleep_as_android_csv",
    },
  ]);

  assert.equal(csvResult.added, 1);
  assert.equal(csvResult.skipped, 1);
  assert.equal(NoteStore.list().length, 1);

  const updatedNote = NoteStore.list().find((n) => n.id === initialSyncNote!.id);
  assert.ok(updatedNote);
  assert.equal(updatedNote!.title, "دفترچه خواب ۲۸ روزه من");
  assert.equal(updatedNote!.folder_id, folder.id);
  assert.equal(updatedNote!.is_pinned, true);
  assert.ok((updatedNote!.tags || []).includes("پروژه_خواب"));
  assert.ok((updatedNote!.tags || []).includes(SLEEP_SYNC_NOTE_TAG));
  assert.ok(updatedNote!.content.includes("2026-12-16"));
  assert.ok(updatedNote!.content.includes("۱۴۵د عمیق"));

  // 4. Deleting a sleep log writes tombstone and updates structured note
  SleepStore.delete(first!.id);
  assert.equal(SleepStore.list().length, 1);
  assert.ok(getDeletedItems()[SLEEP_LOGS_KEY]?.some((t) => t.id === first!.id));
});

test("Backup export/import and buildMergedDatabase sync focusflow_sleep_logs with updated_at & tombstones", () => {
  resetStorage();

  const localLog = SleepStore.create(
    {
      id: "slp_shared",
      date: "2026-12-14",
      bedtime: "23:30",
      durationMinutes: 360,
      morningAlertness: 6,
      source: "manual",
      updated_at: 1_780_000_000_000,
    },
    { skipNoteSync: true }
  );
  const localOnly = SleepStore.create(
    {
      id: "slp_phone",
      date: "2026-12-15",
      bedtime: "23:15",
      durationMinutes: 420,
      morningAlertness: 8,
      source: "automate",
      updated_at: 1_780_000_050_000,
    },
    { skipNoteSync: true }
  );
  assert.ok(localLog && localOnly);

  const exportedRaw = exportDatabase();
  const exported = JSON.parse(exportedRaw);
  assert.equal(isEffectivelyEmptyForSync(exported), false);
  assert.equal(exported[SLEEP_LOGS_KEY].length, 2);

  // Import into clean storage
  resetStorage();
  assert.equal(importDatabase(exportedRaw, true), true);
  assert.equal(SleepStore.list().length, 2);

  // Merge local vs server with a newer update to slp_shared and a tombstone for slp_deleted
  const now = 1_780_000_200_000;
  const localDevice = {
    [SLEEP_LOGS_KEY]: [
      { ...localLog!, updated_at: 1_780_000_000_000 },
      localOnly!,
      {
        id: "slp_deleted",
        date: "2026-12-10",
        bedtime: "23:00",
        wakeTime: "05:30",
        durationMinutes: 390,
        morningAlertness: 5,
        source: "manual",
        experimentGroup: "6h",
        updated_at: 1_779_900_000_000,
      },
    ],
    _last_modified: 1_780_000_050_000,
  };

  const serverDevice = {
    [SLEEP_LOGS_KEY]: [
      {
        ...localLog!,
        morningAlertness: 9,
        durationMinutes: 430,
        wakeTime: "06:40",
        experimentGroup: "7h",
        updated_at: 1_780_000_120_000,
      },
    ],
    focusflow_deleted_items: {
      [SLEEP_LOGS_KEY]: [{ id: "slp_deleted", deleted_at: 1_780_000_100_000 }],
    },
    _last_modified: 1_780_000_120_000,
  };

  const merged = buildMergedDatabase(localDevice, serverDevice, now);
  assert.equal(merged[SLEEP_LOGS_KEY].length, 2);
  const mergedShared = merged[SLEEP_LOGS_KEY].find((x: any) => x.id === "slp_shared");
  assert.equal(mergedShared.morningAlertness, 9);
  assert.equal(mergedShared.durationMinutes, 430);
  assert.ok(merged[SLEEP_LOGS_KEY].some((x: any) => x.id === "slp_phone"));
  assert.ok(!merged[SLEEP_LOGS_KEY].some((x: any) => x.id === "slp_deleted"));
});

test("28-day 6h vs 7h correlation & Live Briefing integrate sleep summary, planner efficiency, structured note, and sleep analysis task", () => {
  resetStorage();
  const today = getGregorianToday();
  const d1 = addDays(today, -4); // 6h night
  const d2 = addDays(today, -3); // 6h night
  const d3 = addDays(today, -2); // 7h night
  const d4 = addDays(today, -1); // 7h night

  SleepStore.importLogs([
    { date: d1, bedtime: "00:00", durationMinutes: 360, morningAlertness: 5, source: "manual" },
    { date: d2, bedtime: "00:15", durationMinutes: 380, morningAlertness: 6, source: "sleep_as_android_csv" },
    { date: d3, bedtime: "23:15", durationMinutes: 420, morningAlertness: 8, source: "sleep_as_android_csv" },
    { date: d4, bedtime: "23:00", durationMinutes: 440, morningAlertness: 9, source: "automate" },
  ]);

  // Same-day Planner data:
  // 6h days (d1, d2): avg actual_main = 200m, avg actual_extra = 30m, 1 missed slot total
  PlannerStore.replaceDayEntries(d1, [
    { time_slot: "08:00 - 12:00", plan_main: "240", plan_extra: "60", actual_main: "180", actual_extra: "30", is_checked: true, subject: "ریاضی" },
    { time_slot: "14:00 - 16:00", plan_main: "120", plan_rest: "0", actual_main: "", actual_rest: "", is_checked: false, subject: "فیزیک ازدست‌رفته" },
  ]);
  PlannerStore.replaceDayEntries(d2, [
    { time_slot: "08:00 - 12:00", plan_main: "240", plan_extra: "60", actual_main: "220", actual_extra: "30", is_checked: true, subject: "شیمی" },
  ]);

  // 7h days (d3, d4): avg actual_main = 330m, avg actual_extra = 50m, 0 missed slots
  PlannerStore.replaceDayEntries(d3, [
    { time_slot: "08:00 - 14:00", plan_main: "340", plan_extra: "60", actual_main: "320", actual_extra: "40", is_checked: true, subject: "زیست" },
  ]);
  PlannerStore.replaceDayEntries(d4, [
    { time_slot: "08:00 - 14:00", plan_main: "360", plan_extra: "60", actual_main: "340", actual_extra: "60", is_checked: true, subject: "جمع‌بندی" },
  ]);

  const sleepTask = TaskStore.create({
    title: "تحلیل خواب ۲۸ روزه و تنظیم ساعت خواب",
    priority: "high",
    scheduled_date: today,
    tags: ["خواب"],
    status: "todo",
    kanban_column: "todo",
    elapsed_seconds: 0,
    timer_started_at: null,
    timeline_slot: null,
    timeline_date: null,
    intervals: [],
    activity_id: null,
  });

  const corr = computeSleepExperimentCorrelation({ referenceDate: today, windowDays: 28 });
  assert.equal(corr.windowLogsCount, 4);
  assert.equal(corr.group6h.nights, 2);
  assert.equal(corr.group6h.avgDurationMinutes, 370);
  assert.equal(corr.group6h.avgAlertness, 5.5);
  assert.equal(corr.group6h.avgActualMain, 200);
  assert.equal(corr.group6h.avgActualExtra, 30);
  assert.equal(corr.group6h.totalMissedSlots, 1);

  assert.equal(corr.group7h.nights, 2);
  assert.equal(corr.group7h.avgDurationMinutes, 430);
  assert.equal(corr.group7h.avgAlertness, 8.5);
  assert.equal(corr.group7h.avgActualMain, 330);
  assert.equal(corr.group7h.avgActualExtra, 50);
  assert.equal(corr.group7h.totalMissedSlots, 0);

  assert.equal(corr.delta7hMinus6h.actualMainMinutes, 130);
  assert.equal(corr.delta7hMinus6h.alertnessPoints, 3);
  assert.ok(corr.verdict.includes("۷ ساعته"));

  const openSleepTasks = findOpenSleepAnalysisTasks();
  assert.equal(openSleepTasks.length, 1);
  assert.equal(openSleepTasks[0].id, sleepTask.id);

  const sectionText = formatSleepBriefingSection({
    referenceDate: today,
    extraColLabel: "مغازه",
  });
  assert.ok(sectionText.includes("خلاصه خواب و آزمایش ۲۸ روزه"));
  assert.ok(sectionText.includes("گروه ۶ ساعته (<=۳۹۰د)"));
  assert.ok(sectionText.includes("گروه ۷ ساعته (>۳۹۰د)"));
  assert.ok(sectionText.includes("مغازه"));
  assert.ok(sectionText.includes(SLEEP_SYNC_NOTE_MARKER));
  assert.ok(sectionText.includes(`taskId=${sleepTask.id}`));

  const briefing = buildExternalAiBriefing();
  assert.ok(briefing.includes("خلاصه خواب و آزمایش ۲۸ روزه"));
  assert.ok(briefing.includes(`taskId=${sleepTask.id}`));
  assert.ok(briefing.includes(SLEEP_SYNC_NOTE_TITLE));
});
