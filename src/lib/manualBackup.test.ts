import test from "node:test";
import assert from "node:assert/strict";
import { importDatabase, exportDatabase, TaskStore } from "./store";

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

test("importDatabase with forceOverride resets old tasks, dynamic keys, and omitted settings without downgrading mtime", () => {
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;

  // Populate existing state with old tasks, custom settings, dynamic applied dates, and recent mtime
  mockStorage.setItem(
    "focusflow_tasks",
    JSON.stringify([
      { id: "old-1", title: "چینی دوره اول", status: "todo", kanban_column: "todo", priority: "high", created_date: "2026-10-01", elapsed_seconds: 0 },
      { id: "old-2", title: "چینی دوره دوم", status: "todo", kanban_column: "todo", priority: "medium", created_date: "2026-10-02", elapsed_seconds: 0 },
    ])
  );
  mockStorage.setItem("focusflow-theme", "light");
  mockStorage.setItem("focusflow_safe_mode", "false");
  mockStorage.setItem("focusflow_active_preset_id", "custom-preset-99");
  mockStorage.setItem("focusflow_prayer_province", "فارس");
  mockStorage.setItem("focusflow_prayer_city", "شیراز");
  mockStorage.setItem("focusflow_prayer_offset", "5");
  mockStorage.setItem("focusflow_planner_threshold", "65");
  mockStorage.setItem("focusflow_active_note_id", "note-old");
  mockStorage.setItem("focusflow_custom_applied_2026-11-12", "custom");
  mockStorage.setItem("focusflow_custom_applied_2026-11-13", "preset-1");
  mockStorage.setItem("focusflow_server_url", "https://custom.example.com");
  mockStorage.setItem("focusflow_local_mtime", "2000000000000");

  // Import a manual backup that has ONLY 1 completely different task and an old _last_modified, omitting optional settings
  const manualBackup = {
    focusflow_tasks: [
      { id: "new-1", title: "ریاضی فصل ۱", status: "todo", kanban_column: "todo", priority: "high", created_date: "2026-11-13", elapsed_seconds: 0 },
    ],
    _last_modified: 1500000000000,
  };

  const ok = importDatabase(JSON.stringify(manualBackup), true);
  assert.equal(ok, true);

  // Old tasks completely gone
  const tasks = TaskStore.list();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, "new-1");

  // Omitted settings reset to defaults
  assert.equal(mockStorage.getItem("focusflow-theme"), "dark");
  assert.equal(mockStorage.getItem("focusflow_safe_mode"), "true");
  assert.equal(mockStorage.getItem("focusflow_active_preset_id"), "default");
  assert.equal(mockStorage.getItem("focusflow_prayer_province"), null);
  assert.equal(mockStorage.getItem("focusflow_prayer_city"), null);
  assert.equal(mockStorage.getItem("focusflow_prayer_offset"), null);
  assert.equal(mockStorage.getItem("focusflow_planner_threshold"), null);
  assert.equal(mockStorage.getItem("focusflow_active_note_id"), null);

  // Dynamic planner custom dates removed
  assert.equal(mockStorage.getItem("focusflow_custom_applied_2026-11-12"), null);
  assert.equal(mockStorage.getItem("focusflow_custom_applied_2026-11-13"), null);

  // Server URL preserved & mtime NOT downgraded to 1500000000000
  assert.equal(mockStorage.getItem("focusflow_server_url"), "https://custom.example.com");
  assert.equal(mockStorage.getItem("focusflow_local_mtime"), "2000000000000");
});

test("importDatabase with forceOverride accepts empty tasks backup and clears all previous tasks", () => {
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;

  mockStorage.setItem(
    "focusflow_tasks",
    JSON.stringify([
      { id: "old-1", title: "چینی دوره اول", status: "todo", kanban_column: "todo", priority: "high", created_date: "2026-10-01", elapsed_seconds: 0 },
    ])
  );

  const emptyTasksBackup = {
    focusflow_tasks: [],
    focusflow_notes: [{ id: "n1", title: "یادداشت", content: "متن", created_date: "2026-11-13", updated_at: 100 }],
  };

  const ok = importDatabase(JSON.stringify(emptyTasksBackup), true);
  assert.equal(ok, true);
  assert.equal(TaskStore.list().length, 0);

  const exported = JSON.parse(exportDatabase());
  assert.deepEqual(exported.focusflow_tasks, []);
  assert.equal(exported.focusflow_notes.length, 1);
});

