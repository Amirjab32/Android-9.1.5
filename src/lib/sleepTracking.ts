import {
  Note,
  NoteStore,
  PlannerEntry,
  Task,
  TaskStore,
  markLocalModified,
  recordDeletedItem,
} from "./store";
import {
  hasTimeSlotEnded,
  parseMinutesValue,
  resolvePlannerTimerLane,
  toEnglishDigits,
} from "./plannerTimer";
import {
  addDays,
  getGregorianToday,
  toPersianDigits,
  toShamsiShort,
} from "./shamsi";

export const SLEEP_LOGS_KEY = "focusflow_sleep_logs";
export const SLEEP_SYNC_NOTE_TAG = "sleep_as_android_sync";
export const SLEEP_SYNC_NOTE_MARKER = "#sleep_as_android_sync";
export const SLEEP_SYNC_NOTE_TITLE = "گزارش ساختاریافته خواب (Sleep as Android)";
export const SLEEP_DATA_UPDATED_EVENT = "focusflow-sleep-updated";

export type SleepLogSource =
  | "manual"
  | "sleep_as_android_csv"
  | "automate"
  | "health_connect";

export type SleepExperimentGroup = "6h" | "7h" | "other";

export interface SleepLog {
  id: string;
  date: string; // Wake-up Gregorian date YYYY-MM-DD
  bedtime: string; // HH:mm
  wakeTime: string; // HH:mm
  durationMinutes: number;
  deepSleepMinutes?: number;
  cycles?: number;
  sleepAsRating?: number;
  morningAlertness: number; // 1..10
  source: SleepLogSource;
  experimentGroup: SleepExperimentGroup;
  note?: string;
  updated_at: number;
}

export interface SleepLogInput {
  id?: string;
  date?: string;
  bedtime: string;
  wakeTime?: string;
  durationMinutes: number;
  deepSleepMinutes?: number;
  cycles?: number;
  sleepAsRating?: number;
  morningAlertness?: number;
  source?: SleepLogSource;
  experimentGroup?: SleepExperimentGroup;
  note?: string;
  updated_at?: number;
}

export interface SleepGroupCorrelationStats {
  group: SleepExperimentGroup;
  nights: number;
  avgDurationMinutes: number;
  avgAlertness: number;
  plannerDays: number;
  avgActualMain: number;
  avgActualExtra: number;
  avgUsefulActual: number;
  avgPlanUseful: number;
  avgAdherencePct: number | null;
  avgMissedSlots: number;
  totalMissedSlots: number;
}

export interface SleepDayPlannerMetrics {
  date: string;
  log: SleepLog;
  hasPlannerData: boolean;
  planMain: number;
  planExtra: number;
  actualMain: number;
  actualExtra: number;
  adherencePct: number | null;
  missedSlots: number;
}

export interface SleepExperimentCorrelationResult {
  windowDays: number;
  startDate: string;
  endDate: string;
  totalLogs: number;
  windowLogsCount: number;
  avgDurationMinutes: number;
  avgAlertness: number;
  group6h: SleepGroupCorrelationStats;
  group7h: SleepGroupCorrelationStats;
  groupOther: SleepGroupCorrelationStats;
  dayMetrics: SleepDayPlannerMetrics[];
  delta7hMinus6h: {
    actualMainMinutes: number | null;
    usefulActualMinutes: number | null;
    adherencePctPoints: number | null;
    alertnessPoints: number | null;
    missedSlotsDiff: number | null;
  };
  verdict: string;
}

function generateSleepId(): string {
  return `slp_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36)}`;
}

