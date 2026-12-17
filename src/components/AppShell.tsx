import React, { useState, useEffect, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { App as CapacitorApp } from "@capacitor/app";
import { Lock, RefreshCw, Smartphone } from "lucide-react";
import { ThemeProvider } from "@/lib/ThemeContext";
import { useThemeStyles } from "@/lib/useThemeStyles";
import { Task, Habit, WeekdayIndex, StudyTopic, Note, NoteFolder, NoteLedgerItem, NoteSortMode, NoteType, CalendarEvent, CalendarEventInput, CallScenario, CallScenarioStore, TaskStore, HabitStore, TopicStore, NoteStore, NoteFolderStore, CalendarEventStore, RecurringActivity, RecurringActivityStore, confirmAndDelete, calculateHabitStreak } from "@/lib/store";
import { flushActiveSubtaskOnTaskTransition } from "@/lib/subtaskTiming";
import { ActionTimelineAction, ActionTimelineStore } from "@/lib/actionTimeline";
import { getGregorianToday, addDays, toPersianDigits } from "@/lib/shamsi";
import { APP_VERSION_FA } from "@/lib/appVersion";
import { syncManager } from "@/lib/sync"; // مقداردهی اولیه سیستم هماهنگ‌سازی خودکار کلاینت با لپ‌تاپ
import {
  clearIntroSessionState,
  getIntroSessionState,
  getLastIntroTimeRaw,
  saveIntroSessionState,
  shouldShowIntro,
} from "@/lib/introTiming";
import {
  ACTIVE_CALL_CHANGED_EVENT,
  ActiveCallSession,
  WebPendingPhoneCallLock,
  adoptPendingNativeTrigger,
  advanceCallTimerProgress,
  buildNativeCallLockPayload,
  evaluateDueCalls,
  getActiveCallSessionSync,
  getAllowedViewsForActiveCall,
  getWebPendingPhoneCallLock,
  isAndroidNativeCallRuntime,
  loadPersistedActiveCallSession,
  processNativeCallOverlayAction,
  processNativeCallOverlayActions,
  saveActiveCallSession,
} from "@/lib/callScenarios";
import {
  addCallOverlayActionListener,
  addNativeCallTriggerListener,
  consumePendingCallActionsNative,
  consumePendingNativeTrigger,
  getNativeElapsedRealtimeMs,
  startStayFocusedServiceNative,
  stopStayFocusedServiceNative,
  syncCallUiStateNative,
  syncWhitelistedAppsNative,
} from "@/lib/callEnforcerNative";
import { listLocalAudioStatuses, resolveLocalCallAudioNativePath } from "@/lib/callAudio";
import TopBar from "@/components/layout/TopBar";
import Sidebar from "@/components/layout/Sidebar";
import TaskManagerView from "@/views/TaskManagerView";
import KanbanView from "@/views/KanbanView";
import EmergencyPostponeView from "@/views/EmergencyPostponeView";
import HabitTrackerView from "@/views/HabitTrackerView";
import SRSView from "@/views/SRSView";
import QuizTrackerView from "@/views/QuizTrackerView";
import NotesView from "@/views/NotesView";
import MotivationView from "@/views/MotivationView";
import GoingUpView from "@/views/GoingUpView";
import PlannerView from "@/views/PlannerView";
import CalendarView from "@/views/CalendarView";
import SettingsView from "@/views/SettingsView";
import TaharatView from "@/views/TaharatView";
import CallsView from "@/views/CallsView";
import AiChatView from "@/views/AiChatView";
import ActiveCallOverlay from "@/components/calls/ActiveCallOverlay";
import TaharatAmbientOverlay from "@/components/taharat/TaharatAmbientOverlay";
import PlannerFloatingTimer from "@/components/planner/PlannerFloatingTimer";
import PrayerTimelineBar from "@/components/prayer/PrayerTimelineBar";
import { TimeCheckService } from "@/lib/timeCheck";
import {
  clearDeliveredCallNotifications,
  registerBeforeNativeCallAlarmSyncHook,
  runActiveRemindersCheck,
  startReminderScheduler,
} from "@/lib/notifications";
import { AudioStorageService } from "@/lib/audioStorage";
import { AppViewId, VIEW_TITLES } from "@/lib/navigation";
import { APP_SETTINGS_EVENT, AppSettings, AppSettingsService } from "@/lib/appSettings";
import IntroStressOverlay from "@/components/shared/IntroStressOverlay";
import BackupModal from "@/components/shared/BackupModal";
import DeleteConfirmationModal from "@/components/shared/DeleteConfirmationModal";
import PullToRefresh from "@/components/shared/PullToRefresh";
import QuickSleepModal, { OpenQuickSleepModalDetail } from "@/components/sleep/QuickSleepModal";
import {
  addNativeSleepImportListener,
  drainPendingNativeSleepImports,
} from "@/lib/sleepBridgeNative";

const ALL_INTERVALS = [1, 3, 7, 14, 30, 60];
const DEFAULT_STAGES = 4;

function AppContent() {
  const { isDark, bg, fg, fgMuted, cardBorder } = useThemeStyles();
  const [appSettings, setAppSettings] = useState<AppSettings>(() => AppSettingsService.get());
  const [view, setView] = useState<AppViewId>(() => {
    if (typeof window !== "undefined") {
      // Clear legacy localStorage value to prevent old state from overriding the default
      localStorage.removeItem("focusflow_current_view");
      
      const saved = sessionStorage.getItem("focusflow_current_view");
      if (saved && saved in VIEW_TITLES) return saved as AppViewId;
    }
    return AppSettingsService.getEffectiveStartView();
  });

  useEffect(() => {
    sessionStorage.setItem("focusflow_current_view", view);
  }, [view]);

  useEffect(() => {
    const syncAppSettings = () => setAppSettings(AppSettingsService.get());
    window.addEventListener(APP_SETTINGS_EVENT, syncAppSettings);
    window.addEventListener("focusflow-db-synced", syncAppSettings);
    window.addEventListener("focusflow-data-changed", syncAppSettings);
    return () => {
      window.removeEventListener(APP_SETTINGS_EVENT, syncAppSettings);
      window.removeEventListener("focusflow-db-synced", syncAppSettings);
      window.removeEventListener("focusflow-data-changed", syncAppSettings);
    };
  }, []);

  const [menuOpen, setMenuOpen] = useState(false);
  const [tasks, setTasks] = useState<Task[]>(() => TaskStore.list());
  const [habits, setHabits] = useState<Habit[]>(() => HabitStore.list());
  const [topics, setTopics] = useState<StudyTopic[]>(() => TopicStore.list());
  const [activities, setActivities] = useState<RecurringActivity[]>(() => RecurringActivityStore.list());
  const [notes, setNotes] = useState<Note[]>(() => NoteStore.list());
  const [noteFolders, setNoteFolders] = useState<NoteFolder[]>(() => NoteFolderStore.list());
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>(() => CalendarEventStore.list());
  const [callScenarios, setCallScenarios] = useState<CallScenario[]>(() => CallScenarioStore.list());
  const [activeCallSession, setActiveCallSession] = useState<ActiveCallSession | null>(() => {
    const cur = getActiveCallSessionSync();
    return cur && (isAndroidNativeCallRuntime() || cur.isPreview) ? cur : null;
  });
  const [webPhoneLock, setWebPhoneLock] = useState<WebPendingPhoneCallLock | null>(() =>
    getWebPendingPhoneCallLock()
  );
  const [isCheckingPhoneLockSync, setIsCheckingPhoneLockSync] = useState(false);
  const [loading, setLoading] = useState(false);
  const [nativeCallEngineReady, setNativeCallEngineReady] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [introKey, setIntroKey] = useState(0);
  const showIntroRef = useRef(false);
  const manualIntroRef = useRef(false);
  const mountedRef = useRef(true);
  const activeCallRef = useRef<ActiveCallSession | null>(activeCallSession);
  const menuOpenRef = useRef(menuOpen);

  useEffect(() => {
    activeCallRef.current = activeCallSession;
  }, [activeCallSession]);

  useEffect(() => {
    menuOpenRef.current = menuOpen;
  }, [menuOpen]);

  const activeCallScenario = activeCallSession
    ? callScenarios.find((c) => c.id === activeCallSession.callId) ||
      CallScenarioStore.get(activeCallSession.callId)
    : null;
  const visibleCallSession =
    activeCallSession &&
    !activeCallSession.snoozedUntil &&
    (isAndroidNativeCallRuntime() || Boolean(activeCallSession.isPreview))
      ? activeCallSession
      : null;
  const isCallActive = Boolean(visibleCallSession);
  const isModalCallActive = Boolean(
    visibleCallSession && visibleCallSession.stepStatus !== "guided_views"
  );
  const isWorkspaceBlocked = isCallActive || Boolean(webPhoneLock);
  const isHardBlocked = isModalCallActive || Boolean(webPhoneLock);
  const allowedViewsLocked = getAllowedViewsForActiveCall(
    visibleCallSession,
    activeCallScenario
  );
  const allowedViewsLockedRef = useRef<string[] | null>(allowedViewsLocked);
  const visibleCallSessionRef = useRef<ActiveCallSession | null>(visibleCallSession);
  const wasWorkspaceBlockedRef = useRef<boolean>(isWorkspaceBlocked);
  const lastNativeLockedCallKeyRef = useRef<string>("");

  useEffect(() => {
    allowedViewsLockedRef.current = allowedViewsLocked;
  }, [allowedViewsLocked]);

  useEffect(() => {
    visibleCallSessionRef.current = visibleCallSession;
  }, [visibleCallSession]);

  useEffect(() => {
    if (allowedViewsLocked && allowedViewsLocked.length > 0 && !allowedViewsLocked.includes(view)) {
      setView(allowedViewsLocked[0] as AppViewId);
    }
  }, [allowedViewsLocked, view]);

  const navigateSafely = useCallback((nextViewId: string) => {
    if (!nextViewId || !(nextViewId in VIEW_TITLES)) return;
    if (!isAndroidNativeCallRuntime() && getWebPendingPhoneCallLock()) {
      return;
    }
    const cur = getActiveCallSessionSync();
    if (cur && !cur.snoozedUntil && (isAndroidNativeCallRuntime() || cur.isPreview)) {
      if (cur.stepStatus !== "guided_views") {
        return;
      }
      const sc = CallScenarioStore.get(cur.callId);
      const allowed = getAllowedViewsForActiveCall(cur, sc);
      if (allowed && !allowed.includes(nextViewId)) {
        return;
      }
    }
    if (nextViewId === "notes") {
      window.dispatchEvent(new CustomEvent("focusflow-notes-reset-root"));
    }
    setView(nextViewId as AppViewId);
  }, []);

  useEffect(() => {
    showIntroRef.current = showIntro;
  }, [showIntro]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleNavigate = (e: Event) => {
      const customEvent = e as CustomEvent<{ view: string }>;
      const nextView = customEvent.detail?.view;
      if (!nextView) return;
      navigateSafely(nextView);
    };
    window.addEventListener("navigate-view", handleNavigate as any);
    return () => window.removeEventListener("navigate-view", handleNavigate as any);
  }, [navigateSafely]);

  const refreshWebPhoneLock = useCallback(() => {
    if (isAndroidNativeCallRuntime()) {
      setWebPhoneLock(null);
      return;
    }
    setWebPhoneLock(getWebPendingPhoneCallLock());
  }, []);

  useEffect(() => {
    if (isAndroidNativeCallRuntime()) {
      return;
    }
    const existing = getActiveCallSessionSync();
    if (existing && !existing.isPreview) {
      saveActiveCallSession(null, true);
      setActiveCallSession(null);
    }
    refreshWebPhoneLock();

    const intervalId = setInterval(refreshWebPhoneLock, 10_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        refreshWebPhoneLock();
      }
    };
    window.addEventListener("focus", refreshWebPhoneLock);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focusflow-db-synced", refreshWebPhoneLock);
    window.addEventListener("focusflow-data-changed", refreshWebPhoneLock);
    window.addEventListener("storage", refreshWebPhoneLock);
    window.addEventListener(ACTIVE_CALL_CHANGED_EVENT, refreshWebPhoneLock);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener("focus", refreshWebPhoneLock);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focusflow-db-synced", refreshWebPhoneLock);
      window.removeEventListener("focusflow-data-changed", refreshWebPhoneLock);
      window.removeEventListener("storage", refreshWebPhoneLock);
      window.removeEventListener(ACTIVE_CALL_CHANGED_EVENT, refreshWebPhoneLock);
    };
  }, [refreshWebPhoneLock]);

  useEffect(() => {
    const handleActiveCallChanged = (e: Event) => {
      const raw = (e as CustomEvent<ActiveCallSession | null>).detail ?? getActiveCallSessionSync();
      const next = raw && (isAndroidNativeCallRuntime() || raw.isPreview) ? raw : null;
      setActiveCallSession(next);
      if (isAndroidNativeCallRuntime()) {
        if (!next || next.snoozedUntil || next.isPreview) {
          void stopStayFocusedServiceNative();
          void clearDeliveredCallNotifications({ includeServiceNotif: true });
        } else {
          void clearDeliveredCallNotifications();
        }
      } else {
        refreshWebPhoneLock();
      }
    };
    window.addEventListener(ACTIVE_CALL_CHANGED_EVENT, handleActiveCallChanged);
    return () => window.removeEventListener(ACTIVE_CALL_CHANGED_EVENT, handleActiveCallChanged);
  }, [refreshWebPhoneLock]);

  // Android-only enforcement scheduler, cold-start call session recovery, appStateChange & hardware back lock
  useEffect(() => {
    if (!isAndroidNativeCallRuntime()) {
      return;
    }

    let cancelled = false;
    let inFlightSync: Promise<void> | null = null;
    let queuedSync = false;

    const runSyncNativeTriggerAndDueCalls = async () => {
      const persisted = await loadPersistedActiveCallSession();
      if (cancelled || !mountedRef.current) return;
      if (persisted) {
        setActiveCallSession(persisted);
      }

      const nativeTrigger = await consumePendingNativeTrigger();
      if (cancelled || !mountedRef.current) return;
      if (nativeTrigger) {
        adoptPendingNativeTrigger(nativeTrigger);
      }

      const pendingActions = await consumePendingCallActionsNative();
      if (cancelled || !mountedRef.current) return;
      if (pendingActions.length > 0) {
        processNativeCallOverlayActions(pendingActions);
        setTasks(TaskStore.list());
        setHabits(HabitStore.list());
      }

      const importedSleep = await drainPendingNativeSleepImports();
      if (!cancelled && mountedRef.current && importedSleep) {
        setNotes(NoteStore.list());
      }

      evaluateDueCalls();
      if (!cancelled && mountedRef.current) {
        const current = getActiveCallSessionSync();
        setActiveCallSession(current);
        if (!current || current.snoozedUntil || current.isPreview) {
          lastNativeLockedCallKeyRef.current = "";
          void stopStayFocusedServiceNative();
          void clearDeliveredCallNotifications({ includeServiceNotif: true });
        } else {
          void clearDeliveredCallNotifications();
        }
      }
    };

    const syncNativeTriggerAndDueCalls = (): Promise<void> => {
      if (inFlightSync) {
        queuedSync = true;
        return inFlightSync;
      }
      inFlightSync = (async () => {
        try {
          do {
            queuedSync = false;
            await runSyncNativeTriggerAndDueCalls();
          } while (queuedSync && !cancelled && mountedRef.current);
        } finally {
          inFlightSync = null;
        }
      })();
      return inFlightSync;
    };

    registerBeforeNativeCallAlarmSyncHook(syncNativeTriggerAndDueCalls);

    const initNativeCallEngine = async () => {
      try {
        await syncNativeTriggerAndDueCalls();
      } finally {
        if (!cancelled && mountedRef.current) {
          setNativeCallEngineReady(true);
        }
      }
    };
    void initNativeCallEngine();

    const intervalId = setInterval(() => {
      evaluateDueCalls();
    }, 10_000);

    const handleNativeFocus = () => {
      void syncNativeTriggerAndDueCalls();
    };
    const handleNativeVisibility = () => {
      if (document.visibilityState === "visible") {
        void syncNativeTriggerAndDueCalls();
      }
    };
    const handleNativeDataSync = () => {
      evaluateDueCalls();
    };

    window.addEventListener("focus", handleNativeFocus);
    window.addEventListener("visibilitychange", handleNativeVisibility);
    window.addEventListener("focusflow-data-changed", handleNativeDataSync);
    window.addEventListener("focusflow-db-synced", handleNativeDataSync);

    let removeNativeTriggerListener: (() => void) | null = null;
    void addNativeCallTriggerListener(() => {
      if (!cancelled && mountedRef.current) {
        void syncNativeTriggerAndDueCalls();
      }
    }).then((cleanup) => {
      if (cancelled) {
        cleanup();
      } else {
        removeNativeTriggerListener = cleanup;
      }
    });

    let removeOverlayActionListener: (() => void) | null = null;
    void addCallOverlayActionListener((action) => {
      if (cancelled || !mountedRef.current) return;
      const updated = processNativeCallOverlayAction(action);
      setActiveCallSession(updated);
      setTasks(TaskStore.list());
      setHabits(HabitStore.list());
    }).then((cleanup) => {
      if (cancelled) {
        cleanup();
      } else {
        removeOverlayActionListener = cleanup;
      }
    });

    let removeNativeSleepListener: (() => void) | null = null;
    void addNativeSleepImportListener(() => {
      if (!cancelled && mountedRef.current) {
        void drainPendingNativeSleepImports().then((res) => {
          if (!cancelled && mountedRef.current && res) {
            setNotes(NoteStore.list());
          }
        });
      }
    }).then((cleanup) => {
      if (cancelled) {
        cleanup();
      } else {
        removeNativeSleepListener = cleanup;
      }
    });

    const backListenerPromise = CapacitorApp.addListener("backButton", () => {
      const cur = getActiveCallSessionSync() ?? activeCallRef.current;
      if (cur && !cur.snoozedUntil) {
        if (menuOpenRef.current) {
          setMenuOpen(false);
        }
        return;
      }
      if (menuOpenRef.current) {
        setMenuOpen(false);
        return;
      }
      CapacitorApp.minimizeApp().catch(() => {});
    });

    const appStateListenerPromise = CapacitorApp.addListener("appStateChange", ({ isActive }) => {
      if (!isActive) {
        const cur = getActiveCallSessionSync();
        if (!cur || cur.snoozedUntil) return;
        if (cur.stepStatus === "timer_running") {
          saveActiveCallSession(advanceCallTimerProgress(cur, Date.now()), true);
          void getNativeElapsedRealtimeMs().then((rtMs) => {
            if (!rtMs) return;
            const latest = getActiveCallSessionSync();
            if (latest && !latest.snoozedUntil && latest.stepStatus === "timer_running") {
              saveActiveCallSession(
                advanceCallTimerProgress(latest, Date.now(), { currentElapsedRealtimeMs: rtMs }),
                true
              );
            }
          });
        }
      } else {
        void syncNativeTriggerAndDueCalls();
      }
    });

    return () => {
      cancelled = true;
      registerBeforeNativeCallAlarmSyncHook(null);
      clearInterval(intervalId);
      window.removeEventListener("focus", handleNativeFocus);
      window.removeEventListener("visibilitychange", handleNativeVisibility);
      window.removeEventListener("focusflow-data-changed", handleNativeDataSync);
      window.removeEventListener("focusflow-db-synced", handleNativeDataSync);
      if (removeNativeTriggerListener) removeNativeTriggerListener();
      if (removeOverlayActionListener) removeOverlayActionListener();
      if (removeNativeSleepListener) removeNativeSleepListener();
      void backListenerPromise.then((handle) => handle.remove()).catch(() => {});
      void appStateListenerPromise.then((handle) => handle.remove()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!isAndroidNativeCallRuntime()) return;
    void syncWhitelistedAppsNative(appSettings.callWhitelistedApps);
  }, [appSettings.callWhitelistedApps]);

  // Keep Android foreground call service & native overlay lock synchronized with active non-preview call sessions
  useEffect(() => {
    if (!isAndroidNativeCallRuntime() || !nativeCallEngineReady) return;
    let cancelled = false;

    if (visibleCallSession && !visibleCallSession.isPreview) {
      const sc = CallScenarioStore.get(visibleCallSession.callId);
      const ringtoneMode = appSettings.callRingtoneMode ?? "system";
      const lockKey = `${visibleCallSession.callId}|${visibleCallSession.startedAt}`;

      void (async () => {
        const stepAudioRefs = (sc?.steps || []).map((st) => st.local_audio_ref);
        const [ringtoneLocalPath, rtMs, stepAudioStatuses] = await Promise.all([
          ringtoneMode === "local" && sc?.ringtone_local_ref
            ? resolveLocalCallAudioNativePath(sc.ringtone_local_ref)
            : Promise.resolve(""),
          visibleCallSession.stepStatus === "timer_running"
            ? getNativeElapsedRealtimeMs()
            : Promise.resolve(null),
          listLocalAudioStatuses(stepAudioRefs),
        ]);
        if (cancelled) return;
        const payload = buildNativeCallLockPayload(
          visibleCallSession,
          sc,
          ringtoneMode,
          ringtoneLocalPath,
          rtMs,
          stepAudioStatuses,
          appSettings.callWhitelistedApps
        );
        if (lastNativeLockedCallKeyRef.current !== lockKey) {
          lastNativeLockedCallKeyRef.current = lockKey;
          await startStayFocusedServiceNative(payload.title, payload.body, payload.metadata);
        } else {
          await syncCallUiStateNative(payload.title, payload.body, payload.metadata);
        }
        void clearDeliveredCallNotifications();
      })();
    } else {
      lastNativeLockedCallKeyRef.current = "";
      void stopStayFocusedServiceNative();
      void clearDeliveredCallNotifications({ includeServiceNotif: true });
    }

    return () => {
      cancelled = true;
    };
  }, [
    nativeCallEngineReady,
    visibleCallSession?.callId,
    visibleCallSession?.dateStr,
    visibleCallSession?.startedAt,
    visibleCallSession?.isPreview,
    visibleCallSession?.stepStatus,
    visibleCallSession?.currentStepIndex,
    visibleCallSession?.timerStartedAt,
    visibleCallSession?.timerTargetSec,
    visibleCallSession?.timerElapsedRealtimeAtStart,
    callScenarios,
    appSettings.callRingtoneMode,
    appSettings.callWhitelistedApps,
  ]);

  // Check 3-hour limit and mid-flow resume for Intro Overlay (deferred while active call or phone lock runs)
  const checkIntro = useCallback(async () => {
    if (!isAndroidNativeCallRuntime() && getWebPendingPhoneCallLock()) {
      return;
    }
    const curCall = getActiveCallSessionSync();
    if (curCall && !curCall.snoozedUntil && (isAndroidNativeCallRuntime() || curCall.isPreview)) {
      return;
    }
    const autoIntroEnabled = AppSettingsService.get().autoShowIntro;
    const activeSession = getIntroSessionState();
    if (activeSession?.active) {
      if (activeSession.manual || (autoIntroEnabled && shouldShowIntro(getLastIntroTimeRaw()))) {
        manualIntroRef.current = Boolean(activeSession.manual);
        setShowIntro(true);
      } else {
        clearIntroSessionState();
        manualIntroRef.current = false;
        setShowIntro(false);
      }
      return;
    }

    if (showIntroRef.current || !autoIntroEnabled) return;

    let lastTimeRaw = getLastIntroTimeRaw();
    if (!lastTimeRaw) {
      await syncManager.waitForInitialSync(1000);
      if (!mountedRef.current) return;
      const sessionAfterSync = getIntroSessionState();
      if (sessionAfterSync?.active || showIntroRef.current || !AppSettingsService.get().autoShowIntro) return;
      lastTimeRaw = getLastIntroTimeRaw();
    }

    if (AppSettingsService.get().autoShowIntro && shouldShowIntro(lastTimeRaw)) {
      manualIntroRef.current = false;
      saveIntroSessionState({
        active: true,
        step: 1,
        userChoice: null,
        showReasonInput: false,
        unsatisfiedReason: "",
        manual: false,
      });
      setShowIntro(true);
    }
  }, []);

  useEffect(() => {
    // Check on mount
    void checkIntro();
    TimeCheckService.init();
    AudioStorageService.getAllAudio().catch(() => {});

    // راه‌اندازی بررسی مستمر یادآورهای عادت‌ها و تسک‌ها
    const stopReminders = startReminderScheduler();

    // Check when window gets focus or page visibility changes (especially for suspended mobile tabs)
    const handleFocus = () => {
      void checkIntro();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void checkIntro();
        runActiveRemindersCheck();
      }
    };

    window.addEventListener("focus", handleFocus);
    window.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      stopReminders();
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [checkIntro]);

  // Listen for triggering intro overlay on demand
  useEffect(() => {
    const handleTrigger = () => {
      if (!isAndroidNativeCallRuntime() && getWebPendingPhoneCallLock()) {
        return;
      }
      const curCall = getActiveCallSessionSync();
      if (curCall && !curCall.snoozedUntil && (isAndroidNativeCallRuntime() || curCall.isPreview)) {
        return;
      }
      manualIntroRef.current = true;
      saveIntroSessionState({
        active: true,
        step: 1,
        userChoice: null,
        showReasonInput: false,
        unsatisfiedReason: "",
        manual: true,
      });
      setIntroKey((prev) => prev + 1);
      setShowIntro(true);
    };
    window.addEventListener("trigger-intro-overlay", handleTrigger);
    return () => window.removeEventListener("trigger-intro-overlay", handleTrigger);
  }, []);

  // File synchronization and Setup states
  const [isBackupOpen, setIsBackupOpen] = useState(false);
  const [sleepModalState, setSleepModalState] = useState<{
    isOpen: boolean;
    date?: string;
    tab?: "quick" | "import";
  }>({ isOpen: false });

  useEffect(() => {
    const handleOpenQuickSleep = (e: Event) => {
      if (!isAndroidNativeCallRuntime() && getWebPendingPhoneCallLock()) return;
      const cur = getActiveCallSessionSync();
      if (cur && !cur.snoozedUntil && (isAndroidNativeCallRuntime() || cur.isPreview)) return;
      const detail = (e as CustomEvent<OpenQuickSleepModalDetail | undefined>).detail;
      setSleepModalState({
        isOpen: true,
        date: detail?.date,
        tab: detail?.tab || "quick",
      });
    };
    window.addEventListener("open-quick-sleep-modal", handleOpenQuickSleep);
    return () => window.removeEventListener("open-quick-sleep-modal", handleOpenQuickSleep);
  }, []);

  const openBackupSafely = useCallback(() => {
    if (!isAndroidNativeCallRuntime() && getWebPendingPhoneCallLock()) return;
    const cur = getActiveCallSessionSync();
    if (cur && !cur.snoozedUntil && (isAndroidNativeCallRuntime() || cur.isPreview)) return;
    setIsBackupOpen(true);
  }, []);

  // Defer intrusive global overlays & drawer during active calls or phone lock without erasing intro state
  useEffect(() => {
    if (isHardBlocked) {
      setMenuOpen(false);
    }
    if (isWorkspaceBlocked) {
      setIsBackupOpen(false);
      setSleepModalState((prev) => (prev.isOpen ? { isOpen: false } : prev));
      setShowIntro(false);
    } else if (wasWorkspaceBlockedRef.current && !isWorkspaceBlocked) {
      void checkIntro();
    }
    wasWorkspaceBlockedRef.current = isWorkspaceBlocked;
  }, [isWorkspaceBlocked, isHardBlocked, checkIntro]);
  const [pendingDelete, setPendingDelete] = useState<{
    title: string;
    onConfirm: () => void;
  } | null>(null);

  // Set up listener for delete confirmation requests from components
  useEffect(() => {
    const handleRequestDelete = (e: Event) => {
      const customEvent = e as CustomEvent<{ title: string; onConfirm: () => void }>;
      const { title, onConfirm } = customEvent.detail;
      const isSafeMode = localStorage.getItem("focusflow_safe_mode") !== "false";
      if (isSafeMode) {
        setPendingDelete({ title, onConfirm });
      } else {
        onConfirm();
      }
    };
    window.addEventListener("request-delete", handleRequestDelete as any);
    return () => window.removeEventListener("request-delete", handleRequestDelete as any);
  }, []);

  // Load data on mount and refresh when synced from server
  const reloadAllData = useCallback(() => {
    setTasks(TaskStore.list());
    setHabits(HabitStore.list());
    setTopics(TopicStore.list());
    setActivities(RecurringActivityStore.list());
    setNotes(NoteStore.list());
    setNoteFolders(NoteFolderStore.list());
    setCalendarEvents(CalendarEventStore.list());
    setCallScenarios(CallScenarioStore.list());
  }, []);

  useEffect(() => {
    reloadAllData();
    setLoading(false);

    const handler = () => setActivities(RecurringActivityStore.list());
    const dataChangedHandler = () => reloadAllData();
    const dbSyncedHandler = () => {
      reloadAllData();
      if (!manualIntroRef.current && !shouldShowIntro(getLastIntroTimeRaw())) {
        clearIntroSessionState();
        setShowIntro(false);
      }
    };
    window.addEventListener("activities-updated", handler);
    window.addEventListener("focusflow-db-synced", dbSyncedHandler);
    window.addEventListener("focusflow-data-changed", dataChangedHandler);
    
    return () => {
      window.removeEventListener("activities-updated", handler);
      window.removeEventListener("focusflow-db-synced", dbSyncedHandler);
      window.removeEventListener("focusflow-data-changed", dataChangedHandler);
    };
  }, [reloadAllData]);

  const refreshActivities = useCallback(() => {
    setActivities(RecurringActivityStore.list());
  }, []);

  const createTask = useCallback(
    (data: {
      title: string;
      priority: "low" | "medium" | "high";
      scheduled_date: string;
      description?: string;
      comment?: string;
      tags?: string[];
      activity_id?: string | null;
    }) => {
      const descText = typeof data.description === "string" ? data.description : "";
      const commentText = typeof data.comment === "string" ? data.comment.trim() : "";
      const resolvedDescription =
        descText.trim() && commentText && descText.trim() !== commentText
          ? `${commentText}\n${descText}`
          : descText.trim()
            ? descText
            : commentText;
      const { comment: _legacyComment, ...restData } = data;
      TaskStore.create({
        ...restData,
        status: "todo",
        kanban_column: "todo",
        description: resolvedDescription,
        elapsed_seconds: 0,
        timer_started_at: null,
        timeline_slot: null,
        timeline_date: null,
        activity_id: data.activity_id ?? null,
        intervals: [],
      });
      setTasks(TaskStore.list());
    },
    []
  );

  const resolveTaskTransitionLog = (
    prevStatus: Task["status"],
    nextStatus: Task["status"]
  ): { action: ActionTimelineAction; detail: string } | null => {
    if (prevStatus === nextStatus) return null;
    if (nextStatus === "done") {
      return { action: "task_checked", detail: "تکمیل تسک" };
    }
    if (prevStatus === "done") {
      return {
        action: "task_unchecked",
        detail: nextStatus === "in_progress" ? "بازگشایی و شروع مجدد" : "لغو تیک و بازگشت به در انتظار",
      };
    }
    if (nextStatus === "in_progress") {
      return { action: "task_started", detail: "شروع تسک" };
    }
    return { action: "task_paused", detail: "توقف موقت و بازگشت به در انتظار" };
  };

  const changeTaskStatus = useCallback((task: Task, status: "todo" | "in_progress" | "done") => {
    const now = Date.now();
    const subtaskPatch = flushActiveSubtaskOnTaskTransition(task, status, now);
    let extraData: Partial<Task> = { status, kanban_column: status, ...subtaskPatch };
    if (status === "in_progress") {
      extraData.timer_started_at = now;
      extraData.completed_at = null;
    } else if (task.status === "in_progress") {
      const elapsed = task.timer_started_at ? Math.floor((now - task.timer_started_at) / 1000) : 0;
      extraData.elapsed_seconds = (task.elapsed_seconds || 0) + elapsed;
      extraData.timer_started_at = null; 
      if (task.timer_started_at) {
        const newInterval = {
          id: Math.random().toString(36).substr(2, 9) + Date.now().toString(36),
          started_at: task.timer_started_at,
          ended_at: now,
          elapsed_seconds: elapsed,
          status_at_end: status,
        };
        extraData.intervals = [...(task.intervals || []), newInterval];
      }
    }
    if (status === "done") {
      extraData.completed_at = now;
    } else {
      extraData.completed_at = null;
    }
    const updated = TaskStore.update(task.id, extraData);
    if (updated) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      const transition = resolveTaskTransitionLog(task.status, status);
      if (transition) {
        ActionTimelineStore.log({
          timestamp: now,
          category: "task",
          action: transition.action,
          targetId: task.id,
          title: task.title,
          detail: transition.detail,
        });
      }
    }
  }, []);

  const deleteTask = useCallback((id: string) => {
    const task = tasks.find((t) => t.id === id);
    const title = task ? `تسک: ${task.title}` : "تسک";
    confirmAndDelete(title, () => {
      TaskStore.delete(id);
      setTasks((prev) => prev.filter((t) => t.id !== id));
    });
  }, [tasks]);

  const moveKanban = useCallback((id: string, column: "todo" | "in_progress" | "done", extraData?: Partial<Task>) => {
    const task = tasks.find((t) => t.id === id);
    if (!task) return;
    const now = Date.now();
    const subtaskPatch = flushActiveSubtaskOnTaskTransition(task, column, now);
    let finalExtraData = { ...extraData, ...subtaskPatch, kanban_column: column, status: column };
    
    if (column === "done" && task.status === "in_progress" && task.timer_started_at) {
      finalExtraData = {
        ...finalExtraData,
        timer_started_at: task.timer_started_at,
      };
    }
    if (column === "done") {
      finalExtraData.completed_at = now;
    } else {
      finalExtraData.completed_at = null;
    }

    if (task.status === "in_progress" && column !== "in_progress") {
      const elapsed = task.timer_started_at ? Math.floor((now - task.timer_started_at) / 1000) : 0;
      if (task.timer_started_at) {
        const newInterval = {
          id: Math.random().toString(36).substr(2, 9) + Date.now().toString(36),
          started_at: task.timer_started_at,
          ended_at: now,
          elapsed_seconds: elapsed,
          status_at_end: column,
        };
        finalExtraData.intervals = [...(task.intervals || []), newInterval];
      }
      finalExtraData.timer_started_at = null;
    }
    
    const updated = TaskStore.update(id, finalExtraData);
    if (updated) {
      setTasks((prev) => prev.map((t) => (t.id === id ? updated : t)));
      const transition = resolveTaskTransitionLog(task.status, column);
      if (transition) {
        ActionTimelineStore.log({
          timestamp: now,
          category: "task",
          action: transition.action,
          targetId: task.id,
          title: task.title,
          detail: `${transition.detail} (کانبان)`,
        });
      }
    }
  }, [tasks]);

  const createHabit = useCallback((data: { name: string; color: string; target_weekdays?: WeekdayIndex[]; allow_bonus_days?: boolean }) => {
    HabitStore.create({ ...data, completed_dates: [] });
    setHabits(HabitStore.list());
  }, []);

  const toggleHabit = useCallback((habit: Habit, date?: string, force?: boolean) => {
    if (!force && (habit.is_pinned || habit.id === "system-habit-stay-in-study")) return;
    const targetDate = date || getGregorianToday();
    const dates = habit.completed_dates || [];
    const newDates = dates.includes(targetDate) ? dates.filter((d) => d !== targetDate) : [...dates, targetDate];
    const { streakCount, lastCompletedDate } = calculateHabitStreak(newDates, habit);
    const updated = HabitStore.update(habit.id, {
      completed_dates: newDates,
      streakCount,
      lastCompletedDate: lastCompletedDate || undefined
    });
    if (updated) setHabits(HabitStore.list());
  }, []);

  const deleteHabit = useCallback((id: string) => {
    const habit = habits.find((h) => h.id === id);
    const title = habit ? `عادت: ${habit.name}` : "عادت";
    confirmAndDelete(title, () => {
      HabitStore.delete(id);
      setHabits(HabitStore.list());
    });
  }, [habits]);

  const updateHabit = useCallback((id: string, data: Partial<Habit>) => {
    const updated = HabitStore.update(id, data);
    if (updated) setHabits(HabitStore.list());
  }, []);

  const createTopic = useCallback(
    (data: { title: string; description?: string; total_stages?: number }) => {
      const today = getGregorianToday();
      const stages = data.total_stages ?? DEFAULT_STAGES;
      TopicStore.create({
        title: data.title,
        description: data.description,
        last_reviewed_date: today,
        next_review_date: addDays(today, ALL_INTERVALS[0]),
        current_interval: ALL_INTERVALS[0],
        review_count: 0,
        total_stages: stages,
      });
      setTopics(TopicStore.list());
    },
    []
  );

  const reviewTopic = useCallback((topic: StudyTopic) => {
    const today = getGregorianToday();
    const stages = topic.total_stages ?? DEFAULT_STAGES;
    const intervals = ALL_INTERVALS.slice(0, stages);
    const nextCount = (topic.review_count || 0) + 1;
    const completed = nextCount >= stages;
    const interval = intervals[Math.min(nextCount, intervals.length - 1)];
    const updated = TopicStore.update(topic.id, {
      last_reviewed_date: today,
      next_review_date: completed ? undefined : addDays(today, interval),
      current_interval: completed ? 0 : interval,
      review_count: nextCount,
    });
    if (updated) {
      setTopics((prev) =>
        prev
          .map((t) => (t.id === topic.id ? updated : t))
          .sort((a, b) => (a.next_review_date || "").localeCompare(b.next_review_date || ""))
      );
    }
  }, []);

  const deleteTopic = useCallback((id: string) => {
    const topic = topics.find((t) => t.id === id);
    const title = topic ? `موضوع مرور: ${topic.title}` : "موضوع مرور";
    confirmAndDelete(title, () => {
      TopicStore.delete(id);
      setTopics((prev) => prev.filter((t) => t.id !== id));
    });
  }, [topics]);

  const updateTopic = useCallback((id: string, data: Partial<StudyTopic>) => {
    const updated = TopicStore.update(id, data);
    if (updated) {
      setTopics((prev) =>
        prev
          .map((t) => (t.id === id ? updated : t))
          .sort((a, b) => (a.next_review_date || "").localeCompare(b.next_review_date || ""))
      );
    }
  }, []);

  const createNote = useCallback((data: {
    title: string;
    content: string;
    folder: string;
    folder_id?: string | null;
    tags: string[];
    note_type?: NoteType;
    ledger_items?: NoteLedgerItem[];
  }): Note => {
    const created = NoteStore.create(data);
    setNotes(NoteStore.list());
    return created;
  }, []);

  const updateNote = useCallback((id: string, data: Partial<Note>) => {
    const updated = NoteStore.update(id, data);
    if (updated) {
      setNotes(NoteStore.list());
    }
  }, []);

  const deleteNote = useCallback((id: string) => {
    const note = NoteStore.list().find((n) => n.id === id);
    const title = note ? `یادداشت: ${note.title}` : "یادداشت";
    confirmAndDelete(title, () => {
      NoteStore.delete(id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
    });
  }, []);

  const createNoteFolder = useCallback((name: string, parentId?: string | null): NoteFolder | null => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const created = NoteFolderStore.create({ name: trimmed, parent_id: parentId ?? null });
    setNoteFolders(NoteFolderStore.list());
    return created;
  }, []);

  const renameNoteFolder = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const updated = NoteFolderStore.update(id, { name: trimmed });
    if (updated) {
      setNoteFolders(NoteFolderStore.list());
    }
  }, []);

  const moveNoteFolder = useCallback((id: string, parentId: string | null) => {
    const updated = NoteFolderStore.update(id, { parent_id: parentId });
    if (updated) {
      setNoteFolders(NoteFolderStore.list());
    }
  }, []);

  const togglePinNoteFolder = useCallback((id: string) => {
    const target = NoteFolderStore.list().find((f) => f.id === id);
    if (!target) return;
    const updated = NoteFolderStore.update(id, { is_pinned: !target.is_pinned });
    if (updated) {
      setNoteFolders(NoteFolderStore.list());
    }
  }, []);

  const changeNoteFolderSortMode = useCallback((id: string, sortMode: NoteSortMode) => {
    const updated = NoteFolderStore.update(id, { sort_mode: sortMode });
    if (updated) {
      setNoteFolders(NoteFolderStore.list());
    }
  }, []);

  const deleteNoteFolder = useCallback((id: string) => {
    const folder = NoteFolderStore.list().find((f) => f.id === id);
    const title = folder
      ? `پوشه «${folder.name}» (یادداشت‌های داخل آن به «همه یادداشت‌ها» و زیرپوشه‌های آن یک سطح بالاتر منتقل می‌شوند)`
      : "پوشه یادداشت (یادداشت‌ها حذف نمی‌شوند و زیرپوشه‌ها حفظ می‌شوند)";
    confirmAndDelete(title, () => {
      NoteFolderStore.delete(id);
      setNoteFolders(NoteFolderStore.list());
      setNotes(NoteStore.list());
    });
  }, []);

  const createCalendarEvent = useCallback((data: CalendarEventInput) => {
    CalendarEventStore.create(data);
    setCalendarEvents(CalendarEventStore.list());
  }, []);

  const updateCalendarEvent = useCallback((id: string, data: Partial<CalendarEvent>) => {
    const updated = CalendarEventStore.update(id, data);
    if (updated) {
      setCalendarEvents(CalendarEventStore.list());
    }
  }, []);

  const deleteCalendarEvent = useCallback((id: string) => {
    const ev = CalendarEventStore.list().find((e) => e.id === id);
    const title = ev ? `رویداد: ${ev.title}` : "رویداد تقویم";
    confirmAndDelete(title, () => {
      CalendarEventStore.delete(id);
      setCalendarEvents((prev) => prev.filter((e) => e.id !== id));
    });
  }, []);

  const handleManualPhoneLockSyncCheck = useCallback(async () => {
    if (isCheckingPhoneLockSync) return;
    setIsCheckingPhoneLockSync(true);
    try {
      await syncManager.forceSync();
      reloadAllData();
      refreshWebPhoneLock();
    } finally {
      if (mountedRef.current) {
        setIsCheckingPhoneLockSync(false);
      }
    }
  }, [isCheckingPhoneLockSync, reloadAllData, refreshWebPhoneLock]);

  if (loading) {
    return (
      <div style={{ backgroundColor: bg, color: fg, minHeight: "100vh" }} className="flex items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-white/10 border-t-indigo-500" />
      </div>
    );
  }

  const isFixedViewportView = view === "notes";

  return (
    <PullToRefresh disabled={isWorkspaceBlocked}>
      <div dir="rtl" className={`${isFixedViewportView ? "h-dvh overflow-hidden" : "min-h-screen"} flex flex-col font-sans transition-colors duration-300`} style={{ backgroundColor: bg, color: fg }}>
      <TaharatAmbientOverlay />
      {/* نوار بالایی و تایم‌لاین نماز به صورت چسبان در بالای صفحه */}
      <div className="sticky top-0 z-30 w-full shrink-0">
        <TopBar 
          view={view} 
          menuOpen={menuOpen} 
          onMenuToggle={() => setMenuOpen((o) => !o)} 
          callLocked={isWorkspaceBlocked}
          modalCallLocked={isHardBlocked}
        />
        {appSettings.showPrayerBar && <PrayerTimelineBar disabled={isWorkspaceBlocked} />}
        <ActiveCallOverlay
          variant="sticky"
          session={visibleCallSession}
          scenario={activeCallScenario}
          currentView={view}
          onNavigateView={navigateSafely}
        />
      </div>
      <PlannerFloatingTimer />
      <Sidebar 
        open={menuOpen} 
        view={view} 
        onViewChange={navigateSafely} 
        onClose={() => setMenuOpen(false)} 
        onOpenBackup={openBackupSafely}
        allowedViewsLocked={allowedViewsLocked}
        isCallActive={isWorkspaceBlocked}
        modalCallLocked={isHardBlocked}
      />
      <main className={`mx-auto px-4 flex-1 w-full ${isFixedViewportView ? "py-3 sm:py-4 overflow-hidden min-h-0 flex flex-col max-w-5xl" : view === "settings" ? "py-6 max-w-6xl" : "py-6 max-w-5xl"}`}>
        <motion.div
          key={view}
          className={isFixedViewportView ? "flex-1 min-h-0 flex flex-col" : undefined}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16 }}
        >
            {view === "tasks" && (
              <TaskManagerView tasks={tasks} activities={activities} onAdd={createTask} onStatusChange={changeTaskStatus} onDelete={deleteTask} onActivitiesChange={refreshActivities} />
            )}
            {view === "kanban" && (
              <KanbanView tasks={tasks} activities={activities} onMove={moveKanban} onTasksChange={setTasks} />
            )}
            {view === "postpone" && (
              <EmergencyPostponeView
                tasks={tasks}
                activities={activities}
                onTasksUpdated={() => setTasks(TaskStore.list())}
              />
            )}
            {view === "planner" && (
              <PlannerView />
            )}
            {view === "calendar" && (
              <CalendarView
                events={calendarEvents}
                onAdd={createCalendarEvent}
                onUpdate={updateCalendarEvent}
                onDelete={deleteCalendarEvent}
              />
            )}
            {view === "habits" && (
              <HabitTrackerView habits={habits} onAdd={createHabit} onToggle={toggleHabit} onDelete={deleteHabit} onUpdate={updateHabit} />
            )}
            {view === "going_up" && (
              <GoingUpView />
            )}
            {view === "srs" && (
              <SRSView topics={topics} onAdd={createTopic} onReview={reviewTopic} onDelete={deleteTopic} onUpdateTopic={updateTopic} />
            )}
            {view === "quiz" && <QuizTrackerView />}
            {view === "notes" && (
              <NotesView
                notes={notes}
                folders={noteFolders}
                onAdd={createNote}
                onUpdate={updateNote}
                onDelete={deleteNote}
                onCreateFolder={createNoteFolder}
                onRenameFolder={renameNoteFolder}
                onMoveFolder={moveNoteFolder}
                onTogglePinFolder={togglePinNoteFolder}
                onChangeFolderSortMode={changeNoteFolderSortMode}
                onDeleteFolder={deleteNoteFolder}
              />
            )}
            {view === "motivation" && (
              <MotivationView />
            )}
            {view === "taharat" && (
              <TaharatView />
            )}
            {view === "calls" && (
              <CallsView />
            )}
            {view === "ai" && (
              <AiChatView />
            )}
            {view === "settings" && (
              <SettingsView
                onNavigateView={navigateSafely}
                onOpenBackup={openBackupSafely}
              />
            )}
        </motion.div>
      </main>

      <footer className={`mt-auto text-center text-xs select-none shrink-0 ${isFixedViewportView ? "py-2" : "py-4"}`} style={{ color: fgMuted }}>
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border text-[11px]" style={{ borderColor: cardBorder }}>
          <span>نسخه</span>
          <span className="font-semibold">{APP_VERSION_FA}</span>
        </div>
      </footer>

      {/* Backup & Restore Modal */}
      <AnimatePresence>
        {isBackupOpen && !isWorkspaceBlocked && (
          <BackupModal 
            isOpen={isBackupOpen} 
            onClose={() => setIsBackupOpen(false)} 
            onSuccess={() => window.location.reload()} 
          />
        )}
      </AnimatePresence>

      {/* Quick Sleep Entry & Offline Importer Modal */}
      <QuickSleepModal
        isOpen={sleepModalState.isOpen && !isWorkspaceBlocked}
        initialDate={sleepModalState.date}
        initialTab={sleepModalState.tab}
        onClose={() => setSleepModalState({ isOpen: false })}
      />

      {/* Unified Deletion Safety Modal */}
      <AnimatePresence>
        {pendingDelete && !isHardBlocked && (
          <DeleteConfirmationModal
            title={pendingDelete.title}
            onConfirm={() => {
              pendingDelete.onConfirm();
              setPendingDelete(null);
            }}
            onCancel={() => setPendingDelete(null)}
          />
        )}
      </AnimatePresence>

      {/* Intro Stress-induction Countdown Overlay */}
      <AnimatePresence>
        {showIntro && !isWorkspaceBlocked && (
          <IntroStressOverlay
            key={introKey}
            onClose={() => {
              manualIntroRef.current = false;
              setShowIntro(false);
            }}
          />
        )}
      </AnimatePresence>

      <ActiveCallOverlay
        variant="modal"
        session={visibleCallSession}
        scenario={activeCallScenario}
      />

      {!isAndroidNativeCallRuntime() && webPhoneLock && (
        <div
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="web-phone-call-lock-title"
          className="fixed inset-0 z-[200] flex items-center justify-center p-4"
          style={{
            backgroundColor: isDark ? "rgba(13, 13, 13, 0.96)" : "rgba(248, 250, 252, 0.96)",
            backdropFilter: "blur(10px)",
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border p-6 sm:p-7 space-y-5 text-center shadow-2xl"
            style={{
              backgroundColor: isDark ? "#111114" : "#ffffff",
              borderColor: cardBorder,
              color: fg,
            }}
          >
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-indigo-500/35 bg-indigo-500/12">
              <Smartphone className="h-8 w-8 text-indigo-400" />
            </div>

            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-400">
                <Lock className="h-3.5 w-3.5" />
                <span>قفل همگام‌سازی تماس اجباری</span>
              </div>
              <h2 id="web-phone-call-lock-title" className="text-lg sm:text-xl font-extrabold leading-snug" style={{ color: fg }}>
                {webPhoneLock.title}
              </h2>
              {webPhoneLock.timeLabel && (
                <div className="text-xs font-mono tabular-nums" style={{ color: fgMuted }}>
                  زمان مقرر: {toPersianDigits(webPhoneLock.timeLabel)}
                </div>
              )}
            </div>

            <div
              className="rounded-xl border p-4 text-xs leading-7 space-y-2 text-right"
              style={{
                backgroundColor: isDark ? "rgba(255,255,255,0.025)" : "rgba(15,23,42,0.03)",
                borderColor: cardBorder,
              }}
            >
              <p className="font-bold" style={{ color: fg }}>
                {webPhoneLock.reason === "active_on_phone"
                  ? "یک تماس اجباری هم‌اکنون روی گوشی اندروید شما فعال است."
                  : "زمان انجام تماس اجباری امروز رسیده و هنوز روی گوشی اندروید تکمیل نشده است."}
              </p>
              <p style={{ color: fgMuted }}>
                برای حفظ تمرکز، تماس‌های اجباری منحصراً روی گوشی اندروید اجرا می‌شوند. لطفاً این تماس را در گوشی خود پاسخ داده و تکمیل کنید؛ به محض همگام‌سازی خودکار، نسخه وب و دسکتاپ باز می‌شود.
              </p>
            </div>

            <button
              type="button"
              disabled={isCheckingPhoneLockSync}
              onClick={() => void handleManualPhoneLockSyncCheck()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-3 text-xs font-bold text-white transition-colors cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${isCheckingPhoneLockSync ? "animate-spin" : ""}`} />
              <span>
                {isCheckingPhoneLockSync ? "در حال بررسی و همگام‌سازی..." : "بررسی وضعیت و همگام‌سازی مجدد"}
              </span>
            </button>
          </div>
        </div>
      )}

      </div>
    </PullToRefresh>
  );
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("FocusFlow App Crash caught by ErrorBoundary:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ backgroundColor: "#0d0d0d", color: "#fafafa", minHeight: "100vh", padding: 24, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", direction: "rtl", fontFamily: "system-ui, sans-serif" }}>
          <div style={{ maxWidth: 440, width: "100%", background: "#18181b", padding: 24, borderRadius: 16, border: "1px solid rgba(255,255,255,0.1)", textAlign: "center" }}>
            <h2 style={{ fontSize: 18, fontWeight: "bold", marginBottom: 12, color: "#f87171" }}>خطا در بارگذاری برنامه</h2>
            <p style={{ fontSize: 13, color: "#a1a1aa", marginBottom: 16 }}>{this.state.error?.message || "خطای ناشناخته رخ داده است."}</p>
            <button
              onClick={() => {
                sessionStorage.clear();
                window.location.reload();
              }}
              style={{ background: "#6366f1", color: "#fff", border: "none", padding: "10px 20px", borderRadius: 10, cursor: "pointer", fontWeight: "bold", fontSize: 13 }}
            >
              بارگذاری مجدد
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function AppShell() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </ErrorBoundary>
  );
}
