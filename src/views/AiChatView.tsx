import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeft,
  Brain,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Compass,
  Copy,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  FileText,
  Flame,
  Folder,
  FolderOpen,
  Heart,
  Layers,
  Link2,
  ListChecks,
  Lock,
  Moon,
  Notebook,
  PackagePlus,
  PhoneCall,
  Pin,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import { useThemeStyles } from "@/lib/useThemeStyles";
import {
  HabitStore,
  Note,
  NoteFolder,
  NoteFolderStore,
  NoteStore,
  PERSIAN_WEEKDAY_ITEMS,
  Task,
  formatHabitWeekdaysPersian,
  isDailyHabitSchedule,
  normalizeHabitWeekdays,
} from "@/lib/store";
import {
  ALL_NOTES_FILTER,
  filterNotesByFolder,
  getChildFolders,
  getFolderAncestorIds,
  getFolderDescendantIds,
  getFolderDirectItemCounts,
  getFolderPathNames,
  resolveNoteFolderId,
  sortFoldersPinnedFirst,
} from "@/lib/noteFolders";
import {
  MONTH_NAMES,
  getGregorianToday,
  getTodayJalali,
  toPersianDigits,
  toShamsiShort,
} from "@/lib/shamsi";
import { formatShamsiDateTime } from "@/lib/taharat";
import {
  AI_COACH_PERSONA_UPDATED_EVENT,
  AI_LAST_ARCHIVED_MONTH_KEY,
  AI_LOCKED_CONFIRM_PHRASE,
  AI_MEMORY_AUDIT_UPDATED_EVENT,
  AI_MEMORY_CATEGORY_LABELS,
  AI_MEMORY_UPDATED_EVENT,
  AI_SESSION_HANDOFF_UPDATED_EVENT,
  AI_STRICT_MODE_KEY,
  AI_INCLUDE_ALL_SUBTASKS_KEY,
  AiCoachPersona,
  AiMemoryAuditAction,
  AiMemoryAuditEntry,
  AiMemoryItem,
  AiMemoryStatus,
  AiMemoryUpdateOp,
  AiSessionHandoff,
  ApplyExternalAiPatchResult,
  ExternalAiPatchSelection,
  MAX_AI_MEMORY_ITEMS,
  ParsedExternalPatchResult,
  applyExternalAiPatch,
  buildExternalAiBriefing,
  buildMonthlyAiArchive,
  copyTextSafely,
  extractAllPatchJsonCandidates,
  fetchAiMemory,
  getCachedAiMemory,
  getCachedAiMemoryAudit,
  getCachedCoachPersona,
  getCachedSessionHandoff,
  getNoteFolderPathLabel,
  isMemoryItemLocked,
  listAvailableArchiveMonths,
  mergeExternalAiPatches,
  parseExternalAiPatch,
  parseExternalAiPatchFromObject,
  resolveBriefingNoteIds,
  saveAiMemory,
} from "@/lib/geminiAssistant";
import { APP_SETTINGS_EVENT, AppSettingsService } from "@/lib/appSettings";
import { openQuickSleepModal } from "@/components/sleep/QuickSleepModal";

const COACH_PERSONA_FIELD_LABELS: Record<keyof Omit<AiCoachPersona, "updatedAt">, string> = {
  identity: "هویت مربی",
  tone: "لحن و سبک تعامل",
  userProfile: "پروفایل و شناخت کاربر",
  coreRules: "اصول ثابت مربیگری",
};

const SESSION_HANDOFF_FIELD_LABELS: Record<keyof Omit<AiSessionHandoff, "updatedAt">, string> = {
  whereWeLeftOff: "دقیقاً کجا ماندیم",
  activePlanFocus: "تمرکز فعال برنامه",
  openAgreements: "قراردادها و تعهدات باز",
  nextSessionStart: "نقطه شروع جلسه بعدی",
};

const PRIORITY_META: Record<
  Task["priority"],
  { label: string; color: string; bg: string; border: string }
> = {
  high: {
    label: "فوری",
    color: "#f43f5e",
    bg: "rgba(244, 63, 94, 0.12)",
    border: "rgba(244, 63, 94, 0.3)",
  },
  medium: {
    label: "متوسط",
    color: "#f59e0b",
    bg: "rgba(245, 158, 11, 0.12)",
    border: "rgba(245, 158, 11, 0.3)",
  },
  low: {
    label: "کم",
    color: "#10b981",
    bg: "rgba(16, 185, 129, 0.12)",
    border: "rgba(16, 185, 129, 0.3)",
  },
};

const AUDIT_ACTION_META: Record<
  AiMemoryAuditAction,
  { label: string; className: string }
> = {
  locked_created: {
    label: "ایجاد قفل",
    className: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30",
  },
  locked_updated: {
    label: "تغییر قفل",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  },
  locked_removed: {
    label: "حذف قفل",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  },
  tamper_blocked: {
    label: "دستکاری مسدود شد",
    className: "bg-rose-500/15 text-rose-400 border-rose-500/40",
  },
};

function formatDateMoveLabel(isoDate: string): string {
  if (!isoDate) return "بدون تاریخ";
  return `${toShamsiShort(isoDate)} (${isoDate})`;
}

function getMemoryDiffBadge(
  op: AiMemoryUpdateOp,
  oldConfidence?: number
): { label: string; className: string } {
  if (op.op === "remove") {
    return {
      label: "✕ حذف",
      className: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    };
  }
  if (op.op === "merge") {
    return {
      label: "ادغام",
      className: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30",
    };
  }
  if (op.op === "add") {
    if (op.status === "confirmed") {
      return {
        label: "+ تاییدشده جدید",
        className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
      };
    }
    return {
      label: "+ حدس جدید",
      className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    };
  }
  if (op.status === "confirmed" && (oldConfidence === undefined || op.confidence >= oldConfidence)) {
    return {
      label: "✓ تاییدشده",
      className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    };
  }
  if (oldConfidence !== undefined && op.confidence > oldConfidence) {
    return {
      label: "↑ افزایش اطمینان",
      className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    };
  }
  if (oldConfidence !== undefined && op.confidence < oldConfidence) {
    return {
      label: "↓ کاهش اطمینان",
      className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    };
  }
  return {
    label: "ویرایش",
    className: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30",
  };
}

interface StagedPatchPart {
  id: string;
  rawObjs: Array<Record<string, any>>;
  summary?: string;
  countsLabel: string;
}

function getEntryLockedTargetIds(
  memEntry: ParsedExternalPatchResult["preview"]["memoryUpdates"][number],
  memoryById: Map<string, AiMemoryItem>
): string[] {
  const opItem = memEntry.item;
  if (opItem.op === "remove" || opItem.op === "update") {
    if (opItem.targetId && isMemoryItemLocked(memoryById.get(opItem.targetId))) {
      return [opItem.targetId];
    }
    return [];
  }
  if (opItem.op === "merge") {
    const ids = Array.isArray(opItem.mergeIds)
      ? opItem.mergeIds
      : opItem.targetId
        ? [opItem.targetId]
        : [];
    return ids.filter((id) => isMemoryItemLocked(memoryById.get(id)));
  }
  return [];
}

function createDefaultPatchSelection(): Required<ExternalAiPatchSelection> {
  return {
    createTasks: true,
    editTasks: true,
    deleteTasks: false,
    selectedDeleteTaskIds: [],
    rescheduleOverdue: true,
    bulkReschedule: true,
    planner: true,
    plannerPreset: true,
    formatNotes: true,
    appendNotes: true,
    createNotes: true,
    manageHabits: true,
    allowHabitDeletes: false,
    selectedDeleteHabitIds: [],
    manageSrs: true,
    allowSrsDeletes: false,
    selectedDeleteTopicIds: [],
    manageCalls: true,
    allowCallDeletes: false,
    selectedDeleteCallIds: [],
    updateMotivation: true,
    allowMotivationMemoryDeletes: false,
    selectedDeleteMemoryIds: [],
    coachPersonaUpdate: true,
    sessionHandoffUpdate: true,
    memoryUpdates: true,
    allowLockedMemoryChanges: false,
    selectedLockedMemoryIds: [],
  };
}

function buildSelectionForPreview(
  res: ParsedExternalPatchResult
): Required<ExternalAiPatchSelection> {
  const base = createDefaultPatchSelection();
  if (!res.ok) return base;
  const p = res.preview;
  return {
    ...base,
    createTasks: p.createTasks.some((x) => x.valid),
    editTasks: p.editTasks.some((x) => x.valid),
    deleteTasks: false,
    selectedDeleteTaskIds: [],
    rescheduleOverdue: p.rescheduleOverdue.some((x) => x.valid),
    bulkReschedule: p.bulkReschedules.some((x) => x.valid),
    planner: p.plannerDays.some((x) => x.valid),
    plannerPreset: Boolean(p.plannerPreset?.valid),
    formatNotes: p.formatNotes.some((x) => x.valid),
    appendNotes: p.appendNotes.some((x) => x.valid),
    createNotes: p.createNotes.some((x) => x.valid),
    manageHabits: p.manageHabits.some((x) => x.valid && x.item.op !== "delete"),
    allowHabitDeletes: false,
    selectedDeleteHabitIds: [],
    manageSrs: p.manageSrs.some((x) => x.valid && x.item.op !== "delete"),
    allowSrsDeletes: false,
    selectedDeleteTopicIds: [],
    manageCalls: p.manageCalls.some((x) => x.valid && x.item.op !== "delete"),
    allowCallDeletes: false,
    selectedDeleteCallIds: [],
    updateMotivation: Boolean(
      p.updateMotivation?.valid &&
        (p.updateMotivation.item.konkur_date ||
          p.updateMotivation.item.final_exams_date ||
          (p.updateMotivation.item.add_memories?.length ?? 0) > 0)
    ),
    allowMotivationMemoryDeletes: false,
    selectedDeleteMemoryIds: [],
    coachPersonaUpdate: Boolean(p.coachPersonaUpdate?.valid),
    sessionHandoffUpdate: Boolean(p.sessionHandoffUpdate?.valid),
    memoryUpdates: p.memoryUpdates.some((x) => x.valid && !x.isLockedTarget),
    allowLockedMemoryChanges: false,
    selectedLockedMemoryIds: [],
  };
}

function summarizeRawPatchParts(rawObjs: Array<Record<string, any>>): string {
  const merged = rawObjs.length === 1 ? rawObjs[0] : mergeExternalAiPatches(rawObjs);
  const parts: string[] = [];
  if (Array.isArray(merged.create_tasks) && merged.create_tasks.length > 0) {
    parts.push(`${toPersianDigits(merged.create_tasks.length)} تسک جدید`);
  }
  if (Array.isArray(merged.edit_tasks) && merged.edit_tasks.length > 0) {
    parts.push(`${toPersianDigits(merged.edit_tasks.length)} ویرایش تسک`);
  }
  if (Array.isArray(merged.delete_tasks) && merged.delete_tasks.length > 0) {
    parts.push(`${toPersianDigits(merged.delete_tasks.length)} حذف تسک`);
  }
  if (Array.isArray(merged.update_planner) && merged.update_planner.length > 0) {
    parts.push(`${toPersianDigits(merged.update_planner.length)} روز پلنر`);
  }
  if (merged.update_planner_preset) {
    parts.push("الگوی پلنر");
  }
  if (Array.isArray(merged.create_notes) && merged.create_notes.length > 0) {
    parts.push(`${toPersianDigits(merged.create_notes.length)} نوت جدید`);
  }
  if (Array.isArray(merged.format_notes) && merged.format_notes.length > 0) {
    parts.push(`${toPersianDigits(merged.format_notes.length)} ویرایش نوت`);
  }
  if (Array.isArray(merged.append_notes) && merged.append_notes.length > 0) {
    parts.push(`${toPersianDigits(merged.append_notes.length)} الحاق به نوت`);
  }
  if (Array.isArray(merged.manage_habits) && merged.manage_habits.length > 0) {
    parts.push(`${toPersianDigits(merged.manage_habits.length)} عادت`);
  }
  if (Array.isArray(merged.manage_srs) && merged.manage_srs.length > 0) {
    parts.push(`${toPersianDigits(merged.manage_srs.length)} مرور SRS`);
  }
  if (Array.isArray(merged.manage_calls) && merged.manage_calls.length > 0) {
    parts.push(`${toPersianDigits(merged.manage_calls.length)} تماس اجباری`);
  }
  if (merged.update_motivation) {
    parts.push("انگیزه");
  }
  if (merged.coach_persona_update && typeof merged.coach_persona_update === "object") {
    parts.push("شخصیت مربی");
  }
  if (merged.session_handoff_update && typeof merged.session_handoff_update === "object") {
    parts.push("نقطه تداوم جلسه");
  }
  if (Array.isArray(merged.memory_updates) && merged.memory_updates.length > 0) {
    parts.push(`${toPersianDigits(merged.memory_updates.length)} حافظه`);
  }
  const overdueCount = Array.isArray(merged.reschedule_overdue)
    ? merged.reschedule_overdue.length
    : merged.reschedule_overdue
      ? 1
      : 0;
  const bulkCount = Array.isArray(merged.bulk_reschedule_by_tags)
    ? merged.bulk_reschedule_by_tags.length
    : 0;
  if (overdueCount + bulkCount > 0) {
    parts.push(`${toPersianDigits(overdueCount + bulkCount)} انتقال`);
  }
  return parts.join(" · ") || "بلوک پچ";
}