test("exportDatabase and importDatabase roundtrip AI memory, audit log, notes/planner UI prefs, and dynamic _extra_focusflow_keys", () => {
  const sourceStorage = createMockLocalStorage();
  (globalThis as any).localStorage = sourceStorage;

  const aiMemories = [
    {
      id: "mem-lock-1",
      category: "anti_cheat",
      date: "۱۴۰۵/۰۸/۰۱",
      text: "شروع روز بدون جبران عقب‌ماندگی ممنوع",
      confidence: 10,
      status: "confirmed",
      sensitive: true,
      locked: true,
      lock_reason: "قانون ضدتقلب ثبت‌شده توسط کاربر",
      updatedAt: 1_780_000_000_000,
    },
    {
      id: "mem-normal-1",
      category: "efficiency",
      date: "۱۴۰۵/۰۸/۰۲",
      text: "مطالعه صبحگاهی بازده بیشتری دارد",
      confidence: 8,
      status: "confirmed",
      updatedAt: 1_780_000_100_000,
    },
  ];
  const aiAuditLog = [
    {
      id: "aud-1",
      timestamp: 1_780_000_000_000,
      shamsiDateTime: "۱۴۰۵/۰۸/۰۱ ۱۰:۰۰",
      action: "locked_created",
      memoryId: "mem-lock-1",
      category: "anti_cheat",
      text: "شروع روز بدون جبران عقب‌ماندگی ممنوع",
      reason: "قانون ضدتقلب ثبت‌شده توسط کاربر",
      source: "ai_patch",
    },
  ];
  const patchRefMap = {
    ref_math_1: { taskId: "task-99", expiresAt: 2_500_000_000_000 },
  };
  const noteTimersFired = {
    "note-1:1780000000000": 1_780_000_050_000,
  };

  sourceStorage.setItem("focusflow_ai_memory_cache", JSON.stringify(aiMemories));
  sourceStorage.setItem("focusflow_ai_memory_audit_cache", JSON.stringify(aiAuditLog));
  sourceStorage.setItem("focusflow_ai_strict_mode", "true");
  sourceStorage.setItem("focusflow_last_archived_month", "1405-07");
  sourceStorage.setItem("focusflow_ai_patch_ref_map", JSON.stringify(patchRefMap));

  sourceStorage.setItem("focusflow_note_timers_fired", JSON.stringify(noteTimersFired));
  sourceStorage.setItem("focusflow_active_note_folder_id", "folder-study");
  sourceStorage.setItem("focusflow_notes_view_mode", "grid");
  sourceStorage.setItem("focusflow_notes_desktop_sidebar", "false");
  sourceStorage.setItem("focusflow_notes_root_sort_mode", "updated_desc");

  sourceStorage.setItem("focusflow_planner_color_lanes_desktop", "true");
  sourceStorage.setItem("focusflow_planner_color_lanes_mobile", "false");

  sourceStorage.setItem("focusflow_custom_widget_density", "compact");
  sourceStorage.setItem("focusflow_last_visit_badge", JSON.stringify({ day: "1405/08/02" }));

  // Device-local & sync transport keys must never leak into _extra_focusflow_keys
  sourceStorage.setItem("focusflow_server_url", "https://prod.example.com");
  sourceStorage.setItem("focusflow_local_mtime", "1999999999999");
  sourceStorage.setItem("focusflow_last_synced_mtime", "1999999999999");
  sourceStorage.setItem("focusflow_has_unpushed_changes", "true");
  sourceStorage.setItem("focusflow_force_push_pending", "true");
  sourceStorage.setItem("focusflow_ai_memory_dirty", "true");
  sourceStorage.setItem("focusflow_ai_memory_pending_unlock", JSON.stringify({ allowLockedMutation: true }));

  const exportedJson = exportDatabase();
  const exportedObj = JSON.parse(exportedJson);

  assert.deepEqual(exportedObj.focusflow_ai_memory_cache, aiMemories);
  assert.deepEqual(exportedObj.focusflow_ai_memory_audit_cache, aiAuditLog);
  assert.equal(exportedObj.focusflow_ai_strict_mode, "true");
  assert.equal(exportedObj.focusflow_last_archived_month, "1405-07");
  assert.deepEqual(exportedObj.focusflow_ai_patch_ref_map, patchRefMap);

  assert.deepEqual(exportedObj.focusflow_note_timers_fired, noteTimersFired);
  assert.equal(exportedObj.focusflow_active_note_folder_id, "folder-study");
  assert.equal(exportedObj.focusflow_notes_view_mode, "grid");
  assert.equal(exportedObj.focusflow_notes_desktop_sidebar, "false");
  assert.equal(exportedObj.focusflow_notes_root_sort_mode, "updated_desc");

  assert.equal(exportedObj.focusflow_planner_color_lanes_desktop, "true");
  assert.equal(exportedObj.focusflow_planner_color_lanes_mobile, "false");

  assert.deepEqual(exportedObj._extra_focusflow_keys, {
    focusflow_custom_widget_density: "compact",
    focusflow_last_visit_badge: JSON.stringify({ day: "1405/08/02" }),
  });

  // Ensure /api/db export mode omits AI bridge state
  const dbSyncExport = JSON.parse(exportDatabase({ includeAiMemory: false }));
  assert.equal("focusflow_ai_memory_cache" in dbSyncExport, false);
  assert.equal("focusflow_ai_memory_audit_cache" in dbSyncExport, false);
  assert.equal("focusflow_ai_strict_mode" in dbSyncExport, false);
  assert.equal("focusflow_last_archived_month" in dbSyncExport, false);
  assert.equal("focusflow_ai_patch_ref_map" in dbSyncExport, false);

  // Import into a brand-new environment with its own server URL and mtime
  const targetStorage = createMockLocalStorage();
  targetStorage.setItem("focusflow_server_url", "https://preview.example.com");
  targetStorage.setItem("focusflow_local_mtime", "2500000000000");
  targetStorage.setItem("focusflow_stale_dynamic_pref", "should-be-cleared");
  (globalThis as any).localStorage = targetStorage;

  const ok = importDatabase(exportedJson, true);
  assert.equal(ok, true);

  assert.deepEqual(JSON.parse(targetStorage.getItem("focusflow_ai_memory_cache")!), aiMemories);
  assert.deepEqual(JSON.parse(targetStorage.getItem("focusflow_ai_memory_audit_cache")!), aiAuditLog);
  assert.equal(targetStorage.getItem("focusflow_ai_memory_dirty"), "true");
  assert.equal(targetStorage.getItem("focusflow_ai_strict_mode"), "true");
  assert.equal(targetStorage.getItem("focusflow_last_archived_month"), "1405-07");
  assert.deepEqual(JSON.parse(targetStorage.getItem("focusflow_ai_patch_ref_map")!), patchRefMap);

  assert.deepEqual(JSON.parse(targetStorage.getItem("focusflow_note_timers_fired")!), noteTimersFired);
  assert.equal(targetStorage.getItem("focusflow_active_note_folder_id"), "folder-study");
  assert.equal(targetStorage.getItem("focusflow_notes_view_mode"), "grid");
  assert.equal(targetStorage.getItem("focusflow_notes_desktop_sidebar"), "false");
  assert.equal(targetStorage.getItem("focusflow_notes_root_sort_mode"), "updated_desc");

  assert.equal(targetStorage.getItem("focusflow_planner_color_lanes_desktop"), "true");
  assert.equal(targetStorage.getItem("focusflow_planner_color_lanes_mobile"), "false");

  assert.equal(targetStorage.getItem("focusflow_custom_widget_density"), "compact");
  assert.equal(targetStorage.getItem("focusflow_last_visit_badge"), JSON.stringify({ day: "1405/08/02" }));
  assert.equal(targetStorage.getItem("focusflow_stale_dynamic_pref"), null);

  // Target device-local URL and mtime remain untouched
  assert.equal(targetStorage.getItem("focusflow_server_url"), "https://preview.example.com");
  assert.equal(targetStorage.getItem("focusflow_local_mtime"), "2500000000000");
});