function isIsoDate(val: unknown): val is string {
  return typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

export function normalizeHHmm(raw: unknown, fallback: string = "00:00"): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = toEnglishDigits(raw.trim());
  if (!cleaned) return fallback;
  const match = cleaned.match(/^(\d{1,2})\s*[:.٫]\s*(\d{1,2})(?:\s*[:.]\s*\d{1,2})?/);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallback;
  }
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function hhmmToMinutes(hhmm: string): number | null {
  const normalized = normalizeHHmm(hhmm, "");
  if (!normalized) return null;
  const [hStr, mStr] = normalized.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function minutesToHHmm(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function computeWakeTimeFromBedtimeAndDuration(
  bedtime: string,
  durationMinutes: number
): string {
  const start = hhmmToMinutes(bedtime);
  if (start === null) return "06:30";
  const safeDur = Math.max(0, Math.round(Number(durationMinutes) || 0));
  return minutesToHHmm(start + safeDur);
}

export function computeBedtimeFromWakeTimeAndDuration(
  wakeTime: string,
  durationMinutes: number
): string {
  const end = hhmmToMinutes(wakeTime);
  if (end === null) return "23:30";
  const safeDur = Math.max(0, Math.round(Number(durationMinutes) || 0));
  return minutesToHHmm(end - safeDur);
}

export function computeDurationFromBedtimeAndWakeTime(
  bedtime: string,
  wakeTime: string
): number {
  const start = hhmmToMinutes(bedtime);
  const end = hhmmToMinutes(wakeTime);
  if (start === null || end === null) return 0;
  let diff = end - start;
  if (diff <= 0) diff += 1440;
  return diff;
}

export function parseSleepDurationInput(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const str = toEnglishDigits(raw.trim().toLowerCase());
  if (!str) return null;

  const hhmmMatch = str.match(/^(\d{1,2})\s*[:٫.]\s*(\d{1,2})$/);
  if (hhmmMatch && str.includes(":")) {
    const h = Number(hhmmMatch[1]);
    const m = Number(hhmmMatch[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && h >= 0 && h <= 24 && m >= 0 && m < 60) {
      return h * 60 + m;
    }
  }

  const hasHoursWord = /ساعت|hour|hr|\bh\b/i.test(str);
  const hasMinWord = /دقیقه|min|minute|\bm\b|دق/i.test(str);
  if (hasHoursWord && hasMinWord) {
    const nums = str.match(/\d+(?:\.\d+)?/g);
    if (nums && nums.length >= 2) {
      const h = parseFloat(nums[0]) || 0;
      const m = parseFloat(nums[1]) || 0;
      const total = Math.round(h * 60 + m);
      return total > 0 && total <= 1440 ? total : null;
    }
  }

  const normalizedDec = str.replace(/٫/g, ".").replace(/,/g, ".");
  const numMatch = normalizedDec.match(/\d+(?:\.\d+)?/);
  if (!numMatch) return null;
  const num = parseFloat(numMatch[0]);
  if (!Number.isFinite(num) || num <= 0) return null;

  if (hasMinWord && !hasHoursWord) {
    const mins = Math.round(num);
    return mins > 0 && mins <= 1440 ? mins : null;
  }

  if (hasHoursWord || normalizedDec.includes(".") || num < 24) {
    const mins = Math.round(num * 60);
    return mins > 0 && mins <= 1440 ? mins : null;
  }

  const mins = Math.round(num);
  return mins > 0 && mins <= 1440 ? mins : null;
}

export function classifySleepExperimentGroup(
  durationMinutes: number
): SleepExperimentGroup {
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return "other";
  if (durationMinutes <= 390) return "6h";
  if (durationMinutes <= 480) return "7h";
  return "other";
}

export function formatSleepDurationPersian(durationMinutes: number): string {
  const safe = Math.max(0, Math.round(Number(durationMinutes) || 0));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${toPersianDigits(m)} دقیقه`;
  if (m === 0) return `${toPersianDigits(h)} ساعت`;
  return `${toPersianDigits(h)} ساعت و ${toPersianDigits(m)} دقیقه`;
}

export function formatSleepDurationCompact(durationMinutes: number): string {
  const safe = Math.max(0, Math.round(Number(durationMinutes) || 0));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}

export function clampMorningAlertness(val: unknown, fallback: number = 5): number {
  const num = Math.round(Number(toEnglishDigits(String(val ?? ""))));
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.max(1, Math.min(10, num));
}

function normalizeSource(raw: unknown): SleepLogSource {
  if (
    raw === "manual" ||
    raw === "sleep_as_android_csv" ||
    raw === "automate" ||
    raw === "health_connect"
  ) {
    return raw;
  }
  return "manual";
}

function normalizeExperimentGroup(
  raw: unknown,
  durationMinutes: number
): SleepExperimentGroup {
  if (raw === "6h" || raw === "7h" || raw === "other") {
    return raw;
  }
  return classifySleepExperimentGroup(durationMinutes);
}

export function sanitizeSleepLog(raw: Partial<SleepLogInput> | null | undefined): SleepLog | null {
  if (!raw || typeof raw !== "object") return null;
  const date = isIsoDate(raw.date) ? raw.date.trim() : getGregorianToday();
  const rawDur = Number(raw.durationMinutes);
  let bedtime = normalizeHHmm(raw.bedtime, "");
  let wakeTime = normalizeHHmm(raw.wakeTime, "");

  let durationMinutes = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 0;
  if (durationMinutes <= 0 && bedtime && wakeTime) {
    durationMinutes = computeDurationFromBedtimeAndWakeTime(bedtime, wakeTime);
  }
  if (durationMinutes <= 0 || durationMinutes > 1440) {
    return null;
  }

  if (!bedtime && wakeTime) {
    bedtime = computeBedtimeFromWakeTimeAndDuration(wakeTime, durationMinutes);
  } else if (!bedtime) {
    bedtime = "23:30";
  }
  if (!wakeTime) {
    wakeTime = computeWakeTimeFromBedtimeAndDuration(bedtime, durationMinutes);
  }

  const deepRaw = Number(raw.deepSleepMinutes);
  const deepSleepMinutes =
    Number.isFinite(deepRaw) && deepRaw >= 0
      ? Math.min(durationMinutes, Math.round(deepRaw))
      : undefined;

  const cyclesRaw = Number(raw.cycles);
  const cycles =
    Number.isFinite(cyclesRaw) && cyclesRaw >= 0 ? Math.round(cyclesRaw) : undefined;

  const ratingRaw = Number(raw.sleepAsRating);
  const sleepAsRating =
    Number.isFinite(ratingRaw) && ratingRaw >= 0 && ratingRaw <= 10
      ? Math.round(ratingRaw * 100) / 100
      : undefined;

  const morningAlertness = clampMorningAlertness(raw.morningAlertness, 5);
  const source = normalizeSource(raw.source);
  const experimentGroup = normalizeExperimentGroup(raw.experimentGroup, durationMinutes);
  const note =
    typeof raw.note === "string" && raw.note.trim() ? raw.note.trim() : undefined;
  const updated_at =
    Number.isFinite(Number(raw.updated_at)) && Number(raw.updated_at) > 0
      ? Number(raw.updated_at)
      : Date.now();
  const id =
    typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateSleepId();

  return {
    id,
    date,
    bedtime,
    wakeTime,
    durationMinutes,
    ...(deepSleepMinutes !== undefined ? { deepSleepMinutes } : {}),
    ...(cycles !== undefined ? { cycles } : {}),
    ...(sleepAsRating !== undefined ? { sleepAsRating } : {}),
    morningAlertness,
    source,
    experimentGroup,
    ...(note ? { note } : {}),
    updated_at,
  };
}

function readRawSleepLogs(): SleepLog[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(SLEEP_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const logs: SleepLog[] = [];
    for (const item of parsed) {
      const clean = sanitizeSleepLog(item);
      if (clean) logs.push(clean);
    }
    return logs.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.bedtime !== b.bedtime) return b.bedtime.localeCompare(a.bedtime);
      return b.updated_at - a.updated_at;
    });
  } catch {
    return [];
  }
}

function writeRawSleepLogs(logs: SleepLog[], silent: boolean = false): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(SLEEP_LOGS_KEY, JSON.stringify(logs));
  if (!silent) {
    markLocalModified(SLEEP_LOGS_KEY);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SLEEP_DATA_UPDATED_EVENT));
      window.dispatchEvent(
        new CustomEvent("focusflow-data-changed", {
          detail: { key: SLEEP_LOGS_KEY },
        })
      );
    }
  }
}

function sleepDedupKey(log: Pick<SleepLog, "date" | "bedtime">): string {
  return `${log.date}__${normalizeHHmm(log.bedtime, "00:00")}`;
}

function mergeSleepLogPair(existing: SleepLog, incoming: SleepLog): SleepLog {
  const preferIncoming = incoming.updated_at >= existing.updated_at;
  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  return {
    id: existing.id,
    date: primary.date,
    bedtime: primary.bedtime,
    wakeTime: primary.wakeTime,
    durationMinutes: primary.durationMinutes,
    deepSleepMinutes: primary.deepSleepMinutes ?? secondary.deepSleepMinutes,
    cycles: primary.cycles ?? secondary.cycles,
    sleepAsRating: primary.sleepAsRating ?? secondary.sleepAsRating,
    morningAlertness:
      incoming.source === "manual"
        ? incoming.morningAlertness
        : existing.source === "manual"
          ? existing.morningAlertness
          : primary.morningAlertness,
    source: primary.source,
    experimentGroup: primary.experimentGroup,
    note: primary.note ?? secondary.note,
    updated_at: Math.max(existing.updated_at, incoming.updated_at),
  };
}

const SOURCE_LABELS_FA: Record<SleepLogSource, string> = {
  manual: "ثبت دستی",
  sleep_as_android_csv: "CSV Sleep as Android",
  automate: "Automate",
  health_connect: "Health Connect",
};

const GROUP_LABELS_FA: Record<SleepExperimentGroup, string> = {
  "6h": "گروه ۶ ساعته",
  "7h": "گروه ۷ ساعته",
  other: "سایر",
};

export function findStructuredSleepSyncNote(notes: ReadonlyArray<Note>): Note | null {
  const byTag = notes.find((n) => {
    if ((n.note_type ?? "text") !== "text") return false;
    const tags = Array.isArray(n.tags) ? n.tags : [];
    return tags.some((t) => {
      const clean = t.trim().replace(/^#/, "").toLowerCase();
      return clean === SLEEP_SYNC_NOTE_TAG;
    });
  });
  if (byTag) return byTag;

  const byMarker = notes.find(
    (n) =>
      (n.note_type ?? "text") === "text" &&
      typeof n.content === "string" &&
      n.content.includes(SLEEP_SYNC_NOTE_MARKER)
  );
  if (byMarker) return byMarker;

  const byTitle = notes.find(
    (n) =>
      (n.note_type ?? "text") === "text" &&
      n.title.trim() === SLEEP_SYNC_NOTE_TITLE
  );
  return byTitle || null;
}

export function buildStructuredSleepNoteMarkdown(
  logs: ReadonlyArray<SleepLog>,
  correlation?: SleepExperimentCorrelationResult
): string {
  const sorted = [...logs].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.bedtime.localeCompare(a.bedtime);
  });

  const total = sorted.length;
  const avgDuration =
    total > 0
      ? Math.round(sorted.reduce((acc, l) => acc + l.durationMinutes, 0) / total)
      : 0;
  const avgAlertness =
    total > 0
      ? Math.round((sorted.reduce((acc, l) => acc + l.morningAlertness, 0) / total) * 10) / 10
      : 0;

  const corr = correlation || computeSleepExperimentCorrelation({ logs: sorted });

  const lines: string[] = [
    `# ${SLEEP_SYNC_NOTE_TITLE}`,
    "",
    `> همگام‌سازی خودکار آفلاین داده‌های خواب برای تحلیل آزمایش ۲۸ روزه | ${SLEEP_SYNC_NOTE_MARKER}`,
    "",
    "## خلاصه وضعیت خواب",
    `- تعداد کل شب‌های ثبت‌شده: **${toPersianDigits(total)} شب**`,
    `- میانگین مدت خواب کل: **${formatSleepDurationPersian(avgDuration)}** (${toPersianDigits(avgDuration)} دقیقه)`,
    `- میانگین سرحالی صبح: **${toPersianDigits(avgAlertness)} از ۱۰**`,
    `- مقایسه ۲۸ روزه آزمایش خواب: گروه ۶ ساعته (${toPersianDigits(corr.group6h.nights)} شب، میانگین سرحالی ${toPersianDigits(corr.group6h.avgAlertness)}/۱۰، میانگین اصلی ${toPersianDigits(corr.group6h.avgActualMain)}د) در برابر گروه ۷ ساعته (${toPersianDigits(corr.group7h.nights)} شب، میانگین سرحالی ${toPersianDigits(corr.group7h.avgAlertness)}/۱۰، میانگین اصلی ${toPersianDigits(corr.group7h.avgActualMain)}د)`,
    "",
    "## جدول شب‌های اخیر",
    "",
    "| تاریخ شمسی | تاریخ میلادی | خواب | بیداری | مدت خواب | سرحالی | خواب عمیق / چرخه | امتیاز | گروه | منبع |",
    "| --- | --- | :---: | :---: | --- | :---: | --- | :---: | --- | --- |",
  ];

  const recent = sorted.slice(0, 40);
  if (recent.length === 0) {
    lines.push("| — | — | — | — | هنوز رکوردی ثبت نشده | — | — | — | — | — |");
  } else {
    for (const log of recent) {
      const shamsi = toShamsiShort(log.date);
      const durText = `${toPersianDigits(formatSleepDurationCompact(log.durationMinutes))} (${toPersianDigits(log.durationMinutes)}د)`;
      const deepParts: string[] = [];
      if (log.deepSleepMinutes !== undefined) {
        deepParts.push(`${toPersianDigits(log.deepSleepMinutes)}د عمیق`);
      }
      if (log.cycles !== undefined) {
        deepParts.push(`${toPersianDigits(log.cycles)} چرخه`);
      }
      const deepCol = deepParts.length > 0 ? deepParts.join(" · ") : "—";
      const ratingCol =
        log.sleepAsRating !== undefined ? `${toPersianDigits(log.sleepAsRating)}/۵` : "—";
      lines.push(
        `| ${shamsi} | ${log.date} | ${toPersianDigits(log.bedtime)} | ${toPersianDigits(log.wakeTime)} | ${durText} | ${toPersianDigits(log.morningAlertness)}/۱۰ | ${deepCol} | ${ratingCol} | ${GROUP_LABELS_FA[log.experimentGroup]} | ${SOURCE_LABELS_FA[log.source]} |`
      );
    }
  }

  const notesWithComments = recent.filter((l) => l.note && l.note.trim());
  if (notesWithComments.length > 0) {
    lines.push("", "## یادداشت‌های ثبت‌شده کنار خواب");
    for (const log of notesWithComments.slice(0, 15)) {
      lines.push(`- **${toShamsiShort(log.date)} (${toPersianDigits(log.bedtime)})**: ${log.note}`);
    }
  }

  return lines.join("\n");
}

export function syncSleepLogsToStructuredNote(
  logsOverride?: ReadonlyArray<SleepLog>
): Note | null {
  if (typeof localStorage === "undefined") return null;
  const logs = logsOverride ? [...logsOverride] : readRawSleepLogs();
  const notes = NoteStore.list();
  const existing = findStructuredSleepSyncNote(notes);

  if (logs.length === 0 && !existing) {
    return null;
  }

  const nextContent = buildStructuredSleepNoteMarkdown(logs);
  if (!existing) {
    return NoteStore.create({
      title: SLEEP_SYNC_NOTE_TITLE,
      content: nextContent,
      folder: "",
      folder_id: null,
      tags: [SLEEP_SYNC_NOTE_TAG],
      note_type: "text",
    });
  }

  const existingTags = Array.isArray(existing.tags) ? existing.tags : [];
  const hasSyncTag = existingTags.some(
    (t) => t.trim().replace(/^#/, "").toLowerCase() === SLEEP_SYNC_NOTE_TAG
  );
  const nextTags = hasSyncTag ? existingTags : [...existingTags, SLEEP_SYNC_NOTE_TAG];

  if (existing.content === nextContent && hasSyncTag) {
    return existing;
  }

  return NoteStore.update(existing.id, {
    content: nextContent,
    tags: nextTags,
  });
}

export interface ImportSleepLogsResult {
  added: number;
  updated: number;
  skipped: number;
  logs: SleepLog[];
  syncedNote: Note | null;
}

export const SleepStore = {
  list(): SleepLog[] {
    return readRawSleepLogs();
  },
  get(id: string): SleepLog | null {
    return readRawSleepLogs().find((l) => l.id === id) || null;
  },
  create(
    input: SleepLogInput,
    options?: { skipNoteSync?: boolean }
  ): SleepLog | null {
    const clean = sanitizeSleepLog({
      ...input,
      updated_at: input.updated_at || Date.now(),
    });
    if (!clean) return null;

    const current = readRawSleepLogs();
    const incomingKey = sleepDedupKey(clean);
    const existingIdx = current.findIndex(
      (l) => l.id === clean.id || sleepDedupKey(l) === incomingKey
    );

    let saved: SleepLog;
    let next: SleepLog[];
    if (existingIdx !== -1) {
      saved = mergeSleepLogPair(current[existingIdx], clean);
      next = [...current];
      next[existingIdx] = saved;
    } else {
      saved = clean;
      next = [saved, ...current];
    }

    next.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.bedtime !== b.bedtime) return b.bedtime.localeCompare(a.bedtime);
      return b.updated_at - a.updated_at;
    });

    writeRawSleepLogs(next);
    if (!options?.skipNoteSync) {
      syncSleepLogsToStructuredNote(next);
    }
    return saved;
  },
  update(
    id: string,
    patch: Partial<SleepLogInput>,
    options?: { skipNoteSync?: boolean }
  ): SleepLog | null {
    const current = readRawSleepLogs();
    const idx = current.findIndex((l) => l.id === id);
    if (idx === -1) return null;

    const prev = current[idx];
    const nextDuration =
      patch.durationMinutes !== undefined
        ? patch.durationMinutes
        : patch.bedtime !== undefined || patch.wakeTime !== undefined
          ? computeDurationFromBedtimeAndWakeTime(
              patch.bedtime ?? prev.bedtime,
              patch.wakeTime ?? prev.wakeTime
            )
          : prev.durationMinutes;

    const merged = sanitizeSleepLog({
      ...prev,
      ...patch,
      id: prev.id,
      durationMinutes: nextDuration,
      experimentGroup:
        patch.experimentGroup ??
        (patch.durationMinutes !== undefined
          ? classifySleepExperimentGroup(nextDuration)
          : prev.experimentGroup),
      updated_at: Date.now(),
    });
    if (!merged) return null;

    const next = [...current];
    next[idx] = merged;
    next.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.bedtime !== b.bedtime) return b.bedtime.localeCompare(a.bedtime);
      return b.updated_at - a.updated_at;
    });

    writeRawSleepLogs(next);
    if (!options?.skipNoteSync) {
      syncSleepLogsToStructuredNote(next);
    }
    return merged;
  },
  delete(id: string, options?: { skipNoteSync?: boolean }): void {
    const current = readRawSleepLogs();
    const next = current.filter((l) => l.id !== id);
    if (next.length === current.length) return;
    recordDeletedItem(SLEEP_LOGS_KEY, id);
    writeRawSleepLogs(next);
    if (!options?.skipNoteSync) {
      syncSleepLogsToStructuredNote(next);
    }
  },
  importLogs(
    inputs: ReadonlyArray<SleepLogInput>,
    options?: { skipNoteSync?: boolean }
  ): ImportSleepLogsResult {
    const current = readRawSleepLogs();
    const byDedupKey = new Map<string, SleepLog>();
    for (const item of current) {
      byDedupKey.set(sleepDedupKey(item), item);
    }

    let added = 0;
    let updated = 0;
    let skipped = 0;
    const now = Date.now();

    for (const raw of inputs) {
      const clean = sanitizeSleepLog({
        ...raw,
        updated_at: raw.updated_at || now,
      });
      if (!clean) {
        skipped += 1;
        continue;
      }
      const key = sleepDedupKey(clean);
      const existing = byDedupKey.get(key);
      if (!existing) {
        byDedupKey.set(key, clean);
        added += 1;
      } else {
        const merged = mergeSleepLogPair(existing, clean);
        const changed =
          merged.durationMinutes !== existing.durationMinutes ||
          merged.wakeTime !== existing.wakeTime ||
          merged.deepSleepMinutes !== existing.deepSleepMinutes ||
          merged.cycles !== existing.cycles ||
          merged.sleepAsRating !== existing.sleepAsRating ||
          merged.morningAlertness !== existing.morningAlertness ||
          merged.note !== existing.note ||
          merged.experimentGroup !== existing.experimentGroup;
        if (changed) {
          byDedupKey.set(key, merged);
          updated += 1;
        } else {
          skipped += 1;
        }
      }
    }

    const next = Array.from(byDedupKey.values()).sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.bedtime !== b.bedtime) return b.bedtime.localeCompare(a.bedtime);
      return b.updated_at - a.updated_at;
    });

    if (added > 0 || updated > 0) {
      writeRawSleepLogs(next);
    }

    const syncedNote =
      !options?.skipNoteSync && (added > 0 || updated > 0 || next.length > 0)
        ? syncSleepLogsToStructuredNote(next)
        : null;

    return { added, updated, skipped, logs: next, syncedNote };
  },
};

