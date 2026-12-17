import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BellOff,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Edit3,
  LayoutGrid,
  Link2,
  Lock,
  Mic,
  PhoneCall,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  Square,
  Sun,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import {
  CallScenario,
  CallScenarioStore,
  CallScheduleType,
  CallStep,
  CallStepType,
  CallTriggerMode,
  Habit,
  HabitStore,
  PERSIAN_WEEKDAY_ITEMS,
  Task,
  TaskStore,
  WeekdayIndex,
  confirmAndDelete,
  formatHabitWeekdaysPersian,
} from "@/lib/store";
import {
  ACTIVE_CALL_CHANGED_EVENT,
  ActiveCallSession,
  clearCallCompletionForDate,
  getActiveCallSessionSync,
  isAndroidNativeCallRuntime,
  isCallIdProtectedByActiveSession,
  startManualCallPreview,
} from "@/lib/callScenarios";
import {
  LaunchableAppInfo,
  canDrawOverlaysNative,
  listLaunchableAppsNative,
  openAppDetailsSettingsNative,
  openOverlaySettingsNative,
  syncWhitelistedAppsNative,
} from "@/lib/callEnforcerNative";
import {
  MicRecorderSession,
  deleteLocalCallAudio,
  generateLocalAudioRef,
  getLocalCallAudioPlayableUrl,
  listLocalAudioStatuses,
  saveLocalCallAudio,
  startCallRingtone,
  startMicrophoneRecording,
  stopCallRingtone,
} from "@/lib/callAudio";
import {
  APP_SETTINGS_EVENT,
  AppSettingsService,
  CallRingtoneMode,
  CallWhitelistedApp,
  isValidAndroidPackageName,
} from "@/lib/appSettings";
import { NAV_ITEMS, VIEW_TITLES } from "@/lib/navigation";
import { addDays, getGregorianToday, timeToMinutes, toPersianDigits, toShamsiShort } from "@/lib/shamsi";
import ShamsiDatePicker from "@/components/shared/ShamsiDatePicker";
import { useThemeStyles } from "@/lib/useThemeStyles";

function createNewStepDraft(index: number = 1): CallStep {
  return {
    id: `step_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${index}`,
    text: "",
    step_type: "confirm",
    duration_minutes: 10,
    linked_habit_id: null,
    linked_task_id: null,
    auto_complete_linked: true,
  };
}

function getDefaultOneTimeCallHHmm(): string {
  const now = new Date();
  const targetMin = Math.min(23 * 60 + 59, now.getHours() * 60 + now.getMinutes() + 15);
  const h = Math.floor(targetMin / 60);
  const m = targetMin % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

interface ScenarioFormDraft {
  editingId: string | null;
  title: string;
  enabled: boolean;
  trigger_mode: CallTriggerMode;
  time: string;
  schedule_type: CallScheduleType;
  weekdays: WeekdayIndex[];
  target_date: string;
  force_activate_today: boolean;
  linked_habit_id: string;
  allow_snooze: boolean;
  snooze_minutes: number;
  max_daily_dismissals: number;
  allowed_views: string[];
  ringtone_local_ref?: string;
  ringtone_local_label?: string;
  steps: CallStep[];
}

function createEmptyFormDraft(): ScenarioFormDraft {
  return {
    editingId: null,
    title: "",
    enabled: true,
    trigger_mode: "scheduled",
    time: "08:00",
    schedule_type: "daily",
    weekdays: [6, 0, 1, 2, 3, 4, 5],
    target_date: getGregorianToday(),
    force_activate_today: false,
    linked_habit_id: "",
    allow_snooze: true,
    snooze_minutes: 10,
    max_daily_dismissals: 3,
    allowed_views: ["ai", "planner"],
    steps: [createNewStepDraft(1)],
  };
}

function scenarioToDraft(sc: CallScenario): ScenarioFormDraft {
  return {
    editingId: sc.id,
    title: sc.title,
    enabled: sc.enabled,
    trigger_mode: sc.trigger_mode,
    time: sc.time || (sc.trigger_mode === "scheduled" ? "08:00" : ""),
    schedule_type: sc.schedule_type,
    weekdays:
      Array.isArray(sc.weekdays) && sc.weekdays.length > 0
        ? [...sc.weekdays]
        : [6, 0, 1, 2, 3, 4, 5],
    target_date: sc.target_date || getGregorianToday(),
    force_activate_today: false,
    linked_habit_id: sc.linked_habit_id || "",
    allow_snooze: sc.allow_snooze,
    snooze_minutes: sc.snooze_minutes || 10,
    max_daily_dismissals:
      typeof sc.max_daily_dismissals === "number" && Number.isFinite(sc.max_daily_dismissals)
        ? Math.min(10, Math.max(1, Math.round(sc.max_daily_dismissals)))
        : 3,
    allowed_views:
      Array.isArray(sc.allowed_views) && sc.allowed_views.length > 0
        ? [...sc.allowed_views]
        : ["ai", "planner"],
    ringtone_local_ref: sc.ringtone_local_ref,
    ringtone_local_label: sc.ringtone_local_label,
    steps:
      sc.steps.length > 0
        ? sc.steps.map((s) => {
            const hasLink = Boolean(s.linked_habit_id || s.linked_task_id);
            return {
              ...s,
              duration_minutes: s.duration_minutes ?? 10,
              linked_habit_id: s.linked_habit_id ?? null,
              linked_task_id: s.linked_task_id ?? null,
              auto_complete_linked:
                !hasLink || s.auto_complete_linked === undefined
                  ? true
                  : s.auto_complete_linked,
            };
          })
        : [createNewStepDraft(1)],
  };
}

function collectScenarioAudioRefs(scList: ReadonlyArray<CallScenario>): string[] {
  const refs: string[] = [];
  for (const sc of scList) {
    if (sc.ringtone_local_ref) refs.push(sc.ringtone_local_ref);
    for (const st of sc.steps || []) {
      if (st.local_audio_ref) refs.push(st.local_audio_ref);
    }
  }
  return refs;
}

interface CallSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  isEmpty?: boolean;
}

interface CallSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: CallSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  isDark: boolean;
  fg: string;
  fgMuted: string;
  cardBorder: string;
  size?: "md" | "sm";
}