test("exportDatabase excludes audio blobs, call audio keys, and oversized payloads from _extra_focusflow_keys", () => {
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;

  mockStorage.setItem("focusflow_call_audio_step_1", "data:audio/webm;base64,AAAA");
  mockStorage.setItem("focusflow_audio_cached_ringtone", "small-ref");
  mockStorage.setItem("focusflow_some_blob_value", "prefix:data:audio/mp3;base64,BBBB");
  mockStorage.setItem("focusflow_some_video_value", "data:video/mp4;base64,CCCC");
  mockStorage.setItem("focusflow_oversized_extra", "x".repeat(200_001));
  mockStorage.setItem("focusflow_lightweight_extra", "ok");

  const exported = JSON.parse(exportDatabase());
  assert.deepEqual(exported._extra_focusflow_keys, {
    focusflow_lightweight_extra: "ok",
  });
  assert.equal("focusflow_call_audio_step_1" in exported, false);
  assert.equal("focusflow_audio_cached_ringtone" in exported, false);

  // Also ensure importDatabase refuses to write excluded/heavy keys injected via _extra_focusflow_keys
  const cleanStorage = createMockLocalStorage();
  cleanStorage.setItem("focusflow_server_url", "https://safe.example.com");
  (globalThis as any).localStorage = cleanStorage;

  const maliciousBackup = {
    focusflow_tasks: [],
    _extra_focusflow_keys: {
      focusflow_server_url: "https://evil.example.com",
      focusflow_local_mtime: "1",
      focusflow_call_audio_hack: "data:audio/mp3;base64,EEEE",
      focusflow_inline_audio: "data:audio/ogg;base64,FFFF",
      focusflow_huge_field: "y".repeat(200_005),
      focusflow_valid_extra: "preserved",
    },
  };

  assert.equal(importDatabase(JSON.stringify(maliciousBackup), true), true);
  assert.equal(cleanStorage.getItem("focusflow_server_url"), "https://safe.example.com");
  assert.equal(cleanStorage.getItem("focusflow_local_mtime"), null);
  assert.equal(cleanStorage.getItem("focusflow_call_audio_hack"), null);
  assert.equal(cleanStorage.getItem("focusflow_inline_audio"), null);
  assert.equal(cleanStorage.getItem("focusflow_huge_field"), null);
  assert.equal(cleanStorage.getItem("focusflow_valid_extra"), "preserved");
});