// ============================================================================
// Offline Parsers: Sleep as Android CSV & Automate JSON Bridge
// ============================================================================

export interface SleepParseResult {
  logs: SleepLogInput[];
  errors: string[];
  skippedRows: number;
}

function detectCsvDelimiter(headerLine: string): "," | ";" {
  let inQuotes = false;
  let commas = 0;
  let semis = 0;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') {
      if (inQuotes && headerLine[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === ",") commas += 1;
      else if (ch === ";") semis += 1;
    }
  }
  return semis > commas ? ";" : ",";
}

function parseCsvRows(text: string, delimiter: "," | ";"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

interface ParsedTimestamp {
  date: string;
  timeHHmm: string;
  epochMs: number;
}

export function parseSleepTimestamp(raw: string): ParsedTimestamp | null {
  if (typeof raw !== "string") return null;
  const cleaned = toEnglishDigits(raw.trim().replace(/^"+|"+$/g, ""));
  if (!cleaned) return null;

  // Format 1: dd. MM. yyyy HH:mm(:ss)?  (Sleep as Android standard)
  const dmyMatch = cleaned.match(
    /^(\d{1,2})\s*[./]\s*(\d{1,2})\s*[./]\s*(\d{4})(?:[T,\s]+(\d{1,2})\s*[:.]\s*(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    const hour = dmyMatch[4] !== undefined ? Number(dmyMatch[4]) : 0;
    const minute = dmyMatch[5] !== undefined ? Number(dmyMatch[5]) : 0;
    const second = dmyMatch[6] !== undefined ? Number(dmyMatch[6]) : 0;
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59
    ) {
      const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const timeHHmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      const epochMs = new Date(year, month - 1, day, hour, minute, second).getTime();
      return { date, timeHHmm, epochMs };
    }
  }

  // Format 2: yyyy-MM-dd HH:mm(:ss)? or yyyy-MM-ddTHH:mm(:ss)? (no timezone)
  const ymdNoTzMatch = cleaned.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.\d+)?)?$/
  );
  if (ymdNoTzMatch) {
    const year = Number(ymdNoTzMatch[1]);
    const month = Number(ymdNoTzMatch[2]);
    const day = Number(ymdNoTzMatch[3]);
    const hour = ymdNoTzMatch[4] !== undefined ? Number(ymdNoTzMatch[4]) : 0;
    const minute = ymdNoTzMatch[5] !== undefined ? Number(ymdNoTzMatch[5]) : 0;
    const second = ymdNoTzMatch[6] !== undefined ? Number(ymdNoTzMatch[6]) : 0;
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59
    ) {
      const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const timeHHmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      const epochMs = new Date(year, month - 1, day, hour, minute, second).getTime();
      return { date, timeHHmm, epochMs };
    }
  }

  // Format 3: Full ISO with Z or offset (e.g. 2026-12-17T06:30:00Z or +03:30)
  if (/^\d{4}-\d{2}-\d{2}T/.test(cleaned)) {
    const parsedDate = new Date(cleaned);
    if (!Number.isNaN(parsedDate.getTime())) {
      const y = parsedDate.getFullYear();
      const m = String(parsedDate.getMonth() + 1).padStart(2, "0");
      const d = String(parsedDate.getDate()).padStart(2, "0");
      const hh = String(parsedDate.getHours()).padStart(2, "0");
      const mm = String(parsedDate.getMinutes()).padStart(2, "0");
      return {
        date: `${y}-${m}-${d}`,
        timeHHmm: `${hh}:${mm}`,
        epochMs: parsedDate.getTime(),
      };
    }
  }

  return null;
}