export default function AiChatView() {
  const { isDark, fg, fgMuted, cardBg, cardBorder, inputBg } = useThemeStyles();

  const surfaceBg = isDark ? "#111114" : cardBg;
  const subSurfaceBg = isDark ? "rgba(255,255,255,0.025)" : "rgba(15,23,42,0.025)";

  // --- Section 1: Briefing state ---
  const [notes, setNotes] = useState<Note[]>(() => NoteStore.list());
  const [noteFolders, setNoteFolders] = useState<NoteFolder[]>(() => NoteFolderStore.list());
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>(() =>
    NoteStore.list()
      .filter((n) => n.is_pinned)
      .map((n) => n.id)
  );
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [includeSubfolders, setIncludeSubfolders] = useState<boolean>(true);
  const [explorerFolderId, setExplorerFolderId] = useState<string>(ALL_NOTES_FILTER);
  const [noteExplorerSearch, setNoteExplorerSearch] = useState<string>("");
  const [strictMode, setStrictMode] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(AI_STRICT_MODE_KEY) === "true";
  });
  const [includeAllTaskSubtasks, setIncludeAllTaskSubtasks] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(AI_INCLUDE_ALL_SUBTASKS_KEY) === "true";
  });
  const [showBriefingPreview, setShowBriefingPreview] = useState(false);
  const [briefingCopied, setBriefingCopied] = useState(false);
  const [briefingTick, setBriefingTick] = useState(0);
  const [extraColLabel, setExtraColLabel] = useState<string>(
    () => AppSettingsService.get().plannerExtraColumnLabel
  );

  // --- Section 1B: Monthly archive state ---
  const [selectedArchiveKey, setSelectedArchiveKey] = useState<string>("");
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false);
  const archiveMenuRef = useRef<HTMLDivElement | null>(null);
  const [archiveCopied, setArchiveCopied] = useState(false);
  const [lastArchivedMonth, setLastArchivedMonth] = useState<string>(() => {
    if (typeof localStorage === "undefined") return "";
    return localStorage.getItem(AI_LAST_ARCHIVED_MONTH_KEY) || "";
  });

  useEffect(() => {
    if (!archiveMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (archiveMenuRef.current && !archiveMenuRef.current.contains(event.target as Node)) {
        setArchiveMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setArchiveMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [archiveMenuOpen]);

  // --- Section 2: Patch parser, staging basket & preview state ---
  const [rawPatchText, setRawPatchText] = useState("");
  const [stagedParts, setStagedParts] = useState<StagedPatchPart[]>([]);
  const [parsedResult, setParsedResult] = useState<ParsedExternalPatchResult | null>(null);
  const [selection, setSelection] = useState<Required<ExternalAiPatchSelection>>(() =>
    createDefaultPatchSelection()
  );
  const [expandedFormatNoteDiffs, setExpandedFormatNoteDiffs] = useState<Record<number, boolean>>(
    {}
  );
  const [applyingPatch, setApplyingPatch] = useState(false);
  const [applyFeedback, setApplyFeedback] = useState<ApplyExternalAiPatchResult | null>(null);
  const [lockedConfirmPhrase, setLockedConfirmPhrase] = useState("");

  // --- Section 3: Long-term 100-line memory & continuity state ---
  const [memoryItems, setMemoryItems] = useState<AiMemoryItem[]>(() => getCachedAiMemory());
  const [coachPersona, setCoachPersona] = useState<AiCoachPersona | null>(() =>
    getCachedCoachPersona()
  );
  const [sessionHandoff, setSessionHandoff] = useState<AiSessionHandoff | null>(() =>
    getCachedSessionHandoff()
  );
  const [auditLog, setAuditLog] = useState<AiMemoryAuditEntry[]>(() => getCachedAiMemoryAudit());
  const [loadingMemory, setLoadingMemory] = useState(false);
  const [savingMemory, setSavingMemory] = useState(false);
  const [reviewCopiedId, setReviewCopiedId] = useState<string | null>(null);
  const [continuityCopiedKey, setContinuityCopiedKey] = useState<"persona" | "handoff" | null>(
    null
  );
  const [showAuditLog, setShowAuditLog] = useState(false);

  const refreshData = useCallback(() => {
    const latestNotes = NoteStore.list();
    const latestFolders = NoteFolderStore.list();
    setNotes(latestNotes);
    setNoteFolders(latestFolders);
    setSelectedNoteIds((prev) => {
      const existing = new Set(latestNotes.map((n) => n.id));
      return prev.filter((id) => existing.has(id));
    });
    setSelectedFolderIds((prev) => {
      const existing = new Set(latestFolders.map((f) => f.id));
      return prev.filter((id) => existing.has(id));
    });
    setExplorerFolderId((prev) =>
      prev !== ALL_NOTES_FILTER && !latestFolders.some((f) => f.id === prev)
        ? ALL_NOTES_FILTER
        : prev
    );
    setExtraColLabel(AppSettingsService.get().plannerExtraColumnLabel);
    setBriefingTick((t) => t + 1);
  }, []);

  const loadMemory = useCallback(async () => {
    setLoadingMemory(true);
    try {
      const items = await fetchAiMemory();
      setMemoryItems(items);
      setCoachPersona(getCachedCoachPersona());
      setSessionHandoff(getCachedSessionHandoff());
      setAuditLog(getCachedAiMemoryAudit());
    } finally {
      setLoadingMemory(false);
    }
  }, []);

  useEffect(() => {
    void loadMemory();
  }, [loadMemory]);

  useEffect(() => {
    const onMemoryUpdated = (e: Event) => {
      const detail = (e as CustomEvent<AiMemoryItem[]>).detail;
      if (Array.isArray(detail)) {
        setMemoryItems(detail);
      } else {
        setMemoryItems(getCachedAiMemory());
      }
      setAuditLog(getCachedAiMemoryAudit());
      setBriefingTick((t) => t + 1);
    };
    const onAuditUpdated = (e: Event) => {
      const detail = (e as CustomEvent<AiMemoryAuditEntry[]>).detail;
      if (Array.isArray(detail)) {
        setAuditLog(detail);
      } else {
        setAuditLog(getCachedAiMemoryAudit());
      }
      setBriefingTick((t) => t + 1);
    };
    const onCoachPersonaUpdated = (e: Event) => {
      const detail = (e as CustomEvent<AiCoachPersona | null>).detail;
      if (detail !== undefined) {
        setCoachPersona(detail);
      } else {
        setCoachPersona(getCachedCoachPersona());
      }
      setBriefingTick((t) => t + 1);
    };
    const onSessionHandoffUpdated = (e: Event) => {
      const detail = (e as CustomEvent<AiSessionHandoff | null>).detail;
      if (detail !== undefined) {
        setSessionHandoff(detail);
      } else {
        setSessionHandoff(getCachedSessionHandoff());
      }
      setBriefingTick((t) => t + 1);
    };
    const onDataChanged = () => refreshData();

    window.addEventListener(AI_MEMORY_UPDATED_EVENT, onMemoryUpdated);
    window.addEventListener(AI_MEMORY_AUDIT_UPDATED_EVENT, onAuditUpdated);
    window.addEventListener(AI_COACH_PERSONA_UPDATED_EVENT, onCoachPersonaUpdated);
    window.addEventListener(AI_SESSION_HANDOFF_UPDATED_EVENT, onSessionHandoffUpdated);
    window.addEventListener(APP_SETTINGS_EVENT, onDataChanged);
    window.addEventListener("focusflow-data-changed", onDataChanged);
    window.addEventListener("focusflow-db-synced", onDataChanged);
    window.addEventListener("tasks-updated", onDataChanged);
    return () => {
      window.removeEventListener(AI_MEMORY_UPDATED_EVENT, onMemoryUpdated);
      window.removeEventListener(AI_MEMORY_AUDIT_UPDATED_EVENT, onAuditUpdated);
      window.removeEventListener(AI_COACH_PERSONA_UPDATED_EVENT, onCoachPersonaUpdated);
      window.removeEventListener(AI_SESSION_HANDOFF_UPDATED_EVENT, onSessionHandoffUpdated);
      window.removeEventListener(APP_SETTINGS_EVENT, onDataChanged);
      window.removeEventListener("focusflow-data-changed", onDataChanged);
      window.removeEventListener("focusflow-db-synced", onDataChanged);
      window.removeEventListener("tasks-updated", onDataChanged);
    };
  }, [refreshData]);

  const handleToggleStrictMode = () => {
    setStrictMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AI_STRICT_MODE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const handleToggleIncludeAllTaskSubtasks = () => {
    setIncludeAllTaskSubtasks((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AI_INCLUDE_ALL_SUBTASKS_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleNoteSelection = (noteId: string) => {
    setSelectedNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  };

  const toggleFolderSelection = (folderId: string) => {
    setSelectedFolderIds((prev) =>
      prev.includes(folderId) ? prev.filter((id) => id !== folderId) : [...prev, folderId]
    );
  };

  const selectPinnedNotes = () => {
    setSelectedFolderIds([]);
    setSelectedNoteIds(notes.filter((n) => n.is_pinned).map((n) => n.id));
  };

  const selectAllNotes = () => {
    setSelectedFolderIds([]);
    setSelectedNoteIds(notes.map((n) => n.id));
  };

  const clearSelectedNotes = () => {
    setSelectedFolderIds([]);
    setSelectedNoteIds([]);
  };

  const folderById = useMemo(
    () => new Map(noteFolders.map((f) => [f.id, f])),
    [noteFolders]
  );

  const noteById = useMemo(
    () => new Map(notes.map((n) => [n.id, n])),
    [notes]
  );

  const directFolderCounts = useMemo(
    () => getFolderDirectItemCounts(notes, noteFolders),
    [notes, noteFolders]
  );

  const folderResolvedNoteCountMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of noteFolders) {
      const targetIds = new Set<string>([
        f.id,
        ...(includeSubfolders ? getFolderDescendantIds(f.id, noteFolders) : []),
      ]);
      let count = 0;
      for (const n of notes) {
        const rfid = resolveNoteFolderId(n, noteFolders);
        if (rfid && targetIds.has(rfid)) count += 1;
      }
      counts.set(f.id, count);
    }
    return counts;
  }, [noteFolders, notes, includeSubfolders]);

  const { resolvedNoteIds, folderMatchedNoteIds } = useMemo(
    () =>
      resolveBriefingNoteIds({
        notes,
        folders: noteFolders,
        selectedNoteIds,
        selectedFolderIds,
        includeSubfolders,
      }),
    [notes, noteFolders, selectedNoteIds, selectedFolderIds, includeSubfolders]
  );

  const coveredByAncestorFolderIds = useMemo(() => {
    const covered = new Set<string>();
    if (!includeSubfolders) return covered;
    for (const fid of selectedFolderIds) {
      for (const descId of getFolderDescendantIds(fid, noteFolders)) {
        covered.add(descId);
      }
    }
    return covered;
  }, [selectedFolderIds, noteFolders, includeSubfolders]);

  const selectedFoldersList = useMemo(
    () =>
      selectedFolderIds
        .map((id) => folderById.get(id))
        .filter((f): f is NoteFolder => Boolean(f)),
    [selectedFolderIds, folderById]
  );

  const selectedNotesList = useMemo(
    () =>
      selectedNoteIds
        .map((id) => noteById.get(id))
        .filter((n): n is Note => Boolean(n)),
    [selectedNoteIds, noteById]
  );

  const currentExplorerFolder =
    explorerFolderId !== ALL_NOTES_FILTER ? folderById.get(explorerFolderId) || null : null;

  const breadcrumbFolders = useMemo(() => {
    if (!currentExplorerFolder) return [];
    const ancestors = getFolderAncestorIds(currentExplorerFolder.id, noteFolders)
      .map((id) => folderById.get(id))
      .filter((f): f is NoteFolder => Boolean(f));
    return [...ancestors, currentExplorerFolder];
  }, [currentExplorerFolder, noteFolders, folderById]);

  const normalizedExplorerSearch = noteExplorerSearch.trim().toLowerCase();
  const isSearchingExplorer = normalizedExplorerSearch.length > 0;

  const visibleExplorerFolders = useMemo(() => {
    if (isSearchingExplorer) {
      return sortFoldersPinnedFirst(
        noteFolders.filter((f) => {
          const pathStr = getFolderPathNames(f.id, noteFolders).join(" / ").toLowerCase();
          return (
            f.name.toLowerCase().includes(normalizedExplorerSearch) ||
            pathStr.includes(normalizedExplorerSearch)
          );
        })
      );
    }
    return explorerFolderId === ALL_NOTES_FILTER
      ? getChildFolders(null, noteFolders)
      : getChildFolders(explorerFolderId, noteFolders);
  }, [isSearchingExplorer, noteFolders, normalizedExplorerSearch, explorerFolderId]);

  const visibleExplorerNotes = useMemo(() => {
    const base = isSearchingExplorer
      ? notes.filter((n) => {
          const folderPath = getNoteFolderPathLabel(n, noteFolders).toLowerCase();
          return (
            (n.title || "").toLowerCase().includes(normalizedExplorerSearch) ||
            (n.content || "").toLowerCase().includes(normalizedExplorerSearch) ||
            folderPath.includes(normalizedExplorerSearch)
          );
        })
      : filterNotesByFolder(notes, explorerFolderId, noteFolders);

    return [...base].sort((a, b) => {
      if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) {
        return a.is_pinned ? -1 : 1;
      }
      return (b.updated_at || 0) - (a.updated_at || 0);
    });
  }, [isSearchingExplorer, notes, noteFolders, normalizedExplorerSearch, explorerFolderId]);

  const briefingText = useMemo(() => {
    void briefingTick;
    void memoryItems;
    void coachPersona;
    void sessionHandoff;
    void auditLog;
    void notes;
    void noteFolders;
    void extraColLabel;
    return buildExternalAiBriefing({
      selectedNoteIds,
      selectedFolderIds,
      includeSubfolders,
      strictMode,
      includeAllTaskSubtasks,
    });
  }, [
    selectedNoteIds,
    selectedFolderIds,
    includeSubfolders,
    strictMode,
    includeAllTaskSubtasks,
    briefingTick,
    memoryItems,
    coachPersona,
    sessionHandoff,
    auditLog,
    notes,
    noteFolders,
    extraColLabel,
  ]);

  const memoryById = useMemo(
    () => new Map(memoryItems.map((m) => [m.id, m])),
    [memoryItems]
  );

  const habitsById = useMemo(() => {
    void briefingTick;
    void parsedResult;
    return new Map(HabitStore.list().map((h) => [h.id, h]));
  }, [briefingTick, parsedResult]);

  const briefingSizeKb = useMemo(() => {
    const bytes = new Blob([briefingText]).size;
    return Math.max(1, Math.round((bytes / 1024) * 10) / 10);
  }, [briefingText]);

  const handleCopyBriefing = async () => {
    const ok = await copyTextSafely(briefingText);
    if (ok) {
      setBriefingCopied(true);
      setTimeout(() => setBriefingCopied(false), 2500);
    }
  };

  const handleDownloadBriefing = () => {
    const blob = new Blob([briefingText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focusflow-ai-briefing-${getGregorianToday()}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // --- Section 1B: Monthly archive memos & handlers ---
  const archiveMonths = useMemo(() => {
    void briefingTick;
    return listAvailableArchiveMonths();
  }, [briefingTick]);

  const { prevMonthKey, curMonthKey } = useMemo(() => {
    void briefingTick;
    const [curJy, curJm] = getTodayJalali();
    const prevJy = curJm === 1 ? curJy - 1 : curJy;
    const prevJm = curJm === 1 ? 12 : curJm - 1;
    return {
      prevMonthKey: `${prevJy}-${String(prevJm).padStart(2, "0")}`,
      curMonthKey: `${curJy}-${String(curJm).padStart(2, "0")}`,
    };
  }, [briefingTick]);

  useEffect(() => {
    if (archiveMonths.length === 0) {
      if (selectedArchiveKey) setSelectedArchiveKey("");
      return;
    }
    if (selectedArchiveKey && archiveMonths.some((m) => m.key === selectedArchiveKey)) {
      return;
    }
    const preferred =
      archiveMonths.find((m) => m.key === prevMonthKey) ||
      archiveMonths.find((m) => m.key === curMonthKey) ||
      archiveMonths[0];
    setSelectedArchiveKey(preferred.key);
  }, [archiveMonths, prevMonthKey, curMonthKey, selectedArchiveKey]);

  const selectedArchiveOption = useMemo(
    () => archiveMonths.find((m) => m.key === selectedArchiveKey) || null,
    [archiveMonths, selectedArchiveKey]
  );

  const monthlyArchiveText = useMemo(() => {
    void briefingTick;
    if (!selectedArchiveOption) return "";
    return buildMonthlyAiArchive(selectedArchiveOption.jy, selectedArchiveOption.jm);
  }, [selectedArchiveOption, briefingTick]);

  const archiveSizeKb = useMemo(() => {
    if (!monthlyArchiveText) return 0;
    const bytes = new Blob([monthlyArchiveText]).size;
    return Math.max(0.1, Math.round((bytes / 1024) * 10) / 10);
  }, [monthlyArchiveText]);

  const prevMonthNeedsArchive = useMemo(
    () =>
      archiveMonths.some((m) => m.key === prevMonthKey) &&
      lastArchivedMonth !== prevMonthKey,
    [archiveMonths, prevMonthKey, lastArchivedMonth]
  );

  const lastArchivedMonthLabel = useMemo(() => {
    if (!lastArchivedMonth) return "";
    const found = archiveMonths.find((m) => m.key === lastArchivedMonth);
    if (found) return found.label;
    const [yStr, mStr] = lastArchivedMonth.split("-");
    const jy = Number(yStr);
    const jm = Number(mStr);
    if (jy && jm >= 1 && jm <= 12) {
      return `${MONTH_NAMES[jm - 1]} ${toPersianDigits(jy)}`;
    }
    return lastArchivedMonth;
  }, [lastArchivedMonth, archiveMonths]);

  const markMonthArchived = (monthKey: string) => {
    setLastArchivedMonth(monthKey);
    try {
      localStorage.setItem(AI_LAST_ARCHIVED_MONTH_KEY, monthKey);
    } catch {
      // ignore storage errors
    }
  };

  const handleCopyMonthlyArchive = async () => {
    if (!monthlyArchiveText || !selectedArchiveOption) return;
    const ok = await copyTextSafely(monthlyArchiveText);
    if (ok) {
      markMonthArchived(selectedArchiveOption.key);
      setArchiveCopied(true);
      setTimeout(() => setArchiveCopied(false), 2500);
    }
  };

  const handleDownloadMonthlyArchive = () => {
    if (!monthlyArchiveText || !selectedArchiveOption) return;
    const blob = new Blob([monthlyArchiveText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focusflow-archive-${selectedArchiveOption.key}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    markMonthArchived(selectedArchiveOption.key);
  };

  // --- Section 2 handlers ---
  const applyStagedPartsPreview = (parts: StagedPatchPart[]) => {
    setLockedConfirmPhrase("");
    if (parts.length === 0) {
      setParsedResult(null);
      setSelection(createDefaultPatchSelection());
      setExpandedFormatNoteDiffs({});
      return;
    }
    const allRawObjs = parts.flatMap((p) => p.rawObjs);
    const mergedObj = allRawObjs.length === 1 ? allRawObjs[0] : mergeExternalAiPatches(allRawObjs);
    const res = parseExternalAiPatchFromObject(mergedObj);
    setParsedResult(res);
    setSelection(buildSelectionForPreview(res));
    setExpandedFormatNoteDiffs({});
  };

  const handleStagePatch = () => {
    setApplyFeedback(null);
    setLockedConfirmPhrase("");
    const check = parseExternalAiPatch(rawPatchText);
    if (!check.ok) {
      setParsedResult(check);
      return;
    }
    const candidates = extractAllPatchJsonCandidates(rawPatchText);
    if (candidates.length === 0) {
      setParsedResult(check);
      return;
    }
    const newPart: StagedPatchPart = {
      id: `stage_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      rawObjs: candidates,
      summary: check.patch?.summary,
      countsLabel: summarizeRawPatchParts(candidates),
    };
    const nextParts = [...stagedParts, newPart];
    setStagedParts(nextParts);
    setRawPatchText("");
    applyStagedPartsPreview(nextParts);
  };

  const handleRemoveStagedPart = (partId: string) => {
    const nextParts = stagedParts.filter((p) => p.id !== partId);
    setStagedParts(nextParts);
    applyStagedPartsPreview(nextParts);
  };

  const handleClearStagedParts = () => {
    setStagedParts([]);
    setLockedConfirmPhrase("");
    if (rawPatchText.trim()) {
      const res = parseExternalAiPatch(rawPatchText);
      setParsedResult(res);
      setSelection(buildSelectionForPreview(res));
      setExpandedFormatNoteDiffs({});
    } else {
      setParsedResult(null);
      setSelection(createDefaultPatchSelection());
      setExpandedFormatNoteDiffs({});
    }
  };

  const handleParsePatch = () => {
    setApplyFeedback(null);
    setLockedConfirmPhrase("");
    if (stagedParts.length > 0) {
      if (rawPatchText.trim()) {
        const check = parseExternalAiPatch(rawPatchText);
        if (!check.ok) {
          setParsedResult(check);
          return;
        }
        const candidates = extractAllPatchJsonCandidates(rawPatchText);
        if (candidates.length > 0) {
          const newPart: StagedPatchPart = {
            id: `stage_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            rawObjs: candidates,
            summary: check.patch?.summary,
            countsLabel: summarizeRawPatchParts(candidates),
          };
          const nextParts = [...stagedParts, newPart];
          setStagedParts(nextParts);
          setRawPatchText("");
          applyStagedPartsPreview(nextParts);
          return;
        }
      }
      applyStagedPartsPreview(stagedParts);
      return;
    }

    const res = parseExternalAiPatch(rawPatchText);
    setParsedResult(res);
    setSelection(buildSelectionForPreview(res));
    setExpandedFormatNoteDiffs({});
  };

  const handleCancelPatch = () => {
    setParsedResult(null);
    setStagedParts([]);
    setRawPatchText("");
    setApplyFeedback(null);
    setLockedConfirmPhrase("");
    setSelection(createDefaultPatchSelection());
    setExpandedFormatNoteDiffs({});
  };

  const hasAnySelectedPatchSection = useMemo(() => {
    if (!parsedResult?.ok) return false;
    const p = parsedResult.preview;
    const hasHabitEdit = p.manageHabits.some((x) => x.valid && x.item.op !== "delete");
    const hasHabitDelete =
      selection.allowHabitDeletes &&
      p.manageHabits.some(
        (x) =>
          x.valid &&
          x.item.op === "delete" &&
          !x.isSystemProtected &&
          Boolean(x.item.habitId && selection.selectedDeleteHabitIds.includes(x.item.habitId))
      );
    const hasSrsEdit = p.manageSrs.some((x) => x.valid && x.item.op !== "delete");
    const hasSrsDelete =
      selection.allowSrsDeletes &&
      p.manageSrs.some(
        (x) =>
          x.valid &&
          x.item.op === "delete" &&
          Boolean(x.item.topicId && selection.selectedDeleteTopicIds.includes(x.item.topicId))
      );
    const hasCallEdit = p.manageCalls.some((x) => x.valid && x.item.op !== "delete");
    const hasCallDelete =
      selection.allowCallDeletes &&
      p.manageCalls.some(
        (x) =>
          x.valid &&
          x.item.op === "delete" &&
          Boolean(x.item.callId && selection.selectedDeleteCallIds.includes(x.item.callId))
      );
    const hasMotEdit = Boolean(
      p.updateMotivation?.valid &&
        (p.updateMotivation.item.konkur_date ||
          p.updateMotivation.item.final_exams_date ||
          (p.updateMotivation.item.add_memories?.length ?? 0) > 0)
    );
    const hasMotDelete =
      selection.allowMotivationMemoryDeletes &&
      Boolean(
        p.updateMotivation?.deleteMemoriesInfo.some(
          (m) => m.found && selection.selectedDeleteMemoryIds.includes(m.id)
        )
      );
    const hasUnlockedMemoryUpdates =
      selection.memoryUpdates && p.memoryUpdates.some((x) => x.valid && !x.isLockedTarget);
    const hasLockedMemoryUpdates =
      selection.allowLockedMemoryChanges &&
      selection.selectedLockedMemoryIds.length > 0 &&
      p.memoryUpdates.some((x) => {
        if (!x.valid || !x.isLockedTarget) return false;
        const ids = getEntryLockedTargetIds(x, memoryById);
        return ids.length > 0 && ids.every((id) => selection.selectedLockedMemoryIds.includes(id));
      });

    return (
      (selection.createTasks && p.createTasks.some((x) => x.valid)) ||
      (selection.editTasks && p.editTasks.some((x) => x.valid)) ||
      (selection.deleteTasks &&
        p.deleteTasks.some(
          (x) => x.valid && selection.selectedDeleteTaskIds.includes(x.item.taskId)
        )) ||
      (selection.rescheduleOverdue && p.rescheduleOverdue.some((x) => x.valid)) ||
      (selection.bulkReschedule && p.bulkReschedules.some((x) => x.valid)) ||
      (selection.planner && p.plannerDays.some((x) => x.valid)) ||
      (selection.plannerPreset && Boolean(p.plannerPreset?.valid)) ||
      (selection.formatNotes && p.formatNotes.some((x) => x.valid)) ||
      (selection.appendNotes && p.appendNotes.some((x) => x.valid)) ||
      (selection.createNotes && p.createNotes.some((x) => x.valid)) ||
      (selection.manageHabits && hasHabitEdit) ||
      hasHabitDelete ||
      (selection.manageSrs && hasSrsEdit) ||
      hasSrsDelete ||
      (selection.manageCalls && hasCallEdit) ||
      hasCallDelete ||
      (selection.updateMotivation && hasMotEdit) ||
      hasMotDelete ||
      (selection.coachPersonaUpdate && Boolean(p.coachPersonaUpdate?.valid)) ||
      (selection.sessionHandoffUpdate && Boolean(p.sessionHandoffUpdate?.valid)) ||
      hasUnlockedMemoryUpdates ||
      hasLockedMemoryUpdates
    );
  }, [parsedResult, selection, memoryById]);

  const requiresLockedConfirmPhrase =
    selection.allowLockedMemoryChanges && selection.selectedLockedMemoryIds.length > 0;
  const isLockedConfirmPhraseValid =
    !requiresLockedConfirmPhrase || lockedConfirmPhrase.trim() === AI_LOCKED_CONFIRM_PHRASE;

  const handleApplyPatch = async () => {
    if (
      !parsedResult?.ok ||
      !parsedResult.patch ||
      applyingPatch ||
      !hasAnySelectedPatchSection ||
      !isLockedConfirmPhraseValid
    ) {
      return;
    }
    setApplyingPatch(true);
    try {
      const result = await applyExternalAiPatch(parsedResult.patch, selection);
      setApplyFeedback(result);
      setParsedResult(null);
      setStagedParts([]);
      setRawPatchText("");
      setLockedConfirmPhrase("");
      setSelection(createDefaultPatchSelection());
      setExpandedFormatNoteDiffs({});
      refreshData();
      setMemoryItems(getCachedAiMemory());
      setCoachPersona(getCachedCoachPersona());
      setSessionHandoff(getCachedSessionHandoff());
      setAuditLog(getCachedAiMemoryAudit());
    } finally {
      setApplyingPatch(false);
    }
  };

  // --- Section 3 handlers ---
  const handleConfirmMemoryItem = async (id: string) => {
    if (savingMemory) return;
    const target = memoryById.get(id);
    if (!target || isMemoryItemLocked(target)) return;
    setSavingMemory(true);
    try {
      const next = memoryItems.map((item) =>
        item.id === id
          ? {
              ...item,
              status: "confirmed" as AiMemoryStatus,
              confidence: 10,
              updatedAt: Date.now(),
            }
          : item
      );
      const updated = await saveAiMemory(next);
      setMemoryItems(updated);
    } finally {
      setSavingMemory(false);
    }
  };

  const handleCopyAiReviewRequest = async (item: AiMemoryItem) => {
    const isLocked = isMemoryItemLocked(item);
    const promptText = isLocked
      ? `درخواست بازبینی قانون قفل‌شده ضدتقلب [targetId=${item.id}]:\nمتن فعلی: «${item.text}»\nدسته‌بندی: ${AI_MEMORY_CATEGORY_LABELS[item.category]} | وضعیت: قفل‌شده ضدتقلب\n\nاگر معتقدی این قانون بر اثر خطای انسانی یا سوءتفاهم ثبت شده و باید اصلاح یا حذف شود، طبق پروتکل بازجویی چندمرحله‌ای من را بررسی کن و بدون مدرک قطعی پچ نده.`
      : `درخواست بررسی و اصلاح یا حذف نکته حافظه [targetId=${item.id}]:\nمتن فعلی: «${item.text}»\nدسته‌بندی: ${AI_MEMORY_CATEGORY_LABELS[item.category]} | اطمینان: ${toPersianDigits(item.confidence)}/۱۰\n\nلطفاً بررسی کن که آیا این نکته هنوز دقیق است یا باید با یک پچ focusflow_patch_v2 (memory_updates) ویرایش یا حذف شود.`;
    const ok = await copyTextSafely(promptText);
    if (ok) {
      setReviewCopiedId(item.id);
      setTimeout(() => {
        setReviewCopiedId((prev) => (prev === item.id ? null : prev));
      }, 2200);
    }
  };

  const handleCopyContinuityReview = async (target: "persona" | "handoff") => {
    const promptText =
      target === "persona"
        ? [
            "درخواست بازبینی و تکمیل شخصیت ثابت مربی و پروفایل کاربر (coachPersona):",
            coachPersona
              ? [
                  `هویت مربی: ${coachPersona.identity || "(خالی)"}`,
                  `لحن و سبک تعامل: ${coachPersona.tone || "(خالی)"}`,
                  `پروفایل و شناخت کاربر: ${coachPersona.userProfile || "(خالی)"}`,
                  `اصول ثابت مربیگری: ${coachPersona.coreRules || "(خالی)"}`,
                ].join("\n")
              : "وضعیت فعلی: هنوز شخصیت ثابت مربی در حافظه ثبت نشده است.",
            "",
            "اگر لازم است این شخصیت یا شناخت کاربر دقیق‌تر و غنی‌تر شود تا چت‌های بعدی حس تداوم کامل داشته باشند، تغییرات را با بخش coach_persona_update در قالب focusflow_patch_v2 صادر کن.",
          ].join("\n")
        : [
            "درخواست بازبینی نقطه ادامه جلسه قبل (sessionHandoff):",
            sessionHandoff
              ? [
                  `دقیقاً کجا ماندیم: ${sessionHandoff.whereWeLeftOff || "(خالی)"}`,
                  `تمرکز فعال برنامه: ${sessionHandoff.activePlanFocus || "(خالی)"}`,
                  `قراردادها و تعهدات باز: ${sessionHandoff.openAgreements || "(خالی)"}`,
                  `نقطه شروع جلسه بعدی: ${sessionHandoff.nextSessionStart || "(خالی)"}`,
                ].join("\n")
              : "وضعیت فعلی: هنوز نقطه تداوم جلسه ثبت نشده است.",
            "",
            "لطفاً وضعیت فعلی را بررسی کن و در صورت نیاز با بخش session_handoff_update در قالب focusflow_patch_v2 به‌روزرسانی دقیق ارائه بده.",
          ].join("\n");

    const ok = await copyTextSafely(promptText);
    if (ok) {
      setContinuityCopiedKey(target);
      setTimeout(() => {
        setContinuityCopiedKey((prev) => (prev === target ? null : prev));
      }, 2200);
    }
  };

  return (
    <div dir="rtl" className="space-y-5 pb-10">
      <h1 className="sr-only">تحلیل و پچ AI Studio</h1>

      {/* ================================================================= */}
      {/* بخش ۱: خروجی تحلیلی سه‌مقیاسه برای Google AI Studio              */}
      {/* ================================================================= */}
      <section
        className="rounded-2xl border p-4 sm:p-5 space-y-4"
        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-bold flex items-center gap-2" style={{ color: fg }}>
              <FileSpreadsheet className="h-4.5 w-4.5 text-indigo-400 shrink-0" />
              <span>خروجی تحلیلی برای AI Studio</span>
            </h2>
            <p className="text-xs leading-relaxed" style={{ color: fgMuted }}>
              کارنامه رفتاری ۳۰ روز اخیر، ماتریس ماه جاری عادت‌ها، همه تسک‌های باز و زمان ساب‌تسک‌ها، پلنر ۳ روزه و الگوی فعال، یادداشت‌ها و حافظه ۱۰۰ خطی را با قرارداد پچ نسخه ۲ تولید می‌کند.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openQuickSleepModal({ tab: "quick" })}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium hover:bg-indigo-500/10 transition-colors cursor-pointer"
              style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fg }}
              title="ثبت سریع خواب و ایمپورت CSV / Automate"
            >
              <Moon className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
              <span>ثبت / ایمپورت خواب</span>
            </button>

            <div
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-mono tabular-nums shrink-0"
              style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fgMuted }}
            >
              <span>حجم بریف:</span>
              <span className="font-bold" style={{ color: fg }}>
                ~{toPersianDigits(briefingSizeKb)} کیلوبایت
              </span>
            </div>
          </div>
        </div>

        {/* Strict advisor mode switch */}
        <div
          className="rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3"
          style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span>حالت مشاور سخت‌گیر</span>
            </div>
            <p className="text-[11px]" style={{ color: fgMuted }}>
              در حالت سخت‌گیر، هوش مصنوعی به بهانه‌ها، قول‌های عمل‌نشده و تعویق‌ها بدون تعارف استناد می‌کند.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={strictMode}
            onClick={handleToggleStrictMode}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              strictMode
                ? "bg-amber-500/15 border-amber-500/45 text-amber-400"
                : "hover:bg-white/5"
            }`}
            style={strictMode ? undefined : { borderColor: cardBorder, color: fgMuted }}
          >
            <span
              className={`h-2 w-2 rounded-full ${strictMode ? "bg-amber-400" : "bg-zinc-500"}`}
            />
            <span>{strictMode ? "فعال" : "خاموش"}</span>
          </button>
        </div>

        {/* Include all open task subtasks switch */}
        <div
          className="rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3"
          style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
              <ListChecks className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
              <span>نمایش ساب‌تسک همه تسک‌های باز</span>
            </div>
            <p className="text-[11px]" style={{ color: fgMuted }}>
              در حالت پیش‌فرض فقط ۲۰ تسک اول با جزئیات ساب‌تسک ارسال می‌شوند؛ با فعال کردن این گزینه ساب‌تسک تمام تسک‌های باز در بریف قرار می‌گیرد.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={includeAllTaskSubtasks}
            onClick={handleToggleIncludeAllTaskSubtasks}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              includeAllTaskSubtasks
                ? "bg-indigo-500/15 border-indigo-500/45 text-indigo-400"
                : "hover:bg-white/5"
            }`}
            style={includeAllTaskSubtasks ? undefined : { borderColor: cardBorder, color: fgMuted }}
          >
            <span
              className={`h-2 w-2 rounded-full ${includeAllTaskSubtasks ? "bg-indigo-400" : "bg-zinc-500"}`}
            />
            <span>{includeAllTaskSubtasks ? "فعال" : "خاموش"}</span>
          </button>
        </div>

        {/* Folder & Note interactive selection explorer */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
              <Notebook className="h-3.5 w-3.5 text-indigo-400" />
              <span>
                انتخاب پوشه‌ها و یادداشت‌ها برای ارسال ({toPersianDigits(resolvedNoteIds.length)} از{" "}
                {toPersianDigits(notes.length)} یادداشت در بریف)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                role="switch"
                aria-checked={includeSubfolders}
                onClick={() => setIncludeSubfolders((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  includeSubfolders
                    ? "bg-indigo-500/15 border-indigo-500/45 text-indigo-400"
                    : "hover:bg-white/5"
                }`}
                style={includeSubfolders ? undefined : { borderColor: cardBorder, color: fgMuted }}
                title="وقتی فعال باشد، با انتخاب هر پوشه همه زیرپوشه‌های آن هم در بریف قرار می‌گیرند"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    includeSubfolders ? "bg-indigo-400" : "bg-zinc-500"
                  }`}
                />
                <span>شامل زیرپوشه‌ها</span>
              </button>
              <button
                type="button"
                onClick={selectPinnedNotes}
                className="rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                فقط پین‌شده‌ها
              </button>
              <button
                type="button"
                onClick={selectAllNotes}
                className="rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                همه
              </button>
              <button
                type="button"
                onClick={clearSelectedNotes}
                className="rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                هیچکدام
              </button>
            </div>
          </div>

          {/* Top Selected Items Tray */}
          <div
            className="rounded-xl border p-2.5 space-y-2"
            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-bold flex items-center gap-1.5" style={{ color: fg }}>
                <Layers className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                <span>موارد انتخاب‌شده (با درج مسیر پوشه)</span>
              </span>
              <span className="font-mono tabular-nums" style={{ color: fgMuted }}>
                {toPersianDigits(selectedFoldersList.length)} پوشه ·{" "}
                {toPersianDigits(selectedNotesList.length)} فایل · جمع{" "}
                {toPersianDigits(resolvedNoteIds.length)} نوت در خروجی
              </span>
            </div>

            {selectedFoldersList.length === 0 && selectedNotesList.length === 0 ? (
              <div className="text-[11px]" style={{ color: fgMuted }}>
                هنوز پوشه یا یادداشتی انتخاب نشده است (بریف بدون متن کامل یادداشت ساخته می‌شود).
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-0.5">
                {selectedFoldersList.map((folder) => {
                  const folderPath = getFolderPathNames(folder.id, noteFolders).join(" / ");
                  const resolvedCount = folderResolvedNoteCountMap.get(folder.id) ?? 0;
                  return (
                    <div
                      key={`sel-folder-${folder.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border bg-indigo-500/10 border-indigo-500/35 px-2 py-1 text-[11px] max-w-full"
                    >
                      <Folder className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                      <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold truncate max-w-[140px]" style={{ color: fg }}>
                          {folder.name}
                        </span>
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded border truncate max-w-[200px]"
                          style={{
                            borderColor: cardBorder,
                            backgroundColor: isDark ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.65)",
                            color: fgMuted,
                          }}
                          title={`مسیر پوشه: ${folderPath}`}
                        >
                          پوشه: {folderPath}
                        </span>
                        <span
                          className="text-[10px] font-mono tabular-nums text-indigo-400 shrink-0"
                          title={
                            includeSubfolders
                              ? "تعداد کل یادداشت‌های این پوشه و زیرپوشه‌ها"
                              : "تعداد یادداشت‌های مستقیم این پوشه"
                          }
                        >
                          ({toPersianDigits(resolvedCount)} نوت
                          {includeSubfolders ? " + زیرپوشه" : ""})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleFolderSelection(folder.id)}
                        aria-label={`لغو انتخاب پوشه ${folder.name}`}
                        className="p-0.5 rounded hover:bg-rose-500/20 text-zinc-400 hover:text-rose-400 transition-colors cursor-pointer shrink-0"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}

                {selectedNotesList.map((note) => {
                  const folderPath = getNoteFolderPathLabel(note, noteFolders);
                  return (
                    <div
                      key={`sel-note-${note.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border bg-indigo-500/10 border-indigo-500/35 px-2 py-1 text-[11px] max-w-full"
                    >
                      {note.is_pinned ? (
                        <Pin className="h-3 w-3 text-amber-400 fill-amber-400 shrink-0" />
                      ) : (
                        <Notebook className="h-3 w-3 text-indigo-400 shrink-0" />
                      )}
                      <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold truncate max-w-[150px]" style={{ color: fg }}>
                          {note.title || "بدون عنوان"}
                        </span>
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded border truncate max-w-[200px]"
                          style={{
                            borderColor: cardBorder,
                            backgroundColor: isDark ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.65)",
                            color: fgMuted,
                          }}
                          title={`پوشه: ${folderPath}`}
                        >
                          پوشه: {folderPath}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleNoteSelection(note.id)}
                        aria-label={`لغو انتخاب یادداشت ${note.title || "بدون عنوان"}`}
                        className="p-0.5 rounded hover:bg-rose-500/20 text-zinc-400 hover:text-rose-400 transition-colors cursor-pointer shrink-0"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Interactive Mini-Explorer */}
          <div
            className="rounded-xl border overflow-hidden"
            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
          >
            {/* Breadcrumb & Search Toolbar */}
            <div
              className="border-b px-3 py-2 flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: cardBorder }}
            >
              <nav
                aria-label="مسیر پوشه‌های یادداشت"
                className="flex items-center gap-1 text-[11px] overflow-x-auto min-w-0 flex-1 py-0.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    setExplorerFolderId(ALL_NOTES_FILTER);
                    setNoteExplorerSearch("");
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors cursor-pointer shrink-0 ${
                    explorerFolderId === ALL_NOTES_FILTER && !isSearchingExplorer
                      ? "bg-indigo-500/15 text-indigo-400 font-bold"
                      : "hover:bg-white/5"
                  }`}
                  style={
                    explorerFolderId === ALL_NOTES_FILTER && !isSearchingExplorer
                      ? undefined
                      : { color: fgMuted }
                  }
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                  <span>همه یادداشت‌ها</span>
                </button>

                {breadcrumbFolders.map((crumb, index) => {
                  const isLast = index === breadcrumbFolders.length - 1 && !isSearchingExplorer;
                  return (
                    <div key={crumb.id} className="inline-flex items-center gap-1 shrink-0">
                      <ChevronLeft className="h-3 w-3 opacity-50" style={{ color: fgMuted }} />
                      <button
                        type="button"
                        onClick={() => {
                          setExplorerFolderId(crumb.id);
                          setNoteExplorerSearch("");
                        }}
                        className={`rounded-md px-2 py-1 transition-colors cursor-pointer truncate max-w-[140px] ${
                          isLast
                            ? "bg-indigo-500/15 text-indigo-400 font-bold"
                            : "hover:bg-white/5"
                        }`}
                        style={isLast ? undefined : { color: fgMuted }}
                      >
                        {crumb.name}
                      </button>
                    </div>
                  );
                })}

                {isSearchingExplorer && (
                  <div className="inline-flex items-center gap-1 shrink-0">
                    <ChevronLeft className="h-3 w-3 opacity-50" style={{ color: fgMuted }} />
                    <span className="rounded-md px-2 py-1 bg-indigo-500/15 text-indigo-400 font-semibold">
                      نتایج جستجو
                    </span>
                  </div>
                )}
              </nav>

              <div className="flex items-center gap-1.5 w-full sm:w-auto">
                {currentExplorerFolder && !isSearchingExplorer && (
                  <button
                    type="button"
                    onClick={() => {
                      const parentIdx = breadcrumbFolders.length - 2;
                      setExplorerFolderId(
                        parentIdx >= 0 ? breadcrumbFolders[parentIdx].id : ALL_NOTES_FILTER
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                    style={{ borderColor: cardBorder, color: fgMuted }}
                  >
                    <ChevronRight className="h-3 w-3" />
                    <span>بازگشت</span>
                  </button>
                )}

                <div className="relative flex-1 sm:w-52">
                  <Search
                    className="h-3.5 w-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ color: fgMuted }}
                  />
                  <input
                    type="text"
                    value={noteExplorerSearch}
                    onChange={(e) => setNoteExplorerSearch(e.target.value)}
                    placeholder="جستجوی پوشه یا یادداشت..."
                    className="w-full rounded-lg border pr-8 pl-7 py-1 text-[11px] focus:outline-none focus:border-indigo-500"
                    style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
                  />
                  {noteExplorerSearch && (
                    <button
                      type="button"
                      onClick={() => setNoteExplorerSearch("")}
                      aria-label="پاک کردن جستجو"
                      className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Explorer Content: Folders First, Notes Below */}
            <div className="p-2.5 space-y-3 max-h-72 overflow-y-auto">
              {visibleExplorerFolders.length === 0 && visibleExplorerNotes.length === 0 ? (
                <div className="px-2 py-4 text-center text-xs" style={{ color: fgMuted }}>
                  {isSearchingExplorer
                    ? "هیچ پوشه یا یادداشتی با این عبارت پیدا نشد."
                    : notes.length === 0 && noteFolders.length === 0
                      ? "هنوز پوشه یا یادداشتی ثبت نشده است."
                      : "این پوشه خالی است."}
                </div>
              ) : (
                <>
                  {visibleExplorerFolders.length > 0 && (
                    <div className="space-y-1.5">
                      <div
                        className="text-[11px] font-semibold flex items-center justify-between px-0.5"
                        style={{ color: fgMuted }}
                      >
                        <span>
                          پوشه‌ها ({toPersianDigits(visibleExplorerFolders.length)})
                        </span>
                        <span className="text-[10px]">
                          تیک برای انتخاب کل پوشه · کلیک برای ورود
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {visibleExplorerFolders.map((folder) => {
                          const isDirectlySelected = selectedFolderIds.includes(folder.id);
                          const isCoveredByParent =
                            !isDirectlySelected && coveredByAncestorFolderIds.has(folder.id);
                          const counts = directFolderCounts.byFolder[folder.id] ?? {
                            notes: 0,
                            subfolders: 0,
                            total: 0,
                          };
                          const totalRecursiveNotes =
                            folderResolvedNoteCountMap.get(folder.id) ?? counts.notes;
                          const folderPath = getFolderPathNames(folder.id, noteFolders).join(" / ");

                          return (
                            <div
                              key={folder.id}
                              className={`rounded-xl border flex items-stretch overflow-hidden transition-colors ${
                                isDirectlySelected
                                  ? "bg-indigo-500/10 border-indigo-500/45"
                                  : isCoveredByParent
                                    ? "bg-indigo-500/5 border-indigo-500/25"
                                    : ""
                              }`}
                              style={
                                isDirectlySelected || isCoveredByParent
                                  ? undefined
                                  : {
                                      backgroundColor: isDark
                                        ? "rgba(255,255,255,0.02)"
                                        : "rgba(15,23,42,0.02)",
                                      borderColor: cardBorder,
                                    }
                              }
                            >
                              <button
                                type="button"
                                onClick={() => toggleFolderSelection(folder.id)}
                                aria-label={`انتخاب پوشه ${folder.name}`}
                                aria-pressed={isDirectlySelected}
                                className="px-2.5 flex items-center justify-center border-l hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                                style={{ borderColor: cardBorder }}
                                title={
                                  isDirectlySelected
                                    ? "لغو انتخاب کل پوشه"
                                    : "انتخاب مستقیم کل این پوشه بدون باز کردن"
                                }
                              >
                                <span
                                  className={`flex h-4 w-4 items-center justify-center rounded border ${
                                    isDirectlySelected
                                      ? "bg-indigo-600 border-indigo-600 text-white"
                                      : isCoveredByParent
                                        ? "bg-indigo-500/20 border-indigo-400/60 text-indigo-300"
                                        : "border-zinc-500/50"
                                  }`}
                                >
                                  {(isDirectlySelected || isCoveredByParent) && (
                                    <Check className="h-3 w-3 stroke-[3]" />
                                  )}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setExplorerFolderId(folder.id);
                                  setNoteExplorerSearch("");
                                }}
                                className="flex-1 min-w-0 p-2 text-right flex items-center justify-between gap-2 hover:bg-white/5 transition-colors cursor-pointer"
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-center gap-1.5">
                                    <Folder className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                    {folder.is_pinned && (
                                      <Pin className="h-2.5 w-2.5 text-amber-400 fill-amber-400 shrink-0" />
                                    )}
                                    <span
                                      className="text-xs font-semibold truncate"
                                      style={{ color: fg }}
                                    >
                                      {folder.name}
                                    </span>
                                  </div>

                                  {isSearchingExplorer && (
                                    <div
                                      className="text-[10px] truncate"
                                      style={{ color: fgMuted }}
                                    >
                                      مسیر: {folderPath}
                                    </div>
                                  )}

                                  <div
                                    className="text-[10px] font-mono tabular-nums flex flex-wrap items-center gap-1.5"
                                    style={{ color: fgMuted }}
                                  >
                                    <span>
                                      {toPersianDigits(totalRecursiveNotes)} نوت
                                      {counts.subfolders > 0
                                        ? ` · ${toPersianDigits(counts.subfolders)} زیرپوشه`
                                        : ""}
                                    </span>
                                    {isCoveredByParent && (
                                      <span className="text-indigo-400 font-sans">
                                        · مشمول پوشه مادر
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <ChevronLeft
                                  className="h-3.5 w-3.5 shrink-0 opacity-60"
                                  style={{ color: fgMuted }}
                                />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {visibleExplorerNotes.length > 0 && (
                    <div className="space-y-1.5">
                      <div
                        className="text-[11px] font-semibold px-0.5"
                        style={{ color: fgMuted }}
                      >
                        یادداشت‌ها ({toPersianDigits(visibleExplorerNotes.length)})
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {visibleExplorerNotes.map((note) => {
                          const isExplicitSelected = selectedNoteIds.includes(note.id);
                          const isInheritedFromFolder =
                            !isExplicitSelected && folderMatchedNoteIds.has(note.id);
                          const charLen = (note.content || "").length;
                          const folderPath = getNoteFolderPathLabel(note, noteFolders);

                          return (
                            <button
                              key={note.id}
                              type="button"
                              onClick={() => toggleNoteSelection(note.id)}
                              className={`rounded-xl border p-2.5 text-right transition-colors cursor-pointer flex items-start gap-2 ${
                                isExplicitSelected
                                  ? "bg-indigo-500/10 border-indigo-500/45"
                                  : isInheritedFromFolder
                                    ? "bg-indigo-500/5 border-indigo-500/30"
                                    : "hover:bg-white/5"
                              }`}
                              style={
                                isExplicitSelected || isInheritedFromFolder
                                  ? undefined
                                  : {
                                      backgroundColor: isDark
                                        ? "rgba(255,255,255,0.02)"
                                        : "rgba(15,23,42,0.02)",
                                      borderColor: cardBorder,
                                    }
                              }
                            >
                              <span
                                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  isExplicitSelected
                                    ? "bg-indigo-600 border-indigo-600 text-white"
                                    : isInheritedFromFolder
                                      ? "bg-indigo-500/20 border-indigo-400/60 text-indigo-300"
                                      : "border-zinc-500/50"
                                }`}
                              >
                                {(isExplicitSelected || isInheritedFromFolder) && (
                                  <Check className="h-3 w-3 stroke-[3]" />
                                )}
                              </span>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-1.5">
                                  {note.is_pinned && (
                                    <Pin className="h-3 w-3 text-amber-400 fill-amber-400 shrink-0" />
                                  )}
                                  <span
                                    className="text-xs font-semibold truncate"
                                    style={{ color: fg }}
                                  >
                                    {note.title || "بدون عنوان"}
                                  </span>
                                </div>

                                <div
                                  className="inline-flex items-center gap-1 max-w-full rounded border px-1.5 py-0.5 text-[10px]"
                                  style={{
                                    borderColor: cardBorder,
                                    backgroundColor: isDark
                                      ? "rgba(0,0,0,0.22)"
                                      : "rgba(255,255,255,0.6)",
                                    color: fgMuted,
                                  }}
                                  title={`پوشه: ${folderPath}`}
                                >
                                  <Folder className="h-2.5 w-2.5 text-amber-400 shrink-0" />
                                  <span className="truncate">پوشه: {folderPath}</span>
                                </div>

                                <div
                                  className="text-[10px] font-mono tabular-nums flex flex-wrap items-center gap-1.5"
                                  style={{ color: fgMuted }}
                                >
                                  <span>{toPersianDigits(charLen)} کاراکتر</span>
                                  {isInheritedFromFolder && (
                                    <span className="text-indigo-400 font-sans">
                                      · از طریق پوشه
                                    </span>
                                  )}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => void handleCopyBriefing()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
          >
            {briefingCopied ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{briefingCopied ? "بریف کپی شد" : "کپی کامل بریف"}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadBriefing}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors hover:bg-white/5 cursor-pointer"
            style={{ borderColor: cardBorder, color: fg }}
          >
            <Download className="h-3.5 w-3.5 text-indigo-400" />
            <span>دانلود فایل .txt</span>
          </button>

          <button
            type="button"
            onClick={() => setShowBriefingPreview((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors hover:bg-white/5 cursor-pointer mr-auto"
            style={{ borderColor: cardBorder, color: fgMuted }}
          >
            {showBriefingPreview ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            <span>{showBriefingPreview ? "بستن پیش‌نمایش متن" : "مشاهده متن بریف"}</span>
          </button>
        </div>

        {showBriefingPreview && (
          <pre
            dir="rtl"
            className="rounded-xl border p-3.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words max-h-72 overflow-y-auto font-sans"
            style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fgMuted }}
          >
            {briefingText}
          </pre>
        )}

        {/* Monthly Archive Subsection */}
        <div
          className="rounded-xl border p-3.5 space-y-2.5"
          style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
              <Archive className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
              <span>آرشیو گزارش ماهانه (برای ارسال دستی همراه بریف)</span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {prevMonthNeedsArchive && (
                <span className="px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-amber-400 font-semibold">
                  ماه قبل آرشیو نشده
                </span>
              )}
              {lastArchivedMonthLabel && (
                <span style={{ color: fgMuted }}>
                  آخرین آرشیو: <span style={{ color: fg }}>{lastArchivedMonthLabel}</span>
                </span>
              )}
            </div>
          </div>

          {archiveMonths.length === 0 ? (
            <p className="text-[11px]" style={{ color: fgMuted }}>
              هنوز داده فعالی برای ساخت آرشیو ماهانه ثبت نشده است.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <div ref={archiveMenuRef} className="relative">
                <button
                  type="button"
                  aria-label="انتخاب ماه شمسی برای آرشیو"
                  aria-haspopup="listbox"
                  aria-expanded={archiveMenuOpen}
                  onClick={() => setArchiveMenuOpen((prev) => !prev)}
                  className="inline-flex items-center justify-between gap-3 min-w-[13.5rem] rounded-xl border px-3 py-1.5 text-xs font-semibold outline-none transition-all duration-150 focus-visible:ring-2 focus-visible:ring-indigo-500/40 cursor-pointer"
                  style={{
                    backgroundColor: isDark ? "#17171b" : "#ffffff",
                    borderColor: archiveMenuOpen ? "rgba(99, 102, 241, 0.55)" : cardBorder,
                    color: fg,
                  }}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Calendar className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                    <span className="truncate">
                      {selectedArchiveOption ? selectedArchiveOption.label : "انتخاب ماه..."}
                    </span>
                    {selectedArchiveOption && (
                      <span
                        className="text-[11px] font-mono tabular-nums font-normal shrink-0"
                        style={{ color: fgMuted }}
                      >
                        ({toPersianDigits(selectedArchiveOption.activeDays)} روز فعال)
                      </span>
                    )}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
                      archiveMenuOpen ? "rotate-180 text-indigo-400" : ""
                    }`}
                    style={archiveMenuOpen ? undefined : { color: fgMuted }}
                  />
                </button>

                {archiveMenuOpen && (
                  <div
                    role="listbox"
                    aria-label="فهرست ماه‌های شمسی برای آرشیو"
                    className="absolute right-0 top-[calc(100%+0.375rem)] z-40 min-w-full w-64 max-w-[calc(100vw-2.5rem)] rounded-xl border p-1.5 max-h-64 overflow-y-auto space-y-0.5"
                    style={{
                      backgroundColor: isDark ? "#131317" : "#ffffff",
                      borderColor: isDark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.12)",
                      boxShadow: isDark
                        ? "0 14px 34px -8px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(255,255,255,0.03)"
                        : "0 12px 30px -8px rgba(15, 23, 42, 0.16)",
                    }}
                  >
                    {archiveMonths.map((m) => {
                      const isSelected = m.key === selectedArchiveKey;
                      return (
                        <button
                          key={m.key}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            setSelectedArchiveKey(m.key);
                            setArchiveMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-right text-xs transition-colors duration-150 cursor-pointer ${
                            isSelected
                              ? isDark
                                ? "bg-indigo-500/15 text-indigo-300 font-semibold"
                                : "bg-indigo-50 text-indigo-700 font-semibold"
                              : isDark
                                ? "hover:bg-white/[0.06]"
                                : "hover:bg-slate-100"
                          }`}
                          style={isSelected ? undefined : { color: fg }}
                        >
                          <span className="truncate">{m.label}</span>
                          <span className="inline-flex items-center gap-2 shrink-0">
                            <span
                              className="text-[11px] font-mono tabular-nums font-normal"
                              style={{ color: isSelected ? undefined : fgMuted }}
                            >
                              {toPersianDigits(m.activeDays)} روز فعال
                            </span>
                            <span className="flex h-4 w-4 items-center justify-center">
                              {isSelected && <Check className="h-3.5 w-3.5 text-indigo-400" />}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {selectedArchiveOption && (
                <span
                  className="text-[11px] font-mono tabular-nums px-2 py-1 rounded-lg border"
                  style={{ borderColor: cardBorder, color: fgMuted }}
                >
                  {toPersianDigits(selectedArchiveOption.activeDays)} روز فعال · ~
                  {toPersianDigits(archiveSizeKb)} کیلوبایت
                </span>
              )}

              <div className="flex flex-wrap items-center gap-2 mr-auto">
                <button
                  type="button"
                  onClick={handleDownloadMonthlyArchive}
                  disabled={!selectedArchiveOption}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-white/5 cursor-pointer disabled:opacity-40"
                  style={{ borderColor: cardBorder, color: fg }}
                >
                  <Download className="h-3.5 w-3.5 text-indigo-400" />
                  <span>دانلود آرشیو ماه (.txt)</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyMonthlyArchive()}
                  disabled={!selectedArchiveOption}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-white/5 cursor-pointer disabled:opacity-40"
                  style={{ borderColor: cardBorder, color: fg }}
                >
                  {archiveCopied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-indigo-400" />
                  )}
                  <span>{archiveCopied ? "آرشیو کپی شد" : "کپی آرشیو"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ================================================================= */}
      {/* بخش ۲: اعمال پچ خروجی AI Studio (با پیش‌نمایش قبل از تایید)     */}
      {/* ================================================================= */}
      <section
        className="rounded-2xl border p-4 sm:p-5 space-y-4"
        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
      >
        <div className="space-y-1">
          <h2 className="text-base font-bold flex items-center gap-2" style={{ color: fg }}>
            <FileJson className="h-4.5 w-4.5 text-emerald-400 shrink-0" />
            <span>اعمال پچ خروجی AI Studio (با پیش‌نمایش قبل از تایید)</span>
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: fgMuted }}>
            خروجی JSON دریافتی (یکجا یا چندبخشی پشت‌سرهم) از Google AI Studio را اینجا پیست کنید یا هر بخش را به سبد پچ اضافه کنید تا قبل از اعمال بررسی شود.
          </p>
        </div>

        {applyFeedback && (
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs space-y-1.5">
            <div className="font-bold text-emerald-400 flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>پچ با موفقیت روی برنامه اعمال شد</span>
            </div>
            <div className="text-emerald-300/90 flex flex-wrap gap-x-4 gap-y-1 text-[11px] tabular-nums">
              {applyFeedback.tasksCreated > 0 && (
                <span>تسک جدید: {toPersianDigits(applyFeedback.tasksCreated)}</span>
              )}
              <span>ویرایش تسک: {toPersianDigits(applyFeedback.tasksEdited)}</span>
              {applyFeedback.tasksDeleted > 0 && (
                <span>حذف تسک: {toPersianDigits(applyFeedback.tasksDeleted)}</span>
              )}
              <span>انتقال تسک: {toPersianDigits(applyFeedback.tasksRescheduled)}</span>
              <span>پارت‌های پلنر: {toPersianDigits(applyFeedback.plannerSlotsUpdated)}</span>
              {applyFeedback.plannerPresetUpdated && <span>الگوی پلنر: به‌روزرسانی شد</span>}
              {applyFeedback.notesCreated > 0 && (
                <span>یادداشت جدید: {toPersianDigits(applyFeedback.notesCreated)}</span>
              )}
              <span>مرتب‌سازی یادداشت: {toPersianDigits(applyFeedback.notesFormatted)}</span>
              {applyFeedback.notesAppended > 0 && (
                <span>الحاق به یادداشت: {toPersianDigits(applyFeedback.notesAppended)}</span>
              )}
              {applyFeedback.habitsChanged > 0 && (
                <span>تغییر عادت: {toPersianDigits(applyFeedback.habitsChanged)}</span>
              )}
              {applyFeedback.srsChanged > 0 && (
                <span>تغییر SRS: {toPersianDigits(applyFeedback.srsChanged)}</span>
              )}
              {applyFeedback.callsChanged > 0 && (
                <span>تغییر تماس اجباری: {toPersianDigits(applyFeedback.callsChanged)}</span>
              )}
              {applyFeedback.motivationUpdated && <span>انگیزه/روزشمار: به‌روزرسانی شد</span>}
              {applyFeedback.coachPersonaUpdated && <span>شخصیت مربی: به‌روزرسانی شد</span>}
              {applyFeedback.sessionHandoffUpdated && <span>نقطه تداوم جلسه: ثبت شد</span>}
              <span>تغییرات حافظه: {toPersianDigits(applyFeedback.memoryChangesCount)}</span>
            </div>
            {applyFeedback.warnings.length > 0 && (
              <ul className="text-amber-300 text-[11px] list-disc pr-4 pt-1 space-y-0.5">
                {applyFeedback.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <textarea
          dir="ltr"
          value={rawPatchText}
          onChange={(e) => {
            setRawPatchText(e.target.value);
            if (applyFeedback) setApplyFeedback(null);
          }}
          placeholder={`{\n  "format": "focusflow_patch_v2",\n  "summary": "...",\n  "create_tasks": [],\n  "edit_tasks": [],\n  "update_planner": []\n}`}
          rows={6}
          className="w-full rounded-xl border p-3 text-xs font-mono leading-relaxed outline-none focus:ring-2 focus:ring-indigo-500/50 resize-y"
          style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleParsePatch}
            disabled={!rawPatchText.trim() && stagedParts.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white transition-colors disabled:opacity-40 cursor-pointer"
          >
            <ListChecks className="h-3.5 w-3.5" />
            <span>بررسی و نمایش پیش‌نمایش</span>
          </button>

          <button
            type="button"
            onClick={handleStagePatch}
            disabled={!rawPatchText.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors hover:bg-white/5 disabled:opacity-40 cursor-pointer"
            style={{ borderColor: cardBorder, color: fg }}
          >
            <PackagePlus className="h-3.5 w-3.5 text-indigo-400" />
            <span>افزودن به سبد پچ</span>
          </button>

          {(rawPatchText.trim() || parsedResult || stagedParts.length > 0) && (
            <button
              type="button"
              onClick={handleCancelPatch}
              className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors hover:bg-white/5 cursor-pointer mr-auto"
              style={{ borderColor: cardBorder, color: fgMuted }}
            >
              <X className="h-3.5 w-3.5" />
              <span>پاک کردن</span>
            </button>
          )}
        </div>

        {/* Staging Queue Basket Bar */}
        {stagedParts.length > 0 && (
          <div
            className="rounded-xl border p-3 space-y-2"
            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
                <Layers className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                <span>
                  سبد پچ چندبخشی ({toPersianDigits(stagedParts.length)} بخش ادغام‌شده)
                </span>
              </div>
              <button
                type="button"
                onClick={handleClearStagedParts}
                className="text-[11px] font-medium px-2 py-1 rounded-lg border hover:bg-rose-500/10 hover:text-rose-400 transition-colors cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                پاک کردن سبد
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {stagedParts.map((part, pIdx) => (
                <div
                  key={part.id}
                  className="inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]"
                  style={{ backgroundColor: surfaceBg, borderColor: cardBorder, color: fg }}
                >
                  <span className="font-bold text-indigo-400 tabular-nums">
                    بخش {toPersianDigits(pIdx + 1)}:
                  </span>
                  <span style={{ color: fgMuted }}>{part.countsLabel}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveStagedPart(part.id)}
                    aria-label={`حذف بخش ${pIdx + 1}`}
                    className="inline-flex items-center justify-center h-4 w-4 rounded hover:bg-rose-500/15 hover:text-rose-400 transition-colors cursor-pointer"
                    style={{ color: fgMuted }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {parsedResult && !parsedResult.ok && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-400 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{parsedResult.error}</span>
          </div>
        )}

        {parsedResult?.ok && parsedResult.warnings.length > 0 && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-300 space-y-1">
            <div className="font-bold flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>هشدارهای اعتبارسنجی</span>
            </div>
            <ul className="list-disc pr-4 space-y-0.5 text-[11px]">
              {parsedResult.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Rich Visual Preview */}
        {parsedResult?.ok && parsedResult.patch && (
          <div className="space-y-4 pt-2 border-t" style={{ borderColor: cardBorder }}>
            {parsedResult.patch.summary && (
              <div
                className="rounded-xl border p-3 text-xs leading-relaxed"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fg }}
              >
                <span className="font-bold text-indigo-400">خلاصه پچ: </span>
                <span>{parsedResult.patch.summary}</span>
              </div>
            )}

            {/* 2.0. create_tasks (v2) */}
            {parsedResult.preview.createTasks.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.createTasks}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, createTasks: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      ساخت تسک‌های جدید ({toPersianDigits(parsedResult.preview.createTasks.length)} مورد)
                    </span>
                  </span>
                </label>

                <div className="space-y-2">
                  {parsedResult.preview.createTasks.map((entry, idx) => {
                    const pri = entry.item.priority || "medium";
                    const priMeta = PRIORITY_META[pri];
                    return (
                      <div
                        key={`create-task-${idx}`}
                        className="rounded-xl border p-3 space-y-2"
                        style={{
                          backgroundColor: surfaceBg,
                          borderColor: entry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                        }}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: priMeta.color }}
                            />
                            <span className="text-xs font-bold" style={{ color: fg }}>
                              {entry.item.title || entry.previewLabel}
                            </span>
                            {entry.item.client_ref && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-indigo-500/35 bg-indigo-500/10 text-indigo-400 text-[10px] font-mono">
                                <Link2 className="h-2.5 w-2.5" />
                                <span>@ref:{entry.item.client_ref}</span>
                              </span>
                            )}
                          </div>

                          <span
                            className="px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0"
                            style={{
                              color: priMeta.color,
                              backgroundColor: priMeta.bg,
                              borderColor: priMeta.border,
                            }}
                          >
                            {priMeta.label}
                          </span>
                        </div>

                        {!entry.valid && entry.warning && (
                          <div className="text-[11px] text-rose-400">{entry.warning}</div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          {entry.item.scheduled_date && (
                            <span
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-mono tabular-nums"
                              style={{ borderColor: cardBorder, color: fg }}
                            >
                              <Calendar className="h-3 w-3 text-indigo-400" />
                              <span>{formatDateMoveLabel(entry.item.scheduled_date)}</span>
                            </span>
                          )}

                          {entry.resolvedActivityName && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px]"
                              style={{ borderColor: cardBorder, color: fg }}
                            >
                              <span>فعالیت: {entry.resolvedActivityName}</span>
                            </span>
                          )}

                          {entry.cleanTags.map((tg) => (
                            <span
                              key={tg}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px]"
                              style={{ borderColor: cardBorder, color: fgMuted }}
                            >
                              <Tag className="h-2.5 w-2.5" />
                              <span>#{tg}</span>
                            </span>
                          ))}
                        </div>

                        {entry.parsedSubtasks && entry.parsedSubtasks.length > 0 && (
                          <div
                            className="rounded-lg border p-2 space-y-1 text-[11px]"
                            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                          >
                            <div className="font-semibold text-[10px]" style={{ color: fgMuted }}>
                              سابتسک‌ها ({toPersianDigits(entry.parsedSubtasks.length)}):
                            </div>
                            {entry.parsedSubtasks.map((st, sIdx) => (
                              <div key={sIdx} className="flex items-center gap-1.5">
                                <span style={{ color: st.isChecked ? "#10b981" : fgMuted }}>
                                  {st.isChecked ? "☑" : "☐"}
                                </span>
                                <span
                                  className={st.isChecked ? "line-through opacity-60" : ""}
                                  style={{ color: fg }}
                                >
                                  {st.text}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2A. edit_tasks */}
            {parsedResult.preview.editTasks.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.editTasks}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, editTasks: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      ویرایش تسک‌ها ({toPersianDigits(parsedResult.preview.editTasks.length)} مورد)
                    </span>
                  </span>
                </label>

                <div className="space-y-2">
                  {parsedResult.preview.editTasks.map((entry, idx) => {
                    const pri = entry.item.priority || entry.existingPriority || "medium";
                    const priMeta = PRIORITY_META[pri];
                    const tags = entry.existingTags || [];
                    const oldDate = entry.existingDate || "";
                    const newDate = entry.item.scheduled_date;
                    return (
                      <div
                        key={`${entry.item.taskId}-${idx}`}
                        className="rounded-xl border p-3 space-y-2"
                        style={{
                          backgroundColor: surfaceBg,
                          borderColor: entry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                        }}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: priMeta.color }}
                            />
                            <span className="text-xs font-bold" style={{ color: fg }}>
                              {entry.item.title || entry.existingTitle || entry.previewLabel}
                            </span>
                            {entry.item.title &&
                              entry.existingTitle &&
                              entry.item.title !== entry.existingTitle && (
                                <span className="text-[11px] line-through opacity-55" style={{ color: fgMuted }}>
                                  ({entry.existingTitle})
                                </span>
                              )}
                          </div>

                          <span
                            className="px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0"
                            style={{
                              color: priMeta.color,
                              backgroundColor: priMeta.bg,
                              borderColor: priMeta.border,
                            }}
                          >
                            {priMeta.label}
                          </span>
                        </div>

                        {!entry.valid && entry.warning && (
                          <div className="text-[11px] text-rose-400">{entry.warning}</div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          {newDate && (
                            <span
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-mono tabular-nums"
                              style={{ borderColor: cardBorder, color: fg }}
                            >
                              <Calendar className="h-3 w-3 text-indigo-400" />
                              <span style={{ color: fgMuted }}>{formatDateMoveLabel(oldDate)}</span>
                              <ArrowLeft className="h-3 w-3 text-indigo-400" />
                              <span className="font-bold text-indigo-400">
                                {formatDateMoveLabel(newDate)}
                              </span>
                            </span>
                          )}

                          {tags.map((tg) => (
                            <span
                              key={tg}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px]"
                              style={{ borderColor: cardBorder, color: fgMuted }}
                            >
                              <Tag className="h-2.5 w-2.5" />
                              <span>#{tg}</span>
                            </span>
                          ))}
                        </div>

                        {entry.parsedSubtasks && entry.parsedSubtasks.length > 0 && (
                          <div
                            className="rounded-lg border p-2 space-y-1 text-[11px]"
                            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                          >
                            <div className="font-semibold text-[10px]" style={{ color: fgMuted }}>
                              سابتسک‌ها ({toPersianDigits(entry.parsedSubtasks.length)}):
                            </div>
                            {entry.parsedSubtasks.map((st, sIdx) => (
                              <div key={sIdx} className="flex items-center gap-1.5">
                                <span style={{ color: st.isChecked ? "#10b981" : fgMuted }}>
                                  {st.isChecked ? "☑" : "☐"}
                                </span>
                                <span
                                  className={st.isChecked ? "line-through opacity-60" : ""}
                                  style={{ color: fg }}
                                >
                                  {st.text}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2A-del. delete_tasks (strict opt-in, default false) */}
            {parsedResult.preview.deleteTasks.length > 0 && (() => {
              const validDeleteIds = parsedResult.preview.deleteTasks
                .filter((x) => x.valid)
                .map((x) => x.item.taskId);
              const allChecked =
                selection.deleteTasks &&
                validDeleteIds.length > 0 &&
                validDeleteIds.every((id) => selection.selectedDeleteTaskIds.includes(id));

              return (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 space-y-3">
                  <label className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="flex items-center gap-2 text-xs font-bold text-rose-400">
                      <input
                        type="checkbox"
                        checked={allChecked}
                        disabled={validDeleteIds.length === 0}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSelection((s) => ({
                            ...s,
                            deleteTasks: checked,
                            selectedDeleteTaskIds: checked ? [...validDeleteIds] : [],
                          }));
                        }}
                        className="accent-rose-500 h-4 w-4 rounded cursor-pointer"
                      />
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        حذف تسک‌ها ({toPersianDigits(parsedResult.preview.deleteTasks.length)} مورد)
                      </span>
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border border-rose-500/35 text-rose-300">
                      پیش‌فرض غیرفعال — تایید صریح لازم است
                    </span>
                  </label>

                  <div className="space-y-2">
                    {parsedResult.preview.deleteTasks.map((entry, idx) => {
                      const isChecked =
                        entry.valid && selection.selectedDeleteTaskIds.includes(entry.item.taskId);
                      return (
                        <label
                          key={`${entry.item.taskId}-${idx}`}
                          className="block rounded-xl border p-3 space-y-1.5 cursor-pointer"
                          style={{
                            backgroundColor: surfaceBg,
                            borderColor: entry.valid
                              ? isChecked
                                ? "rgba(244, 63, 94, 0.55)"
                                : "rgba(244, 63, 94, 0.25)"
                              : "rgba(244, 63, 94, 0.45)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                disabled={!entry.valid}
                                checked={isChecked}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setSelection((s) => {
                                    const nextIds = checked
                                      ? Array.from(
                                          new Set([...s.selectedDeleteTaskIds, entry.item.taskId])
                                        )
                                      : s.selectedDeleteTaskIds.filter(
                                          (id) => id !== entry.item.taskId
                                        );
                                    return {
                                      ...s,
                                      deleteTasks: nextIds.length > 0,
                                      selectedDeleteTaskIds: nextIds,
                                    };
                                  });
                                }}
                                className="accent-rose-500 h-4 w-4 rounded cursor-pointer shrink-0"
                              />
                              <Trash2 className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                              <span className="text-xs font-bold truncate" style={{ color: fg }}>
                                {entry.existingTitle || entry.previewLabel}
                              </span>
                            </div>

                            {entry.existingDate && (
                              <span
                                className="text-[10px] font-mono tabular-nums px-2 py-0.5 rounded-md border shrink-0"
                                style={{ borderColor: cardBorder, color: fgMuted }}
                              >
                                {formatDateMoveLabel(entry.existingDate)}
                              </span>
                            )}
                          </div>

                          {!entry.valid && entry.warning ? (
                            <div className="text-[11px] text-rose-400">{entry.warning}</div>
                          ) : (
                            <div className="text-[11px]" style={{ color: fgMuted }}>
                              <span className="text-rose-400 font-semibold">علت پیشنهادی: </span>
                              <span>{entry.item.reason || "پیشنهاد حذف توسط AI"}</span>
                            </div>
                          )}

                          {entry.existingTags && entry.existingTags.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {entry.existingTags.map((tg) => (
                                <span
                                  key={tg}
                                  className="px-1.5 py-0.5 rounded border text-[10px]"
                                  style={{ borderColor: cardBorder, color: fgMuted }}
                                >
                                  #{tg}
                                </span>
                              ))}
                            </div>
                          )}
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* 2B. reschedule_overdue */}
            {parsedResult.preview.rescheduleOverdue.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.rescheduleOverdue}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, rescheduleOverdue: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      انتقال تسک‌های معوق ({toPersianDigits(parsedResult.preview.rescheduleOverdue.length)} قانون)
                    </span>
                  </span>
                </label>

                <div className="space-y-2.5">
                  {parsedResult.preview.rescheduleOverdue.map((ruleEntry, rIdx) => (
                    <div key={rIdx} className="space-y-1.5">
                      <div className="text-xs font-semibold flex items-center justify-between gap-2">
                        <span style={{ color: fg }}>{ruleEntry.previewLabel}</span>
                        {ruleEntry.previewDetail && (
                          <span className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                            {ruleEntry.previewDetail}
                          </span>
                        )}
                      </div>
                      {ruleEntry.warning && (
                        <div className="text-[11px] text-amber-400">{ruleEntry.warning}</div>
                      )}
                      {ruleEntry.assignments.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {ruleEntry.assignments.map((assign) => {
                            const priMeta = PRIORITY_META[assign.priority];
                            return (
                              <div
                                key={assign.taskId}
                                className="rounded-xl border p-2.5 space-y-1.5"
                                style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className="h-2 w-2 rounded-full shrink-0"
                                      style={{ backgroundColor: priMeta.color }}
                                    />
                                    <span className="text-xs font-semibold truncate" style={{ color: fg }}>
                                      {assign.title}
                                    </span>
                                  </div>
                                  <span
                                    className="text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0"
                                    style={{
                                      color: priMeta.color,
                                      backgroundColor: priMeta.bg,
                                      borderColor: priMeta.border,
                                    }}
                                  >
                                    {priMeta.label}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono tabular-nums">
                                  <span style={{ color: fgMuted }}>
                                    {formatDateMoveLabel(assign.oldDate)}
                                  </span>
                                  <ArrowLeft className="h-3 w-3 text-indigo-400" />
                                  <span className="font-bold text-indigo-400">
                                    {formatDateMoveLabel(assign.newDate)}
                                  </span>
                                </div>
                                {assign.tags.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {assign.tags.map((tg) => (
                                      <span
                                        key={tg}
                                        className="px-1.5 py-0.5 rounded border text-[10px]"
                                        style={{ borderColor: cardBorder, color: fgMuted }}
                                      >
                                        #{tg}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 2C. bulk_reschedule_by_tags */}
            {parsedResult.preview.bulkReschedules.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.bulkReschedule}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, bulkReschedule: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      انتقال گروهی با هشتگ ({toPersianDigits(parsedResult.preview.bulkReschedules.length)} قانون)
                    </span>
                  </span>
                </label>

                <div className="space-y-2.5">
                  {parsedResult.preview.bulkReschedules.map((ruleEntry, rIdx) => (
                    <div key={rIdx} className="space-y-1.5">
                      <div className="text-xs font-semibold flex items-center justify-between gap-2">
                        <span style={{ color: fg }}>{ruleEntry.previewLabel}</span>
                        {ruleEntry.previewDetail && (
                          <span className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                            {ruleEntry.previewDetail}
                          </span>
                        )}
                      </div>
                      {ruleEntry.warning && (
                        <div className="text-[11px] text-amber-400">{ruleEntry.warning}</div>
                      )}
                      {ruleEntry.assignments.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {ruleEntry.assignments.map((assign) => {
                            const priMeta = PRIORITY_META[assign.priority];
                            return (
                              <div
                                key={assign.taskId}
                                className="rounded-xl border p-2.5 space-y-1.5"
                                style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className="h-2 w-2 rounded-full shrink-0"
                                      style={{ backgroundColor: priMeta.color }}
                                    />
                                    <span className="text-xs font-semibold truncate" style={{ color: fg }}>
                                      {assign.title}
                                    </span>
                                  </div>
                                  <span
                                    className="text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0"
                                    style={{
                                      color: priMeta.color,
                                      backgroundColor: priMeta.bg,
                                      borderColor: priMeta.border,
                                    }}
                                  >
                                    {priMeta.label}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono tabular-nums">
                                  <span style={{ color: fgMuted }}>
                                    {formatDateMoveLabel(assign.oldDate)}
                                  </span>
                                  <ArrowLeft className="h-3 w-3 text-indigo-400" />
                                  <span className="font-bold text-indigo-400">
                                    {formatDateMoveLabel(assign.newDate)}
                                  </span>
                                </div>
                                {assign.tags.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {assign.tags.map((tg) => (
                                      <span
                                        key={tg}
                                        className="px-1.5 py-0.5 rounded border text-[10px]"
                                        style={{ borderColor: cardBorder, color: fgMuted }}
                                      >
                                        #{tg}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 2D. update_planner */}
            {parsedResult.preview.plannerDays.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.planner}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, planner: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      به‌روزرسانی پلنر روزانه ({toPersianDigits(parsedResult.preview.plannerDays.length)} روز)
                    </span>
                  </span>
                </label>

                <div className="space-y-3">
                  {parsedResult.preview.plannerDays.map((dayEntry, dIdx) => {
                    const isReplaceDay = dayEntry.mode === "replace_day";
                    const hasExplicitActualOrCheck = dayEntry.item.slots.some(
                      (sl) =>
                        sl.actual_main !== undefined ||
                        sl.actual_extra !== undefined ||
                        sl.actual_rest !== undefined ||
                        typeof sl.is_checked === "boolean"
                    );
                    return (
                      <div
                        key={`${dayEntry.item.date}-${dIdx}`}
                        className="rounded-xl border overflow-hidden"
                        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                      >
                        <div
                          className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs"
                          style={{ borderColor: cardBorder, backgroundColor: subSurfaceBg }}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold font-mono tabular-nums" style={{ color: fg }}>
                              {dayEntry.shamsiDate} ({dayEntry.item.date})
                            </span>
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                                isReplaceDay
                                  ? "border-amber-500/35 bg-amber-500/10 text-amber-400"
                                  : "border-indigo-500/35 bg-indigo-500/10 text-indigo-400"
                              }`}
                            >
                              {isReplaceDay
                                ? "جایگزینی کامل روز"
                                : "ویرایش جزئی (حفظ بقیه سطرها)"}
                            </span>
                            {!isReplaceDay && dayEntry.deleteEntryInfos.length > 0 && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-400 text-[10px] font-semibold tabular-nums">
                                <Trash2 className="h-2.5 w-2.5 shrink-0" />
                                <span>
                                  {toPersianDigits(dayEntry.deleteEntryInfos.length)} سطر حذفی
                                </span>
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] tabular-nums" style={{ color: fgMuted }}>
                            {toPersianDigits(dayEntry.validSlotCount)} پارت زمانی
                            {dayEntry.existingSlotIds.length > 0
                              ? ` (${toPersianDigits(dayEntry.existingSlotIds.length)} سطر موجود)`
                              : ""}
                          </span>
                        </div>

                        {!dayEntry.valid && dayEntry.warning ? (
                          <div className="p-3 text-xs text-rose-400">{dayEntry.warning}</div>
                        ) : (
                          <div>
                            {isReplaceDay && dayEntry.hasExistingActualData && (
                              <div className="px-3 py-2 border-b border-amber-500/30 bg-amber-500/10 text-amber-300 text-[11px] flex items-center gap-2">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                                <span>
                                  این روز از قبل زمان واقعی یا تیک ثبت‌شده دارد؛ با جایگزینی کامل روز، سطرهای قبلی این تاریخ جایگزین می‌شوند.
                                </span>
                              </div>
                            )}

                            {!isReplaceDay && dayEntry.deleteEntryInfos.length > 0 && (
                              <div className="px-3 py-2 border-b border-rose-500/30 bg-rose-500/10 text-rose-300 text-[11px] space-y-1">
                                <div className="flex items-center gap-1.5 font-semibold text-rose-400">
                                  <Trash2 className="h-3 w-3 shrink-0" />
                                  <span>
                                    سطرهای حذفی در این روز ({toPersianDigits(dayEntry.deleteEntryInfos.length)} مورد):
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {dayEntry.deleteEntryInfos.map((del) => (
                                    <span
                                      key={del.id}
                                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-300 text-[10px]"
                                    >
                                      {del.found ? (
                                        <>
                                          <span dir="ltr" className="font-mono tabular-nums">
                                            {del.time_slot || "—"}
                                          </span>
                                          <span>{del.subject || "بدون عنوان"}</span>
                                        </>
                                      ) : (
                                        <span className="font-mono">
                                          {del.id} (یافت نشد)
                                        </span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {dayEntry.item.slots.length > 0 && (
                              <div className="overflow-x-auto">
                                <table className="w-full text-right border-collapse text-xs">
                                    <thead>
                                      <tr
                                        className="border-b text-[11px] font-semibold"
                                        style={{ borderColor: cardBorder, color: fgMuted }}
                                      >
                                        <th className="py-2 px-2.5 w-28">بازه زمانی</th>
                                        <th className="py-2 px-2.5 w-24">برنامه · اصلی</th>
                                        <th className="py-2 px-2.5 w-28 text-sky-400">
                                          برنامه · {extraColLabel}
                                        </th>
                                        <th className="py-2 px-2.5 w-24">برنامه · استراحت</th>
                                        {hasExplicitActualOrCheck && (
                                          <th className="py-2 px-2.5 w-40">واقعی / تیک (پچ)</th>
                                        )}
                                        <th className="py-2 px-2.5">موضوع و فعالیت</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {dayEntry.item.slots.map((slot, sIdx) => {
                                        const refRes = dayEntry.slotRefResolutions?.[sIdx];
                                        const linkedHabit =
                                          typeof slot.habit_id === "string" && slot.habit_id
                                            ? habitsById.get(slot.habit_id)
                                            : undefined;
                                        const slotHasExplicitActualOrCheck =
                                          slot.actual_main !== undefined ||
                                          slot.actual_extra !== undefined ||
                                          slot.actual_rest !== undefined ||
                                          typeof slot.is_checked === "boolean";
                                        return (
                                          <tr
                                            key={`${slot.entryId || sIdx}`}
                                            className="border-b last:border-b-0"
                                            style={{ borderColor: cardBorder }}
                                          >
                                            <td
                                              dir="ltr"
                                              className="py-2 px-2.5 font-mono tabular-nums text-[11px] text-right"
                                              style={{ color: slot.time_slot ? fg : fgMuted }}
                                            >
                                              {slot.time_slot || "—"}
                                            </td>
                                            <td
                                              className="py-2 px-2.5 font-mono tabular-nums text-[11px]"
                                              style={{ color: fg }}
                                            >
                                              {slot.plan_main ? `${toPersianDigits(slot.plan_main)} د` : "—"}
                                            </td>
                                            <td className="py-2 px-2.5 font-mono tabular-nums text-[11px] text-sky-400">
                                              {slot.plan_extra ? `${toPersianDigits(slot.plan_extra)} د` : "—"}
                                            </td>
                                            <td
                                              className="py-2 px-2.5 font-mono tabular-nums text-[11px]"
                                              style={{ color: fgMuted }}
                                            >
                                              {slot.plan_rest ? `${toPersianDigits(slot.plan_rest)} د` : "—"}
                                            </td>
                                            {hasExplicitActualOrCheck && (
                                              <td className="py-2 px-2.5 text-[11px]">
                                                {slotHasExplicitActualOrCheck ? (
                                                  <div className="flex flex-wrap items-center gap-1">
                                                    {slot.actual_main !== undefined && (
                                                      <span className="px-1.5 py-0.5 rounded border border-indigo-500/35 bg-indigo-500/10 text-indigo-400 font-mono tabular-nums text-[10px]">
                                                        اصلی: {slot.actual_main ? `${toPersianDigits(slot.actual_main)}د` : "خالی"}
                                                      </span>
                                                    )}
                                                    {slot.actual_extra !== undefined && (
                                                      <span className="px-1.5 py-0.5 rounded border border-sky-500/35 bg-sky-500/10 text-sky-400 font-mono tabular-nums text-[10px]">
                                                        {extraColLabel}: {slot.actual_extra ? `${toPersianDigits(slot.actual_extra)}د` : "خالی"}
                                                      </span>
                                                    )}
                                                    {slot.actual_rest !== undefined && (
                                                      <span className="px-1.5 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-400 font-mono tabular-nums text-[10px]">
                                                        استراحت: {slot.actual_rest ? `${toPersianDigits(slot.actual_rest)}د` : "خالی"}
                                                      </span>
                                                    )}
                                                    {typeof slot.is_checked === "boolean" && (
                                                      <span
                                                        className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                                                          slot.is_checked
                                                            ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-400"
                                                            : "border-rose-500/35 bg-rose-500/10 text-rose-400"
                                                        }`}
                                                      >
                                                        {slot.is_checked ? "تیک ✓" : "برداشتن تیک"}
                                                      </span>
                                                    )}
                                                  </div>
                                                ) : (
                                                  <span style={{ color: fgMuted }}>—</span>
                                                )}
                                              </td>
                                            )}
                                          <td className="py-2 px-2.5 space-y-1" style={{ color: fg }}>
                                            <div style={{ color: slot.subject !== undefined ? fg : fgMuted }}>
                                              {slot.subject !== undefined
                                                ? slot.subject || "—"
                                                : "(حفظ موضوع فعلی)"}
                                            </div>
                                            {refRes && (
                                              <div
                                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${
                                                  refRes.found
                                                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-400"
                                                    : "border-amber-500/35 bg-amber-500/10 text-amber-400"
                                                }`}
                                              >
                                                <Link2 className="h-2.5 w-2.5 shrink-0" />
                                                <span className="font-mono">@ref:{refRes.ref}</span>
                                                {refRes.found && refRes.resolvedTitle ? (
                                                  <span>← {refRes.resolvedTitle}</span>
                                                ) : (
                                                  <span>(تسک مرجع یافت نشد)</span>
                                                )}
                                              </div>
                                            )}
                                            {!refRes && slot.task_id && (
                                              <div
                                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono"
                                                style={{ borderColor: cardBorder, color: fgMuted }}
                                              >
                                                <Link2 className="h-2.5 w-2.5 text-indigo-400" />
                                                <span>{slot.task_id}</span>
                                              </div>
                                            )}
                                            {slot.habit_id && (
                                              <div
                                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] mr-1"
                                                style={{ borderColor: cardBorder, color: fgMuted }}
                                              >
                                                <Sparkles className="h-2.5 w-2.5 text-amber-400 shrink-0" />
                                                <span>{linkedHabit ? linkedHabit.name : slot.habit_id}</span>
                                              </div>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2D-preset. update_planner_preset (v2) */}
            {parsedResult.preview.plannerPreset && (() => {
              const presetPreview = parsedResult.preview.plannerPreset;
              const cmp = presetPreview.currentPresetComparison;
              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  <label className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                      <input
                        type="checkbox"
                        checked={selection.plannerPreset}
                        disabled={!presetPreview.valid}
                        onChange={(e) =>
                          setSelection((s) => ({ ...s, plannerPreset: e.target.checked }))
                        }
                        className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                      />
                      <Layers className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                      <span>به‌روزرسانی الگوی پلنر (تمپلیت آینده)</span>
                    </span>
                    {presetPreview.previewDetail && (
                      <span className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                        {presetPreview.previewDetail}
                      </span>
                    )}
                  </label>

                  <div
                    className="rounded-xl border overflow-hidden"
                    style={{
                      backgroundColor: surfaceBg,
                      borderColor: presetPreview.valid ? cardBorder : "rgba(244, 63, 94, 0.45)",
                    }}
                  >
                    <div
                      className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs"
                      style={{ borderColor: cardBorder, backgroundColor: subSurfaceBg }}
                    >
                      <span className="font-bold" style={{ color: fg }}>
                        {presetPreview.previewLabel}
                      </span>
                      {presetPreview.item.activate !== false && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 text-emerald-400">
                          ستاره‌دار و فعال برای روزهای آینده
                        </span>
                      )}
                    </div>

                    {cmp && (
                      <div
                        className="px-3 py-2 border-b flex flex-wrap items-center gap-2 text-[11px] tabular-nums"
                        style={{ borderColor: cardBorder, color: fgMuted }}
                      >
                        <span>
                          مقایسه با الگوی فعلی («{cmp.name}»): {toPersianDigits(cmp.slotsCount)} پارت ·{" "}
                          {toPersianDigits(cmp.totalPlanMainMinutes)}د مطالعه
                          {(cmp.totalPlanExtraMinutes || 0) > 0
                            ? ` · ${toPersianDigits(cmp.totalPlanExtraMinutes)}د ${extraColLabel}`
                            : ""}
                        </span>
                        <ArrowLeft className="h-3 w-3 text-indigo-400" />
                        <span className="font-bold text-indigo-400">
                          {toPersianDigits(presetPreview.item.slots.length)} پارت ·{" "}
                          {toPersianDigits(presetPreview.totalPlanMainMinutes)}د مطالعه
                          {presetPreview.totalPlanExtraMinutes > 0
                            ? ` · ${toPersianDigits(presetPreview.totalPlanExtraMinutes)}د ${extraColLabel}`
                            : ""}
                        </span>
                      </div>
                    )}

                    {!presetPreview.valid && presetPreview.warning ? (
                      <div className="p-3 text-xs text-rose-400">{presetPreview.warning}</div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-right border-collapse text-xs">
                          <thead>
                            <tr
                              className="border-b text-[11px] font-semibold"
                              style={{ borderColor: cardBorder, color: fgMuted }}
                            >
                              <th className="py-2 px-2.5 w-28">بازه زمانی</th>
                              <th className="py-2 px-2.5 w-24">برنامه · اصلی</th>
                              <th className="py-2 px-2.5 w-28 text-sky-400">
                                برنامه · {extraColLabel}
                              </th>
                              <th className="py-2 px-2.5 w-24">برنامه · استراحت</th>
                              <th className="py-2 px-2.5">موضوع و فعالیت</th>
                            </tr>
                          </thead>
                          <tbody>
                            {presetPreview.item.slots.map((slot, sIdx) => (
                              <tr
                                key={sIdx}
                                className="border-b last:border-b-0"
                                style={{ borderColor: cardBorder }}
                              >
                                <td
                                  dir="ltr"
                                  className="py-2 px-2.5 font-mono tabular-nums text-[11px] text-right"
                                  style={{ color: fg }}
                                >
                                  {slot.time_slot}
                                </td>
                                <td
                                  className="py-2 px-2.5 font-mono tabular-nums text-[11px]"
                                  style={{ color: fg }}
                                >
                                  {slot.plan_main ? `${toPersianDigits(slot.plan_main)} د` : "—"}
                                </td>
                                <td className="py-2 px-2.5 font-mono tabular-nums text-[11px] text-sky-400">
                                  {slot.plan_extra ? `${toPersianDigits(slot.plan_extra)} د` : "—"}
                                </td>
                                <td
                                  className="py-2 px-2.5 font-mono tabular-nums text-[11px]"
                                  style={{ color: fgMuted }}
                                >
                                  {slot.plan_rest ? `${toPersianDigits(slot.plan_rest)} د` : "—"}
                                </td>
                                <td className="py-2 px-2.5" style={{ color: fg }}>
                                  {slot.subject || "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* 2E-create. create_notes (v2) */}
            {parsedResult.preview.createNotes.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.createNotes}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, createNotes: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      ساخت یادداشت‌های جدید ({toPersianDigits(parsedResult.preview.createNotes.length)} نوت)
                    </span>
                  </span>
                </label>

                <div className="space-y-2.5">
                  {parsedResult.preview.createNotes.map((noteEntry, nIdx) => (
                    <div
                      key={`create-note-${nIdx}`}
                      className="rounded-xl border p-3 space-y-2"
                      style={{
                        backgroundColor: surfaceBg,
                        borderColor: noteEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold flex items-center gap-1.5" style={{ color: fg }}>
                          <Notebook className="h-3.5 w-3.5 text-indigo-400" />
                          <span>{noteEntry.previewLabel}</span>
                          {noteEntry.item.is_pinned && (
                            <Pin className="h-3 w-3 text-amber-400 fill-amber-400" />
                          )}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border"
                            style={{ borderColor: cardBorder, color: fgMuted }}
                          >
                            <Folder className="h-3 w-3 text-indigo-400" />
                            <span>{noteEntry.folderName || "ریشه (همه یادداشت‌ها)"}</span>
                          </span>
                          {noteEntry.cleanTags.map((tg) => (
                            <span
                              key={tg}
                              className="px-1.5 py-0.5 rounded border"
                              style={{ borderColor: cardBorder, color: fgMuted }}
                            >
                              #{tg}
                            </span>
                          ))}
                        </div>
                      </div>

                      {!noteEntry.valid && noteEntry.warning ? (
                        <div className="text-[11px] text-rose-400">{noteEntry.warning}</div>
                      ) : (
                        <div
                          className="rounded-lg border p-2.5 text-xs leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto"
                          style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fg }}
                        >
                          {noteEntry.item.content}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 2D-2. append_notes */}
            {parsedResult.preview.appendNotes.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.appendNotes}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, appendNotes: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      الحاق به یادداشت‌ها ({toPersianDigits(parsedResult.preview.appendNotes.length)} نوت)
                    </span>
                  </span>
                </label>

                <div className="space-y-2.5">
                  {parsedResult.preview.appendNotes.map((noteEntry, nIdx) => (
                    <div
                      key={`${noteEntry.item.noteId}-${nIdx}`}
                      className="rounded-xl border p-3 space-y-2"
                      style={{
                        backgroundColor: surfaceBg,
                        borderColor: noteEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold flex items-center gap-1.5" style={{ color: fg }}>
                          <FileText className="h-3.5 w-3.5 text-emerald-400" />
                          <span>{noteEntry.previewLabel}</span>
                        </span>
                        {noteEntry.previewDetail && (
                          <span className="text-[11px] font-mono tabular-nums text-emerald-400">
                            {noteEntry.previewDetail}
                          </span>
                        )}
                      </div>

                      {!noteEntry.valid && noteEntry.warning ? (
                        <div className="text-[11px] text-rose-400">{noteEntry.warning}</div>
                      ) : (
                        <div className="space-y-1">
                          <div className="text-[10px] font-semibold text-emerald-400">
                            متن اضافه‌شونده به انتهای یادداشت:
                          </div>
                          <div
                            className="rounded-lg border p-2.5 text-xs leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto"
                            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fg }}
                          >
                            {noteEntry.item.appendContent}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 2E. format_notes */}
            {parsedResult.preview.formatNotes.length > 0 && (
              <div
                className="rounded-xl border p-3.5 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={selection.formatNotes}
                      onChange={(e) =>
                        setSelection((s) => ({ ...s, formatNotes: e.target.checked }))
                      }
                      className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>
                      مرتب‌سازی یادداشت‌ها ({toPersianDigits(parsedResult.preview.formatNotes.length)} نوت)
                    </span>
                  </span>
                </label>

                <div className="space-y-2.5">
                  {parsedResult.preview.formatNotes.map((noteEntry, nIdx) => {
                    const showDiff = Boolean(expandedFormatNoteDiffs[nIdx]);
                    return (
                      <div
                        key={`${noteEntry.item.noteId}-${nIdx}`}
                        className="rounded-xl border p-3 space-y-2"
                        style={{
                          backgroundColor: surfaceBg,
                          borderColor: noteEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-bold flex items-center gap-1.5" style={{ color: fg }}>
                            <FileText className="h-3.5 w-3.5 text-amber-400" />
                            <span>{noteEntry.previewLabel}</span>
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            {noteEntry.previewDetail && (
                              <span className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                                {noteEntry.previewDetail}
                              </span>
                            )}
                            {noteEntry.valid && noteEntry.existingContent !== undefined && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedFormatNoteDiffs((prev) => ({
                                    ...prev,
                                    [nIdx]: !prev[nIdx],
                                  }))
                                }
                                className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium hover:bg-white/5 cursor-pointer"
                                style={{ borderColor: cardBorder, color: fgMuted }}
                              >
                                <Eye className="h-3 w-3 text-indigo-400" />
                                <span>{showDiff ? "بستن مقایسه" : "مقایسه قبل و بعد"}</span>
                              </button>
                            )}
                          </div>
                        </div>
                        {!noteEntry.valid && noteEntry.warning ? (
                          <div className="text-[11px] text-rose-400">{noteEntry.warning}</div>
                        ) : showDiff ? (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <div className="text-[10px] font-semibold text-rose-400">
                                متن فعلی (قبل):
                              </div>
                              <div
                                className="rounded-lg border p-2.5 text-xs leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto"
                                style={{
                                  backgroundColor: subSurfaceBg,
                                  borderColor: cardBorder,
                                  color: fgMuted,
                                }}
                              >
                                {noteEntry.existingContent || "—"}
                              </div>
                            </div>
                            <div className="space-y-1">
                              <div className="text-[10px] font-semibold text-emerald-400">
                                متن پیشنهادی (بعد):
                              </div>
                              <div
                                className="rounded-lg border p-2.5 text-xs leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto"
                                style={{
                                  backgroundColor: subSurfaceBg,
                                  borderColor: "rgba(16, 185, 129, 0.35)",
                                  color: fg,
                                }}
                              >
                                {noteEntry.item.newContent}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div
                            className="rounded-lg border p-2.5 text-xs leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto"
                            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fg }}
                          >
                            {noteEntry.item.newContent}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2F-habits. manage_habits (v2) */}
            {parsedResult.preview.manageHabits.length > 0 && (() => {
              const nonDeleteHabits = parsedResult.preview.manageHabits.filter(
                (h) => h.item.op !== "delete"
              );
              const deleteHabits = parsedResult.preview.manageHabits.filter(
                (h) => h.item.op === "delete"
              );
              const validDeleteHabitIds = deleteHabits
                .filter((h) => h.valid && !h.isSystemProtected && h.item.habitId)
                .map((h) => h.item.habitId!);

              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  {nonDeleteHabits.length > 0 && (
                    <div className="space-y-2.5">
                      <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                          <input
                            type="checkbox"
                            checked={selection.manageHabits}
                            onChange={(e) =>
                              setSelection((s) => ({ ...s, manageHabits: e.target.checked }))
                            }
                            className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                          />
                          <Flame className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          <span>
                            مدیریت عادت‌ها ({toPersianDigits(nonDeleteHabits.length)} مورد)
                          </span>
                        </span>
                      </label>

                      <div className="space-y-2">
                        {nonDeleteHabits.map((hEntry, hIdx) => {
                          const hasWeekdays = hEntry.item.target_weekdays !== undefined;
                          const normalizedDays = hasWeekdays
                            ? normalizeHabitWeekdays(hEntry.item.target_weekdays)
                            : [];
                          const daySet = new Set(normalizedDays);
                          const isDaily = hasWeekdays && isDailyHabitSchedule(normalizedDays);
                          const scheduleText =
                            hEntry.scheduleLabel ||
                            (hasWeekdays ? formatHabitWeekdaysPersian(normalizedDays) : "");

                          return (
                            <div
                              key={`habit-${hIdx}`}
                              className="rounded-xl border p-2.5 space-y-2 text-xs"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: hEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                              }}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                      hEntry.item.op === "add"
                                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-400"
                                        : "border-indigo-500/35 bg-indigo-500/10 text-indigo-400"
                                    }`}
                                  >
                                    {hEntry.item.op === "add" ? "+ عادت جدید" : "ویرایش"}
                                  </span>
                                  {hEntry.item.color && (
                                    <span
                                      className="h-2.5 w-2.5 rounded-full shrink-0"
                                      style={{ backgroundColor: hEntry.item.color }}
                                    />
                                  )}
                                  <span className="font-bold truncate" style={{ color: fg }}>
                                    {hEntry.previewLabel}
                                  </span>
                                  {hEntry.existingName &&
                                    hEntry.item.name &&
                                    hEntry.existingName !== hEntry.item.name && (
                                      <span className="text-[11px] line-through opacity-55" style={{ color: fgMuted }}>
                                        ({hEntry.existingName})
                                      </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]" style={{ color: fgMuted }}>
                                  {hEntry.groupName && (
                                    <span className="px-2 py-0.5 rounded border" style={{ borderColor: cardBorder }}>
                                      گروه: {hEntry.groupName}
                                    </span>
                                  )}
                                  {hasWeekdays && (
                                    <span
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-bold ${
                                        isDaily
                                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                          : "border-indigo-500/30 bg-indigo-500/10 text-indigo-400"
                                      }`}
                                    >
                                      <Calendar className="h-2.5 w-2.5" />
                                      <span>برنامه: {scheduleText}</span>
                                    </span>
                                  )}
                                  {hEntry.item.allow_bonus_days !== undefined && (
                                    <span
                                      className={`px-2 py-0.5 rounded border ${
                                        hEntry.item.allow_bonus_days
                                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                          : "border-slate-500/30 bg-slate-500/10"
                                      }`}
                                    >
                                      {hEntry.item.allow_bonus_days
                                        ? "ثبت اضافه روز استراحت: مجاز"
                                        : "ثبت اضافه روز استراحت: قفل"}
                                    </span>
                                  )}
                                  {hEntry.item.reminder_time && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono tabular-nums" style={{ borderColor: cardBorder }}>
                                      <Clock className="h-2.5 w-2.5" />
                                      <span>{hEntry.item.reminder_time}</span>
                                    </span>
                                  )}
                                  {!hEntry.valid && hEntry.warning && (
                                    <span className="text-rose-400">{hEntry.warning}</span>
                                  )}
                                </div>
                              </div>

                              {hasWeekdays && (
                                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                  <span className="text-[10px] ml-1" style={{ color: fgMuted }}>
                                    روزهای هدف:
                                  </span>
                                  {PERSIAN_WEEKDAY_ITEMS.map((day) => {
                                    const active = daySet.has(day.index);
                                    return (
                                      <span
                                        key={day.index}
                                        title={day.fullLabel}
                                        className={`inline-flex items-center justify-center min-w-[24px] h-5 px-1.5 rounded text-[10px] font-bold border ${
                                          active
                                            ? "border-indigo-500/45 bg-indigo-500/15 text-indigo-300"
                                            : "border-dashed opacity-45"
                                        }`}
                                        style={
                                          active
                                            ? undefined
                                            : { borderColor: cardBorder, color: fgMuted }
                                        }
                                      >
                                        {day.shortLabel}
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {deleteHabits.length > 0 && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 space-y-2.5">
                      <label className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold text-rose-400">
                          <input
                            type="checkbox"
                            disabled={validDeleteHabitIds.length === 0}
                            checked={
                              selection.allowHabitDeletes &&
                              validDeleteHabitIds.length > 0 &&
                              validDeleteHabitIds.every((id) =>
                                selection.selectedDeleteHabitIds.includes(id)
                              )
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelection((s) => ({
                                ...s,
                                allowHabitDeletes: checked,
                                selectedDeleteHabitIds: checked ? [...validDeleteHabitIds] : [],
                              }));
                            }}
                            className="accent-rose-500 h-4 w-4 rounded cursor-pointer"
                          />
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>حذف عادت‌ها ({toPersianDigits(deleteHabits.length)} مورد)</span>
                        </span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border border-rose-500/35 text-rose-300">
                          پیش‌فرض غیرفعال
                        </span>
                      </label>

                      <div className="space-y-1.5">
                        {deleteHabits.map((hEntry, hIdx) => {
                          const habitId = hEntry.item.habitId || "";
                          const locked = Boolean(hEntry.isSystemProtected || !hEntry.valid);
                          const isChecked =
                            !locked && selection.selectedDeleteHabitIds.includes(habitId);
                          return (
                            <label
                              key={`del-habit-${hIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs cursor-pointer"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: isChecked
                                  ? "rgba(244, 63, 94, 0.55)"
                                  : "rgba(244, 63, 94, 0.25)",
                              }}
                            >
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  disabled={locked}
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (!habitId || locked) return;
                                    const checked = e.target.checked;
                                    setSelection((s) => {
                                      const nextIds = checked
                                        ? Array.from(new Set([...s.selectedDeleteHabitIds, habitId]))
                                        : s.selectedDeleteHabitIds.filter((id) => id !== habitId);
                                      return {
                                        ...s,
                                        allowHabitDeletes: nextIds.length > 0,
                                        selectedDeleteHabitIds: nextIds,
                                      };
                                    });
                                  }}
                                  className="accent-rose-500 h-4 w-4 rounded cursor-pointer disabled:opacity-40"
                                />
                                {hEntry.isSystemProtected ? (
                                  <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                )}
                                <span className="font-bold" style={{ color: fg }}>
                                  {hEntry.existingName || hEntry.previewLabel}
                                </span>
                              </div>
                              {!hEntry.valid && hEntry.warning && (
                                <span className="text-[11px] text-rose-400">{hEntry.warning}</span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 2G-srs. manage_srs (v2) */}
            {parsedResult.preview.manageSrs.length > 0 && (() => {
              const nonDeleteSrs = parsedResult.preview.manageSrs.filter(
                (s) => s.item.op !== "delete"
              );
              const deleteSrs = parsedResult.preview.manageSrs.filter(
                (s) => s.item.op === "delete"
              );
              const validDeleteTopicIds = deleteSrs
                .filter((s) => s.valid && s.item.topicId)
                .map((s) => s.item.topicId!);

              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  {nonDeleteSrs.length > 0 && (
                    <div className="space-y-2.5">
                      <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                          <input
                            type="checkbox"
                            checked={selection.manageSrs}
                            onChange={(e) =>
                              setSelection((s) => ({ ...s, manageSrs: e.target.checked }))
                            }
                            className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                          />
                          <Brain className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                          <span>
                            مرور فاصله‌دار SRS ({toPersianDigits(nonDeleteSrs.length)} مورد)
                          </span>
                        </span>
                      </label>

                      <div className="space-y-2">
                        {nonDeleteSrs.map((srsEntry, sIdx) => (
                          <div
                            key={`srs-${sIdx}`}
                            className="rounded-xl border p-2.5 space-y-1.5 text-xs"
                            style={{
                              backgroundColor: surfaceBg,
                              borderColor: srsEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                    srsEntry.item.op === "add"
                                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-400"
                                      : "border-indigo-500/35 bg-indigo-500/10 text-indigo-400"
                                  }`}
                                >
                                  {srsEntry.item.op === "add"
                                    ? "+ موضوع جدید"
                                    : srsEntry.item.op === "reschedule"
                                      ? "زمان‌بندی مجدد"
                                      : "ویرایش"}
                                </span>
                                <span className="font-bold truncate" style={{ color: fg }}>
                                  {srsEntry.previewLabel}
                                </span>
                              </div>
                              {srsEntry.existingStageLabel && (
                                <span
                                  className="text-[10px] font-mono tabular-nums px-2 py-0.5 rounded border"
                                  style={{ borderColor: cardBorder, color: fgMuted }}
                                >
                                  مرحله فعلی: {srsEntry.existingStageLabel}
                                </span>
                              )}
                            </div>

                            {!srsEntry.valid && srsEntry.warning ? (
                              <div className="text-[11px] text-rose-400">{srsEntry.warning}</div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                {srsEntry.item.next_review_date && (
                                  <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                                    {srsEntry.existingNextReviewDate && (
                                      <>
                                        <span style={{ color: fgMuted }}>
                                          {formatDateMoveLabel(srsEntry.existingNextReviewDate)}
                                        </span>
                                        <ArrowLeft className="h-3 w-3 text-indigo-400" />
                                      </>
                                    )}
                                    <span className="font-bold text-indigo-400">
                                      {formatDateMoveLabel(srsEntry.item.next_review_date)}
                                    </span>
                                  </span>
                                )}
                                {srsEntry.item.reset_stage && (
                                  <span className="px-2 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-400 text-[10px]">
                                    ریست مرحله به ۰
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {deleteSrs.length > 0 && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 space-y-2.5">
                      <label className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold text-rose-400">
                          <input
                            type="checkbox"
                            disabled={validDeleteTopicIds.length === 0}
                            checked={
                              selection.allowSrsDeletes &&
                              validDeleteTopicIds.length > 0 &&
                              validDeleteTopicIds.every((id) =>
                                selection.selectedDeleteTopicIds.includes(id)
                              )
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelection((s) => ({
                                ...s,
                                allowSrsDeletes: checked,
                                selectedDeleteTopicIds: checked ? [...validDeleteTopicIds] : [],
                              }));
                            }}
                            className="accent-rose-500 h-4 w-4 rounded cursor-pointer"
                          />
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>حذف موضوعات SRS ({toPersianDigits(deleteSrs.length)} مورد)</span>
                        </span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border border-rose-500/35 text-rose-300">
                          پیش‌فرض غیرفعال
                        </span>
                      </label>

                      <div className="space-y-1.5">
                        {deleteSrs.map((srsEntry, sIdx) => {
                          const topicId = srsEntry.item.topicId || "";
                          const isChecked =
                            srsEntry.valid && selection.selectedDeleteTopicIds.includes(topicId);
                          return (
                            <label
                              key={`del-srs-${sIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs cursor-pointer"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: isChecked
                                  ? "rgba(244, 63, 94, 0.55)"
                                  : "rgba(244, 63, 94, 0.25)",
                              }}
                            >
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  disabled={!srsEntry.valid}
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (!topicId || !srsEntry.valid) return;
                                    const checked = e.target.checked;
                                    setSelection((s) => {
                                      const nextIds = checked
                                        ? Array.from(
                                            new Set([...s.selectedDeleteTopicIds, topicId])
                                          )
                                        : s.selectedDeleteTopicIds.filter((id) => id !== topicId);
                                      return {
                                        ...s,
                                        allowSrsDeletes: nextIds.length > 0,
                                        selectedDeleteTopicIds: nextIds,
                                      };
                                    });
                                  }}
                                  className="accent-rose-500 h-4 w-4 rounded cursor-pointer disabled:opacity-40"
                                />
                                <Trash2 className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                <span className="font-bold" style={{ color: fg }}>
                                  {srsEntry.existingTitle || srsEntry.previewLabel}
                                </span>
                              </div>
                              {!srsEntry.valid && srsEntry.warning && (
                                <span className="text-[11px] text-rose-400">{srsEntry.warning}</span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 2G-calls. manage_calls (v2) */}
            {parsedResult.preview.manageCalls.length > 0 && (() => {
              const nonDeleteCalls = parsedResult.preview.manageCalls.filter(
                (c) => c.item.op !== "delete"
              );
              const deleteCalls = parsedResult.preview.manageCalls.filter(
                (c) => c.item.op === "delete"
              );
              const validDeleteCallIds = deleteCalls
                .filter((c) => c.valid && c.item.callId)
                .map((c) => c.item.callId!);

              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  {nonDeleteCalls.length > 0 && (() => {
                    const hasValidNonDeleteCalls = nonDeleteCalls.some((c) => c.valid);
                    return (
                    <div className="space-y-2.5">
                      <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                          <input
                            type="checkbox"
                            disabled={!hasValidNonDeleteCalls}
                            checked={selection.manageCalls && hasValidNonDeleteCalls}
                            onChange={(e) =>
                              setSelection((s) => ({ ...s, manageCalls: e.target.checked }))
                            }
                            className="accent-indigo-600 h-4 w-4 rounded cursor-pointer disabled:opacity-40"
                          />
                          <PhoneCall className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                          <span>
                            تماس‌های اجباری اندروید ({toPersianDigits(nonDeleteCalls.length)} مورد)
                          </span>
                        </span>
                      </label>

                      <div className="space-y-2">
                        {nonDeleteCalls.map((callEntry, cIdx) => {
                          const steps = callEntry.item.steps || [];
                          return (
                            <div
                              key={`call-${cIdx}`}
                              className="rounded-xl border p-3 space-y-2 text-xs"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: callEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                              }}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                      callEntry.item.op === "add"
                                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-400"
                                        : "border-indigo-500/35 bg-indigo-500/10 text-indigo-400"
                                    }`}
                                  >
                                    {callEntry.item.op === "add" ? "+ تماس جدید" : "ویرایش تماس"}
                                  </span>
                                  <span className="font-bold truncate" style={{ color: fg }}>
                                    {callEntry.previewLabel}
                                  </span>
                                  {callEntry.existingTitle &&
                                    callEntry.item.title &&
                                    callEntry.existingTitle !== callEntry.item.title && (
                                      <span className="text-[11px] line-through opacity-55" style={{ color: fgMuted }}>
                                        ({callEntry.existingTitle})
                                      </span>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]" style={{ color: fgMuted }}>
                                  {callEntry.previewDetail && (
                                    <span className="px-2 py-0.5 rounded border" style={{ borderColor: cardBorder }}>
                                      {callEntry.previewDetail}
                                    </span>
                                  )}
                                  {typeof callEntry.preservedAudioCount === "number" &&
                                    callEntry.preservedAudioCount > 0 && (
                                      <span className="px-2 py-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 text-emerald-400 font-semibold">
                                        {toPersianDigits(callEntry.preservedAudioCount)} صدای محلی حفظ می‌شود
                                      </span>
                                    )}
                                </div>
                              </div>

                              {callEntry.isActiveCallProtected && (
                                <div className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-bold text-rose-400">
                                  <Lock className="h-3 w-3 shrink-0" />
                                  <span>قفل حفاظتی تماس فعال</span>
                                </div>
                              )}

                              {!callEntry.valid && callEntry.warning ? (
                                <div className="text-[11px] text-rose-400">{callEntry.warning}</div>
                              ) : (
                                steps.length > 0 && (
                                  <div className="space-y-1 pt-1 border-t" style={{ borderColor: cardBorder }}>
                                    {steps.map((st, sIdx) => {
                                      const refInfo = callEntry.stepRefResolutions?.[sIdx];
                                      return (
                                        <div
                                          key={`call-${cIdx}-st-${sIdx}`}
                                          className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                                        >
                                          <span className="truncate" style={{ color: fg }}>
                                            {toPersianDigits(sIdx + 1)}. {st.text}
                                          </span>
                                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]" style={{ color: fgMuted }}>
                                            <span>
                                              {st.step_type === "timer"
                                                ? `تایمر ${toPersianDigits(st.duration_minutes || 10)}د`
                                                : st.step_type === "guided_views"
                                                  ? "صفحات مجاز"
                                                  : "تایید"}
                                            </span>
                                            {refInfo && (
                                              <span
                                                className={`px-1.5 py-0.5 rounded border ${
                                                  refInfo.found
                                                    ? "border-indigo-500/35 bg-indigo-500/10 text-indigo-300"
                                                    : "border-rose-500/35 bg-rose-500/10 text-rose-400"
                                                }`}
                                              >
                                                {refInfo.found
                                                  ? `لینک: ${refInfo.resolvedTitle}`
                                                  : `مرجع نامعتبر (@ref:${refInfo.ref})`}
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                    );
                  })()}

                  {deleteCalls.length > 0 && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 space-y-2.5">
                      <label className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold text-rose-400">
                          <input
                            type="checkbox"
                            disabled={validDeleteCallIds.length === 0}
                            checked={
                              selection.allowCallDeletes &&
                              validDeleteCallIds.length > 0 &&
                              validDeleteCallIds.every((id) =>
                                selection.selectedDeleteCallIds.includes(id)
                              )
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelection((s) => ({
                                ...s,
                                allowCallDeletes: checked,
                                selectedDeleteCallIds: checked ? [...validDeleteCallIds] : [],
                              }));
                            }}
                            className="accent-rose-500 h-4 w-4 rounded cursor-pointer"
                          />
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            حذف تماس‌های اجباری ({toPersianDigits(deleteCalls.length)} مورد)
                          </span>
                        </span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border border-rose-500/35 text-rose-300">
                          پیش‌فرض غیرفعال
                        </span>
                      </label>

                      <div className="space-y-1.5">
                        {deleteCalls.map((callEntry, cIdx) => {
                          const callId = callEntry.item.callId || "";
                          const isChecked =
                            callEntry.valid && selection.selectedDeleteCallIds.includes(callId);
                          return (
                            <label
                              key={`del-call-${cIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs cursor-pointer"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: isChecked
                                  ? "rgba(244, 63, 94, 0.55)"
                                  : "rgba(244, 63, 94, 0.25)",
                              }}
                            >
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  disabled={!callEntry.valid}
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (!callId || !callEntry.valid) return;
                                    const checked = e.target.checked;
                                    setSelection((s) => {
                                      const nextIds = checked
                                        ? Array.from(new Set([...s.selectedDeleteCallIds, callId]))
                                        : s.selectedDeleteCallIds.filter((id) => id !== callId);
                                      return {
                                        ...s,
                                        allowCallDeletes: nextIds.length > 0,
                                        selectedDeleteCallIds: nextIds,
                                      };
                                    });
                                  }}
                                  className="accent-rose-500 h-4 w-4 rounded cursor-pointer disabled:opacity-40"
                                />
                                <Trash2 className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                <span className="font-bold" style={{ color: fg }}>
                                  {callEntry.existingTitle || callEntry.previewLabel}
                                </span>
                              </div>
                              {(!callEntry.valid && callEntry.warning) || callEntry.isActiveCallProtected ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-rose-400">
                                  {callEntry.isActiveCallProtected && <Lock className="h-3 w-3 shrink-0" />}
                                  <span>{callEntry.warning}</span>
                                </span>
                              ) : null}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 2H-motivation. update_motivation (v2) */}
            {parsedResult.preview.updateMotivation && (() => {
              const mot = parsedResult.preview.updateMotivation;
              const hasNonDeleteMot = Boolean(
                mot.item.konkur_date ||
                  mot.item.final_exams_date ||
                  (mot.item.add_memories?.length ?? 0) > 0
              );
              const validDeleteMemIds = mot.deleteMemoriesInfo
                .filter((m) => m.found)
                .map((m) => m.id);

              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  {hasNonDeleteMot && (
                    <div className="space-y-2.5">
                      <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                          <input
                            type="checkbox"
                            checked={selection.updateMotivation}
                            onChange={(e) =>
                              setSelection((s) => ({ ...s, updateMotivation: e.target.checked }))
                            }
                            className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                          />
                          <Heart className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                          <span>به‌روزرسانی بخش انگیزه و روزشمارها</span>
                        </span>
                      </label>

                      <div
                        className="rounded-xl border p-3 space-y-2 text-xs"
                        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                      >
                        {mot.item.konkur_date && (
                          <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-[11px]">
                            <span className="font-sans font-semibold" style={{ color: fgMuted }}>
                              تاریخ کنکور:
                            </span>
                            <span style={{ color: fgMuted }}>
                              {formatDateMoveLabel(mot.currentKonkurDate)}
                            </span>
                            <ArrowLeft className="h-3 w-3 text-indigo-400" />
                            <span className="font-bold text-indigo-400">
                              {formatDateMoveLabel(mot.item.konkur_date)}
                            </span>
                          </div>
                        )}

                        {mot.item.final_exams_date && (
                          <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-[11px]">
                            <span className="font-sans font-semibold" style={{ color: fgMuted }}>
                              تاریخ امتحانات نهایی:
                            </span>
                            <span style={{ color: fgMuted }}>
                              {formatDateMoveLabel(mot.currentFinalExamsDate)}
                            </span>
                            <ArrowLeft className="h-3 w-3 text-indigo-400" />
                            <span className="font-bold text-indigo-400">
                              {formatDateMoveLabel(mot.item.final_exams_date)}
                            </span>
                          </div>
                        )}

                        {mot.item.add_memories && mot.item.add_memories.length > 0 && (
                          <div className="space-y-1.5 pt-1">
                            <div className="text-[11px] font-semibold" style={{ color: fgMuted }}>
                              ثبت خاطره/نکته انگیزشی جدید ({toPersianDigits(mot.item.add_memories.length)} مورد):
                            </div>
                            {mot.item.add_memories.map((m, mIdx) => (
                              <div
                                key={mIdx}
                                className="rounded-lg border p-2 space-y-0.5"
                                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                              >
                                <div className="font-bold text-xs" style={{ color: fg }}>
                                  {m.title}
                                </div>
                                {m.description && (
                                  <div className="text-[11px]" style={{ color: fgMuted }}>
                                    {m.description}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {mot.deleteMemoriesInfo.length > 0 && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 space-y-2.5">
                      <label className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold text-rose-400">
                          <input
                            type="checkbox"
                            disabled={validDeleteMemIds.length === 0}
                            checked={
                              selection.allowMotivationMemoryDeletes &&
                              validDeleteMemIds.length > 0 &&
                              validDeleteMemIds.every((id) =>
                                selection.selectedDeleteMemoryIds.includes(id)
                              )
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelection((s) => ({
                                ...s,
                                allowMotivationMemoryDeletes: checked,
                                selectedDeleteMemoryIds: checked ? [...validDeleteMemIds] : [],
                              }));
                            }}
                            className="accent-rose-500 h-4 w-4 rounded cursor-pointer"
                          />
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            حذف خاطرات انگیزشی ({toPersianDigits(mot.deleteMemoriesInfo.length)} مورد)
                          </span>
                        </span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border border-rose-500/35 text-rose-300">
                          پیش‌فرض غیرفعال
                        </span>
                      </label>

                      <div className="space-y-1.5">
                        {mot.deleteMemoriesInfo.map((mInfo, mIdx) => {
                          const isChecked =
                            mInfo.found && selection.selectedDeleteMemoryIds.includes(mInfo.id);
                          return (
                            <label
                              key={`del-mot-${mIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs cursor-pointer"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: isChecked
                                  ? "rgba(244, 63, 94, 0.55)"
                                  : "rgba(244, 63, 94, 0.25)",
                              }}
                            >
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  disabled={!mInfo.found}
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (!mInfo.found) return;
                                    const checked = e.target.checked;
                                    setSelection((s) => {
                                      const nextIds = checked
                                        ? Array.from(
                                            new Set([...s.selectedDeleteMemoryIds, mInfo.id])
                                          )
                                        : s.selectedDeleteMemoryIds.filter((id) => id !== mInfo.id);
                                      return {
                                        ...s,
                                        allowMotivationMemoryDeletes: nextIds.length > 0,
                                        selectedDeleteMemoryIds: nextIds,
                                      };
                                    });
                                  }}
                                  className="accent-rose-500 h-4 w-4 rounded cursor-pointer disabled:opacity-40"
                                />
                                <Trash2 className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                <span className="font-bold" style={{ color: fg }}>
                                  {mInfo.found ? mInfo.title || mInfo.id : mInfo.id}
                                </span>
                              </div>
                              {!mInfo.found && (
                                <span className="text-[11px] text-rose-400">
                                  خاطره با این شناسه یافت نشد
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 2E-1. coach_persona_update (v2) */}
            {parsedResult.preview.coachPersonaUpdate && (() => {
              const personaUpdate = parsedResult.preview.coachPersonaUpdate;
              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                      <input
                        type="checkbox"
                        checked={selection.coachPersonaUpdate}
                        onChange={(e) =>
                          setSelection((s) => ({ ...s, coachPersonaUpdate: e.target.checked }))
                        }
                        className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                      />
                      <UserCheck className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                      <span>
                        {personaUpdate.previewLabel} (
                        {toPersianDigits(personaUpdate.updatedFields.length)} بخش)
                      </span>
                    </span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {personaUpdate.updatedFields.map((fieldKey) => {
                      const nextValue = personaUpdate.item[fieldKey];
                      const prevValue = personaUpdate.existingPersona?.[fieldKey] || "";
                      return (
                        <div
                          key={`persona-field-${fieldKey}`}
                          className="rounded-xl border p-2.5 space-y-1.5"
                          style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                        >
                          <div className="text-[11px] font-bold text-indigo-400">
                            {COACH_PERSONA_FIELD_LABELS[fieldKey]}
                          </div>
                          {prevValue && prevValue !== nextValue && (
                            <div
                              className="text-[11px] leading-relaxed line-through opacity-55 whitespace-pre-wrap break-words"
                              style={{ color: fgMuted }}
                            >
                              {prevValue}
                            </div>
                          )}
                          <div
                            className="text-xs leading-relaxed whitespace-pre-wrap break-words"
                            style={{ color: fg }}
                          >
                            {nextValue}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* 2E-2. session_handoff_update (v2) */}
            {parsedResult.preview.sessionHandoffUpdate && (() => {
              const handoffUpdate = parsedResult.preview.sessionHandoffUpdate;
              return (
                <div
                  className="rounded-xl border p-3.5 space-y-3"
                  style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                >
                  <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                      <input
                        type="checkbox"
                        checked={selection.sessionHandoffUpdate}
                        onChange={(e) =>
                          setSelection((s) => ({ ...s, sessionHandoffUpdate: e.target.checked }))
                        }
                        className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                      />
                      <Compass className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      <span>
                        {handoffUpdate.previewLabel} (
                        {toPersianDigits(handoffUpdate.updatedFields.length)} بخش)
                      </span>
                    </span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {handoffUpdate.updatedFields.map((fieldKey) => {
                      const nextValue = handoffUpdate.item[fieldKey];
                      const prevValue = handoffUpdate.existingHandoff?.[fieldKey] || "";
                      return (
                        <div
                          key={`handoff-field-${fieldKey}`}
                          className="rounded-xl border p-2.5 space-y-1.5"
                          style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                        >
                          <div className="text-[11px] font-bold text-emerald-400">
                            {SESSION_HANDOFF_FIELD_LABELS[fieldKey]}
                          </div>
                          {prevValue && prevValue !== nextValue && (
                            <div
                              className="text-[11px] leading-relaxed line-through opacity-55 whitespace-pre-wrap break-words"
                              style={{ color: fgMuted }}
                            >
                              {prevValue}
                            </div>
                          )}
                          <div
                            className="text-xs leading-relaxed whitespace-pre-wrap break-words"
                            style={{ color: fg }}
                          >
                            {nextValue}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* 2F. memory_updates (unlocked vs locked anti-cheat opt-in) */}
            {parsedResult.preview.memoryUpdates.length > 0 && (() => {
              const unlockedMemoryUpdates = parsedResult.preview.memoryUpdates.filter(
                (entry) => !entry.isLockedTarget
              );
              const lockedMemoryUpdates = parsedResult.preview.memoryUpdates.filter(
                (entry) => entry.isLockedTarget
              );

              return (
                <>
                  {unlockedMemoryUpdates.length > 0 && (
                    <div
                      className="rounded-xl border p-3.5 space-y-3"
                      style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                    >
                      <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-xs font-bold" style={{ color: fg }}>
                          <input
                            type="checkbox"
                            checked={selection.memoryUpdates}
                            onChange={(e) =>
                              setSelection((s) => ({ ...s, memoryUpdates: e.target.checked }))
                            }
                            className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
                          />
                          <span>
                            به‌روزرسانی حافظه مربی ({toPersianDigits(unlockedMemoryUpdates.length)} تغییر)
                          </span>
                        </span>
                      </label>

                      <div className="space-y-2">
                        {unlockedMemoryUpdates.map((memEntry, mIdx) => {
                          const badge = getMemoryDiffBadge(memEntry.item, memEntry.oldConfidence);
                          const createsLock =
                            memEntry.item.op === "add" &&
                            (memEntry.item.locked === true || memEntry.item.category === "anti_cheat");
                          return (
                            <div
                              key={mIdx}
                              className="rounded-xl border p-2.5 space-y-1.5"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: memEntry.valid ? cardBorder : "rgba(244, 63, 94, 0.4)",
                              }}
                            >
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                <span className={`px-2 py-0.5 rounded-md border font-bold ${badge.className}`}>
                                  {badge.label}
                                </span>
                                {createsLock && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-400 font-bold">
                                    <Lock className="h-2.5 w-2.5" />
                                    <span>قفل ضدتقلب</span>
                                  </span>
                                )}
                                <span
                                  className="px-2 py-0.5 rounded-md border"
                                  style={{ borderColor: cardBorder, color: fgMuted }}
                                >
                                  {AI_MEMORY_CATEGORY_LABELS[memEntry.item.category]}
                                </span>
                                <span
                                  className="px-2 py-0.5 rounded-md border font-mono tabular-nums"
                                  style={{ borderColor: cardBorder, color: fg }}
                                >
                                  {memEntry.oldConfidence !== undefined &&
                                  memEntry.item.op !== "remove" &&
                                  memEntry.oldConfidence !== memEntry.item.confidence
                                    ? `${toPersianDigits(memEntry.oldConfidence)}/۱۰ ← ${toPersianDigits(memEntry.item.confidence)}/۱۰`
                                    : `${toPersianDigits(memEntry.item.confidence)}/۱۰`}
                                </span>
                              </div>

                              {!memEntry.valid && memEntry.warning ? (
                                <div className="text-[11px] text-rose-400">{memEntry.warning}</div>
                              ) : (
                                <>
                                  {memEntry.existingText &&
                                    (memEntry.item.op === "remove" ||
                                      memEntry.existingText !== memEntry.item.text) && (
                                      <div className="text-[11px] line-through opacity-55" style={{ color: fgMuted }}>
                                        {memEntry.existingText}
                                      </div>
                                    )}
                                  {memEntry.item.op !== "remove" && (
                                    <div className="text-xs leading-relaxed" style={{ color: fg }}>
                                      {memEntry.item.text}
                                    </div>
                                  )}
                                  {memEntry.item.lock_reason && (
                                    <div className="text-[11px]" style={{ color: fgMuted }}>
                                      علت قفل: {memEntry.item.lock_reason}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {lockedMemoryUpdates.length > 0 && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-xs font-bold text-rose-400">
                          <Lock className="h-4 w-4 shrink-0" />
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          <span>
                            تغییر یا حذف قوانین قفل‌شده ضدتقلب ({toPersianDigits(lockedMemoryUpdates.length)} مورد)
                          </span>
                        </span>
                        <span className="text-[11px] text-rose-300/80">
                          پیش‌فرض غیرفعال — تایید صریح لازم است
                        </span>
                      </div>

                      <p className="text-[11px] leading-relaxed text-rose-200/85">
                        تغییر یا حذف قوانین ضدتقلب فقط پس از بازجویی و ارائه دلیل خطای انسانی توسط هوش مصنوعی مجاز است.
                      </p>

                      <div className="space-y-2">
                        {lockedMemoryUpdates.map((memEntry, lIdx) => {
                          const badge = getMemoryDiffBadge(memEntry.item, memEntry.oldConfidence);
                          const entryLockedIds = getEntryLockedTargetIds(memEntry, memoryById);
                          const canSelect = memEntry.valid && entryLockedIds.length > 0;
                          const isChecked =
                            canSelect &&
                            selection.allowLockedMemoryChanges &&
                            entryLockedIds.every((id) => selection.selectedLockedMemoryIds.includes(id));

                          return (
                            <div
                              key={lIdx}
                              className="rounded-xl border p-2.5 space-y-2"
                              style={{
                                backgroundColor: surfaceBg,
                                borderColor: memEntry.valid
                                  ? "rgba(244, 63, 94, 0.35)"
                                  : "rgba(244, 63, 94, 0.55)",
                              }}
                            >
                              <label
                                className={`flex items-start gap-2.5 ${
                                  canSelect ? "cursor-pointer" : "opacity-75 cursor-not-allowed"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={!canSelect}
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (!canSelect) return;
                                    setSelection((s) => {
                                      const prevSet = new Set(s.selectedLockedMemoryIds);
                                      if (e.target.checked) {
                                        entryLockedIds.forEach((id) => prevSet.add(id));
                                      } else {
                                        entryLockedIds.forEach((id) => prevSet.delete(id));
                                      }
                                      const nextIds = Array.from(prevSet);
                                      return {
                                        ...s,
                                        allowLockedMemoryChanges: nextIds.length > 0,
                                        selectedLockedMemoryIds: nextIds,
                                      };
                                    });
                                  }}
                                  className="accent-rose-600 h-4 w-4 rounded cursor-pointer mt-0.5 shrink-0"
                                />
                                <div className="flex-1 space-y-1.5 min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                    <span className={`px-2 py-0.5 rounded-md border font-bold ${badge.className}`}>
                                      {badge.label}
                                    </span>
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-400 font-bold">
                                      <Lock className="h-2.5 w-2.5" />
                                      <span>قفل ضدتقلب</span>
                                    </span>
                                    <span
                                      className="px-2 py-0.5 rounded-md border"
                                      style={{ borderColor: cardBorder, color: fgMuted }}
                                    >
                                      {AI_MEMORY_CATEGORY_LABELS[memEntry.item.category]}
                                    </span>
                                  </div>

                                  {memEntry.existingText && (
                                    <div
                                      className={`text-xs leading-relaxed ${
                                        memEntry.item.op === "remove" ||
                                        (memEntry.valid && memEntry.existingText !== memEntry.item.text)
                                          ? "line-through opacity-65"
                                          : ""
                                      }`}
                                      style={{ color: fg }}
                                    >
                                      {memEntry.existingText}
                                    </div>
                                  )}

                                  {memEntry.valid && memEntry.item.op !== "remove" && (
                                    <div className="text-xs leading-relaxed" style={{ color: fg }}>
                                      {memEntry.item.text}
                                    </div>
                                  )}

                                  {memEntry.unlockReason && (
                                    <div className="text-[11px] leading-relaxed text-amber-300/90">
                                      دلیل ثبت‌شده توسط AI: {memEntry.unlockReason}
                                    </div>
                                  )}

                                  {!memEntry.valid && memEntry.warning && (
                                    <div className="text-[11px] text-rose-400 font-medium">
                                      {memEntry.warning}
                                    </div>
                                  )}
                                </div>
                              </label>
                            </div>
                          );
                        })}
                      </div>

                      {requiresLockedConfirmPhrase && (
                        <div
                          className="rounded-xl border p-3 space-y-2"
                          style={{ backgroundColor: surfaceBg, borderColor: "rgba(244, 63, 94, 0.4)" }}
                        >
                          <label className="block text-[11px] font-bold text-rose-300">
                            برای فعال‌سازی دکمه اعمال، عبارت دقیق «{AI_LOCKED_CONFIRM_PHRASE}» را تایپ کنید:
                          </label>
                          <input
                            type="text"
                            value={lockedConfirmPhrase}
                            onChange={(e) => setLockedConfirmPhrase(e.target.value)}
                            placeholder={AI_LOCKED_CONFIRM_PHRASE}
                            className="w-full rounded-lg border px-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-rose-500/50"
                            style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
                          />
                          {lockedConfirmPhrase.trim().length > 0 && !isLockedConfirmPhraseValid && (
                            <p className="text-[11px] text-rose-400">
                              عبارت واردشده هنوز با «{AI_LOCKED_CONFIRM_PHRASE}» مطابقت ندارد.
                            </p>
                          )}
                          {isLockedConfirmPhraseValid && (
                            <p className="text-[11px] text-emerald-400">
                              عبارت تایید مطابقت دارد. اعمال تغییر/حذف قانون قفل‌شده مجاز شد.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              );
            })()}

            {/* Confirm / Cancel */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleApplyPatch()}
                disabled={applyingPatch || !hasAnySelectedPatchSection || !isLockedConfirmPhraseValid}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white transition-colors disabled:opacity-40 cursor-pointer"
              >
                {applyingPatch ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>
                  {applyingPatch ? "در حال اعمال..." : "تایید و اعمال نهایی روی برنامه"}
                </span>
              </button>

              <button
                type="button"
                onClick={handleCancelPatch}
                disabled={applyingPatch}
                className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                <X className="h-3.5 w-3.5" />
                <span>لغو</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* بخش ۳: مدیریت حافظه بلندمدت مربی (X/۱۰۰)                          */}
      {/* ================================================================= */}
      <section
        className="rounded-2xl border p-4 sm:p-5 space-y-4"
        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-bold flex items-center gap-2" style={{ color: fg }}>
              <Sparkles className="h-4.5 w-4.5 text-amber-400 shrink-0" />
              <span>
                مدیریت حافظه بلندمدت مربی ({toPersianDigits(memoryItems.length)}/
                {toPersianDigits(MAX_AI_MEMORY_ITEMS)})
              </span>
            </h2>
            <p className="text-xs leading-relaxed" style={{ color: fgMuted }}>
              الگوهای رفتاری، زمان‌سنجی‌ها، قول‌ها و قوانین ضدتقلب که بین دستگاه‌ها روی سرور همگام می‌ماند. افزودن، ویرایش و حذف دستی غیرفعال است و ثبت، تغییر یا حذف نکات فقط از طریق گفتگو و پچ هوش مصنوعی انجام می‌شود.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadMemory()}
              disabled={loadingMemory}
              title="همگام‌سازی مجدد حافظه از سرور"
              aria-label="همگام‌سازی مجدد حافظه از سرور"
              className="inline-flex items-center justify-center rounded-xl border h-8 w-8 transition-colors hover:bg-white/5 cursor-pointer disabled:opacity-50"
              style={{ borderColor: cardBorder, color: fgMuted }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingMemory ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Coach Persona & Session Handoff Cards (Option A: Read & AI-Review Copy Only) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* Coach Persona Card */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
                  <UserCheck className="h-4 w-4 text-indigo-400 shrink-0" />
                  <span>شخصیت ثابت مربی و پروفایل</span>
                </h3>
                {coachPersona?.updatedAt ? (
                  <div className="text-[10px] font-mono tabular-nums" style={{ color: fgMuted }}>
                    آخرین به‌روزرسانی: {formatShamsiDateTime(coachPersona.updatedAt).fullText}
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => void handleCopyContinuityReview("persona")}
                title="کپی برای بازبینی با AI"
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition-colors hover:bg-white/5 cursor-pointer"
                style={{
                  borderColor:
                    continuityCopiedKey === "persona" ? "rgba(16, 185, 129, 0.4)" : cardBorder,
                  color: continuityCopiedKey === "persona" ? "#34d399" : fgMuted,
                }}
              >
                {continuityCopiedKey === "persona" ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3 text-indigo-400" />
                )}
                <span>{continuityCopiedKey === "persona" ? "کپی شد" : "کپی برای بازبینی با AI"}</span>
              </button>
            </div>

            {!coachPersona ? (
              <div
                className="rounded-xl border p-3 text-[11px] leading-relaxed"
                style={{ backgroundColor: surfaceBg, borderColor: cardBorder, color: fgMuted }}
              >
                هنوز شخصیت ثابت مربی در حافظه ثبت نشده است. در بریف بالای صفحه، راهنمای ساخت اولیه به هوش مصنوعی داده می‌شود تا از طریق پچ ثبت شود.
              </div>
            ) : (
              <div className="space-y-2">
                {(
                  Object.keys(COACH_PERSONA_FIELD_LABELS) as Array<
                    keyof Omit<AiCoachPersona, "updatedAt">
                  >
                ).map((fieldKey) => {
                  const val = coachPersona[fieldKey];
                  if (!val) return null;
                  return (
                    <div
                      key={`card-persona-${fieldKey}`}
                      className="rounded-lg border p-2.5 space-y-1"
                      style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                    >
                      <div className="text-[10px] font-bold text-indigo-400">
                        {COACH_PERSONA_FIELD_LABELS[fieldKey]}
                      </div>
                      <p
                        className="text-xs leading-relaxed whitespace-pre-wrap break-words"
                        style={{ color: fg }}
                      >
                        {val}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Session Handoff Card */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
                  <Compass className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>نقطه ادامه جلسه قبل</span>
                </h3>
                {sessionHandoff?.updatedAt ? (
                  <div className="text-[10px] font-mono tabular-nums" style={{ color: fgMuted }}>
                    آخرین به‌روزرسانی: {formatShamsiDateTime(sessionHandoff.updatedAt).fullText}
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => void handleCopyContinuityReview("handoff")}
                title="کپی برای بازبینی با AI"
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition-colors hover:bg-white/5 cursor-pointer"
                style={{
                  borderColor:
                    continuityCopiedKey === "handoff" ? "rgba(16, 185, 129, 0.4)" : cardBorder,
                  color: continuityCopiedKey === "handoff" ? "#34d399" : fgMuted,
                }}
              >
                {continuityCopiedKey === "handoff" ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3 text-emerald-400" />
                )}
                <span>{continuityCopiedKey === "handoff" ? "کپی شد" : "کپی برای بازبینی با AI"}</span>
              </button>
            </div>

            {!sessionHandoff ? (
              <div
                className="rounded-xl border p-3 text-[11px] leading-relaxed"
                style={{ backgroundColor: surfaceBg, borderColor: cardBorder, color: fgMuted }}
              >
                هنوز نقطه تداومی از جلسه قبل ثبت نشده است. با اولین پچ جدید، دقیق‌ترین نقطه توقف و ادامه جلسه بعدی اینجا ذخیره می‌شود.
              </div>
            ) : (
              <div className="space-y-2">
                {(
                  Object.keys(SESSION_HANDOFF_FIELD_LABELS) as Array<
                    keyof Omit<AiSessionHandoff, "updatedAt">
                  >
                ).map((fieldKey) => {
                  const val = sessionHandoff[fieldKey];
                  if (!val) return null;
                  return (
                    <div
                      key={`card-handoff-${fieldKey}`}
                      className="rounded-lg border p-2.5 space-y-1"
                      style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
                    >
                      <div className="text-[10px] font-bold text-emerald-400">
                        {SESSION_HANDOFF_FIELD_LABELS[fieldKey]}
                      </div>
                      <p
                        className="text-xs leading-relaxed whitespace-pre-wrap break-words"
                        style={{ color: fg }}
                      >
                        {val}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Memory Items List */}
        {memoryItems.length === 0 ? (
          <div
            className="rounded-xl border p-6 text-center text-xs"
            style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder, color: fgMuted }}
          >
            {loadingMemory
              ? "در حال دریافت حافظه از سرور..."
              : "هنوز نکته‌ای در حافظه بلندمدت ثبت نشده است."}
          </div>
        ) : (
          <div className="space-y-2">
            {memoryItems.map((item) => {
              const isLocked = isMemoryItemLocked(item);
              const isConfirmed = item.status === "confirmed";
              const canQuickConfirm = !isLocked && !(isConfirmed && item.confidence === 10);
              const isReviewCopied = reviewCopiedId === item.id;

              return (
                <div
                  key={item.id}
                  className="rounded-xl border p-3 space-y-2 transition-colors"
                  style={{
                    backgroundColor: subSurfaceBg,
                    borderColor: isLocked ? "rgba(244, 63, 94, 0.35)" : cardBorder,
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      {isLocked && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-400 font-bold">
                          <Lock className="h-2.5 w-2.5" />
                          <span>قفل ضدتقلب</span>
                        </span>
                      )}

                      <span
                        className="px-2 py-0.5 rounded-md border font-semibold"
                        style={{ borderColor: cardBorder, color: fg }}
                      >
                        {AI_MEMORY_CATEGORY_LABELS[item.category]}
                      </span>

                      <span
                        className="px-2 py-0.5 rounded-md border font-mono tabular-nums"
                        style={{ borderColor: cardBorder, color: fgMuted }}
                      >
                        {item.date}
                      </span>

                      <span
                        className={`px-2 py-0.5 rounded-md border font-bold ${
                          isConfirmed
                            ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                            : "bg-amber-500/15 text-amber-400 border-amber-500/30"
                        }`}
                      >
                        {isConfirmed ? "تاییدشده ✓" : "حدس AI"}
                      </span>

                      <span
                        className="px-2 py-0.5 rounded-md border font-mono tabular-nums font-bold"
                        style={{ borderColor: cardBorder, color: fg }}
                      >
                        {toPersianDigits(item.confidence)}/۱۰
                      </span>

                      {item.sensitive && !isLocked && (
                        <span className="px-2 py-0.5 rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-400 font-semibold">
                          حساس
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {canQuickConfirm && (
                        <button
                          type="button"
                          onClick={() => void handleConfirmMemoryItem(item.id)}
                          disabled={savingMemory}
                          title="تایید قطعی (۱۰/۱۰)"
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 px-2 py-1 text-[10px] font-bold text-emerald-400 transition-colors cursor-pointer disabled:opacity-40"
                        >
                          <Check className="h-3 w-3" />
                          <span>۱۰/۱۰</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleCopyAiReviewRequest(item)}
                        title="کپی درخواست بررسی این نکته برای AI"
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors hover:bg-white/5 cursor-pointer"
                        style={{
                          borderColor: isReviewCopied ? "rgba(16, 185, 129, 0.4)" : cardBorder,
                          color: isReviewCopied ? "#34d399" : fgMuted,
                        }}
                      >
                        {isReviewCopied ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <ShieldAlert className="h-3 w-3 text-amber-400" />
                        )}
                        <span>{isReviewCopied ? "کپی شد" : "درخواست بررسی از AI"}</span>
                      </button>
                    </div>
                  </div>

                  <p className="text-xs leading-relaxed" style={{ color: fg }}>
                    {item.text}
                  </p>

                  {isLocked && item.lock_reason && (
                    <p className="text-[11px] leading-relaxed" style={{ color: fgMuted }}>
                      دلیل قفل: {item.lock_reason}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Collapsible Tamper-Proof Append-Only Audit Log */}
        <div
          className="rounded-xl border overflow-hidden"
          style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
        >
          <button
            type="button"
            onClick={() => setShowAuditLog((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-bold transition-colors hover:bg-white/[0.03] cursor-pointer"
            style={{ color: fg }}
          >
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
              <span>گزارش امنیتی قفل‌ها</span>
              <span
                className="px-2 py-0.5 rounded-md border text-[10px] font-mono tabular-nums"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                {toPersianDigits(auditLog.length)}
              </span>
            </span>
            {showAuditLog ? (
              <ChevronUp className="h-4 w-4 shrink-0" style={{ color: fgMuted }} />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0" style={{ color: fgMuted }} />
            )}
          </button>

          {showAuditLog && (
            <div className="border-t p-3 space-y-2" style={{ borderColor: cardBorder }}>
              {auditLog.length === 0 ? (
                <div className="text-center text-xs py-3" style={{ color: fgMuted }}>
                  هنوز رویداد امنیتی یا قفل‌گذاری ثبت نشده است.
                </div>
              ) : (
                auditLog.map((entry) => {
                  const meta = AUDIT_ACTION_META[entry.action] || AUDIT_ACTION_META.locked_created;
                  const isTamper = entry.action === "tamper_blocked";
                  return (
                    <div
                      key={entry.id}
                      className="rounded-xl border p-2.5 space-y-1.5"
                      style={{
                        backgroundColor: surfaceBg,
                        borderColor: isTamper ? "rgba(244, 63, 94, 0.45)" : cardBorder,
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`px-2 py-0.5 rounded-md border font-bold ${meta.className}`}>
                            {meta.label}
                          </span>
                          <span
                            className="px-2 py-0.5 rounded-md border"
                            style={{ borderColor: cardBorder, color: fgMuted }}
                          >
                            {AI_MEMORY_CATEGORY_LABELS[entry.category]}
                          </span>
                          <span
                            className="px-2 py-0.5 rounded-md border font-mono"
                            style={{ borderColor: cardBorder, color: fgMuted }}
                          >
                            {entry.memoryId}
                          </span>
                        </div>

                        <span
                          className="font-mono tabular-nums"
                          style={{ color: fgMuted }}
                        >
                          {entry.shamsiDateTime}
                        </span>
                      </div>

                      <div className="text-xs leading-relaxed" style={{ color: fg }}>
                        {entry.text}
                      </div>

                      {entry.reason && (
                        <div
                          className={`text-[11px] leading-relaxed ${
                            isTamper ? "text-rose-400" : ""
                          }`}
                          style={isTamper ? undefined : { color: fgMuted }}
                        >
                          علت: {entry.reason}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