test("importDatabase with forceOverride protects locked anti_cheat AI memories from being dropped or weakened and logs tamper_blocked", () => {
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;

  const lockedRule = {
    id: "locked-rule-1",
    category: "anti_cheat",
    date: "۱۴۰۵/۰۸/۰۱",
    text: "ممنوعیت مطلق حذف قانون قفل‌شده با بکاپ قدیمی",
    confidence: 10,
    status: "confirmed",
    sensitive: true,
    locked: true,
    lock_reason: "محافظت ضدتقلب",
    updatedAt: 1_780_000_000_000,
  };
  const lockedRuleWeakenedTarget = {
    id: "locked-rule-2",
    category: "promise",
    date: "۱۴۰۵/۰۸/۰۱",
    text: "تعهد قفل‌شده مطالعه شبانه",
    confidence: 10,
    status: "confirmed",
    sensitive: true,
    locked: true,
    lock_reason: "قفل کاربر",
    updatedAt: 1_780_000_010_000,
  };

  mockStorage.setItem(
    "focusflow_ai_memory_cache",
    JSON.stringify([lockedRule, lockedRuleWeakenedTarget])
  );
  mockStorage.setItem(
    "focusflow_ai_memory_audit_cache",
    JSON.stringify([
      {
        id: "aud-existing-1",
        timestamp: 1_780_000_000_000,
        shamsiDateTime: "۱۴۰۵/۰۸/۰۱ ۱۰:۰۰",
        action: "locked_created",
        memoryId: "locked-rule-1",
        category: "anti_cheat",
        text: lockedRule.text,
        source: "ai_patch",
      },
    ])
  );

  // Tampered/older backup omits locked-rule-1 and weakens locked-rule-2 (unlocked + altered text)
  const tamperedBackup = {
    focusflow_tasks: [],
    focusflow_ai_memory_cache: [
      {
        id: "locked-rule-2",
        category: "insight",
        date: "۱۴۰۵/۰۸/۰۲",
        text: "متن تضعیف‌شده",
        confidence: 3,
        status: "hypothesis",
        locked: false,
        updatedAt: 1_780_000_500_000,
      },
      {
        id: "unlocked-new-1",
        category: "timing",
        date: "۱۴۰۵/۰۸/۰۲",
        text: "نکته جدید عادی",
        confidence: 7,
        status: "hypothesis",
        updatedAt: 1_780_000_500_000,
      },
    ],
    focusflow_ai_memory_audit_cache: [],
  };

  const ok = importDatabase(JSON.stringify(tamperedBackup), true);
  assert.equal(ok, true);

  const restoredMemories = JSON.parse(mockStorage.getItem("focusflow_ai_memory_cache")!);
  const restoredRule1 = restoredMemories.find((m: any) => m.id === "locked-rule-1");
  const restoredRule2 = restoredMemories.find((m: any) => m.id === "locked-rule-2");
  const restoredNew = restoredMemories.find((m: any) => m.id === "unlocked-new-1");

  assert.ok(restoredRule1, "Missing locked rule must be preserved");
  assert.equal(restoredRule1.locked, true);
  assert.equal(restoredRule1.text, lockedRule.text);

  assert.ok(restoredRule2, "Weakened locked rule must be restored intact");
  assert.equal(restoredRule2.locked, true);
  assert.equal(restoredRule2.text, lockedRuleWeakenedTarget.text);
  assert.equal(restoredRule2.category, "promise");

  assert.ok(restoredNew, "Legitimate unlocked items in backup are still imported");

  const restoredAudit = JSON.parse(mockStorage.getItem("focusflow_ai_memory_audit_cache")!);
  assert.ok(
    restoredAudit.some((a: any) => a.id === "aud-existing-1"),
    "Existing audit history must never be erased"
  );
  const tamperLogs = restoredAudit.filter(
    (a: any) => a.action === "tamper_blocked" && a.source === "server_guard"
  );
  assert.equal(tamperLogs.length, 2);
  assert.equal(mockStorage.getItem("focusflow_ai_memory_dirty"), "true");

  // Also test legacy backup omitting focusflow_ai_memory_cache preserves locked items
  const legacyBackup = { focusflow_tasks: [{ id: "t1", title: "تست", status: "todo", kanban_column: "todo", priority: "low", created_date: "2026-11-14", elapsed_seconds: 0 }] };
  assert.equal(importDatabase(JSON.stringify(legacyBackup), true), true);
  const afterLegacy = JSON.parse(mockStorage.getItem("focusflow_ai_memory_cache")!);
  assert.equal(afterLegacy.length, 2);
  assert.ok(afterLegacy.some((m: any) => m.id === "locked-rule-1"));
  assert.ok(afterLegacy.some((m: any) => m.id === "locked-rule-2"));
});