function normalizeHeaderKey(header: string): string {
  return header.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function parseDeepSleepField(raw: string, totalMinutes: number): number | undefined {
  const clean = toEnglishDigits(raw.trim()).replace(",", ".");
  if (!clean) return undefined;
  const isPercent = clean.includes("%");
  const num = parseFloat(clean.replace(/%/g, ""));
  if (!Number.isFinite(num) || num < 0) return undefined;
  if (isPercent) {
    return Math.min(totalMinutes, Math.round(totalMinutes * (num / 100)));
  }
  if (num > 0 && num <= 1) {
    return Math.min(totalMinutes, Math.round(totalMinutes * num));
  }
  if (num === 0) return 0;
  return Math.min(totalMinutes, Math.round(num));
}

function extractAlertnessFromComment(comment: string): number | undefined {
  if (!comment) return undefined;
  const normalized = toEnglishDigits(comment);
  const match = normalized.match(/(?:alertness|سرحالی)\s*[:=]\s*(\d{1,2})/i);
  if (!match) return undefined;
  return clampMorningAlertness(match[1], 5);
}

export function parseSleepAsAndroidCsv(csvText: string): SleepParseResult {
  const errors: string[] = [];
  if (typeof csvText !== "string" || !csvText.trim()) {
    return { logs: [], errors: ["محتوای CSV خالی است."], skippedRows: 0 };
  }

  const stripped = csvText.replace(/^\uFEFF/, "");
  const firstNonEmpty = stripped.split(/\r?\n/).find((l) => l.trim().length > 0) || "";
  const delimiter = detectCsvDelimiter(firstNonEmpty);
  const rows = parseCsvRows(stripped, delimiter);
  if (rows.length < 2) {
    return { logs: [], errors: ["فایل CSV شامل ردیف داده معتبر نیست."], skippedRows: 0 };
  }

  let colMap = new Map<string, number>();
  const registerHeaderRow = (cells: string[]): boolean => {
    const normalized = cells.map(normalizeHeaderKey);
    const hasFrom = normalized.includes("from") || normalized.includes("start");
    const hasToOrHours =
      normalized.includes("to") ||
      normalized.includes("end") ||
      normalized.includes("hours");
    if (!hasFrom || !hasToOrHours) return false;
    colMap = new Map();
    normalized.forEach((key, idx) => {
      if (key && !colMap.has(key)) colMap.set(key, idx);
    });
    return true;
  };

  let startIndex = 0;
  while (startIndex < rows.length && !registerHeaderRow(rows[startIndex])) {
    startIndex += 1;
  }

  if (colMap.size === 0) {
    return {
      logs: [],
      errors: ["ستون‌های استاندارد Sleep as Android (From / To / Hours) در هدر CSV پیدا نشد."],
      skippedRows: rows.length,
    };
  }

  const getCell = (cells: string[], ...keys: string[]): string => {
    for (const k of keys) {
      const idx = colMap.get(k);
      if (idx !== undefined && idx < cells.length) {
        return cells[idx] ?? "";
      }
    }
    return "";
  };

  const deduped = new Map<string, SleepLogInput>();
  let skippedRows = 0;

  for (let i = startIndex + 1; i < rows.length; i++) {
    const cells = rows[i];
    if (registerHeaderRow(cells)) {
      continue;
    }

    const fromRaw = getCell(cells, "from", "start", "bedtime");
    const toRaw = getCell(cells, "to", "end", "waketime");
    const hoursRaw = getCell(cells, "hours", "duration", "durationhours");

    if (!fromRaw && !toRaw) {
      skippedRows += 1;
      continue;
    }

    const parsedFrom = parseSleepTimestamp(fromRaw);
    const parsedTo = parseSleepTimestamp(toRaw);

    let durationMinutes = 0;
    if (hoursRaw) {
      const parsedHours = parseFloat(toEnglishDigits(hoursRaw).replace(",", "."));
      if (Number.isFinite(parsedHours) && parsedHours > 0) {
        durationMinutes = Math.round(parsedHours * 60);
      }
    }
    if (durationMinutes <= 0 && parsedFrom && parsedTo) {
      const diffMs = parsedTo.epochMs - parsedFrom.epochMs;
      if (diffMs > 0) {
        durationMinutes = Math.round(diffMs / 60_000);
      } else {
        durationMinutes = computeDurationFromBedtimeAndWakeTime(
          parsedFrom.timeHHmm,
          parsedTo.timeHHmm
        );
      }
    }

    if (!parsedFrom && !parsedTo) {
      skippedRows += 1;
      continue;
    }

    const bedtime = parsedFrom
      ? parsedFrom.timeHHmm
      : computeBedtimeFromWakeTimeAndDuration(parsedTo!.timeHHmm, durationMinutes);
    const wakeTime = parsedTo
      ? parsedTo.timeHHmm
      : computeWakeTimeFromBedtimeAndDuration(bedtime, durationMinutes);
    const date = parsedTo
      ? parsedTo.date
      : parsedFrom!.date;

    if (durationMinutes <= 0 || durationMinutes > 1440) {
      skippedRows += 1;
      continue;
    }

    const ratingRaw = getCell(cells, "rating", "sleepasrating");
    const parsedRating = ratingRaw
      ? parseFloat(toEnglishDigits(ratingRaw).replace(",", "."))
      : NaN;
    const sleepAsRating =
      Number.isFinite(parsedRating) && parsedRating >= 0 && parsedRating <= 10
        ? Math.round(parsedRating * 100) / 100
        : undefined;

    const cyclesRaw = getCell(cells, "cycles", "sleepcycles");
    const parsedCycles = cyclesRaw
      ? Math.round(parseFloat(toEnglishDigits(cyclesRaw).replace(",", ".")))
      : NaN;
    const cycles =
      Number.isFinite(parsedCycles) && parsedCycles >= 0 ? parsedCycles : undefined;

    const deepRaw = getCell(cells, "deepsleep", "deepsleepminutes");
    const deepSleepMinutes = deepRaw
      ? parseDeepSleepField(deepRaw, durationMinutes)
      : undefined;

    const commentRaw = getCell(cells, "comment", "note", "notes");
    const alertnessRaw = getCell(cells, "morningalertness", "alertness");
    const morningAlertness = alertnessRaw
      ? clampMorningAlertness(alertnessRaw, 5)
      : extractAlertnessFromComment(commentRaw) ?? 5;

    const candidate: SleepLogInput = {
      date,
      bedtime,
      wakeTime,
      durationMinutes,
      ...(deepSleepMinutes !== undefined ? { deepSleepMinutes } : {}),
      ...(cycles !== undefined ? { cycles } : {}),
      ...(sleepAsRating !== undefined ? { sleepAsRating } : {}),
      morningAlertness,
      source: "sleep_as_android_csv",
      experimentGroup: classifySleepExperimentGroup(durationMinutes),
      ...(commentRaw ? { note: commentRaw } : {}),
    };

    const key = `${date}__${bedtime}`;
    deduped.set(key, candidate);
  }

  return {
    logs: Array.from(deduped.values()),
    errors,
    skippedRows,
  };
}

function parseAutomateRecord(rawObj: unknown): SleepLogInput | null {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) return null;
  const obj = rawObj as Record<string, unknown>;

  const rawFrom = obj.from ?? obj.sleepStart ?? obj.sleep_start ?? obj.start;
  const rawTo = obj.to ?? obj.sleepEnd ?? obj.sleep_end ?? obj.end;
  const parsedFrom = typeof rawFrom === "string" ? parseSleepTimestamp(rawFrom) : null;
  const parsedTo = typeof rawTo === "string" ? parseSleepTimestamp(rawTo) : null;

  let date = isIsoDate(obj.date)
    ? obj.date.trim()
    : isIsoDate(obj.wakeDate)
      ? obj.wakeDate.trim()
      : parsedTo?.date || parsedFrom?.date || getGregorianToday();

  const rawBedtime = obj.bedtime ?? obj.bed_time ?? obj.sleepTime;
  const rawWakeTime = obj.wakeTime ?? obj.wake_time;

  let durationMinutes = 0;
  const durRaw = obj.durationMinutes ?? obj.duration_minutes ?? obj.duration;
  if (durRaw !== undefined && durRaw !== null) {
    if (typeof durRaw === "number" && Number.isFinite(durRaw) && durRaw > 0) {
      durationMinutes = Math.round(durRaw);
    } else if (typeof durRaw === "string") {
      durationMinutes = parseSleepDurationInput(durRaw) || 0;
    }
  }
  if (durationMinutes <= 0 && obj.hours !== undefined && obj.hours !== null) {
    const hrs = parseFloat(toEnglishDigits(String(obj.hours)).replace(",", "."));
    if (Number.isFinite(hrs) && hrs > 0) {
      durationMinutes = Math.round(hrs * 60);
    }
  }

  let bedtime =
    typeof rawBedtime === "string" && normalizeHHmm(rawBedtime, "")
      ? normalizeHHmm(rawBedtime, "")
      : parsedFrom?.timeHHmm || "";
  let wakeTime =
    typeof rawWakeTime === "string" && normalizeHHmm(rawWakeTime, "")
      ? normalizeHHmm(rawWakeTime, "")
      : parsedTo?.timeHHmm || "";

  if (durationMinutes <= 0 && parsedFrom && parsedTo) {
    const diffMs = parsedTo.epochMs - parsedFrom.epochMs;
    if (diffMs > 0) durationMinutes = Math.round(diffMs / 60_000);
  }
  if (durationMinutes <= 0 && bedtime && wakeTime) {
    durationMinutes = computeDurationFromBedtimeAndWakeTime(bedtime, wakeTime);
  }
  if (durationMinutes <= 0 || durationMinutes > 1440) {
    return null;
  }

  if (!bedtime && wakeTime) {
    bedtime = computeBedtimeFromWakeTimeAndDuration(wakeTime, durationMinutes);
  } else if (!bedtime) {
    bedtime = "23:30";
  }
  if (!wakeTime) {
    wakeTime = computeWakeTimeFromBedtimeAndDuration(bedtime, durationMinutes);
  }

  const deepRaw = obj.deepSleepMinutes ?? obj.deep_sleep_minutes ?? obj.deepSleep;
  let deepSleepMinutes: number | undefined;
  if (deepRaw !== undefined && deepRaw !== null && String(deepRaw).trim()) {
    deepSleepMinutes = parseDeepSleepField(String(deepRaw), durationMinutes);
  }

  const cyclesRaw = Number(obj.cycles ?? obj.sleep_cycles);
  const cycles =
    Number.isFinite(cyclesRaw) && cyclesRaw >= 0 ? Math.round(cyclesRaw) : undefined;

  const ratingRaw = Number(obj.sleepAsRating ?? obj.sleep_as_rating ?? obj.rating);
  const sleepAsRating =
    Number.isFinite(ratingRaw) && ratingRaw >= 0 && ratingRaw <= 10
      ? Math.round(ratingRaw * 100) / 100
      : undefined;

  const alertnessRaw =
    obj.morningAlertness ?? obj.morning_alertness ?? obj.alertness ?? 5;
  const morningAlertness = clampMorningAlertness(alertnessRaw, 5);

  const source =
    obj.source === "health_connect" ||
    obj.source === "manual" ||
    obj.source === "sleep_as_android_csv" ||
    obj.source === "automate"
      ? obj.source
      : "automate";

  const experimentGroup = normalizeExperimentGroup(
    obj.experimentGroup ?? obj.experiment_group,
    durationMinutes
  );
  const noteRaw = obj.note ?? obj.comment;
  const note = typeof noteRaw === "string" && noteRaw.trim() ? noteRaw.trim() : undefined;

  return {
    ...(typeof obj.id === "string" && obj.id.trim() ? { id: obj.id.trim() } : {}),
    date,
    bedtime,
    wakeTime,
    durationMinutes,
    ...(deepSleepMinutes !== undefined ? { deepSleepMinutes } : {}),
    ...(cycles !== undefined ? { cycles } : {}),
    ...(sleepAsRating !== undefined ? { sleepAsRating } : {}),
    morningAlertness,
    source,
    experimentGroup,
    ...(note ? { note } : {}),
  };
}