function CallSelect({
  value,
  onChange,
  options,
  placeholder = "انتخاب...",
  ariaLabel,
  isDark,
  fg,
  fgMuted,
  cardBorder,
  size = "sm",
}: CallSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value]
  );

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const toggleMenu = () => {
    if (!isOpen && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      setOpenUpward(spaceBelow < 220 && spaceAbove > spaceBelow);
      const currentIdx = options.findIndex((opt) => opt.value === value);
      setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
    }
    setIsOpen((prev) => !prev);
  };

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setIsOpen(false);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        toggleMenu();
        return;
      }
      setHighlightedIndex((prev) =>
        options.length === 0 ? -1 : (prev + 1) % options.length
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) {
        toggleMenu();
        return;
      }
      setHighlightedIndex((prev) =>
        options.length === 0 ? -1 : (prev - 1 + options.length) % options.length
      );
    } else if (e.key === "Enter" && isOpen && highlightedIndex >= 0 && options[highlightedIndex]) {
      e.preventDefault();
      handleSelect(options[highlightedIndex].value);
    }
  };

  const isPlaceholderShown = !selectedOption || Boolean(selectedOption.isEmpty);
  const displayLabel = selectedOption ? selectedOption.label : placeholder;
  const paddingClass = size === "md" ? "min-h-[38px] px-3 py-2.5" : "min-h-[34px] px-3 py-2";
  const menuBg = isDark ? "#16161b" : "#ffffff";
  const menuBorder = isDark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.12)";
  const triggerBg = isDark ? "rgba(255,255,255,0.045)" : "#ffffff";

  return (
    <div
      ref={containerRef}
      className={`relative w-full ${isOpen ? "z-[60]" : "z-auto"}`}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={toggleMenu}
        onKeyDown={handleTriggerKeyDown}
        className={`w-full flex items-center justify-between gap-2 rounded-xl border text-right text-xs transition-all duration-150 cursor-pointer outline-none ${paddingClass} ${
          isOpen
            ? "border-indigo-500/75 ring-2 ring-indigo-500/25"
            : "hover:border-indigo-500/45 focus-visible:border-indigo-500/75 focus-visible:ring-2 focus-visible:ring-indigo-500/25"
        }`}
        style={{
          backgroundColor: triggerBg,
          borderColor: isOpen ? "rgba(99, 102, 241, 0.75)" : cardBorder,
          color: isPlaceholderShown ? fgMuted : fg,
        }}
      >
        <span className="truncate font-medium leading-snug">{displayLabel}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
            isOpen ? "rotate-180 text-indigo-400" : ""
          }`}
          style={isOpen ? undefined : { color: fgMuted }}
        />
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="listbox"
            data-prevent-pull-refresh="true"
            initial={{ opacity: 0, y: openUpward ? 4 : -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: openUpward ? 4 : -4, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            className={`absolute right-0 left-0 z-[70] rounded-xl border p-1.5 max-h-60 overflow-y-auto ${
              openUpward ? "bottom-full mb-1.5" : "top-full mt-1.5"
            }`}
            style={{
              backgroundColor: menuBg,
              borderColor: menuBorder,
              boxShadow: isDark
                ? "0 18px 40px -12px rgba(0, 0, 0, 0.8)"
                : "0 14px 32px -10px rgba(15, 23, 42, 0.18)",
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightedIndex;
              const showDividerAfter = Boolean(opt.isEmpty && idx === 0 && options.length > 1);

              return (
                <div
                  key={`${opt.value}-${idx}`}
                  className={showDividerAfter ? "pb-1 mb-1 border-b" : undefined}
                  style={showDividerAfter ? { borderColor: cardBorder } : undefined}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => handleSelect(opt.value)}
                    className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-xs text-right transition-colors duration-100 cursor-pointer ${
                      isSelected
                        ? "font-semibold"
                        : isHighlighted
                          ? isDark
                            ? "bg-white/[0.06]"
                            : "bg-slate-900/[0.05]"
                          : isDark
                            ? "hover:bg-white/[0.06]"
                            : "hover:bg-slate-900/[0.05]"
                    }`}
                    style={{
                      backgroundColor: isSelected
                        ? isDark
                          ? "rgba(99, 102, 241, 0.16)"
                          : "rgba(99, 102, 241, 0.1)"
                        : undefined,
                      color: isSelected
                        ? isDark
                          ? "#c7d2fe"
                          : "#4338ca"
                        : opt.isEmpty
                          ? fgMuted
                          : fg,
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="leading-snug break-words">{opt.label}</div>
                      {opt.sublabel && (
                        <div className="text-[10px] leading-tight" style={{ color: fgMuted }}>
                          {opt.sublabel}
                        </div>
                      )}
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 text-indigo-400 shrink-0" />}
                  </button>
                </div>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function CallsView() {
  const { isDark, fg, fgMuted, cardBg, cardBorder, inputBg } = useThemeStyles();
  const surfaceBg = isDark ? "#111114" : cardBg;
  const subSurfaceBg = isDark ? "rgba(255,255,255,0.03)" : "rgba(15,23,42,0.03)";
  const isAndroidNative = isAndroidNativeCallRuntime();

  const [scenarios, setScenarios] = useState<CallScenario[]>(() => CallScenarioStore.list());
  const [habits, setHabits] = useState<Habit[]>(() => HabitStore.list());
  const [tasks, setTasks] = useState<Task[]>(() => TaskStore.list());
  const [audioStatusByRef, setAudioStatusByRef] = useState<Record<string, boolean>>({});
  const [callRingtoneMode, setCallRingtoneMode] = useState<CallRingtoneMode>(
    () => AppSettingsService.get().callRingtoneMode
  );
  const [whitelistedApps, setWhitelistedApps] = useState<CallWhitelistedApp[]>(
    () => AppSettingsService.get().callWhitelistedApps
  );
  const [installedApps, setInstalledApps] = useState<LaunchableAppInfo[]>([]);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appSearchQuery, setAppSearchQuery] = useState("");
  const [manualPkg, setManualPkg] = useState("");
  const [manualLabel, setManualLabel] = useState("");
  const [manualWhitelistError, setManualWhitelistError] = useState<string | null>(null);
  const [showManualInput, setShowManualInput] = useState(!isAndroidNative);
  const [isTestingRingtone, setIsTestingRingtone] = useState(false);
  const [activeCallSession, setActiveCallSession] = useState<ActiveCallSession | null>(() =>
    getActiveCallSessionSync()
  );
  const [overlayGranted, setOverlayGranted] = useState<boolean>(true);

  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [draft, setDraft] = useState<ScenarioFormDraft>(() => createEmptyFormDraft());
  const [formError, setFormError] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  // Audio recording & playback state in editor
  // targetKey: "ringtone" | `step:${stepId}`
  const [recordingTarget, setRecordingTarget] = useState<string | null>(null);
  const [playingAudioRef, setPlayingAudioRef] = useState<string | null>(null);
  const recorderRef = useRef<MicRecorderSession | null>(null);
  const previewAudioElRef = useRef<HTMLAudioElement | null>(null);
  const uncommittedAudioRefsRef = useRef<Set<string>>(new Set());
  const initialEditorRefsRef = useRef<Set<string>>(new Set());

  const refreshAudioStatuses = useCallback(
    async (list: ReadonlyArray<CallScenario>, extraDraft?: ScenarioFormDraft | null) => {
      const refs = collectScenarioAudioRefs(list);
      if (extraDraft) {
        if (extraDraft.ringtone_local_ref) refs.push(extraDraft.ringtone_local_ref);
        for (const st of extraDraft.steps) {
          if (st.local_audio_ref) refs.push(st.local_audio_ref);
        }
      }
      const map = await listLocalAudioStatuses(refs);
      setAudioStatusByRef(map);
    },
    []
  );

  const loadInstalledApps = useCallback(async () => {
    if (!isAndroidNative) return;
    setAppsLoading(true);
    setAppsError(null);
    try {
      const list = await listLaunchableAppsNative();
      setInstalledApps(list);
    } catch {
      setAppsError("خطا در خواندن فهرست برنامه‌های نصب‌شده گوشی.");
    } finally {
      setAppsLoading(false);
    }
  }, [isAndroidNative]);

  const reloadAll = useCallback(() => {
    const nextScenarios = CallScenarioStore.list();
    setScenarios(nextScenarios);
    setHabits(HabitStore.list());
    setTasks(TaskStore.list());
    void refreshAudioStatuses(nextScenarios);
  }, [refreshAudioStatuses]);

  useEffect(() => {
    reloadAll();
    if (isAndroidNative) {
      void loadInstalledApps();
    }
    const onRefresh = () => {
      reloadAll();
      setActiveCallSession(getActiveCallSessionSync());
    };
    const onActiveCallChanged = (e: Event) => {
      const next = (e as CustomEvent<ActiveCallSession | null>).detail ?? getActiveCallSessionSync();
      setActiveCallSession(next);
    };
    const syncAppCallSettings = () => {
      const settings = AppSettingsService.get();
      setCallRingtoneMode(settings.callRingtoneMode);
      setWhitelistedApps(settings.callWhitelistedApps);
    };
    const refreshOverlay = () => {
      if (isAndroidNative) {
        canDrawOverlaysNative().then(setOverlayGranted);
      }
    };
    refreshOverlay();

    window.addEventListener("focus", refreshOverlay);
    window.addEventListener(ACTIVE_CALL_CHANGED_EVENT, onActiveCallChanged);
    window.addEventListener("focusflow-data-changed", onRefresh);
    window.addEventListener("focusflow-db-synced", onRefresh);
    window.addEventListener("tasks-updated", onRefresh);
    window.addEventListener("focusflow-habits-updated", onRefresh);
    window.addEventListener(APP_SETTINGS_EVENT, syncAppCallSettings);
    window.addEventListener("focusflow-db-synced", syncAppCallSettings);
    window.addEventListener("focusflow-data-changed", syncAppCallSettings);
    return () => {
      window.removeEventListener("focus", refreshOverlay);
      window.removeEventListener(ACTIVE_CALL_CHANGED_EVENT, onActiveCallChanged);
      window.removeEventListener("focusflow-data-changed", onRefresh);
      window.removeEventListener("focusflow-db-synced", onRefresh);
      window.removeEventListener("tasks-updated", onRefresh);
      window.removeEventListener("focusflow-habits-updated", onRefresh);
      window.removeEventListener(APP_SETTINGS_EVENT, syncAppCallSettings);
      window.removeEventListener("focusflow-db-synced", syncAppCallSettings);
      window.removeEventListener("focusflow-data-changed", syncAppCallSettings);
    };
  }, [reloadAll, isAndroidNative, loadInstalledApps]);

  const stopPreviewPlayback = useCallback(() => {
    if (previewAudioElRef.current) {
      try {
        previewAudioElRef.current.pause();
        previewAudioElRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      previewAudioElRef.current = null;
    }
    setPlayingAudioRef(null);
    stopCallRingtone();
    setIsTestingRingtone(false);
  }, []);

  const cancelActiveRecording = useCallback(() => {
    if (recorderRef.current) {
      try {
        recorderRef.current.cancel();
      } catch {
        // ignore
      }
      recorderRef.current = null;
    }
    setRecordingTarget(null);
  }, []);

  useEffect(() => {
    return () => {
      cancelActiveRecording();
      stopPreviewPlayback();
    };
  }, [cancelActiveRecording, stopPreviewPlayback]);

  const handleChangeRingtoneMode = (mode: CallRingtoneMode) => {
    if (isTestingRingtone) {
      stopCallRingtone();
      setIsTestingRingtone(false);
    }
    const updated = AppSettingsService.update({ callRingtoneMode: mode });
    setCallRingtoneMode(updated.callRingtoneMode);
  };

  const handleToggleTestRingtone = async () => {
    if (isTestingRingtone) {
      stopCallRingtone();
      setIsTestingRingtone(false);
      return;
    }
    stopPreviewPlayback();
    setIsTestingRingtone(true);
    const sampleLocalRef = scenarios.find((s) => Boolean(s.ringtone_local_ref))?.ringtone_local_ref;
    await startCallRingtone(sampleLocalRef, {
      mode: callRingtoneMode,
      requireRingingStatus: false,
    });
  };

  const updateWhitelistedApps = (next: CallWhitelistedApp[]) => {
    const updated = AppSettingsService.update({ callWhitelistedApps: next });
    setWhitelistedApps(updated.callWhitelistedApps);
    if (isAndroidNative) {
      void syncWhitelistedAppsNative(updated.callWhitelistedApps);
    }
  };

  const handleToggleWhitelistedApp = (packageName: string, label: string) => {
    const exists = whitelistedApps.some((item) => item.packageName === packageName);
    if (exists) {
      updateWhitelistedApps(whitelistedApps.filter((item) => item.packageName !== packageName));
    } else {
      updateWhitelistedApps([...whitelistedApps, { packageName, label }]);
    }
  };

  const handleAddManualWhitelistedApp = () => {
    setManualWhitelistError(null);
    const pkg = manualPkg.trim();
    if (!isValidAndroidPackageName(pkg)) {
      setManualWhitelistError("شناسه پکیج معتبر نیست (مثال: com.xiaomi.smarthome)");
      return;
    }
    if (pkg === "com.focusflow.app") {
      setManualWhitelistError("خود برنامه FocusFlow همیشه باز است و نیازی به وایت‌لیست ندارد.");
      return;
    }
    if (whitelistedApps.some((item) => item.packageName === pkg)) {
      setManualWhitelistError("این برنامه قبلاً به وایت‌لیست اضافه شده است.");
      return;
    }
    const label = manualLabel.trim() || pkg;
    updateWhitelistedApps([...whitelistedApps, { packageName: pkg, label }]);
    setManualPkg("");
    setManualLabel("");
  };

  const handleRemoveWhitelistedApp = (packageName: string) => {
    updateWhitelistedApps(whitelistedApps.filter((item) => item.packageName !== packageName));
  };

  const whitelistedPkgSet = useMemo(
    () => new Set(whitelistedApps.map((item) => item.packageName)),
    [whitelistedApps]
  );

  const filteredInstalledApps = useMemo(() => {
    const q = appSearchQuery.trim().toLowerCase();
    if (!q) return installedApps;
    return installedApps.filter(
      (app) =>
        app.label.toLowerCase().includes(q) || app.packageName.toLowerCase().includes(q)
    );
  }, [installedApps, appSearchQuery]);

  const habitById = useMemo(() => new Map(habits.map((h) => [h.id, h])), [habits]);
  const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  const openTasks = useMemo(
    () => tasks.filter((t) => t.status !== "done"),
    [tasks]
  );

  const openCreateEditor = () => {
    cancelActiveRecording();
    stopPreviewPlayback();
    uncommittedAudioRefsRef.current.clear();
    initialEditorRefsRef.current.clear();
    const fresh = createEmptyFormDraft();
    setDraft(fresh);
    setFormError(null);
    setAudioError(null);
    setIsEditorOpen(true);
  };

  const openCreateOneTimeEditor = () => {
    cancelActiveRecording();
    stopPreviewPlayback();
    uncommittedAudioRefsRef.current.clear();
    initialEditorRefsRef.current.clear();
    const fresh: ScenarioFormDraft = {
      ...createEmptyFormDraft(),
      schedule_type: "specific_date",
      target_date: getGregorianToday(),
      trigger_mode: "scheduled",
      time: getDefaultOneTimeCallHHmm(),
      force_activate_today: true,
      allow_snooze: true,
      snooze_minutes: 10,
      max_daily_dismissals: 3,
      steps: [createNewStepDraft(1)],
    };
    setDraft(fresh);
    setFormError(null);
    setAudioError(null);
    setIsEditorOpen(true);
  };

  const openCreateFajrPresetEditor = () => {
    cancelActiveRecording();
    stopPreviewPlayback();
    uncommittedAudioRefsRef.current.clear();
    initialEditorRefsRef.current.clear();
    const stepDraft: CallStep = {
      ...createNewStepDraft(1),
      text: "بیدار شو، وضو بگیر و نماز صبح را بخوان (۳ دقیقه)",
      step_type: "timer",
      duration_minutes: 3,
    };
    const fresh: ScenarioFormDraft = {
      ...createEmptyFormDraft(),
      title: "نماز صبح",
      trigger_mode: "scheduled",
      time: "05:00",
      schedule_type: "daily",
      force_activate_today: false,
      allow_snooze: true,
      snooze_minutes: 5,
      max_daily_dismissals: 2,
      steps: [stepDraft],
    };
    setDraft(fresh);
    setFormError(null);
    setAudioError(null);
    setIsEditorOpen(true);
  };

  const openEditEditor = (sc: CallScenario) => {
    if (isCallIdProtectedByActiveSession(sc.id)) {
      return;
    }
    if (isEditorOpen && draft.editingId === sc.id) {
      closeEditorWithCleanup();
      return;
    }
    cancelActiveRecording();
    stopPreviewPlayback();
    uncommittedAudioRefsRef.current.clear();
    const initialRefs = new Set<string>();
    if (sc.ringtone_local_ref) initialRefs.add(sc.ringtone_local_ref);
    for (const s of sc.steps) {
      if (s.local_audio_ref) initialRefs.add(s.local_audio_ref);
    }
    initialEditorRefsRef.current = initialRefs;
    const nextDraft = scenarioToDraft(sc);
    setDraft(nextDraft);
    setFormError(null);
    setAudioError(null);
    setIsEditorOpen(true);
    void refreshAudioStatuses(scenarios, nextDraft);
  };

  const closeEditorWithCleanup = () => {
    cancelActiveRecording();
    stopPreviewPlayback();
    const toClean = Array.from(uncommittedAudioRefsRef.current);
    uncommittedAudioRefsRef.current.clear();
    for (const ref of toClean) {
      void deleteLocalCallAudio(ref);
    }
    setIsEditorOpen(false);
    setFormError(null);
    setAudioError(null);
  };

  const handleToggleScenarioEnabled = (sc: CallScenario) => {
    if (isCallIdProtectedByActiveSession(sc.id)) {
      return;
    }
    CallScenarioStore.update(sc.id, { enabled: !sc.enabled });
    reloadAll();
    window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
  };

  const handleDeleteScenario = (sc: CallScenario) => {
    if (isCallIdProtectedByActiveSession(sc.id)) {
      return;
    }
    confirmAndDelete(`سناریوی تماس: ${sc.title}`, () => {
      if (isCallIdProtectedByActiveSession(sc.id)) {
        return;
      }
      const refsToCheck: string[] = [];
      if (sc.ringtone_local_ref) refsToCheck.push(sc.ringtone_local_ref);
      for (const st of sc.steps) {
        if (st.local_audio_ref) refsToCheck.push(st.local_audio_ref);
      }

      CallScenarioStore.delete(sc.id);

      const remainingUsed = new Set(collectScenarioAudioRefs(CallScenarioStore.list()));
      for (const ref of refsToCheck) {
        if (!remainingUsed.has(ref)) {
          void deleteLocalCallAudio(ref);
        }
      }

      if (draft.editingId === sc.id && isEditorOpen) {
        setIsEditorOpen(false);
      }
      reloadAll();
      window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
    });
  };

  const applySavedAudioToDraft = (
    targetKey: string,
    ref: string,
    label: string
  ) => {
    uncommittedAudioRefsRef.current.add(ref);
    setAudioStatusByRef((prev) => ({ ...prev, [ref]: true }));

    if (targetKey === "ringtone") {
      setDraft((prev) => ({
        ...prev,
        ringtone_local_ref: ref,
        ringtone_local_label: label,
      }));
    } else if (targetKey.startsWith("step:")) {
      const stepId = targetKey.slice(5);
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((s) =>
          s.id === stepId
            ? { ...s, local_audio_ref: ref, local_audio_label: label }
            : s
        ),
      }));
    }
  };

  const handleRecordToggle = async (targetKey: string, friendlyLabel: string) => {
    setAudioError(null);
    stopPreviewPlayback();

    if (recordingTarget === targetKey && recorderRef.current) {
      try {
        const session = recorderRef.current;
        recorderRef.current = null;
        setRecordingTarget(null);
        const blob = await session.stop();
        const ref = generateLocalAudioRef();
        const saved = await saveLocalCallAudio(ref, blob, friendlyLabel);
        applySavedAudioToDraft(targetKey, saved.ref, saved.label);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : "خطا در ذخیره صدای ضبط‌شده.");
      }
      return;
    }

    if (recordingTarget && recordingTarget !== targetKey) {
      cancelActiveRecording();
    }

    try {
      const rec = await startMicrophoneRecording();
      recorderRef.current = rec;
      setRecordingTarget(targetKey);
    } catch (err) {
      setAudioError(
        err instanceof Error
          ? err.message
          : "دسترسی به میکروفون داده نشد یا مرورگر از ضبط پشتیبانی نمی‌کند."
      );
      setRecordingTarget(null);
    }
  };

  const handleFileUpload = async (
    targetKey: string,
    event: ChangeEvent<HTMLInputElement>
  ) => {
    setAudioError(null);
    stopPreviewPlayback();
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    try {
      const ref = generateLocalAudioRef();
      const saved = await saveLocalCallAudio(ref, file, file.name || "فایل صوتی");
      applySavedAudioToDraft(targetKey, saved.ref, saved.label);
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : "خطا در ذخیره فایل صوتی در حافظه دستگاه.");
    }
  };

  const handlePlayPreviewAudio = async (ref?: string) => {
    setAudioError(null);
    if (!ref) return;
    if (playingAudioRef === ref) {
      stopPreviewPlayback();
      return;
    }

    stopPreviewPlayback();
    const url = await getLocalCallAudioPlayableUrl(ref);
    if (!url) {
      setAudioStatusByRef((prev) => ({ ...prev, [ref]: false }));
      setAudioError("فایل صوتی روی حافظه این دستگاه پیدا نشد.");
      return;
    }

    try {
      const audio = new Audio(url);
      previewAudioElRef.current = audio;
      setPlayingAudioRef(ref);
      audio.onended = () => setPlayingAudioRef(null);
      audio.onerror = () => {
        setPlayingAudioRef(null);
        setAudioError("پخش فایل صوتی با خطا مواجه شد.");
      };
      await audio.play();
    } catch {
      setPlayingAudioRef(null);
      setAudioError("پخش صدا مسدود یا ناموفق بود.");
    }
  };

  const handleClearAudio = (targetKey: string) => {
    setAudioError(null);
    stopPreviewPlayback();
    if (targetKey === "ringtone") {
      setDraft((prev) => ({
        ...prev,
        ringtone_local_ref: undefined,
        ringtone_local_label: undefined,
      }));
      return;
    }
    if (targetKey.startsWith("step:")) {
      const stepId = targetKey.slice(5);
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((s) =>
          s.id === stepId
            ? { ...s, local_audio_ref: undefined, local_audio_label: undefined }
            : s
        ),
      }));
    }
  };

  const updateStepDraft = (stepId: string, patch: Partial<CallStep>) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)),
    }));
  };

  const moveStepDraft = (idx: number, delta: -1 | 1) => {
    setDraft((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.steps.length) return prev;
      const copy = [...prev.steps];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return { ...prev, steps: copy };
    });
  };

  const removeStepDraft = (idx: number) => {
    setDraft((prev) => {
      if (prev.steps.length <= 1) return prev;
      return {
        ...prev,
        steps: prev.steps.filter((_, i) => i !== idx),
      };
    });
  };

  const toggleDraftWeekday = (dayIdx: WeekdayIndex) => {
    setDraft((prev) => {
      const exists = prev.weekdays.includes(dayIdx);
      const next = exists
        ? prev.weekdays.filter((d) => d !== dayIdx)
        : [...prev.weekdays, dayIdx];
      return { ...prev, weekdays: next };
    });
  };

  const toggleDraftAllowedView = (viewId: string) => {
    setDraft((prev) => {
      const exists = prev.allowed_views.includes(viewId);
      const next = exists
        ? prev.allowed_views.filter((v) => v !== viewId)
        : [...prev.allowed_views, viewId];
      return { ...prev, allowed_views: next };
    });
  };

  const handleSaveScenario = () => {
    setFormError(null);
    cancelActiveRecording();
    stopPreviewPlayback();

    if (draft.editingId && isCallIdProtectedByActiveSession(draft.editingId)) {
      setFormError("این تماس در حال اجرا یا در صف/تعویق است و امکان ویرایش آن تا پایان تماس وجود ندارد.");
      return;
    }

    const title = draft.title.trim();
    if (!title) {
      setFormError("عنوان سناریوی تماس را وارد کنید.");
      return;
    }
    if (draft.trigger_mode === "scheduled" && !/^\d{1,2}:\d{2}$/.test(draft.time.trim())) {
      setFormError("برای تماس در ساعت مشخص، زمان را با فرمت ساعت:دقیقه وارد کنید.");
      return;
    }
    if (draft.schedule_type === "weekdays" && draft.weekdays.length === 0) {
      setFormError("حداقل یک روز هفته را انتخاب کنید.");
      return;
    }
    if (draft.schedule_type === "specific_date" && !/^\d{4}-\d{2}-\d{2}$/.test(draft.target_date)) {
      setFormError("تاریخ مشخص معتبر نیست.");
      return;
    }
    if (draft.schedule_type === "habit_sync" && !draft.linked_habit_id) {
      setFormError("برای همگام‌سازی با عادت، یک عادت انتخاب کنید.");
      return;
    }

    const validSteps = draft.steps
      .map((s) => {
        const linkedHabitId = s.linked_habit_id || null;
        const linkedTaskId = s.linked_task_id || null;
        const hasLink = Boolean(linkedHabitId || linkedTaskId);
        const { auto_complete_linked: currentAutoComplete, ...rest } = s;
        return {
          ...rest,
          text: s.text.trim(),
          duration_minutes:
            s.step_type === "timer"
              ? Math.min(240, Math.max(1, Math.round(Number(s.duration_minutes) || 5)))
              : undefined,
          linked_habit_id: linkedHabitId,
          linked_task_id: linkedTaskId,
          ...(hasLink
            ? { auto_complete_linked: currentAutoComplete !== false }
            : {}),
        };
      })
      .filter((s) => s.text.length > 0);

    if (validSteps.length === 0) {
      setFormError("حداقل یک مرحله دارای متن دیالوگ/دستور وارد کنید.");
      return;
    }

    const hasGuidedStep = validSteps.some((s) => s.step_type === "guided_views");
    const allowedViews =
      hasGuidedStep || draft.allowed_views.length > 0
        ? draft.allowed_views.length > 0
          ? draft.allowed_views
          : ["ai", "planner"]
        : undefined;

    const cleanTime = draft.time.trim() ? draft.time.trim() : undefined;
    const now = new Date();
    const today = getGregorianToday();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    let activateFromDate: string | undefined = undefined;
    let isTargetFutureToday = true;
    if (cleanTime && /^\d{1,2}:\d{2}$/.test(cleanTime)) {
      const targetMin = timeToMinutes(cleanTime);
      isTargetFutureToday = nowMin <= targetMin;
      if (
        (draft.schedule_type !== "specific_date" || draft.target_date !== today) &&
        nowMin > targetMin &&
        !draft.force_activate_today
      ) {
        activateFromDate = addDays(today, 1);
      }
    }

    const payload = {
      title,
      enabled: draft.enabled,
      trigger_mode: draft.trigger_mode,
      time: cleanTime,
      schedule_type: draft.schedule_type,
      weekdays: draft.schedule_type === "weekdays" ? draft.weekdays : undefined,
      target_date: draft.schedule_type === "specific_date" ? draft.target_date : undefined,
      activate_from_date: activateFromDate,
      linked_habit_id:
        draft.schedule_type === "habit_sync" ? draft.linked_habit_id : undefined,
      allow_snooze: draft.allow_snooze,
      snooze_minutes: Math.min(120, Math.max(1, Math.round(Number(draft.snooze_minutes) || 10))),
      max_daily_dismissals: Math.min(
        10,
        Math.max(1, Math.round(Number(draft.max_daily_dismissals) || 3))
      ),
      allowed_views: allowedViews,
      ringtone_local_ref: draft.ringtone_local_ref,
      ringtone_local_label: draft.ringtone_local_label,
      steps: validSteps,
    };

    if (draft.editingId) {
      CallScenarioStore.update(draft.editingId, payload);
      if (draft.enabled && (isTargetFutureToday || draft.force_activate_today)) {
        clearCallCompletionForDate(draft.editingId, today);
      }
    } else {
      CallScenarioStore.create(payload);
    }

    // Track kept audio refs & clean up unused uncommitted or replaced refs
    const keptRefs = new Set<string>();
    if (payload.ringtone_local_ref) keptRefs.add(payload.ringtone_local_ref);
    for (const s of validSteps) {
      if (s.local_audio_ref) keptRefs.add(s.local_audio_ref);
    }
    const allUsedElsewhere = new Set(collectScenarioAudioRefs(CallScenarioStore.list()));

    for (const ref of uncommittedAudioRefsRef.current) {
      if (!keptRefs.has(ref) && !allUsedElsewhere.has(ref)) {
        void deleteLocalCallAudio(ref);
      }
    }
    for (const ref of initialEditorRefsRef.current) {
      if (!keptRefs.has(ref) && !allUsedElsewhere.has(ref)) {
        void deleteLocalCallAudio(ref);
      }
    }

    uncommittedAudioRefsRef.current.clear();
    initialEditorRefsRef.current.clear();
    setIsEditorOpen(false);
    reloadAll();
    window.dispatchEvent(new CustomEvent("focusflow-reminders-reschedule"));
  };

  const renderScheduleLabel = (sc: CallScenario) => {
    if (sc.schedule_type === "daily") return "هر روز";
    if (sc.schedule_type === "weekdays") {
      return `روزهای: ${formatHabitWeekdaysPersian(sc.weekdays)}`;
    }
    if (sc.schedule_type === "specific_date") {
      return sc.target_date
        ? `تاریخ مشخص: ${toShamsiShort(sc.target_date)}`
        : "تاریخ مشخص نامعتبر";
    }
    if (sc.schedule_type === "habit_sync") {
      const habit = sc.linked_habit_id ? habitById.get(sc.linked_habit_id) : null;
      return habit ? `سینک با عادت: ${habit.name}` : "عادت متصل حذف شده است";
    }
    return "نامشخص";
  };

  const renderEditorContent = () => (
    <>
      <div className="flex items-center justify-between gap-3 pb-3 border-b" style={{ borderColor: cardBorder }}>
        <h2 className="text-base font-bold flex items-center gap-2" style={{ color: fg }}>
          <PhoneCall className="h-4.5 w-4.5 text-indigo-400" />
          <span>{draft.editingId ? "ویرایش سناریوی تماس" : "سناریوی تماس جدید"}</span>
        </h2>
        <button
          type="button"
          onClick={closeEditorWithCleanup}
          aria-label="بستن فرم"
          className="flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:bg-white/5 cursor-pointer"
          style={{ borderColor: cardBorder, color: fgMuted }}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {formError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{formError}</span>
        </div>
      )}

      {audioError && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>{audioError}</span>
        </div>
      )}

      {/* Basic Fields */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-bold" style={{ color: fg }}>
            عنوان تماس
          </label>
          <input
            type="text"
            value={draft.title}
            onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
            placeholder="مثلاً: روتین بیداری صبح یا جلسه بازبینی AI"
            className="w-full rounded-xl border px-3 py-2.5 text-xs outline-none focus:ring-2 focus:ring-indigo-500/50"
            style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold" style={{ color: fg }}>
              نوع اجرا
            </label>
            <CallSelect
              ariaLabel="نوع اجرا"
              size="md"
              value={draft.trigger_mode}
              onChange={(val) =>
                setDraft((p) => ({
                  ...p,
                  trigger_mode: val as CallTriggerMode,
                }))
              }
              options={[
                { value: "scheduled", label: "در ساعت مشخص" },
                { value: "morning_on_open", label: "اولین باز شدن اپ در صبح" },
              ]}
              isDark={isDark}
              fg={fg}
              fgMuted={fgMuted}
              cardBorder={cardBorder}
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold" style={{ color: fg }}>
              {draft.trigger_mode === "scheduled" ? "ساعت زنگ" : "از ساعت (اختیاری)"}
            </label>
            <input
              type="time"
              dir="ltr"
              value={draft.time}
              onChange={(e) => setDraft((p) => ({ ...p, time: e.target.value }))}
              className="w-full rounded-xl border px-3 py-2.5 text-xs font-mono outline-none focus:ring-2 focus:ring-indigo-500/50"
              style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
            />
          </div>
        </div>
      </div>

      {(() => {
        const trimmedTime = draft.time.trim();
        const todayStr = getGregorianToday();
        const nowObj = new Date();
        const nowMinutes = nowObj.getHours() * 60 + nowObj.getMinutes();
        const showPastTimeGuardNotice =
          /^\d{1,2}:\d{2}$/.test(trimmedTime) &&
          nowMinutes > timeToMinutes(trimmedTime) &&
          (draft.schedule_type !== "specific_date" || draft.target_date !== todayStr);
        if (!showPastTimeGuardNotice) return null;
        return (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 space-y-2">
            <div className="text-xs text-amber-200 flex items-center gap-2">
              <Clock className="h-4 w-4 text-amber-400 shrink-0" />
              <span>
                ساعت انتخابی امروز گذشته است؛ در حالت عادی از فردا ({toShamsiShort(addDays(todayStr, 1))}) فعال می‌شود.
              </span>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer select-none" style={{ color: fg }}>
              <input
                type="checkbox"
                checked={draft.force_activate_today}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, force_activate_today: e.target.checked }))
                }
                className="h-4 w-4 rounded accent-indigo-500 cursor-pointer"
              />
              <span>حتی اگر ساعتش گذشته، همین امروز هم فعال شود</span>
            </label>
          </div>
        );
      })()}

      {/* Schedule & Snooze */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2 rounded-xl border p-3.5" style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}>
          <label className="block text-xs font-bold" style={{ color: fg }}>
            برنامه تکرار
          </label>
          <CallSelect
            ariaLabel="برنامه تکرار"
            value={draft.schedule_type}
            onChange={(val) =>
              setDraft((p) => ({
                ...p,
                schedule_type: val as CallScheduleType,
              }))
            }
            options={[
              { value: "daily", label: "هر روز هفته" },
              { value: "weekdays", label: "روزهای انتخابی هفته" },
              { value: "specific_date", label: "یک تاریخ مشخص" },
              { value: "habit_sync", label: "همگام با روزهای یک عادت" },
            ]}
            isDark={isDark}
            fg={fg}
            fgMuted={fgMuted}
            cardBorder={cardBorder}
          />

          {draft.schedule_type === "weekdays" && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {PERSIAN_WEEKDAY_ITEMS.map((day) => {
                const active = draft.weekdays.includes(day.index);
                return (
                  <button
                    key={day.index}
                    type="button"
                    onClick={() => toggleDraftWeekday(day.index)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      active
                        ? "bg-indigo-600 border-indigo-500 text-white"
                        : "hover:bg-white/5"
                    }`}
                    style={
                      active
                        ? undefined
                        : { borderColor: cardBorder, color: fgMuted }
                    }
                  >
                    {day.fullLabel}
                  </button>
                );
              })}
            </div>
          )}

          {draft.schedule_type === "specific_date" && (
            <div className="pt-1">
              <ShamsiDatePicker
                value={draft.target_date}
                onChange={(date) => setDraft((p) => ({ ...p, target_date: date }))}
                accentColorClass="text-indigo-400"
                label="تاریخ اجرای تماس"
              />
            </div>
          )}

          {draft.schedule_type === "habit_sync" && (
            <div className="pt-1">
              <CallSelect
                ariaLabel="انتخاب عادت برای سینک"
                value={draft.linked_habit_id}
                onChange={(val) =>
                  setDraft((p) => ({ ...p, linked_habit_id: val }))
                }
                options={[
                  { value: "", label: "انتخاب عادت برای سینک...", isEmpty: true },
                  ...habits.map((h) => ({
                    value: h.id,
                    label: h.name,
                    sublabel: formatHabitWeekdaysPersian(h.target_weekdays),
                  })),
                ]}
                isDark={isDark}
                fg={fg}
                fgMuted={fgMuted}
                cardBorder={cardBorder}
              />
            </div>
          )}
        </div>

        <div className="space-y-3 rounded-xl border p-3.5" style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}>
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs font-bold cursor-pointer" style={{ color: fg }}>
              <input
                type="checkbox"
                checked={draft.allow_snooze}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, allow_snooze: e.target.checked }))
                }
                className="accent-indigo-600 h-4 w-4 rounded cursor-pointer"
              />
              <span>اجازه تعویق (Snooze) در صفحه زنگ</span>
            </label>
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer" style={{ color: fgMuted }}>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, enabled: e.target.checked }))
                }
                className="accent-emerald-500 h-4 w-4 rounded cursor-pointer"
              />
              <span>فعال</span>
            </label>
          </div>

          {draft.allow_snooze ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span style={{ color: fgMuted }}>مدت تعویق (دقیقه):</span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={draft.snooze_minutes}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      snooze_minutes: Math.max(1, Math.min(120, Number(e.target.value) || 10)),
                    }))
                  }
                  className="w-20 rounded-lg border px-2.5 py-1.5 text-xs font-mono text-center outline-none"
                  style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
                />
              </div>
              <div className="flex items-center gap-2">
                <span style={{ color: fgMuted }}>حداکثر تعویق روزانه:</span>
                <input
                  type="number"
                  aria-label="حداکثر تعویق روزانه"
                  min={1}
                  max={10}
                  value={draft.max_daily_dismissals > 0 ? draft.max_daily_dismissals : ""}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (!raw) {
                      setDraft((p) => ({ ...p, max_daily_dismissals: 0 }));
                      return;
                    }
                    const parsed = Number(raw);
                    if (!Number.isFinite(parsed)) return;
                    setDraft((p) => ({
                      ...p,
                      max_daily_dismissals: Math.max(1, Math.min(10, Math.round(parsed))),
                    }));
                  }}
                  onBlur={() =>
                    setDraft((p) => ({
                      ...p,
                      max_daily_dismissals:
                        p.max_daily_dismissals >= 1 && p.max_daily_dismissals <= 10
                          ? Math.round(p.max_daily_dismissals)
                          : 3,
                    }))
                  }
                  className="w-20 rounded-lg border px-2.5 py-1.5 text-xs font-mono text-center outline-none"
                  style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
                />
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-rose-400">
              در این حالت دکمه رد کردن یا تعویق اصلاً نمایش داده نمی‌شود و باید مراحل انجام شوند.
            </p>
          )}

          {/* Custom Local Ringtone */}
          <div className="pt-2 border-t space-y-2" style={{ borderColor: cardBorder }}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
                <Volume2 className="h-3.5 w-3.5 text-indigo-400" />
                <span>زنگ تماس محلی (اختیاری)</span>
              </span>
              {draft.ringtone_local_ref && (
                <span className="text-[11px]" style={{ color: fgMuted }}>
                  {draft.ringtone_local_label || "فایل انتخاب‌شده"}
                </span>
              )}
            </div>

            {draft.ringtone_local_ref && audioStatusByRef[draft.ringtone_local_ref] === false && (
              <div className="text-[11px] text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  فایل زنگ «{draft.ringtone_local_label || draft.ringtone_local_ref}» روی این دستگاه پیدا نشد؛ زنگ پیش‌فرض پخش می‌شود مگر فایل را دوباره متصل کنید.
                </span>
              </div>
            )}

            {draft.ringtone_local_ref && callRingtoneMode !== "local" && (
              <div className="text-[11px] flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1.5">
                <span style={{ color: fgMuted }}>
                  حالت زنگ فعلی «{callRingtoneMode === "system" ? "زنگ پیش‌فرض گوشی" : "زنگ ملایم شیائومی"}» است.
                </span>
                <button
                  type="button"
                  onClick={() => handleChangeRingtoneMode("local")}
                  className="text-[11px] font-bold text-indigo-400 hover:underline cursor-pointer"
                >
                  فعال‌سازی صدای لوکال
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleRecordToggle("ringtone", `زنگ ${draft.title || "تماس"}`)
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors cursor-pointer ${
                  recordingTarget === "ringtone"
                    ? "border-rose-500 bg-rose-600 text-white"
                    : "hover:bg-white/5"
                }`}
                style={
                  recordingTarget === "ringtone"
                    ? undefined
                    : { borderColor: cardBorder, color: fg }
                }
              >
                {recordingTarget === "ringtone" ? (
                  <>
                    <Square className="h-3 w-3" />
                    <span>توقف ضبط</span>
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5 text-rose-400" />
                    <span>ضبط زنگ</span>
                  </>
                )}
              </button>

              <label
                className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fg }}
              >
                <Upload className="h-3.5 w-3.5 text-indigo-400" />
                <span>انتخاب فایل صوتی</span>
                <input
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => void handleFileUpload("ringtone", e)}
                />
              </label>

              {draft.ringtone_local_ref && audioStatusByRef[draft.ringtone_local_ref] !== false && (
                <button
                  type="button"
                  onClick={() => void handlePlayPreviewAudio(draft.ringtone_local_ref)}
                  className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold text-emerald-400 border-emerald-500/35 hover:bg-emerald-500/10 cursor-pointer"
                >
                  {playingAudioRef === draft.ringtone_local_ref ? (
                    <>
                      <Square className="h-3 w-3" />
                      <span>توقف</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" />
                      <span>پخش تست</span>
                    </>
                  )}
                </button>
              )}

              {draft.ringtone_local_ref && (
                <button
                  type="button"
                  onClick={() => handleClearAudio("ringtone")}
                  className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] text-rose-400 border-rose-500/30 hover:bg-rose-500/10 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>حذف زنگ</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Allowed Views for Guided Mode */}
      <div
        className="rounded-xl border p-3.5 space-y-2.5"
        style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
            <LayoutGrid className="h-3.5 w-3.5 text-indigo-400" />
            <span>تب‌های مجاز در حالت هدایت‌شده (صفحات مجاز)</span>
          </span>
          <span className="text-[11px]" style={{ color: fgMuted }}>
            اگر مرحله‌ای از نوع «صفحات مجاز» باشد، بقیه منوها قفل می‌شوند
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {NAV_ITEMS.map((item) => {
            const selected = draft.allowed_views.includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => toggleDraftAllowedView(item.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  selected
                    ? "bg-indigo-600/20 border-indigo-500/50 text-indigo-300"
                    : "hover:bg-white/5"
                }`}
                style={
                  selected ? undefined : { borderColor: cardBorder, color: fgMuted }
                }
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Steps Builder */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold" style={{ color: fg }}>
          مراحل تماس ({toPersianDigits(draft.steps.length)} مرحله به ترتیب)
        </h3>

        <div className="space-y-3">
          {draft.steps.map((step, idx) => {
            const targetKey = `step:${step.id}`;
            const isRecordingThis = recordingTarget === targetKey;
            const hasRef = Boolean(step.local_audio_ref);
            const isAudioAvailable = step.local_audio_ref
              ? audioStatusByRef[step.local_audio_ref] !== false
              : false;

            return (
              <div
                key={step.id}
                className="rounded-xl border p-4 space-y-3"
                style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-indigo-400">
                    مرحله {toPersianDigits(idx + 1)}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveStepDraft(idx, -1)}
                      title="انتقال به بالا"
                      className="p-1.5 rounded-lg border disabled:opacity-30 hover:bg-white/5 cursor-pointer"
                      style={{ borderColor: cardBorder, color: fgMuted }}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draft.steps.length - 1}
                      onClick={() => moveStepDraft(idx, 1)}
                      title="انتقال به پایین"
                      className="p-1.5 rounded-lg border disabled:opacity-30 hover:bg-white/5 cursor-pointer"
                      style={{ borderColor: cardBorder, color: fgMuted }}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={draft.steps.length <= 1}
                      onClick={() => removeStepDraft(idx)}
                      title="حذف مرحله"
                      className="p-1.5 rounded-lg border border-rose-500/30 text-rose-400 disabled:opacity-30 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={step.text}
                  onChange={(e) => updateStepDraft(step.id, { text: e.target.value })}
                  placeholder="دیالوگ یا دستور این مرحله؛ مثلاً: پاشو سیرتو بخور و کاپشن بپوش..."
                  className="w-full rounded-xl border px-3 py-2 text-xs leading-relaxed outline-none focus:ring-2 focus:ring-indigo-500/50"
                  style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
                />

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold" style={{ color: fgMuted }}>
                      نوع تعامل مرحله
                    </label>
                    <CallSelect
                      ariaLabel="نوع تعامل مرحله"
                      value={step.step_type}
                      onChange={(val) =>
                        updateStepDraft(step.id, {
                          step_type: val as CallStepType,
                        })
                      }
                      options={[
                        { value: "confirm", label: "تایید انجام کار" },
                        { value: "timer", label: "تایمر داخلی مستقل" },
                        { value: "guided_views", label: "هدایت به تب‌های مجاز (قفل منو)" },
                      ]}
                      isDark={isDark}
                      fg={fg}
                      fgMuted={fgMuted}
                      cardBorder={cardBorder}
                    />
                  </div>

                  {step.step_type === "timer" && (
                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-semibold" style={{ color: fgMuted }}>
                        مدت تایمر (دقیقه)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={240}
                        value={step.duration_minutes ?? 10}
                        onChange={(e) =>
                          updateStepDraft(step.id, {
                            duration_minutes: Math.max(1, Math.min(240, Number(e.target.value) || 5)),
                          })
                        }
                        className="w-full rounded-xl border px-2.5 py-2 text-xs font-mono outline-none tabular-nums"
                        style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
                      />
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {([3, 5, 10, 15, 30] as const).map((mins) => {
                          const selected = (step.duration_minutes ?? 10) === mins;
                          return (
                            <button
                              key={mins}
                              type="button"
                              onClick={() => updateStepDraft(step.id, { duration_minutes: mins })}
                              className={`rounded-lg border px-2 py-1 text-[11px] font-bold tabular-nums transition-colors cursor-pointer ${
                                selected
                                  ? "border-indigo-500 bg-indigo-500/20 text-indigo-300"
                                  : "hover:bg-white/5"
                              }`}
                              style={selected ? undefined : { borderColor: cardBorder, color: fgMuted }}
                            >
                              {toPersianDigits(mins)} دقیقه{mins === 3 ? " (نماز)" : ""}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold" style={{ color: fgMuted }}>
                      اتصال به عادت (تیک خودکار / پرش اگر انجام شد)
                    </label>
                    <CallSelect
                      ariaLabel="اتصال به عادت"
                      value={step.linked_habit_id || ""}
                      onChange={(val) => {
                        const nextHabitId = val || null;
                        const hadNoLink = !step.linked_habit_id && !step.linked_task_id;
                        updateStepDraft(step.id, {
                          linked_habit_id: nextHabitId,
                          ...(hadNoLink && nextHabitId ? { auto_complete_linked: true } : {}),
                        });
                      }}
                      options={[
                        { value: "", label: "بدون اتصال به عادت", isEmpty: true },
                        ...(step.linked_habit_id && !habitById.has(step.linked_habit_id)
                          ? [
                              {
                                value: step.linked_habit_id,
                                label: `عادت حذف‌شده (${step.linked_habit_id})`,
                              },
                            ]
                          : []),
                        ...habits.map((h) => ({
                          value: h.id,
                          label: h.name,
                        })),
                      ]}
                      isDark={isDark}
                      fg={fg}
                      fgMuted={fgMuted}
                      cardBorder={cardBorder}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold" style={{ color: fgMuted }}>
                      اتصال به تسک
                    </label>
                    <CallSelect
                      ariaLabel="اتصال به تسک"
                      value={step.linked_task_id || ""}
                      onChange={(val) => {
                        const nextTaskId = val || null;
                        const hadNoLink = !step.linked_habit_id && !step.linked_task_id;
                        updateStepDraft(step.id, {
                          linked_task_id: nextTaskId,
                          ...(hadNoLink && nextTaskId ? { auto_complete_linked: true } : {}),
                        });
                      }}
                      options={[
                        { value: "", label: "بدون اتصال به تسک", isEmpty: true },
                        ...(step.linked_task_id && !taskById.has(step.linked_task_id)
                          ? [
                              {
                                value: step.linked_task_id,
                                label: `تسک حذف‌شده (${step.linked_task_id})`,
                              },
                            ]
                          : []),
                        ...(step.linked_task_id &&
                        taskById.has(step.linked_task_id) &&
                        taskById.get(step.linked_task_id)!.status === "done"
                          ? [
                              {
                                value: step.linked_task_id,
                                label: `${taskById.get(step.linked_task_id)!.title} (تکمیل‌شده)`,
                              },
                            ]
                          : []),
                        ...openTasks.map((t) => ({
                          value: t.id,
                          label: t.title,
                        })),
                      ]}
                      isDark={isDark}
                      fg={fg}
                      fgMuted={fgMuted}
                      cardBorder={cardBorder}
                    />
                  </div>
                </div>

                {(step.linked_habit_id || step.linked_task_id) && (
                  <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: fg }}>
                    <input
                      type="checkbox"
                      checked={Boolean(step.auto_complete_linked)}
                      onChange={(e) =>
                        updateStepDraft(step.id, {
                          auto_complete_linked: e.target.checked,
                        })
                      }
                      className="accent-emerald-500 h-4 w-4 rounded cursor-pointer"
                    />
                    <span>با تکمیل این مرحله در تماس، عادت یا تسک متصل هم برای امروز تیک بخورد</span>
                  </label>
                )}

                {/* Per-step Local Audio Controls */}
                <div className="pt-2 border-t space-y-2" style={{ borderColor: cardBorder }}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold flex items-center gap-1.5" style={{ color: fg }}>
                      <Volume2 className="h-3.5 w-3.5 text-indigo-400" />
                      <span>صدای ضبط‌شده مرحله (فقط محلی)</span>
                    </span>
                    {hasRef ? (
                      isAudioAvailable ? (
                        <span className="text-emerald-400 font-semibold">
                          متصل: {step.local_audio_label || "فایل صوتی محلی"} (نمایش مستقیم متن بدون افکت تایپ)
                        </span>
                      ) : (
                        <span className="text-amber-300 font-semibold">
                          فایل «{step.local_audio_label || step.local_audio_ref}» روی این گوشی نیست (حالت متنی پخش می‌شود)
                        </span>
                      )
                    ) : (
                      <span style={{ color: fgMuted }}>
                        بدون صدا — متن با تایپ تدریجی و صدای دیالوگ پخش می‌شود
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void handleRecordToggle(
                          targetKey,
                          `مرحله ${toPersianDigits(idx + 1)} - ${draft.title || "تماس"}`
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors cursor-pointer ${
                        isRecordingThis
                          ? "border-rose-500 bg-rose-600 text-white"
                          : "hover:bg-white/5"
                      }`}
                      style={
                        isRecordingThis
                          ? undefined
                          : { borderColor: cardBorder, color: fg }
                      }
                    >
                      {isRecordingThis ? (
                        <>
                          <Square className="h-3 w-3" />
                          <span>توقف ضبط</span>
                        </>
                      ) : (
                        <>
                          <Mic className="h-3.5 w-3.5 text-rose-400" />
                          <span>ضبط با میکروفون</span>
                        </>
                      )}
                    </button>

                    <label
                      className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold hover:bg-white/5 cursor-pointer"
                      style={{ borderColor: cardBorder, color: fg }}
                    >
                      <Upload className="h-3.5 w-3.5 text-indigo-400" />
                      <span>انتخاب فایل از گوشی</span>
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => void handleFileUpload(targetKey, e)}
                      />
                    </label>

                    {hasRef && isAudioAvailable && (
                      <button
                        type="button"
                        onClick={() => void handlePlayPreviewAudio(step.local_audio_ref)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold text-emerald-400 border-emerald-500/35 hover:bg-emerald-500/10 cursor-pointer"
                      >
                        {playingAudioRef === step.local_audio_ref ? (
                          <>
                            <Square className="h-3 w-3" />
                            <span>توقف پخش</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3" />
                            <span>شنیدن صدا</span>
                          </>
                        )}
                      </button>
                    )}

                    {hasRef && (
                      <button
                        type="button"
                        onClick={() => handleClearAudio(targetKey)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] text-rose-400 border-rose-500/30 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>حذف صدا</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex justify-start">
          <button
            type="button"
            onClick={() =>
              setDraft((p) => ({
                ...p,
                steps: [...p.steps, createNewStepDraft(p.steps.length + 1)],
              }))
            }
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold text-indigo-400 border-indigo-500/35 hover:bg-indigo-500/10 transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>افزودن مرحله</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: cardBorder }}>
        <button
          type="button"
          onClick={closeEditorWithCleanup}
          className="rounded-xl border px-4 py-2 text-xs font-semibold hover:bg-white/5 cursor-pointer"
          style={{ borderColor: cardBorder, color: fgMuted }}
        >
          انصراف
        </button>
        <button
          type="button"
          onClick={handleSaveScenario}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-2 text-xs font-bold text-white cursor-pointer"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>ذخیره سناریو</span>
        </button>
      </div>
    </>
  );

  return (
    <div dir="rtl" className="space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-extrabold tracking-tight flex items-center gap-2.5" style={{ color: fg }}>
            <PhoneCall className="h-6 w-6 text-indigo-400 shrink-0" />
            <span>تماس‌های صوتی اجباری</span>
          </h1>
          <p className="text-xs leading-relaxed" style={{ color: fgMuted }}>
            سناریوهای تماس مرحله‌ای برای اجرا و قفل کردن برنامه روی گوشی اندروید؛ صداها کاملاً محلی و بدون آپلود به سرور ذخیره می‌شوند.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openCreateFajrPresetEditor}
            className="inline-flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors hover:bg-emerald-500/10 cursor-pointer"
            style={{ borderColor: cardBorder, color: fg }}
          >
            <Sun className="h-4 w-4 text-emerald-400" />
            <span>نماز صبح (۳ دقیقه)</span>
          </button>

          <button
            type="button"
            onClick={openCreateOneTimeEditor}
            className="inline-flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors hover:bg-indigo-500/10 cursor-pointer"
            style={{ borderColor: cardBorder, color: fg }}
          >
            <Clock className="h-4 w-4 text-indigo-400" />
            <span>تماس یک‌بارمصرف</span>
          </button>

          <button
            type="button"
            onClick={openCreateEditor}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-xs font-bold text-white transition-colors cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>ساخت سناریوی تماس</span>
          </button>
        </div>
      </div>

      {/* Platform separation notice */}
      {!isAndroidNative && (
        <div
          className="rounded-2xl border p-4 flex items-start gap-3 text-xs leading-relaxed"
          style={{
            backgroundColor: isDark ? "rgba(99, 102, 241, 0.08)" : "rgba(99, 102, 241, 0.06)",
            borderColor: "rgba(99, 102, 241, 0.3)",
            color: fg,
          }}
        >
          <Smartphone className="h-5 w-5 text-indigo-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-bold text-indigo-400">
              حالت وب و دسکتاپ: مدیریت و سینک فعال — اجرای خودکار فقط در اندروید
            </div>
            <p style={{ color: fgMuted }}>
              در مرورگر وب می‌توانید سناریوها را بسازید، ویرایش و با گوشی همگام‌سازی کنید یا دکمه «پیش‌نمایش تست» را بزنید. زنگ خوردن خودکار و قفل صفحه منحصراً داخل اپلیکیشن اندروید فعال می‌شود.
            </p>
          </div>
        </div>
      )}

      {/* Android-only overlay & MIUI/HyperOS permission helper */}
      {isAndroidNative && !overlayGranted && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3 text-xs leading-relaxed">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <ShieldCheck className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-bold text-amber-300">
                مجوز «نمایش روی سایر برنامه‌ها» غیرفعال است
              </div>
              <p style={{ color: fgMuted }}>
                برای جلوگیری از خروج و نمایش پنجره تعاملی تماس در اندروید، این مجوز را روشن کنید. در گوشی‌های شیائومی (MIUI / HyperOS) در تنظیمات برنامه گزینه‌های «نمایش در صفحه قفل»، «پنجره‌های بازشو در پس‌زمینه» و «شروع خودکار» را نیز فعال کنید.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void openOverlaySettingsNative().then(() => {
                  setTimeout(() => {
                    canDrawOverlaysNative().then(setOverlayGranted);
                  }, 2000);
                });
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 py-2 text-xs font-bold text-black transition-colors cursor-pointer shrink-0"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>فعال‌سازی مجوز</span>
            </button>
            <button
              type="button"
              onClick={() => {
                void openAppDetailsSettingsNative();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-2 text-xs font-bold text-amber-300 transition-colors cursor-pointer shrink-0"
            >
              <Settings className="h-3.5 w-3.5" />
              <span>تنظیمات شیائومی / برنامه</span>
            </button>
          </div>
        </div>
      )}

      {isAndroidNative && overlayGranted && (
        <div
          className="rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs leading-relaxed"
          style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-bold" style={{ color: fg }}>
                مجوزهای قفل تماس در شیائومی / اندروید
              </div>
              <p className="text-[11px]" style={{ color: fgMuted }}>
                در گوشی‌های شیائومی (MIUI / HyperOS) برای نمایش مطمئن روی صفحه قفل و هنگام خروج از برنامه، دسترسی‌های «نمایش در صفحه قفل»، «پنجره‌های بازشو در پس‌زمینه» و «شروع خودکار» را از تنظیمات برنامه فعال کنید.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void openAppDetailsSettingsNative();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold hover:bg-white/5 transition-colors cursor-pointer shrink-0"
            style={{ borderColor: cardBorder, color: fg }}
          >
            <Settings className="h-3.5 w-3.5 text-indigo-400" />
            <span>باز کردن تنظیمات برنامه</span>
          </button>
        </div>
      )}

      {/* Call Ringtone Settings */}
      <div
        className="rounded-2xl border p-4 space-y-3"
        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
              <Volume2 className="h-4 w-4 text-indigo-400 shrink-0" />
              <span>تنظیمات صدای زنگ تماس</span>
            </div>
            <p className="text-[11px]" style={{ color: fgMuted }}>
              در اندروید زنگ پیش‌فرض گوشی پخش می‌شود و در مرورگر یا نبود زنگ سیستم، ملودی ملایم شیائومی جایگزین می‌گردد.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleToggleTestRingtone()}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              isTestingRingtone
                ? "border-rose-500/50 bg-rose-500/15 text-rose-400"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
            }`}
          >
            {isTestingRingtone ? (
              <>
                <Square className="h-3.5 w-3.5" />
                <span>توقف تست زنگ</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                <span>پخش تست زنگ</span>
              </>
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {(
            [
              {
                id: "system" as const,
                label: "زنگ پیش‌فرض گوشی",
                desc: "صدای زنگ اصلی اندروید (با fallback ملایم)",
              },
              {
                id: "xiaomi" as const,
                label: "زنگ ملایم شیائومی",
                desc: "ملودی ماریمبا و زنگوله نرم بدون شوک",
              },
              {
                id: "local" as const,
                label: "صدای لوکال",
                desc: "فایل ضبط‌شده یا انتخابی هر سناریو",
              },
            ] as const
          ).map((opt) => {
            const active = callRingtoneMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleChangeRingtoneMode(opt.id)}
                className={`rounded-xl border p-2.5 text-right transition-colors cursor-pointer ${
                  active
                    ? "border-indigo-500 bg-indigo-500/15"
                    : "hover:bg-white/5"
                }`}
                style={active ? undefined : { borderColor: cardBorder, backgroundColor: subSurfaceBg }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold" style={{ color: active ? "#a5b4fc" : fg }}>
                    {opt.label}
                  </span>
                  {active && <Check className="h-3.5 w-3.5 text-indigo-400 shrink-0" />}
                </div>
                <div className="text-[10px] mt-1 leading-snug" style={{ color: fgMuted }}>
                  {opt.desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Whitelisted Apps During Active Calls */}
      <div
        className="rounded-2xl border p-4 space-y-3.5"
        style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: fg }}>
              <ShieldCheck className="h-4 w-4 text-indigo-400 shrink-0" />
              <span>وایت‌لیست برنامه‌های مجاز هنگام تماس</span>
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: fgMuted }}>
              اپلیکیشن‌های انتخاب‌شده (مثل برنامه نور قرمز لامپ هوشمند) در زمان قفل تماس از همان صفحه تماس با پنجره ۹۰ ثانیه‌ای باز می‌شوند و استفاده از آن‌ها در تاریخچه AI ثبت می‌گردد.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAndroidNative && (
              <button
                type="button"
                disabled={appsLoading}
                onClick={() => void loadInstalledApps()}
                className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold hover:bg-white/5 disabled:opacity-50 transition-colors cursor-pointer"
                style={{ borderColor: cardBorder, color: fg }}
              >
                <RefreshCw className={`h-3.5 w-3.5 text-indigo-400 ${appsLoading ? "animate-spin" : ""}`} />
                <span>بروزرسانی لیست اپ‌ها</span>
              </button>
            )}
            {isAndroidNative && (
              <button
                type="button"
                onClick={() => setShowManualInput((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold hover:bg-white/5 transition-colors cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                <span>{showManualInput ? "بستن افزودن دستی" : "افزودن با نام پکیج"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Selected whitelisted apps */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold flex items-center justify-between" style={{ color: fgMuted }}>
            <span>برنامه‌های مجاز فعلی ({toPersianDigits(whitelistedApps.length)})</span>
          </div>
          {whitelistedApps.length === 0 ? (
            <div
              className="rounded-xl border px-3 py-2.5 text-[11px]"
              style={{ borderColor: cardBorder, backgroundColor: subSurfaceBg, color: fgMuted }}
            >
              هنوز هیچ برنامه‌ای به وایت‌لیست تماس اضافه نشده است.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {whitelistedApps.map((app) => (
                <div
                  key={app.packageName}
                  className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2.5"
                  style={{ borderColor: "rgba(99, 102, 241, 0.35)", backgroundColor: subSurfaceBg }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold truncate" style={{ color: fg }}>
                      {app.label}
                    </div>
                    <div
                      dir="ltr"
                      className="text-[10px] font-mono truncate text-left"
                      style={{ color: fgMuted }}
                    >
                      {app.packageName}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveWhitelistedApp(app.packageName)}
                    aria-label={`حذف ${app.label}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2 py-1 text-[11px] font-semibold text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>حذف</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Native installed apps picker with search */}
        {isAndroidNative && (
          <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: cardBorder }}>
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: fgMuted }} />
              <input
                type="text"
                value={appSearchQuery}
                onChange={(e) => setAppSearchQuery(e.target.value)}
                placeholder="جستجوی برنامه نصب‌شده (نام فارسی/انگلیسی یا packageName)..."
                className="w-full rounded-xl border pr-9 pl-3 py-2 text-xs outline-none focus:ring-2 focus:ring-indigo-500/40"
                style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
              />
            </div>

            {appsError && (
              <div className="text-[11px] text-rose-400 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{appsError}</span>
              </div>
            )}

            <div
              className="max-h-56 overflow-y-auto rounded-xl border divide-y"
              style={{ borderColor: cardBorder, backgroundColor: subSurfaceBg }}
            >
              {appsLoading && installedApps.length === 0 ? (
                <div className="p-3 text-center text-[11px]" style={{ color: fgMuted }}>
                  در حال خواندن لیست برنامه‌های گوشی...
                </div>
              ) : filteredInstalledApps.length === 0 ? (
                <div className="p-3 text-center text-[11px]" style={{ color: fgMuted }}>
                  برنامه‌ای با این جستجو پیدا نشد.
                </div>
              ) : (
                filteredInstalledApps.slice(0, 80).map((app) => {
                  const isAdded = whitelistedPkgSet.has(app.packageName);
                  return (
                    <div
                      key={app.packageName}
                      className="px-3 py-2 flex items-center justify-between gap-2.5"
                      style={{ borderColor: cardBorder }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate" style={{ color: fg }}>
                          {app.label}
                        </div>
                        <div
                          dir="ltr"
                          className="text-[10px] font-mono truncate text-left"
                          style={{ color: fgMuted }}
                        >
                          {app.packageName}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleWhitelistedApp(app.packageName, app.label)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                          isAdded
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400 hover:bg-rose-500/15 hover:border-rose-500/40 hover:text-rose-300"
                            : "border-indigo-500/40 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20"
                        }`}
                      >
                        {isAdded ? (
                          <>
                            <Check className="h-3 w-3" />
                            <span>مجاز</span>
                          </>
                        ) : (
                          <>
                            <Plus className="h-3 w-3" />
                            <span>افزودن</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Manual package input fallback (always on Web/Desktop, toggleable on Android) */}
        {(!isAndroidNative || showManualInput) && (
          <div className="space-y-2 pt-2 border-t" style={{ borderColor: cardBorder }}>
            <div className="text-[11px] font-semibold" style={{ color: fgMuted }}>
              افزودن دستی با نام پکیج اندروید (برای تنظیم از مرورگر وب یا سینک با گوشی)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                dir="ltr"
                value={manualPkg}
                onChange={(e) => {
                  setManualPkg(e.target.value);
                  if (manualWhitelistError) setManualWhitelistError(null);
                }}
                placeholder="com.xiaomi.smarthome"
                className="sm:col-span-5 rounded-xl border px-3 py-2 text-xs font-mono outline-none focus:ring-2 focus:ring-indigo-500/40"
                style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
              />
              <input
                type="text"
                value={manualLabel}
                onChange={(e) => setManualLabel(e.target.value)}
                placeholder="نام نمایشی (مثلاً لامپ هوشمند)"
                className="sm:col-span-4 rounded-xl border px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-indigo-500/40"
                style={{ backgroundColor: inputBg, borderColor: cardBorder, color: fg }}
              />
              <button
                type="button"
                onClick={handleAddManualWhitelistedApp}
                className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>افزودن به وایت‌لیست</span>
              </button>
            </div>
            {manualWhitelistError && (
              <div className="text-[11px] text-rose-400 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{manualWhitelistError}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Editor Panel (New Scenario) */}
      <AnimatePresence>
        {isEditorOpen && draft.editingId === null && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="rounded-2xl border p-5 space-y-5"
            style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
          >
            {renderEditorContent()}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Scenario List */}
      {scenarios.length === 0 ? (
        <div
          className="rounded-2xl border p-8 text-center space-y-3"
          style={{ backgroundColor: surfaceBg, borderColor: cardBorder }}
        >
          <PhoneCall className="h-9 w-9 text-indigo-400/70 mx-auto" />
          <div className="text-sm font-bold" style={{ color: fg }}>
            هنوز هیچ سناریوی تماسی ساخته نشده است
          </div>
          <p className="text-xs max-w-md mx-auto leading-relaxed" style={{ color: fgMuted }}>
            می‌توانید تماس صبحگاهی یا زمان‌بندی‌شده بسازید یا از پچ AI Studio برای ساخت و به‌روزرسانی تماس‌ها استفاده کنید.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {scenarios.map((sc) => {
            const missingAudioCount = sc.steps.filter(
              (s) => s.local_audio_ref && audioStatusByRef[s.local_audio_ref] === false
            ).length;
            const ringtoneMissing = Boolean(
              sc.ringtone_local_ref && audioStatusByRef[sc.ringtone_local_ref] === false
            );
            const isProtectedCall = isCallIdProtectedByActiveSession(sc.id, activeCallSession);
            const hasRealActiveCall = Boolean(activeCallSession && !activeCallSession.isPreview);

            return (
              <div
                key={sc.id}
                className="rounded-2xl border p-4 sm:p-5 space-y-4"
                style={{
                  backgroundColor: surfaceBg,
                  borderColor: sc.enabled ? cardBorder : "rgba(148, 163, 184, 0.2)",
                  opacity: sc.enabled ? 1 : 0.72,
                }}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={isProtectedCall}
                        onClick={() => handleToggleScenarioEnabled(sc)}
                        aria-label={sc.enabled ? "غیرفعال کردن تماس" : "فعال کردن تماس"}
                        title={
                          isProtectedCall
                            ? "تماس در حال اجرا یا در صف/تعویق قابل تغییر نیست"
                            : undefined
                        }
                        className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full transition-colors ${
                          isProtectedCall ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
                        }`}
                        style={{
                          backgroundColor: sc.enabled ? "#6366f1" : "rgba(128,128,128,0.35)",
                        }}
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-full bg-white transition-transform duration-200"
                          style={{
                            transform: sc.enabled ? "translateX(-21px)" : "translateX(-4px)",
                          }}
                        />
                      </button>
                      <h3 className="text-base font-extrabold truncate" style={{ color: fg }}>
                        {sc.title}
                      </h3>
                      {sc.schedule_type === "specific_date" && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                          <span>یک‌بارمصرف</span>
                        </span>
                      )}
                      {isProtectedCall && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-300">
                          <Lock className="h-3 w-3" />
                          <span>در حال اجرا (قفل)</span>
                        </span>
                      )}
                      {sc.activate_from_date && sc.activate_from_date > getGregorianToday() && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                          <Calendar className="h-3 w-3" />
                          <span>شروع خودکار از {toShamsiShort(sc.activate_from_date)}</span>
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums" style={{ color: fgMuted }}>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5 text-indigo-400" />
                        <span>
                          {sc.trigger_mode === "morning_on_open"
                            ? sc.time
                              ? `اولین باز شدن صبح (از ${toPersianDigits(sc.time)})`
                              : "اولین باز شدن صبح"
                            : `ساعت ${toPersianDigits(sc.time || "--:--")}`}
                        </span>
                      </span>

                      <span className="inline-flex items-center gap-1">
                        {sc.schedule_type === "habit_sync" ? (
                          <Repeat className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Calendar className="h-3.5 w-3.5 text-indigo-400" />
                        )}
                        <span>{renderScheduleLabel(sc)}</span>
                      </span>

                      <span className="inline-flex items-center gap-1">
                        {sc.allow_snooze ? (
                          <>
                            <BellOff className="h-3.5 w-3.5 text-amber-400" />
                            <span>
                              تعویق مجاز ({toPersianDigits(sc.snooze_minutes)} دقیقه · حداکثر{" "}
                              {toPersianDigits(
                                typeof sc.max_daily_dismissals === "number" && sc.max_daily_dismissals > 0
                                  ? sc.max_daily_dismissals
                                  : 3
                              )}{" "}
                              بار)
                            </span>
                          </>
                        ) : (
                          <>
                            <Lock className="h-3.5 w-3.5 text-rose-400" />
                            <span className="text-rose-400 font-semibold">بدون امکان رد کردن</span>
                          </>
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={hasRealActiveCall}
                      onClick={() => startManualCallPreview(sc.id)}
                      title={
                        hasRealActiveCall
                          ? "در زمان اجرای تماس واقعی امکان شروع پیش‌نمایش وجود ندارد"
                          : undefined
                      }
                      className={`inline-flex items-center gap-1.5 rounded-xl bg-indigo-600/20 border border-indigo-500/40 px-3 py-1.5 text-xs font-bold text-indigo-300 transition-colors ${
                        hasRealActiveCall
                          ? "opacity-40 cursor-not-allowed pointer-events-none"
                          : "hover:bg-indigo-600/30 cursor-pointer"
                      }`}
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>پیش‌نمایش تست</span>
                    </button>
                    <button
                      type="button"
                      disabled={isProtectedCall}
                      aria-expanded={isEditorOpen && draft.editingId === sc.id}
                      onClick={() => openEditEditor(sc)}
                      title={
                        isProtectedCall
                          ? "تماس در حال اجرا یا در صف/تعویق قابل ویرایش نیست"
                          : undefined
                      }
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        isProtectedCall
                          ? "opacity-40 cursor-not-allowed pointer-events-none"
                          : "hover:bg-white/5 cursor-pointer"
                      }`}
                      style={{ borderColor: cardBorder, color: fg }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>ویرایش</span>
                    </button>
                    <button
                      type="button"
                      disabled={isProtectedCall}
                      onClick={() => handleDeleteScenario(sc)}
                      title={
                        isProtectedCall
                          ? "تماس در حال اجرا یا در صف/تعویق قابل حذف نیست"
                          : undefined
                      }
                      className={`inline-flex items-center gap-1 rounded-xl border border-rose-500/30 px-2.5 py-1.5 text-xs font-semibold text-rose-400 transition-colors ${
                        isProtectedCall
                          ? "opacity-40 cursor-not-allowed pointer-events-none"
                          : "hover:bg-rose-500/10 cursor-pointer"
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>حذف</span>
                    </button>
                  </div>
                </div>

                {(missingAudioCount > 0 || ringtoneMissing) && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>
                      {missingAudioCount > 0
                        ? `${toPersianDigits(missingAudioCount)} فایل صدای مرحله روی حافظه این دستگاه موجود نیست (بخش متنی پخش می‌شود). `
                        : ""}
                      {ringtoneMissing
                        ? `فایل زنگ «${sc.ringtone_local_label || sc.ringtone_local_ref}» یافت نشد. `
                        : ""}
                      برای اتصال مجدد، گزینه ویرایش را بزنید.
                    </span>
                  </div>
                )}

                {sc.allowed_views && sc.allowed_views.length > 0 && (
                  <div className="text-[11px] flex flex-wrap items-center gap-1.5" style={{ color: fgMuted }}>
                    <Lock className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                    <span>صفحات مجاز هنگام هدایت:</span>
                    <span className="font-semibold" style={{ color: fg }}>
                      {sc.allowed_views.map((v) => VIEW_TITLES[v] || v).join("، ")}
                    </span>
                  </div>
                )}

                {/* Steps summary */}
                <div className="space-y-2">
                  {sc.steps.map((step, sIdx) => {
                    const linkedHabit = step.linked_habit_id
                      ? habitById.get(step.linked_habit_id)
                      : null;
                    const linkedTask = step.linked_task_id
                      ? taskById.get(step.linked_task_id)
                      : null;
                    const hasOrphanLink =
                      (step.linked_habit_id && !linkedHabit) ||
                      (step.linked_task_id && !linkedTask);
                    const hasStepAudio = Boolean(step.local_audio_ref);
                    const stepAudioFound = step.local_audio_ref
                      ? audioStatusByRef[step.local_audio_ref] !== false
                      : false;

                    return (
                      <div
                        key={step.id}
                        className="rounded-xl border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                        style={{ backgroundColor: subSurfaceBg, borderColor: cardBorder }}
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span className="font-mono text-[11px] font-bold text-indigo-400 shrink-0 mt-0.5 tabular-nums">
                            {toPersianDigits(sIdx + 1)}.
                          </span>
                          <div className="space-y-1 min-w-0">
                            <div className="leading-relaxed" style={{ color: fg }}>
                              {step.text}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: fgMuted }}>
                              <span>
                                {step.step_type === "timer"
                                  ? `تایمر ${toPersianDigits(step.duration_minutes || 5)} دقیقه`
                                  : step.step_type === "guided_views"
                                    ? "حالت صفحات مجاز"
                                    : "تایید دستی"}
                              </span>
                              {linkedHabit && (
                                <span className="inline-flex items-center gap-1 text-emerald-400">
                                  <Link2 className="h-3 w-3" />
                                  <span>عادت: {linkedHabit.name}</span>
                                </span>
                              )}
                              {linkedTask && (
                                <span className="inline-flex items-center gap-1 text-indigo-300">
                                  <Link2 className="h-3 w-3" />
                                  <span>تسک: {linkedTask.title}</span>
                                </span>
                              )}
                              {hasOrphanLink && (
                                <span className="text-amber-400">مورد متصل حذف شده</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-[11px]">
                          {hasStepAudio ? (
                            stepAudioFound ? (
                              <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                                <Volume2 className="h-3.5 w-3.5" />
                                <span>{step.local_audio_label || "صدای محلی"}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                <span>نیاز به اتصال: {step.local_audio_label || "فایل صوتی"}</span>
                              </span>
                            )
                          ) : (
                            <span style={{ color: fgMuted }}>متن + صدای تایپ</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <AnimatePresence initial={false}>
                  {isEditorOpen && draft.editingId === sc.id && (
                    <motion.div
                      key="inline-editor"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{
                        opacity: 1,
                        height: "auto",
                        transitionEnd: { overflow: "visible" },
                      }}
                      exit={{ opacity: 0, height: 0, overflow: "hidden" }}
                      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                      style={{ overflow: "hidden" }}
                    >
                      <div
                        className="pt-4 border-t space-y-5"
                        style={{ borderColor: cardBorder }}
                      >
                        {renderEditorContent()}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