test("syncManager.applyManualDatabaseOverride pushes restored AI memory to /api/ai/memory without leaking it into /api/db", async () => {
  const { syncManager } = await import("./sync");
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;

  const backupPayload = {
    focusflow_tasks: [
      { id: "t-sync-1", title: "تسک انتقالی", status: "todo", kanban_column: "todo", priority: "high", created_date: "2026-11-14", elapsed_seconds: 0 },
    ],
    focusflow_ai_memory_cache: [
      {
        id: "mem-transfer-1",
        category: "anti_cheat",
        date: "۱۴۰۵/۰۸/۰۱",
        text: "قانون انتقالی",
        confidence: 10,
        status: "confirmed",
        locked: true,
        updatedAt: 1_780_000_000_000,
      },
    ],
    focusflow_ai_memory_audit_cache: [
      {
        id: "aud-transfer-1",
        timestamp: 1_780_000_000_000,
        shamsiDateTime: "۱۴۰۵/۰۸/۰۱ ۱۰:۰۰",
        action: "locked_created",
        memoryId: "mem-transfer-1",
        category: "anti_cheat",
        text: "قانون انتقالی",
        source: "ai_patch",
      },
    ],
  };

  const fetchRequests: Array<{ url: string; method: string; body: any }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    fetchRequests.push({ url, method: init?.method || "GET", body });

    if (url.includes("/api/ai/memory")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          items: body?.items || [],
          auditLog: backupPayload.focusflow_ai_memory_audit_cache,
        }),
      } as any;
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, lastUpdated: 1_780_000_500_000 }),
    } as any;
  }) as typeof fetch;

  try {
    const ok = await syncManager.applyManualDatabaseOverride(JSON.stringify(backupPayload));
    assert.equal(ok, true);

    const aiMemoryCall = fetchRequests.find((r) => r.url.includes("/api/ai/memory") && r.method === "POST");
    assert.ok(aiMemoryCall, "Expected POST /api/ai/memory push for dirty restored AI memory");
    assert.equal(aiMemoryCall.body.items.length, 1);
    assert.equal(aiMemoryCall.body.items[0].id, "mem-transfer-1");
    assert.equal(mockStorage.getItem("focusflow_ai_memory_dirty"), null);

    const dbCall = fetchRequests.find((r) => r.url.includes("/api/db?force=true") && r.method === "POST");
    assert.ok(dbCall, "Expected POST /api/db?force=true");
    assert.equal("focusflow_ai_memory_cache" in dbCall.body.data, false);
    assert.equal("focusflow_ai_memory_audit_cache" in dbCall.body.data, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