export function parseAutomateSleepPayload(rawPayload: string): SleepParseResult {
  const errors: string[] = [];
  if (typeof rawPayload !== "string" || !rawPayload.trim()) {
    return { logs: [], errors: ["داده Automate خالی است."], skippedRows: 0 };
  }

  const trimmed = rawPayload.trim();
  const deduped = new Map<string, SleepLogInput>();
  let skippedRows = 0;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      let items: unknown[] = [];
      if (Array.isArray(parsed)) {
        items = parsed;
      } else if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj.logs)) {
          items = obj.logs;
        } else if (Array.isArray(obj.sleep_logs)) {
          items = obj.sleep_logs;
        } else if (Array.isArray(obj.focusflow_sleep_logs)) {
          items = obj.focusflow_sleep_logs;
        } else {
          items = [obj];
        }
      }

      for (const item of items) {
        const record = parseAutomateRecord(item);
        if (!record) {
          skippedRows += 1;
          continue;
        }
        deduped.set(`${record.date || getGregorianToday()}__${record.bedtime}`, record);
      }
      if (deduped.size === 0) {
        errors.push("هیچ رکورد خواب معتبری در JSON یافت نشد.");
      }
      return { logs: Array.from(deduped.values()), errors, skippedRows };
    } catch {
      return {
        logs: [],
        errors: ["ساختار JSON ارسالی از Automate نامعتبر است."],
        skippedRows: 1,
      };
    }
  }

  // Fallback: URL query string or key=value pairs
  if (trimmed.includes("=") && (trimmed.includes("&") || trimmed.includes("\n"))) {
    const queryLike = trimmed.includes("?") ? trimmed.split("?").slice(1).join("?") : trimmed;
    const params = new URLSearchParams(queryLike.replace(/\r?\n/g, "&"));
    const obj: Record<string, string> = {};
    params.forEach((value, key) => {
      obj[key] = value;
    });
    const record = parseAutomateRecord(obj);
    if (record) {
      deduped.set(`${record.date || getGregorianToday()}__${record.bedtime}`, record);
      return { logs: Array.from(deduped.values()), errors, skippedRows: 0 };
    }
  }

  return {
    logs: [],
    errors: ["فرمت ورودی Automate قابل تشخیص نبود (JSON یا key=value مورد انتظار است)."],
    skippedRows: 1,
  };
}

