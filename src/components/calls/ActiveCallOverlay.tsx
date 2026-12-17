import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  FastForward,
  Lock,
  Phone,
  PhoneOff,
  Play,
  Plus,
  Volume2,
  X,
} from "lucide-react";
import {
  CallScenario,
  HabitStore,
  TaskStore,
} from "@/lib/store";
import {
  ActiveCallSession,
  advanceCallTimerProgress,
  cancelDismissReasonToActiveStep,
  completeCallStepLinkedItem,
  computeRemainingCallTimerSec,
  enterDismissReasonForActiveCall,
  findNextPendingStepIndex,
  finishActiveCallSession,
  getActiveCallSessionSync,
  getCallDismissCountForDate,
  getCallMaxDailyDismissals,
  logCallTimelineEvent,
  saveActiveCallSession,
  snoozeActiveCallSession,
  submitDismissReasonForActiveCall,
  validateDismissReason,
} from "@/lib/callScenarios";
import { getNativeElapsedRealtimeMs } from "@/lib/callEnforcerNative";
import { clearDeliveredCallNotifications } from "@/lib/notifications";
import {
  getLocalCallAudioPlayableUrl,
  playDialogueBlipTick,
  startCallRingtone,
  stopCallRingtone,
} from "@/lib/callAudio";
import { VIEW_TITLES } from "@/lib/navigation";
import { toPersianDigits } from "@/lib/shamsi";
import { useThemeStyles } from "@/lib/useThemeStyles";

interface Props {
  session: ActiveCallSession | null;
  scenario: CallScenario | null;
  variant: "modal" | "sticky";
  currentView?: string;
  onNavigateView?: (viewId: string) => void;
}

function formatTimerClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${toPersianDigits(pad(mins))}:${toPersianDigits(pad(secs))}`;
}

export default function ActiveCallOverlay({
  session,
  scenario,
  variant,
  currentView,
  onNavigateView,
}: Props) {
  const { isDark, fg, fgMuted, cardBorder } = useThemeStyles();
  const [revealedCount, setRevealedCount] = useState(0);
  const [stepAudioUrl, setStepAudioUrl] = useState<string | null>(null);
  const [audioMissingLocally, setAudioMissingLocally] = useState(false);
  const [isPlayingStepAudio, setIsPlayingStepAudio] = useState(false);
  const [remainingSec, setRemainingSec] = useState(() =>
    session ? computeRemainingCallTimerSec(session) : 0
  );
  const [dismissReasonText, setDismissReasonText] = useState("");
  const [dismissReasonError, setDismissReasonError] = useState<string | null>(null);
  const stepAudioElRef = useRef<HTMLAudioElement | null>(null);
  const timerFinishedHandledRef = useRef<string | null>(null);

  const steps = scenario?.steps || [];
  const step =
    session && steps.length > 0
      ? steps[Math.min(session.currentStepIndex, steps.length - 1)] || null
      : null;

  const isGuidedSticky = session?.stepStatus === "guided_views";
  const shouldRender =
    Boolean(session && !session.snoozedUntil) &&
    ((variant === "sticky" && isGuidedSticky) ||
      (variant === "modal" && !isGuidedSticky));

  const remainingStepsAfterCurrent = useMemo(() => {
    if (!scenario || !session) return 0;
    let count = 0;
    for (let i = session.currentStepIndex + 1; i < scenario.steps.length; i++) {
      if (!session.skippedStepIds.includes(scenario.steps[i].id)) {
        count += 1;
      }
    }
    return count;
  }, [scenario, session]);

  const stopStepAudio = () => {
    if (stepAudioElRef.current) {
      try {
        stepAudioElRef.current.pause();
        stepAudioElRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      stepAudioElRef.current = null;
    }
    setIsPlayingStepAudio(false);
  };

  const playStepAudioFromUrl = (url: string) => {
    stopStepAudio();
    try {
      const audio = new Audio(url);
      stepAudioElRef.current = audio;
      audio.onplay = () => setIsPlayingStepAudio(true);
      audio.onended = () => setIsPlayingStepAudio(false);
      audio.onerror = () => setIsPlayingStepAudio(false);
      audio.play().catch(() => {
        setIsPlayingStepAudio(false);
      });
    } catch {
      setIsPlayingStepAudio(false);
    }
  };

  const isRingingActiveRef = useRef(false);
  isRingingActiveRef.current = Boolean(
    shouldRender && session && !session.snoozedUntil && session.stepStatus === "ringing"
  );

  // Ringtone effect while ringing (StrictMode-safe with generation token & status guard)
  useEffect(() => {
    if (!shouldRender || !session || !scenario || session.stepStatus !== "ringing") {
      if (variant === "modal") {
        isRingingActiveRef.current = false;
        stopCallRingtone();
      }
      return;
    }

    isRingingActiveRef.current = true;
    const activeCallId = session.callId;
    void startCallRingtone(scenario.ringtone_local_ref, {
      isStillRinging: () => {
        if (!isRingingActiveRef.current) return false;
        const latest = getActiveCallSessionSync();
        return Boolean(
          latest &&
            !latest.snoozedUntil &&
            latest.callId === activeCallId &&
            latest.stepStatus === "ringing"
        );
      },
    });

    return () => {
      if (variant === "modal") {
        isRingingActiveRef.current = false;
        stopCallRingtone();
      }
    };
  }, [variant, shouldRender, session?.callId, session?.stepStatus, scenario?.ringtone_local_ref]);

  // Auto-cancel any delivered scheduled-call trigger notification immediately once call screen opens
  useEffect(() => {
    if (!shouldRender || !session || session.isPreview || session.snoozedUntil) {
      return;
    }
    void clearDeliveredCallNotifications();
  }, [shouldRender, session?.callId, session?.isPreview, session?.snoozedUntil]);

  // Guaranteed ringtone cleanup on overlay unmount
  useEffect(() => {
    if (variant !== "modal") return;
    return () => {
      isRingingActiveRef.current = false;
      stopCallRingtone();
    };
  }, [variant]);

  // Reset silent dismiss reason form when session/status transitions
  useEffect(() => {
    if (session?.stepStatus !== "dismiss_reason") {
      setDismissReasonText("");
      setDismissReasonError(null);
    }
  }, [session?.callId, session?.stepStatus]);

  // Step audio vs typewriter dialogue playback
  useEffect(() => {
    stopStepAudio();
    if (
      !shouldRender ||
      !session ||
      !step ||
      session.stepStatus === "ringing" ||
      session.stepStatus === "dismiss_reason"
    ) {
      return;
    }

    let cancelled = false;
    let typewriterTimer: ReturnType<typeof setInterval> | null = null;

    const fullText = step.text || "";

    const runDialogue = async () => {
      setStepAudioUrl(null);
      setAudioMissingLocally(false);

      if (step.local_audio_ref) {
        const url = await getLocalCallAudioPlayableUrl(step.local_audio_ref);
        if (cancelled) return;
        if (url) {
          // حالت ۱: فایل صوتی ضبط‌شده در گوشی موجود است -> پخش صدای کاربر و نمایش متن بدون صدای تایپ
          setStepAudioUrl(url);
          setRevealedCount(fullText.length);
          if (session.stepStatus === "active_step") {
            playStepAudioFromUrl(url);
          }
          return;
        }
        // فایل صوتی رفرنس دارد اما روی این دستگاه نیست -> fallback به تایپ متنی + راهنما
        setAudioMissingLocally(true);
      }

      // حالت ۲: مرحله فقط متن دارد یا صدا موجود نیست
      if (session.stepStatus !== "active_step") {
        setRevealedCount(fullText.length);
        return;
      }

      setRevealedCount(0);
      if (!fullText) return;

      let cursor = 0;
      typewriterTimer = setInterval(() => {
        if (cancelled) {
          if (typewriterTimer) clearInterval(typewriterTimer);
          return;
        }
        cursor += 1;
        const ch = fullText[cursor - 1];
        if (ch) {
          playDialogueBlipTick(ch);
        }
        setRevealedCount(cursor);
        if (cursor >= fullText.length) {
          if (typewriterTimer) clearInterval(typewriterTimer);
        }
      }, 34);
    };

    void runDialogue();

    return () => {
      cancelled = true;
      if (typewriterTimer) clearInterval(typewriterTimer);
      stopStepAudio();
    };
  }, [shouldRender, session?.callId, session?.currentStepIndex, session?.stepStatus, step?.id]);

  // Timer tick effect (monotonic + Android elapsedRealtime + persisted fallback against clock jumps & kill/reboot)
  useEffect(() => {
    if (!shouldRender || !session || session.stepStatus !== "timer_running") {
      return;
    }

    const runKey = `${session.callId}_${session.currentStepIndex}_${session.timerStartedAt || 0}`;
    const targetSec = Math.max(1, Number(session.timerTargetSec) || 1);
    const initialRem = computeRemainingCallTimerSec(session, Date.now());
    let anchorElapsedSec = Math.max(0, targetSec - initialRem);
    let anchorPerfMs = typeof performance !== "undefined" ? performance.now() : 0;
    let lastFlushElapsed = anchorElapsedSec;
    let cancelled = false;

    const finishTimerRun = (latest: ActiveCallSession) => {
      if (timerFinishedHandledRef.current === runKey) return;
      timerFinishedHandledRef.current = runKey;
      setRemainingSec(0);
      if (step && !latest.isPreview) {
        completeCallStepLinkedItem(step, latest.dateStr);
      }
      playDialogueBlipTick("ا");
      saveActiveCallSession({
        ...latest,
        timerElapsedSec: Math.max(latest.timerElapsedSec || 0, targetSec),
        timerLastWallAt: Math.max(latest.timerLastWallAt || 0, Date.now()),
        stepStatus: "timer_finished",
      });
      logCallTimelineEvent({
        action: "call_timer_finished",
        callId: latest.callId,
        callTitle: scenario?.title,
        stepIndex: latest.currentStepIndex,
        stepText: step?.text,
        extraDetail: `${Math.max(1, Math.round(targetSec / 60))}د`,
        isPreview: latest.isPreview,
      });
    };

    const getMonotonicElapsed = () => {
      const perfDelta =
        typeof performance !== "undefined"
          ? Math.max(0, Math.floor((performance.now() - anchorPerfMs) / 1000))
          : 0;
      return anchorElapsedSec + perfDelta;
    };

    const syncFromNativeClock = async (flushStorage: boolean) => {
      const rtMs = await getNativeElapsedRealtimeMs();
      if (cancelled) return;
      const latest = getActiveCallSessionSync();
      if (
        !latest ||
        latest.callId !== session.callId ||
        latest.currentStepIndex !== session.currentStepIndex ||
        latest.stepStatus !== "timer_running"
      ) {
        return;
      }
      const mono = getMonotonicElapsed();
      const progressed = advanceCallTimerProgress(latest, Date.now(), {
        currentElapsedRealtimeMs: rtMs,
        monotonicElapsedSec: mono,
      });
      const remAfter = computeRemainingCallTimerSec(progressed, Date.now(), rtMs);
      anchorElapsedSec = Math.max(0, targetSec - remAfter);
      anchorPerfMs = typeof performance !== "undefined" ? performance.now() : 0;
      setRemainingSec(remAfter);

      if (remAfter <= 0) {
        finishTimerRun(progressed);
        return;
      }
      if (flushStorage) {
        lastFlushElapsed = progressed.timerElapsedSec || anchorElapsedSec;
        saveActiveCallSession(progressed, true);
      }
    };

    const syncTick = () => {
      const latest = getActiveCallSessionSync() || session;
      if (
        latest.callId !== session.callId ||
        latest.currentStepIndex !== session.currentStepIndex ||
        latest.stepStatus !== "timer_running"
      ) {
        return;
      }

      const mono = getMonotonicElapsed();
      const effectiveElapsed = Math.max(latest.timerElapsedSec || 0, mono);
      const rem = Math.max(0, targetSec - effectiveElapsed);
      setRemainingSec(rem);

      if (rem <= 0) {
        finishTimerRun(latest);
        return;
      }

      if (effectiveElapsed - lastFlushElapsed >= 5) {
        lastFlushElapsed = effectiveElapsed;
        const flushed = advanceCallTimerProgress(latest, Date.now(), {
          monotonicElapsedSec: effectiveElapsed,
        });
        saveActiveCallSession(flushed, true);
        void syncFromNativeClock(true);
      }
    };

    setRemainingSec(initialRem);
    if (initialRem <= 0) {
      finishTimerRun(session);
    } else {
      void syncFromNativeClock(true);
    }

    const handleVisibilityOrHide = () => {
      if (document.visibilityState === "hidden") {
        const latest = getActiveCallSessionSync() || session;
        if (latest.stepStatus === "timer_running") {
          const flushed = advanceCallTimerProgress(latest, Date.now(), {
            monotonicElapsedSec: getMonotonicElapsed(),
          });
          saveActiveCallSession(flushed, true);
        }
      } else if (document.visibilityState === "visible") {
        void syncFromNativeClock(true);
      }
    };

    const handlePageHide = () => {
      const latest = getActiveCallSessionSync() || session;
      if (latest.stepStatus === "timer_running") {
        const flushed = advanceCallTimerProgress(latest, Date.now(), {
          monotonicElapsedSec: getMonotonicElapsed(),
        });
        saveActiveCallSession(flushed, true);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityOrHide);
    window.addEventListener("pagehide", handlePageHide);
    const interval = setInterval(syncTick, 400);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityOrHide);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [
    shouldRender,
    session?.callId,
    session?.currentStepIndex,
    session?.stepStatus,
    session?.timerStartedAt,
    session?.timerTargetSec,
    step?.id,
  ]);

  if (!shouldRender || !session) return null;

  // Orphan protection: if scenario was deleted or has no steps while active
  if (!scenario || steps.length === 0 || !step) {
    if (variant !== "modal") return null;
    return (
      <div
        dir="rtl"
        data-prevent-pull-refresh="true"
        className="fixed inset-0 z-[200] flex items-center justify-center p-4"
        style={{ backgroundColor: "rgba(13,13,13,0.92)", backdropFilter: "blur(6px)" }}
      >
        <div
          className="w-full max-w-md rounded-2xl border p-6 space-y-4 text-center"
          style={{ backgroundColor: isDark ? "#111114" : "#ffffff", borderColor: cardBorder, color: fg }}
        >
          <p className="text-sm font-bold">سناریوی این تماس یافت نشد یا مرحله‌ای ندارد.</p>
          <button
            type="button"
            onClick={() => {
              isRingingActiveRef.current = false;
              stopCallRingtone();
              finishActiveCallSession();
            }}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-2.5 text-xs font-bold text-white cursor-pointer"
          >
            بستن و بازگشت
          </button>
        </div>
      </div>
    );
  }

  const advanceToNextOrFinish = (markLinkedDone: boolean) => {
    isRingingActiveRef.current = false;
    stopStepAudio();
    stopCallRingtone();
    if (markLinkedDone && !session.isPreview) {
      completeCallStepLinkedItem(step, session.dateStr);
    }
    const { nextIndex, skippedIds } = findNextPendingStepIndex(
      scenario,
      session.currentStepIndex,
      session.skippedStepIds,
      session.dateStr,
      TaskStore.list(),
      HabitStore.list()
    );
    logCallTimelineEvent({
      action: "call_step_completed",
      callId: session.callId,
      callTitle: scenario.title,
      stepIndex: session.currentStepIndex,
      stepText: step.text,
      extraDetail: nextIndex === -1 ? "پایان تماس" : `رفتن به مرحله ${nextIndex + 1}`,
      isPreview: session.isPreview,
    });
    if (nextIndex === -1) {
      finishActiveCallSession();
      return;
    }
    saveActiveCallSession({
      ...session,
      currentStepIndex: nextIndex,
      skippedStepIds: skippedIds,
      stepStatus: "active_step",
      timerStartedAt: undefined,
      timerTargetSec: undefined,
      timerElapsedSec: undefined,
      timerLastWallAt: undefined,
      timerElapsedRealtimeAtStart: undefined,
      timerBaselineElapsedSec: undefined,
      timerExtended: undefined,
    });
  };

  const dismissCountToday = getCallDismissCountForDate(session.callId, session.dateStr);
  const maxDailyDismissals = getCallMaxDailyDismissals(scenario);
  const nextDismissAttempt = dismissCountToday + 1;
  const isFinalDismissAttempt = !session.isPreview && nextDismissAttempt >= maxDailyDismissals;
  const dismissValidation = validateDismissReason(dismissReasonText);

  const handleAnswerCall = () => {
    isRingingActiveRef.current = false;
    saveActiveCallSession({
      ...session,
      stepStatus: "active_step",
    });
    stopCallRingtone();
    logCallTimelineEvent({
      action: "call_answered",
      callId: session.callId,
      callTitle: scenario.title,
      stepIndex: session.currentStepIndex,
      stepText: step.text,
      isPreview: session.isPreview,
    });
  };

  const handleSnoozeCall = () => {
    if (!scenario.allow_snooze && !session.isPreview) {
      return;
    }
    isRingingActiveRef.current = false;
    stopCallRingtone();
    if (isFinalDismissAttempt) {
      enterDismissReasonForActiveCall();
      return;
    }
    snoozeActiveCallSession(scenario.snooze_minutes);
  };

  const handleSubmitDismissReason = () => {
    const res = submitDismissReasonForActiveCall(dismissReasonText);
    if (!res.ok) {
      setDismissReasonError(res.error || "علت لغو معتبر نیست.");
      return;
    }
    setDismissReasonError(null);
    setDismissReasonText("");
  };

  const handleStartTimer = () => {
    const mins = Math.max(1, Math.round(step.duration_minutes || 5));
    const now = Date.now();
    saveActiveCallSession({
      ...session,
      stepStatus: "timer_running",
      timerStartedAt: now,
      timerTargetSec: mins * 60,
      timerElapsedSec: 0,
      timerLastWallAt: now,
      timerElapsedRealtimeAtStart: undefined,
      timerBaselineElapsedSec: 0,
      timerExtended: false,
    });
    logCallTimelineEvent({
      action: "call_timer_started",
      callId: session.callId,
      callTitle: scenario.title,
      stepIndex: session.currentStepIndex,
      stepText: step.text,
      timestamp: now,
      extraDetail: `تایمر ${mins}د`,
      isPreview: session.isPreview,
    });
  };

  const handleExtendTimer = () => {
    const now = Date.now();
    saveActiveCallSession({
      ...session,
      stepStatus: "timer_running",
      timerStartedAt: now,
      timerTargetSec: 5 * 60,
      timerElapsedSec: 0,
      timerLastWallAt: now,
      timerElapsedRealtimeAtStart: undefined,
      timerBaselineElapsedSec: 0,
      timerExtended: true,
    });
    logCallTimelineEvent({
      action: "call_timer_extended",
      callId: session.callId,
      callTitle: scenario.title,
      stepIndex: session.currentStepIndex,
      stepText: step.text,
      timestamp: now,
      extraDetail: "تمدید ۵د",
      isPreview: session.isPreview,
    });
  };

  const handleFastFinishPreviewTimer = () => {
    if (!session.isPreview || session.stepStatus !== "timer_running") return;
    const runKey = `${session.callId}_${session.currentStepIndex}_${session.timerStartedAt || 0}`;
    timerFinishedHandledRef.current = runKey;
    setRemainingSec(0);
    playDialogueBlipTick("ا");
    saveActiveCallSession({
      ...session,
      stepStatus: "timer_finished",
    });
    logCallTimelineEvent({
      action: "call_timer_finished",
      callId: session.callId,
      callTitle: scenario.title,
      stepIndex: session.currentStepIndex,
      stepText: step.text,
      extraDetail: "اتمام سریع",
      isPreview: true,
    });
  };

  const handleEnterGuidedViews = () => {
    stopStepAudio();
    saveActiveCallSession({
      ...session,
      stepStatus: "guided_views",
    });
    logCallTimelineEvent({
      action: "call_guided_views_entered",
      callId: session.callId,
      callTitle: scenario.title,
      stepIndex: session.currentStepIndex,
      stepText: step.text,
      extraDetail: allowedViews.map((id) => VIEW_TITLES[id] || id).join("، "),
      isPreview: session.isPreview,
    });
  };

  const linkedHabit = step.linked_habit_id
    ? HabitStore.list().find((h) => h.id === step.linked_habit_id) || null
    : null;
  const linkedTask = step.linked_task_id
    ? TaskStore.list().find((t) => t.id === step.linked_task_id) || null
    : null;

  const allowedViews =
    Array.isArray(scenario.allowed_views) && scenario.allowed_views.length > 0
      ? scenario.allowed_views
      : ["ai", "planner"];

  // =========================================================================
  // Sticky Call Header (guided_views active mode)
  // =========================================================================
  if (variant === "sticky") {
    return (
      <div
        dir="rtl"
        data-testid="sticky-call-header"
        data-prevent-pull-refresh="true"
        className="w-full border-b px-3 sm:px-4 py-2.5"
        style={{
          backgroundColor: isDark ? "#111114" : "#f8fafc",
          borderColor: "rgba(99, 102, 241, 0.45)",
          color: fg,
        }}
      >
        <div className="mx-auto max-w-5xl flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/40 text-indigo-400">
              <Phone className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-indigo-400">
                <span>تماس فعال: {scenario.title}</span>
                {session.isPreview && (
                  <span className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-400 text-[10px]">
                    پیش‌نمایش تست
                  </span>
                )}
              </div>
              <div className="text-xs sm:text-sm font-semibold truncate" style={{ color: fg }}>
                {step.text}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {allowedViews.map((vId) => {
              const isCurrent = currentView === vId;
              return (
                <button
                  key={vId}
                  type="button"
                  onClick={() => onNavigateView?.(vId)}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                    isCurrent
                      ? "bg-indigo-600 border-indigo-500 text-white"
                      : "hover:bg-white/5"
                  }`}
                  style={isCurrent ? undefined : { borderColor: cardBorder, color: fgMuted }}
                >
                  {VIEW_TITLES[vId] || vId}
                </button>
              );
            })}

            {stepAudioUrl && (
              <button
                type="button"
                onClick={() => playStepAudioFromUrl(stepAudioUrl)}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fg }}
                title="پخش مجدد صدای مرحله"
              >
                <Volume2 className="h-3.5 w-3.5 text-indigo-400" />
                <span>صدا</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => advanceToNextOrFinish(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white transition-colors cursor-pointer"
            >
              <PhoneOff className="h-3.5 w-3.5" />
              <span>
                {remainingStepsAfterCurrent > 0 ? "تکمیل و مرحله بعد" : "اتمام و قطع تماس"}
              </span>
            </button>

            {session.isPreview && (
              <button
                type="button"
                onClick={() => finishActiveCallSession()}
                className="rounded-lg border px-2 py-1.5 text-[11px] font-medium hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                خروج تست
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // Full-Screen Stay-Focused Call Modal
  // =========================================================================
  const visibleStepText = (step.text || "").slice(0, revealedCount);
  const timerTotalSec = Math.max(1, session.timerTargetSec || (step.duration_minutes || 5) * 60);
  const timerProgressPct =
    session.stepStatus === "timer_running"
      ? Math.min(100, Math.max(0, Math.round(((timerTotalSec - remainingSec) / timerTotalSec) * 100)))
      : 100;

  return (
    <div
      dir="rtl"
      data-testid="active-call-overlay"
      data-prevent-pull-refresh="true"
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 overflow-y-auto"
      style={{
        backgroundColor: isDark ? "rgba(10, 10, 12, 0.96)" : "rgba(15, 23, 42, 0.85)",
        backdropFilter: "blur(8px)",
      }}
    >
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="w-full max-w-lg min-w-0 my-auto max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-5 sm:p-7 space-y-5 shadow-2xl"
        style={{
          backgroundColor: isDark ? "#111114" : "#ffffff",
          borderColor:
            session.stepStatus === "ringing"
              ? "rgba(99, 102, 241, 0.55)"
              : cardBorder,
          color: fg,
        }}
      >
        {/* Top Meta Bar */}
        <div className="flex items-center justify-between gap-3 pb-3 border-b" style={{ borderColor: cardBorder }}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/35 text-indigo-400">
              <Phone className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold truncate" style={{ color: fg }}>
                {scenario.title}
              </div>
              <div className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                مرحله {toPersianDigits(session.currentStepIndex + 1)} از{" "}
                {toPersianDigits(steps.length)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {session.isPreview ? (
              <button
                type="button"
                onClick={() => {
                  isRingingActiveRef.current = false;
                  stopCallRingtone();
                  stopStepAudio();
                  finishActiveCallSession();
                }}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold hover:bg-white/5 cursor-pointer"
                style={{ borderColor: cardBorder, color: fgMuted }}
              >
                <X className="h-3.5 w-3.5" />
                <span>خروج از پیش‌نمایش تست</span>
              </button>
            ) : (
              <span
                className="inline-flex items-center gap-1 text-[11px] font-semibold"
                style={{ color: fgMuted }}
              >
                <Lock className="h-3.5 w-3.5 text-indigo-400" />
                <span>قفل تمرکز فعال</span>
              </span>
            )}
          </div>
        </div>

        {/* Step Progress Strip */}
        <div className="flex items-center gap-1.5">
          {steps.map((st, idx) => {
            const isSkipped = session.skippedStepIds.includes(st.id);
            const isCurrent = idx === session.currentStepIndex;
            const isDone = idx < session.currentStepIndex || isSkipped;
            return (
              <div
                key={st.id}
                className="h-1.5 flex-1 rounded-full transition-colors"
                style={{
                  backgroundColor: isCurrent
                    ? "#6366f1"
                    : isDone
                      ? "#10b981"
                      : isDark
                        ? "rgba(255,255,255,0.08)"
                        : "rgba(15,23,42,0.1)",
                }}
              />
            );
          })}
        </div>

        {/* Ringing State (Xiaomi / Poco F3 style) */}
        {session.stepStatus === "ringing" && (
          <div className="py-5 space-y-6 text-center">
            <div className="space-y-4">
              <div className="mx-auto relative flex h-24 w-24 items-center justify-center rounded-full border border-emerald-500/40 bg-indigo-500/10">
                <div className="flex h-20 w-20 items-center justify-center rounded-full border-2 border-indigo-500/70 bg-[#111114] text-white">
                  <Phone className="h-8 w-8" />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-indigo-400">
                  تماس صوتی ورودی • FocusFlow
                </div>
                <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: fg }}>
                  آینده خوب
                </h2>
                <p className="text-sm font-medium leading-relaxed" style={{ color: fgMuted }}>
                  {scenario.title} • {toPersianDigits(steps.length - session.skippedStepIds.length)} مرحله برای انجام
                </p>
                {!scenario.allow_snooze && (
                  <p className="text-[11px] font-semibold text-amber-400 pt-0.5">
                    غیرقابل تعویق
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-start justify-center gap-12 pt-3">
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={handleAnswerCall}
                  aria-label="پاسخ و شروع تماس"
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white transition-all cursor-pointer"
                >
                  <Phone className="h-7 w-7" />
                </button>
                <span className="text-xs font-bold" style={{ color: fg }}>
                  پاسخ
                </span>
              </div>

              {scenario.allow_snooze && !session.isPreview && (
                <div className="flex flex-col items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSnoozeCall}
                    aria-label={isFinalDismissAttempt ? "لغو امروز و ثبت علت" : "تعویق تماس"}
                    className={`flex h-14 w-14 mt-1 items-center justify-center rounded-full border active:scale-95 transition-all cursor-pointer ${
                      isFinalDismissAttempt
                        ? "border-rose-500/50 bg-rose-500/12 hover:bg-rose-500/22 text-rose-400"
                        : "border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400"
                    }`}
                  >
                    {isFinalDismissAttempt ? (
                      <PhoneOff className="h-6 w-6" />
                    ) : (
                      <Clock className="h-6 w-6" />
                    )}
                  </button>
                  <span
                    className={`text-xs font-bold text-center max-w-[140px] leading-snug ${
                      isFinalDismissAttempt ? "text-rose-400" : "text-amber-400"
                    }`}
                  >
                    {isFinalDismissAttempt
                      ? `لغو امروز (${toPersianDigits(nextDismissAttempt)}/${toPersianDigits(
                          maxDailyDismissals
                        )} · ثبت علت)`
                      : `تعویق ${toPersianDigits(scenario.snooze_minutes || 10)}د (${toPersianDigits(
                          nextDismissAttempt
                        )}/${toPersianDigits(maxDailyDismissals)})`}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Silent 3-Line Dismiss Reason Screen (3rd/Final Attempt) */}
        {session.stepStatus === "dismiss_reason" && (
          <div className="space-y-4 min-w-0">
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 space-y-1.5">
              <div className="text-xs font-extrabold text-rose-400">
                آخرین فرصت تعویق ({toPersianDigits(maxDailyDismissals)}/{toPersianDigits(maxDailyDismissals)}) — ثبت علت برای لغو امروز
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: fgMuted }}>
                زنگ تماس کاملاً قطع شد. برای لغو فقط امروزِ این تماس، علت دقیق را در حداقل ۳ خط غیرخالی بنویسید تا در گزارش تحلیلی ثبت شود، یا به انجام مرحله برگردید.
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-bold" style={{ color: fg }}>
                  علت لغو تماس امروز
                </span>
                <span
                  className={`font-mono tabular-nums font-semibold ${
                    dismissValidation.valid ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  خطوط معتبر: {toPersianDigits(dismissValidation.validLines)} از ۳ خط الزامی (پیشنهادی ۳ تا ۵ خط)
                </span>
              </div>

              <textarea
                dir="rtl"
                rows={5}
                value={dismissReasonText}
                onChange={(e) => {
                  setDismissReasonText(e.target.value);
                  if (dismissReasonError) setDismissReasonError(null);
                }}
                placeholder={"خط اول: الان دقیقاً در چه وضعیتی هستم؟\nخط دوم: چه مانعی اجازه انجام این تماس را نداد؟\nخط سوم: برنامه جایگزین یا زمان جبران امروز چیست؟"}
                className="w-full rounded-xl border p-3 text-xs leading-relaxed outline-none focus:ring-2 focus:ring-rose-500/40 resize-y min-h-[120px]"
                style={{
                  backgroundColor: isDark ? "#18181D" : "#f8fafc",
                  borderColor: dismissReasonError ? "rgba(244, 63, 94, 0.7)" : cardBorder,
                  color: fg,
                }}
              />

              {dismissValidation.validLines >= 3 && dismissValidation.totalTrimmedChars < 30 && (
                <div className="text-[11px] text-amber-400">
                  تعداد کاراکترهای کل ({toPersianDigits(dismissValidation.totalTrimmedChars)} از ۳۰) هنوز کافی نیست؛ کمی توضیح بیشتری بنویسید.
                </div>
              )}

              {dismissReasonError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] font-semibold text-rose-400">
                  {dismissReasonError}
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => cancelDismissReasonToActiveStep()}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-3 text-xs font-bold text-white transition-colors cursor-pointer"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>منصرف شدم، انجام می‌دهم</span>
              </button>
              <button
                type="button"
                onClick={handleSubmitDismissReason}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border px-4 py-3 text-xs font-bold transition-colors cursor-pointer ${
                  dismissValidation.valid
                    ? "bg-rose-600 hover:bg-rose-500 border-rose-500 text-white"
                    : "border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300"
                }`}
              >
                <PhoneOff className="h-4 w-4" />
                <span>ثبت علت و لغو برای امروز</span>
              </button>
            </div>
          </div>
        )}

        {/* Active Step / Timer States */}
        {session.stepStatus !== "ringing" && session.stepStatus !== "dismiss_reason" && (
          <div className="space-y-4 min-w-0">
            {/* Dialogue / Instruction Box */}
            <div
              className="rounded-xl border p-4 space-y-3 min-w-0 overflow-hidden"
              style={{
                backgroundColor: isDark ? "rgba(255,255,255,0.03)" : "rgba(15,23,42,0.03)",
                borderColor: cardBorder,
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: fgMuted }}>
                <span>دستورالعمل این مرحله:</span>
                {stepAudioUrl ? (
                  <button
                    type="button"
                    onClick={() => playStepAudioFromUrl(stepAudioUrl)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 px-2.5 py-1 text-[11px] font-semibold text-indigo-400 transition-colors cursor-pointer"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>{isPlayingStepAudio ? "در حال پخش صدا..." : "پخش صدای ضبط‌شده"}</span>
                  </button>
                ) : (
                  <span className="font-mono text-[10px]">حالت دیالوگ متنی</span>
                )}
              </div>

              <p
                className="text-base sm:text-lg font-bold leading-relaxed min-h-[3rem] max-w-full whitespace-pre-wrap break-words [overflow-wrap:anywhere] max-h-[42vh] overflow-y-auto"
                style={{ color: fg }}
              >
                {visibleStepText || "\u200c"}
              </p>

              {audioMissingLocally && step.local_audio_ref && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300 flex items-start gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>
                    فایل صوتی محلی «{step.local_audio_label || step.local_audio_ref}» روی این گوشی پیدا نشد؛ مرحله به حالت متنی اجرا شد.
                  </span>
                </div>
              )}
            </div>

            {/* Linked Habit / Task Info */}
            {(linkedHabit || linkedTask) && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: fgMuted }}>
                {linkedHabit && (
                  <span className="rounded-lg border px-2.5 py-1" style={{ borderColor: cardBorder }}>
                    عادت متصل: <strong style={{ color: fg }}>{linkedHabit.name}</strong>
                  </span>
                )}
                {linkedTask && (
                  <span className="rounded-lg border px-2.5 py-1" style={{ borderColor: cardBorder }}>
                    تسک متصل: <strong style={{ color: fg }}>{linkedTask.title}</strong>
                  </span>
                )}
                {step.auto_complete_linked && !session.isPreview && (
                  <span className="text-emerald-400 font-semibold">
                    تیک امروز پس از انجام به صورت خودکار ثبت می‌شود
                  </span>
                )}
              </div>
            )}

            {session.isPreview && (linkedHabit || linkedTask) && (
              <div className="text-[11px] text-amber-400">
                در حالت پیش‌نمایش تست، تیک واقعی عادت یا تسک تغییر نمی‌کند.
              </div>
            )}

            {/* Step Type: Confirm */}
            {step.step_type === "confirm" && session.stepStatus === "active_step" && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => advanceToNextOrFinish(true)}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-3 text-sm font-bold text-white transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="h-4.5 w-4.5" />
                  <span>
                    {remainingStepsAfterCurrent > 0
                      ? "تکمیل این مرحله و رفتن به مرحله بعد"
                      : "تکمیل مرحله و پایان تماس"}
                  </span>
                </button>
              </div>
            )}

            {/* Step Type: Timer — Ready */}
            {step.step_type === "timer" && session.stepStatus === "active_step" && (
              <div className="pt-2 space-y-2">
                <button
                  type="button"
                  onClick={handleStartTimer}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-3 text-sm font-bold text-white transition-colors cursor-pointer"
                >
                  <Play className="h-4.5 w-4.5" />
                  <span>
                    شروع تایمر ({toPersianDigits(step.duration_minutes || 5)} دقیقه)
                  </span>
                </button>
                <p className="text-[11px] text-center" style={{ color: fgMuted }}>
                  تایمر داخلی مستقل است و حتی با بستن برنامه از ادامه ثانیه قبل برمی‌گردد.
                </p>
              </div>
            )}

            {/* Step Type: Timer — Running */}
            {step.step_type === "timer" && session.stepStatus === "timer_running" && (
              <div
                className="rounded-xl border p-4 space-y-3 text-center"
                style={{ borderColor: "rgba(99, 102, 241, 0.35)", backgroundColor: "rgba(99, 102, 241, 0.06)" }}
              >
                <div className="text-[11px] font-semibold" style={{ color: fgMuted }}>
                  {session.timerExtended ? "تمدید تایمر در حال اجرا" : "زمان باقیمانده مرحله"}
                </div>
                <div
                  dir="ltr"
                  className="text-4xl sm:text-5xl font-extrabold font-mono tabular-nums tracking-tight"
                  style={{ color: fg }}
                >
                  {formatTimerClock(remainingSec)}
                </div>
                <div className="w-full h-2 rounded-full overflow-hidden bg-white/10">
                  <div
                    className="h-full bg-indigo-500 transition-all duration-300"
                    style={{ width: `${timerProgressPct}%` }}
                  />
                </div>
                {session.isPreview && (
                  <button
                    type="button"
                    onClick={handleFastFinishPreviewTimer}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/20 px-4 py-2.5 text-xs font-bold text-amber-400 transition-colors cursor-pointer"
                  >
                    <FastForward className="h-3.5 w-3.5" />
                    <span>اتمام سریع تایمر (فقط پیش‌نمایش)</span>
                  </button>
                )}
              </div>
            )}

            {/* Step Type: Timer — Finished */}
            {step.step_type === "timer" && session.stepStatus === "timer_finished" && (
              <div className="space-y-3 pt-1">
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-center text-xs font-bold text-emerald-400">
                  {remainingStepsAfterCurrent > 0
                    ? "زمان این مرحله به پایان رسید! آیا می‌خواهید ادامه دهید یا به مرحله بعدی بروید؟"
                    : "زمان این مرحله به پایان رسید! آیا می‌خواهید ادامه دهید یا تماس قطع شود؟"}
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={handleExtendTimer}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/12 hover:bg-indigo-500/20 px-4 py-3 text-xs font-bold text-indigo-400 transition-colors cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    <span>ادامه دادن (۵ دقیقه بیشتر)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => advanceToNextOrFinish(true)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-3 text-xs font-bold text-white transition-colors cursor-pointer"
                  >
                    {remainingStepsAfterCurrent > 0 ? (
                      <ArrowLeft className="h-4 w-4" />
                    ) : (
                      <PhoneOff className="h-4 w-4" />
                    )}
                    <span>
                      {remainingStepsAfterCurrent > 0 ? "مرحله بعدی" : "پایان و قطع تماس"}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* Step Type: Guided Views */}
            {step.step_type === "guided_views" && session.stepStatus === "active_step" && (
              <div className="space-y-3 pt-1">
                <div className="text-[11px]" style={{ color: fgMuted }}>
                  بخش‌های مجاز در طول این مرحله:{" "}
                  <strong style={{ color: fg }}>
                    {allowedViews.map((id) => VIEW_TITLES[id] || id).join("، ")}
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={handleEnterGuidedViews}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-3 text-sm font-bold text-white transition-colors cursor-pointer"
                >
                  <Phone className="h-4.5 w-4.5" />
                  <span>ورود به صفحات مجاز</span>
                </button>
              </div>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