// ============================================================================
// 28-Day 6h vs 7h Sleep Experiment & Planner Correlation Analytics
// ============================================================================

function readAllPlannerEntriesRawSafe(): PlannerEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem("focusflow_planner");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

interface DayPlannerAggregate {
  hasData: boolean;
  planMain: number;
  planExtra: number;
  actualMain: number;
  actualExtra: number;
  missedSlots: number;
}

function aggregatePlannerByDate(
  entries: ReadonlyArray<PlannerEntry>,
  now: Date
): Map<string, DayPlannerAggregate> {
  const map = new Map<string, DayPlannerAggregate>();

  for (const s of entries) {
    if (!s || !isIsoDate(s.date)) continue;
    const pm = parseMinutesValue(s.plan_main);
    const pe = parseMinutesValue(s.plan_extra);
    const pr = parseMinutesValue(s.plan_rest, true);
    const lane = resolvePlannerTimerLane(s);
    const elapsedMin = Math.floor((s.elapsed_seconds || 0) / 60);
    const amRaw = parseMinutesValue(s.actual_main);
    const aeRaw = parseMinutesValue(s.actual_extra);
    const arRaw = parseMinutesValue(s.actual_rest, true);
    const am = amRaw > 0 ? amRaw : lane === "main" ? elapsedMin : 0;
    const ae = aeRaw > 0 ? aeRaw : lane === "extra" ? elapsedMin : 0;
    const ar = arRaw > 0 ? arRaw : lane === "rest" ? elapsedMin : 0;

    const hasMeaningfulSlot =
      pm > 0 || pe > 0 || pr > 0 || am > 0 || ae > 0 || ar > 0 || Boolean(s.is_checked);
    if (!hasMeaningfulSlot) continue;

    const isRunning =
      typeof s.timer_started_at === "number" &&
      Number.isFinite(s.timer_started_at) &&
      s.timer_started_at > 0;
    const slotEnded = hasTimeSlotEnded(s.time_slot, s.date, now);
    const isMissed =
      slotEnded &&
      !isRunning &&
      !s.is_checked &&
      (s.elapsed_seconds || 0) === 0 &&
      am === 0 &&
      ae === 0 &&
      (pm > 0 || pe > 0 || (pr === 0 && ar > 0));

    const prev = map.get(s.date) || {
      hasData: false,
      planMain: 0,
      planExtra: 0,
      actualMain: 0,
      actualExtra: 0,
      missedSlots: 0,
    };

    map.set(s.date, {
      hasData: true,
      planMain: prev.planMain + pm,
      planExtra: prev.planExtra + pe,
      actualMain: prev.actualMain + am,
      actualExtra: prev.actualExtra + ae,
      missedSlots: prev.missedSlots + (isMissed ? 1 : 0),
    });
  }

  return map;
}

function summarizeGroupBucket(
  group: SleepExperimentGroup,
  items: ReadonlyArray<SleepDayPlannerMetrics>
): SleepGroupCorrelationStats {
  const nights = items.length;
  if (nights === 0) {
    return {
      group,
      nights: 0,
      avgDurationMinutes: 0,
      avgAlertness: 0,
      plannerDays: 0,
      avgActualMain: 0,
      avgActualExtra: 0,
      avgUsefulActual: 0,
      avgPlanUseful: 0,
      avgAdherencePct: null,
      avgMissedSlots: 0,
      totalMissedSlots: 0,
    };
  }

  const avgDurationMinutes = Math.round(
    items.reduce((acc, d) => acc + d.log.durationMinutes, 0) / nights
  );
  const avgAlertness =
    Math.round((items.reduce((acc, d) => acc + d.log.morningAlertness, 0) / nights) * 10) /
    10;

  const plannerItems = items.filter((d) => d.hasPlannerData);
  const plannerDays = plannerItems.length;
  if (plannerDays === 0) {
    return {
      group,
      nights,
      avgDurationMinutes,
      avgAlertness,
      plannerDays: 0,
      avgActualMain: 0,
      avgActualExtra: 0,
      avgUsefulActual: 0,
      avgPlanUseful: 0,
      avgAdherencePct: null,
      avgMissedSlots: 0,
      totalMissedSlots: 0,
    };
  }

  const sumActualMain = plannerItems.reduce((acc, d) => acc + d.actualMain, 0);
  const sumActualExtra = plannerItems.reduce((acc, d) => acc + d.actualExtra, 0);
  const sumPlanUseful = plannerItems.reduce((acc, d) => acc + d.planMain + d.planExtra, 0);
  const totalMissedSlots = plannerItems.reduce((acc, d) => acc + d.missedSlots, 0);
  const adherenceItems = plannerItems.filter((d) => d.adherencePct !== null);
  const avgAdherencePct =
    adherenceItems.length > 0
      ? Math.round(
          adherenceItems.reduce((acc, d) => acc + (d.adherencePct || 0), 0) /
            adherenceItems.length
        )
      : null;

  return {
    group,
    nights,
    avgDurationMinutes,
    avgAlertness,
    plannerDays,
    avgActualMain: Math.round(sumActualMain / plannerDays),
    avgActualExtra: Math.round(sumActualExtra / plannerDays),
    avgUsefulActual: Math.round((sumActualMain + sumActualExtra) / plannerDays),
    avgPlanUseful: Math.round(sumPlanUseful / plannerDays),
    avgAdherencePct,
    avgMissedSlots: Math.round((totalMissedSlots / plannerDays) * 10) / 10,
    totalMissedSlots,
  };
}

export function computeSleepExperimentCorrelation(options?: {
  logs?: ReadonlyArray<SleepLog>;
  plannerEntries?: ReadonlyArray<PlannerEntry>;
  referenceDate?: string;
  windowDays?: number;
  now?: Date;
}): SleepExperimentCorrelationResult {
  const now = options?.now || new Date();
  const endDate =
    options?.referenceDate && isIsoDate(options.referenceDate)
      ? options.referenceDate
      : getGregorianToday();
  const windowDays = Math.max(1, Math.min(90, Math.round(options?.windowDays ?? 28)));
  const startDate = addDays(endDate, -(windowDays - 1));

  const allLogs = options?.logs ? [...options.logs] : readRawSleepLogs();
  const plannerEntries = options?.plannerEntries
    ? options.plannerEntries
    : readAllPlannerEntriesRawSafe();

  const windowLogs = allLogs.filter((l) => l.date >= startDate && l.date <= endDate);

  // Pick primary night log per date (longest duration, newest fallback) for daily planner join
  const primaryByDate = new Map<string, SleepLog>();
  for (const log of windowLogs) {
    const prev = primaryByDate.get(log.date);
    if (
      !prev ||
      log.durationMinutes > prev.durationMinutes ||
      (log.durationMinutes === prev.durationMinutes && log.updated_at > prev.updated_at)
    ) {
      primaryByDate.set(log.date, log);
    }
  }

  const plannerByDate = aggregatePlannerByDate(plannerEntries, now);
  const dayMetrics: SleepDayPlannerMetrics[] = Array.from(primaryByDate.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((log) => {
      const p = plannerByDate.get(log.date);
      if (!p || !p.hasData) {
        return {
          date: log.date,
          log,
          hasPlannerData: false,
          planMain: 0,
          planExtra: 0,
          actualMain: 0,
          actualExtra: 0,
          adherencePct: null,
          missedSlots: 0,
        };
      }
      const usefulPlan = p.planMain + p.planExtra;
      const usefulActual = p.actualMain + p.actualExtra;
      const adherencePct =
        usefulPlan > 0 ? Math.round((usefulActual / usefulPlan) * 100) : null;
      return {
        date: log.date,
        log,
        hasPlannerData: true,
        planMain: p.planMain,
        planExtra: p.planExtra,
        actualMain: p.actualMain,
        actualExtra: p.actualExtra,
        adherencePct,
        missedSlots: p.missedSlots,
      };
    });

  const bucket6h: SleepDayPlannerMetrics[] = [];
  const bucket7h: SleepDayPlannerMetrics[] = [];
  const bucketOther: SleepDayPlannerMetrics[] = [];

  for (const dm of dayMetrics) {
    const resolvedGroup =
      dm.log.experimentGroup === "6h" || dm.log.experimentGroup === "7h"
        ? dm.log.experimentGroup
        : dm.log.durationMinutes <= 390
          ? "6h"
          : dm.log.durationMinutes <= 480
            ? "7h"
            : "other";

    if (resolvedGroup === "6h") bucket6h.push(dm);
    else if (resolvedGroup === "7h") bucket7h.push(dm);
    else bucketOther.push(dm);
  }

  const group6h = summarizeGroupBucket("6h", bucket6h);
  const group7h = summarizeGroupBucket("7h", bucket7h);
  const groupOther = summarizeGroupBucket("other", bucketOther);

  const avgDurationMinutes =
    windowLogs.length > 0
      ? Math.round(
          windowLogs.reduce((acc, l) => acc + l.durationMinutes, 0) / windowLogs.length
        )
      : 0;
  const avgAlertness =
    windowLogs.length > 0
      ? Math.round(
          (windowLogs.reduce((acc, l) => acc + l.morningAlertness, 0) /
            windowLogs.length) *
            10
        ) / 10
      : 0;

  const canComparePlanner = group6h.plannerDays > 0 && group7h.plannerDays > 0;
  const canCompareAlertness = group6h.nights > 0 && group7h.nights > 0;

  const actualMainMinutes = canComparePlanner
    ? group7h.avgActualMain - group6h.avgActualMain
    : null;
  const usefulActualMinutes = canComparePlanner
    ? group7h.avgUsefulActual - group6h.avgUsefulActual
    : null;
  const adherencePctPoints =
    group6h.avgAdherencePct !== null && group7h.avgAdherencePct !== null
      ? group7h.avgAdherencePct - group6h.avgAdherencePct
      : null;
  const alertnessPoints = canCompareAlertness
    ? Math.round((group7h.avgAlertness - group6h.avgAlertness) * 10) / 10
    : null;
  const missedSlotsDiff = canComparePlanner
    ? Math.round((group7h.avgMissedSlots - group6h.avgMissedSlots) * 10) / 10
    : null;

  let verdict = "داده کافی برای مقایسه ۶ ساعته و ۷ ساعته وجود ندارد.";
  if (windowLogs.length > 0 && (!group6h.nights || !group7h.nights)) {
    verdict =
      group6h.nights > 0
        ? `تاکنون ${toPersianDigits(group6h.nights)} شب در گروه ۶ ساعته ثبت شده و هنوز شب ۷ ساعته ثبت نشده است.`
        : `تاکنون ${toPersianDigits(group7h.nights)} شب در گروه ۷ ساعته ثبت شده و هنوز شب ۶ ساعته ثبت نشده است.`;
  } else if (canComparePlanner && actualMainMinutes !== null) {
    const absMain = Math.abs(actualMainMinutes);
    if (actualMainMinutes > 10) {
      verdict = `در شب‌های ۷ ساعته میانگین مطالعه اصلی +${toPersianDigits(absMain)} دقیقه بیشتر و سرحالی ${alertnessPoints !== null && alertnessPoints >= 0 ? `+${toPersianDigits(alertnessPoints)}` : toPersianDigits(alertnessPoints ?? 0)} بوده است.`;
    } else if (actualMainMinutes < -10) {
      verdict = `در شب‌های ۶ ساعته میانگین مطالعه اصلی +${toPersianDigits(absMain)} دقیقه بیشتر بوده است.`;
    } else {
      verdict = "میانگین مطالعه اصلی بین خواب ۶ ساعته و ۷ ساعته تقریباً برابر است.";
    }
  } else if (canCompareAlertness && alertnessPoints !== null) {
    verdict =
      alertnessPoints > 0
        ? `میانگین سرحالی صبح در خواب ۷ ساعته +${toPersianDigits(alertnessPoints)} نمره بالاتر بوده (داده پلنر همزمان کامل نیست).`
        : `داده خواب هر دو گروه ثبت شده است؛ برای مقایسه دقیق راندمان، داده‌های پلنر هم‌روز را تکمیل کنید.`;
  }

  return {
    windowDays,
    startDate,
    endDate,
    totalLogs: allLogs.length,
    windowLogsCount: windowLogs.length,
    avgDurationMinutes,
    avgAlertness,
    group6h,
    group7h,
    groupOther,
    dayMetrics,
    delta7hMinus6h: {
      actualMainMinutes,
      usefulActualMinutes,
      adherencePctPoints,
      alertnessPoints,
      missedSlotsDiff,
    },
    verdict,
  };
}

export function findOpenSleepAnalysisTasks(
  tasks: ReadonlyArray<Task> = TaskStore.list()
): Task[] {
  return tasks.filter((t) => {
    if (t.status === "done") return false;
    const title = (t.title || "").toLowerCase();
    const desc = (t.description || "").toLowerCase();
    const tags = (t.tags || []).map((g) => g.trim().replace(/^#/, "").toLowerCase());
    if (
      tags.some((g) => g === "sleep" || g === "خواب" || g === "sleep_as_android_sync")
    ) {
      return true;
    }
    return (
      title.includes("تحلیل خواب") ||
      title.includes("آزمایش خواب") ||
      title.includes("sleep") ||
      desc.includes("آزمایش ۲۸ روزه خواب") ||
      desc.includes("sleep as android")
    );
  });
}

export function formatSleepBriefingSection(options?: {
  logs?: ReadonlyArray<SleepLog>;
  plannerEntries?: ReadonlyArray<PlannerEntry>;
  tasks?: ReadonlyArray<Task>;
  referenceDate?: string;
  now?: Date;
  extraColLabel?: string;
}): string {
  const corr = computeSleepExperimentCorrelation({
    logs: options?.logs,
    plannerEntries: options?.plannerEntries,
    referenceDate: options?.referenceDate,
    windowDays: 28,
    now: options?.now,
  });
  const extraLabel = options?.extraColLabel || "امور جانبی";
  const openSleepTasks = findOpenSleepAnalysisTasks(options?.tasks);
  const syncNote =
    typeof localStorage !== "undefined"
      ? findStructuredSleepSyncNote(NoteStore.list())
      : null;

  const lines: string[] = [
    `خلاصه خواب و آزمایش ۲۸ روزه (۶ ساعته در برابر ۷ ساعته | بازه ${toShamsiShort(corr.startDate)} تا ${toShamsiShort(corr.endDate)}):`,
  ];

  if (corr.windowLogsCount === 0) {
    lines.push("  - هنوز رکورد خوابی در ۲۸ روز اخیر ثبت نشده است.");
  } else {
    lines.push(
      `  - کل شب‌های ۲۸ روز اخیر: ${toPersianDigits(corr.windowLogsCount)} شب | میانگین خواب: ${formatSleepDurationPersian(corr.avgDurationMinutes)} (${toPersianDigits(corr.avgDurationMinutes)}د) | میانگین سرحالی صبح: ${toPersianDigits(corr.avgAlertness)}/۱۰`
    );

    const fmtGroup = (label: string, st: SleepGroupCorrelationStats) => {
      if (st.nights === 0) return `  - ${label}: ۰ شب`;
      const adh =
        st.avgAdherencePct !== null ? `${toPersianDigits(st.avgAdherencePct)}٪` : "—";
      const durCompact = toPersianDigits(formatSleepDurationCompact(st.avgDurationMinutes));
      return `  - ${label} (${toPersianDigits(st.nights)} شب، ${toPersianDigits(st.plannerDays)} روز پلنر): میانگین خواب ${durCompact} (${toPersianDigits(st.avgDurationMinutes)}د) | سرحالی ${toPersianDigits(st.avgAlertness)}/۱۰ | اصلی ${toPersianDigits(st.avgActualMain)}د | ${extraLabel} ${toPersianDigits(st.avgActualExtra)}د | تحقق مفید ${adh} | پارت‌های ازدست‌رفته ${toPersianDigits(st.avgMissedSlots)} (${toPersianDigits(st.totalMissedSlots)} کل)`;
    };

    lines.push(fmtGroup("گروه ۶ ساعته (<=۳۹۰د)", corr.group6h));
    lines.push(fmtGroup("گروه ۷ ساعته (>۳۹۰د)", corr.group7h));
    if (corr.groupOther.nights > 0) {
      lines.push(fmtGroup("سایر شب‌ها", corr.groupOther));
    }
    lines.push(`  - جمع‌بندی همبستگی ۶ در برابر ۷ ساعت: ${corr.verdict}`);

    const recentRows = corr.dayMetrics.slice(0, 14);
    if (recentRows.length > 0) {
      lines.push("  - جدول شب‌های اخیر + راندمان هم‌روز پلنر:");
      for (const dm of recentRows) {
        const l = dm.log;
        const plannerPart = dm.hasPlannerData
          ? `اصلی ${dm.actualMain}د/${dm.planMain}د | ${extraLabel} ${dm.actualExtra}د/${dm.planExtra}د | تحقق ${dm.adherencePct !== null ? `${dm.adherencePct}%` : "—"} | missed=${dm.missedSlots}`
          : "بدون داده پلنر";
        const deepPart =
          l.deepSleepMinutes !== undefined ? ` | deep=${l.deepSleepMinutes}m` : "";
        const cyclePart = l.cycles !== undefined ? ` | cycles=${l.cycles}` : "";
        lines.push(
          `    • ${toShamsiShort(l.date)} (${l.date}) [${l.experimentGroup} | ${l.source}]: خواب ${l.bedtime}->${l.wakeTime} (${l.durationMinutes}د${deepPart}${cyclePart}) | سرحالی=${l.morningAlertness}/10 | ${plannerPart}${l.note ? ` | یادداشت="${l.note}"` : ""}`
        );
      }
    }
  }

  if (syncNote) {
    lines.push(
      `  - نوت ساختاریافته همگام خواب: [noteId=${syncNote.id}] "${syncNote.title}" (${SLEEP_SYNC_NOTE_MARKER})`
    );
  }

  if (openSleepTasks.length > 0) {
    lines.push("  - تسک باز مرتبط با تحلیل خواب:");
    for (const t of openSleepTasks.slice(0, 5)) {
      lines.push(
        `    • [taskId=${t.id} | date=${t.scheduled_date || "none"} | status=${t.status}] ${t.title}`
      );
    }
  }

  return lines.join("\n");
}
