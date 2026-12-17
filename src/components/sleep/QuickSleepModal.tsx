import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Moon,
  Notebook,
  Smartphone,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { confirmAndDelete } from "@/lib/store";
import { useThemeStyles } from "@/lib/useThemeStyles";
import { addDays, getGregorianToday, toPersianDigits, toShamsiShort } from "@/lib/shamsi";
import {
  SLEEP_DATA_UPDATED_EVENT,
  SleepExperimentGroup,
  SleepLog,
  SleepStore,
  classifySleepExperimentGroup,
  computeSleepExperimentCorrelation,
  computeWakeTimeFromBedtimeAndDuration,
  formatSleepDurationCompact,
  formatSleepDurationPersian,
  normalizeHHmm,
  parseAutomateSleepPayload,
  parseSleepAsAndroidCsv,
  parseSleepDurationInput,
  syncSleepLogsToStructuredNote,
} from "@/lib/sleepTracking";
import {
  HealthConnectAvailability,
  checkNativeHealthConnectAvailability,
} from "@/lib/sleepBridgeNative";

export interface OpenQuickSleepModalDetail {
  date?: string;
  tab?: "quick" | "import";
}

export function openQuickSleepModal(detail?: OpenQuickSleepModalDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("open-quick-sleep-modal", { detail: detail || {} }));
}

interface QuickSleepModalProps {
  isOpen: boolean;
  initialDate?: string;
  initialTab?: "quick" | "import";
  onClose: () => void;
}

const SOURCE_BADGES: Record<SleepLog["source"], string> = {
  manual: "دستی",
  sleep_as_android_csv: "CSV",
  automate: "Automate",
  health_connect: "Health Connect",
};

export default function QuickSleepModal({
  isOpen,
  initialDate,
  initialTab = "quick",
  onClose,
}: QuickSleepModalProps) {
  const { isDark, fg, fgMuted, cardBg, inputBg } = useThemeStyles();
  const hairline = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.09)";
  const surfaceBg = isDark ? "#111114" : cardBg;
  const subSurfaceBg = isDark ? "rgba(255,255,255,0.025)" : "rgba(15,23,42,0.025)";

  const [tab, setTab] = useState<"quick" | "import">(initialTab);
  const [date, setDate] = useState<string>(initialDate || getGregorianToday());
  const [bedtime, setBedtime] = useState<string>("23:30");
  const [durationInput, setDurationInput] = useState<string>("6:30");
  const [morningAlertness, setMorningAlertness] = useState<number>(7);
  const [groupOverride, setGroupOverride] = useState<"auto" | SleepExperimentGroup>("auto");
  const [noteText, setNoteText] = useState<string>("");

  const [rawImportText, setRawImportText] = useState<string>("");
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [logs, setLogs] = useState<SleepLog[]>(() => SleepStore.list());
  const [hcStatus, setHcStatus] = useState<HealthConnectAvailability | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    setDate(initialDate || getGregorianToday());
    setLogs(SleepStore.list());
    setFeedback(null);
    void checkNativeHealthConnectAvailability().then(setHcStatus);
  }, [isOpen, initialDate, initialTab]);

  useEffect(() => {
    const refresh = () => setLogs(SleepStore.list());
    window.addEventListener(SLEEP_DATA_UPDATED_EVENT, refresh);
    window.addEventListener("focusflow-data-changed", refresh);
    window.addEventListener("focusflow-db-synced", refresh);
    return () => {
      window.removeEventListener(SLEEP_DATA_UPDATED_EVENT, refresh);
      window.removeEventListener("focusflow-data-changed", refresh);
      window.removeEventListener("focusflow-db-synced", refresh);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const parsedDuration = useMemo(() => parseSleepDurationInput(durationInput), [durationInput]);
  const normalizedBedtime = useMemo(() => normalizeHHmm(bedtime, ""), [bedtime]);
  const computedWakeTime = useMemo(() => {
    if (!normalizedBedtime || !parsedDuration) return "—";
    return computeWakeTimeFromBedtimeAndDuration(normalizedBedtime, parsedDuration);
  }, [normalizedBedtime, parsedDuration]);

  const autoGroup = useMemo(() => {
    if (!parsedDuration) return "other" as SleepExperimentGroup;
    return classifySleepExperimentGroup(parsedDuration);
  }, [parsedDuration]);

  const effectiveGroup = groupOverride === "auto" ? autoGroup : groupOverride;

  const correlation = useMemo(() => computeSleepExperimentCorrelation({ logs }), [logs]);

  if (!isOpen) return null;

  const handleQuickSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalizedBedtime) {
      setFeedback({ ok: false, text: "ساعت به خواب رفتن باید در قالب ۲۳:۳۰ باشد." });
      return;
    }
    if (!parsedDuration || parsedDuration <= 0) {
      setFeedback({
        ok: false,
        text: "مدت خواب نامعتبر است (مثال: ۶:۳۰، ۶.۵ یا ۳۹۰ دقیقه).",
      });
      return;
    }

    const saved = SleepStore.create({
      date,
      bedtime: normalizedBedtime,
      wakeTime: computedWakeTime !== "—" ? computedWakeTime : undefined,
      durationMinutes: parsedDuration,
      morningAlertness,
      source: "manual",
      experimentGroup: effectiveGroup,
      note: noteText.trim() || undefined,
    });

    if (!saved) {
      setFeedback({ ok: false, text: "ذخیره رکورد خواب با خطا مواجه شد." });
      return;
    }

    setLogs(SleepStore.list());
    setNoteText("");
    setFeedback({
      ok: true,
      text: `خواب ${toShamsiShort(saved.date)} ثبت شد و نوت ساختاریافته خودکار آپدیت شد.`,
    });
  };

  const handleImportPayload = () => {
    const raw = rawImportText.trim();
    if (!raw) {
      setFeedback({ ok: false, text: "ابتدا فایل CSV یا متن JSON را انتخاب یا جای‌گذاری کنید." });
      return;
    }

    const trimmedStart = raw.replace(/^\uFEFF/, "").trim();
    let parsedRes =
      trimmedStart.startsWith("{") ||
      trimmedStart.startsWith("[") ||
      (!trimmedStart.includes("\n") && trimmedStart.includes("=") && !trimmedStart.includes(","))
        ? parseAutomateSleepPayload(trimmedStart)
        : parseSleepAsAndroidCsv(trimmedStart);

    if (parsedRes.logs.length === 0) {
      const alt =
        trimmedStart.startsWith("{") || trimmedStart.startsWith("[")
          ? parseSleepAsAndroidCsv(trimmedStart)
          : parseAutomateSleepPayload(trimmedStart);
      if (alt.logs.length > 0) {
        parsedRes = alt;
      }
    }

    if (parsedRes.logs.length === 0) {
      setFeedback({
        ok: false,
        text: parsedRes.errors[0] || "هیچ ردیف خواب معتبری در ورودی پیدا نشد.",
      });
      return;
    }

    const result = SleepStore.importLogs(parsedRes.logs);
    setLogs(result.logs);
    setRawImportText("");
    setFeedback({
      ok: true,
      text: `${toPersianDigits(result.added)} شب جدید و ${toPersianDigits(result.updated)} شب به‌روزرسانی شد (${toPersianDigits(result.skipped)} تکراری بدون تغییر)؛ نوت ساختاریافته خواب همگام شد.`,
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setRawImportText(reader.result);
        setFeedback(null);
      }
    };
    reader.readAsText(file, "utf-8");
    e.target.value = "";
  };

  const handleDeleteLog = (log: SleepLog) => {
    confirmAndDelete(
      `رکورد خواب ${toShamsiShort(log.date)} (${toPersianDigits(log.bedtime)})`,
      () => {
        SleepStore.delete(log.id);
        setLogs(SleepStore.list());
      }
    );
  };

  const handleManualSyncNote = () => {
    const note = syncSleepLogsToStructuredNote();
    setFeedback({
      ok: true,
      text: note
        ? `نوت ساختاریافته «${note.title}» با موفقیت به‌روزرسانی شد.`
        : "هنوز رکورد خوابی برای همگام‌سازی ثبت نشده است.",
    });
  };

  return (
    <div
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-sleep-modal-title"
      className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: "rgba(0,0,0,0.68)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border shadow-2xl flex flex-col"
        style={{ backgroundColor: surfaceBg, borderColor: hairline, color: fg }}
      >
        {/* Header */}
        <div
          className="px-4 py-3.5 border-b flex items-center justify-between gap-3 sticky top-0 z-10"
          style={{ borderColor: hairline, backgroundColor: surfaceBg }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="h-8 w-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0">
              <Moon className="h-4 w-4 text-indigo-400" />
            </div>
            <div className="min-w-0">
              <h2 id="quick-sleep-modal-title" className="text-sm font-bold truncate">
                ثبت سریع خواب و همگام‌سازی Sleep as Android
              </h2>
              <p className="text-[11px] truncate" style={{ color: fgMuted }}>
                ورود ۲ عدد از ساعت + امتیاز سرحالی صبح و اتصال خودکار به نوت ساختاریافته و بریف AI
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="بستن"
            className="p-1.5 rounded-lg border hover:bg-white/5 transition-colors cursor-pointer shrink-0"
            style={{ borderColor: hairline, color: fgMuted }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 pt-3 flex items-center gap-2">
          <div
            className="inline-flex rounded-xl border p-1 w-full"
            style={{ borderColor: hairline, backgroundColor: subSurfaceBg }}
          >
            <button
              type="button"
              onClick={() => {
                setTab("quick");
                setFeedback(null);
              }}
              className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                tab === "quick" ? "bg-indigo-600 text-white" : "hover:bg-white/5"
              }`}
              style={tab === "quick" ? undefined : { color: fgMuted }}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>ثبت سریع ۲ عدد</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("import");
                setFeedback(null);
              }}
              className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                tab === "import" ? "bg-indigo-600 text-white" : "hover:bg-white/5"
              }`}
              style={tab === "import" ? undefined : { color: fgMuted }}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>ایمپورت CSV / آزمایش ۲۸ روزه</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4">
          {feedback && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                feedback.ok
                  ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-400"
                  : "bg-rose-500/10 border-rose-500/35 text-rose-400"
              }`}
            >
              {feedback.text}
            </div>
          )}

          {tab === "quick" ? (
            <form onSubmit={handleQuickSave} className="space-y-4">
              {/* Wake Date Bar */}
              <div
                className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2"
                style={{ borderColor: hairline, backgroundColor: subSurfaceBg }}
              >
                <span className="text-xs font-medium" style={{ color: fgMuted }}>
                  تاریخ بیداری:
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDate((d) => addDays(d, 1))}
                    className="p-1 rounded-md border hover:bg-white/5 cursor-pointer"
                    style={{ borderColor: hairline, color: fgMuted }}
                    title="روز بعد"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  <span className="text-xs font-bold font-mono tabular-nums px-2">
                    {toShamsiShort(date)} ({date})
                  </span>
                  <button
                    type="button"
                    onClick={() => setDate((d) => addDays(d, -1))}
                    className="p-1 rounded-md border hover:bg-white/5 cursor-pointer"
                    style={{ borderColor: hairline, color: fgMuted }}
                    title="روز قبل"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Two core numbers from Watch / Notify */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold" style={{ color: fg }}>
                    ۱) ساعت واقعی به خواب رفتن
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={bedtime}
                    onChange={(e) => setBedtime(e.target.value)}
                    placeholder="23:30"
                    className="w-full rounded-xl border px-3 py-2 text-sm font-mono tabular-nums text-center focus:outline-none focus:border-indigo-500"
                    style={{ backgroundColor: inputBg, borderColor: hairline, color: fg }}
                  />
                  <div className="flex flex-wrap gap-1">
                    {["23:00", "23:30", "00:00", "00:30"].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setBedtime(preset)}
                        className="px-2 py-0.5 rounded-md border text-[11px] font-mono tabular-nums hover:bg-white/5 cursor-pointer"
                        style={{
                          borderColor: bedtime === preset ? "#6366f1" : hairline,
                          color: bedtime === preset ? "#818cf8" : fgMuted,
                        }}
                      >
                        {toPersianDigits(preset)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold" style={{ color: fg }}>
                    ۲) مدت خواب واقعی (ساعت:دقیقه یا اعشاری)
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={durationInput}
                    onChange={(e) => setDurationInput(e.target.value)}
                    placeholder="6:30 یا 6.5"
                    className="w-full rounded-xl border px-3 py-2 text-sm font-mono tabular-nums text-center focus:outline-none focus:border-indigo-500"
                    style={{ backgroundColor: inputBg, borderColor: hairline, color: fg }}
                  />
                  <div className="flex flex-wrap gap-1">
                    {["6:00", "6:30", "7:00", "7:30"].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setDurationInput(preset)}
                        className="px-2 py-0.5 rounded-md border text-[11px] font-mono tabular-nums hover:bg-white/5 cursor-pointer"
                        style={{
                          borderColor: durationInput === preset ? "#6366f1" : hairline,
                          color: durationInput === preset ? "#818cf8" : fgMuted,
                        }}
                      >
                        {toPersianDigits(preset)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Auto-calculated summary strip */}
              <div
                className="rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                style={{ borderColor: hairline, backgroundColor: subSurfaceBg }}
              >
                <span className="font-mono tabular-nums" style={{ color: fgMuted }}>
                  بیداری محاسبه‌شده:{" "}
                  <strong style={{ color: fg }}>{toPersianDigits(computedWakeTime)}</strong>
                  {parsedDuration ? ` · ${formatSleepDurationPersian(parsedDuration)}` : ""}
                </span>
                <span
                  className={`font-semibold ${
                    effectiveGroup === "6h"
                      ? "text-amber-400"
                      : effectiveGroup === "7h"
                        ? "text-emerald-400"
                        : "text-zinc-400"
                  }`}
                >
                  {effectiveGroup === "6h"
                    ? "گروه آزمایش: ۶ ساعته"
                    : effectiveGroup === "7h"
                      ? "گروه آزمایش: ۷ ساعته"
                      : "گروه آزمایش: سایر"}
                </span>
              </div>

              {/* 3) Morning alertness 1..10 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold" style={{ color: fg }}>
                    ۳) امتیاز سرحالی صبح (۱ تا ۱۰)
                  </span>
                  <span className="font-mono tabular-nums font-bold text-indigo-400">
                    {toPersianDigits(morningAlertness)} از ۱۰
                  </span>
                </div>
                <div className="grid grid-cols-10 gap-1" dir="ltr">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                    const active = morningAlertness === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setMorningAlertness(val)}
                        className={`py-2 rounded-lg border text-xs font-mono tabular-nums font-bold transition-colors cursor-pointer ${
                          active
                            ? "bg-indigo-600 border-indigo-500 text-white"
                            : "hover:bg-white/5"
                        }`}
                        style={active ? undefined : { borderColor: hairline, color: fgMuted }}
                      >
                        {toPersianDigits(val)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional group override + short note */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium" style={{ color: fgMuted }}>
                    گروه آزمایش ۲۸ روزه
                  </label>
                  <select
                    value={groupOverride}
                    onChange={(e) =>
                      setGroupOverride(e.target.value as "auto" | SleepExperimentGroup)
                    }
                    className="w-full rounded-xl border px-3 py-2 text-xs focus:outline-none focus:border-indigo-500"
                    style={{ backgroundColor: inputBg, borderColor: hairline, color: fg }}
                  >
                    <option value="auto">خودکار (بر اساس مدت خواب)</option>
                    <option value="6h">گروه ۶ ساعته</option>
                    <option value="7h">گروه ۷ ساعته</option>
                    <option value="other">سایر</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium" style={{ color: fgMuted }}>
                    یادداشت کوتاه (اختیاری)
                  </label>
                  <input
                    type="text"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="مثلاً بیدارشدن با زنگ اول یا چرت ظهر..."
                    className="w-full rounded-xl border px-3 py-2 text-xs focus:outline-none focus:border-indigo-500"
                    style={{ backgroundColor: inputBg, borderColor: hairline, color: fg }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleManualSyncNote}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium hover:bg-white/5 transition-colors cursor-pointer"
                  style={{ borderColor: hairline, color: fgMuted }}
                >
                  <Notebook className="h-3.5 w-3.5 text-indigo-400" />
                  <span>همگام‌سازی نوت ساختاریافته</span>
                </button>

                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>ثبت خواب</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* 28-day Experiment Comparison Summary */}
              <div
                className="rounded-xl border p-3 space-y-2.5"
                style={{ borderColor: hairline, backgroundColor: subSurfaceBg }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-indigo-400" />
                    <span>آزمایش ۲۸ روزه: خواب ۶ ساعته در برابر ۷ ساعته</span>
                  </span>
                  <span className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                    {toPersianDigits(correlation.windowLogsCount)} شب ثبت‌شده
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div
                    className="rounded-xl border p-2.5 space-y-1"
                    style={{ borderColor: hairline, backgroundColor: surfaceBg }}
                  >
                    <div className="font-bold text-amber-400 flex items-center justify-between">
                      <span>گروه ۶ ساعته</span>
                      <span className="font-mono tabular-nums">
                        {toPersianDigits(correlation.group6h.nights)} شب
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                      میانگین خواب:{" "}
                      {correlation.group6h.nights > 0
                        ? toPersianDigits(
                            formatSleepDurationCompact(correlation.group6h.avgDurationMinutes)
                          )
                        : "—"}
                      {" · "}سرحالی: {toPersianDigits(correlation.group6h.avgAlertness)}/۱۰
                    </div>
                    <div className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                      اصلی پلنر: {toPersianDigits(correlation.group6h.avgActualMain)}د · تحقق:{" "}
                      {correlation.group6h.avgAdherencePct !== null
                        ? `${toPersianDigits(correlation.group6h.avgAdherencePct)}٪`
                        : "—"}
                    </div>
                  </div>

                  <div
                    className="rounded-xl border p-2.5 space-y-1"
                    style={{ borderColor: hairline, backgroundColor: surfaceBg }}
                  >
                    <div className="font-bold text-emerald-400 flex items-center justify-between">
                      <span>گروه ۷ ساعته</span>
                      <span className="font-mono tabular-nums">
                        {toPersianDigits(correlation.group7h.nights)} شب
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                      میانگین خواب:{" "}
                      {correlation.group7h.nights > 0
                        ? toPersianDigits(
                            formatSleepDurationCompact(correlation.group7h.avgDurationMinutes)
                          )
                        : "—"}
                      {" · "}سرحالی: {toPersianDigits(correlation.group7h.avgAlertness)}/۱۰
                    </div>
                    <div className="text-[11px] font-mono tabular-nums" style={{ color: fgMuted }}>
                      اصلی پلنر: {toPersianDigits(correlation.group7h.avgActualMain)}د · تحقق:{" "}
                      {correlation.group7h.avgAdherencePct !== null
                        ? `${toPersianDigits(correlation.group7h.avgAdherencePct)}٪`
                        : "—"}
                    </div>
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed" style={{ color: fgMuted }}>
                  {correlation.verdict}
                </p>
              </div>

              {/* CSV & Automate JSON Offline Importer */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold">
                    ایمپورت خروجی Sleep as Android (CSV) یا Automate (JSON)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.txt,.json,text/csv,application/json"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium hover:bg-white/5 cursor-pointer"
                      style={{ borderColor: hairline, color: fg }}
                    >
                      <Upload className="h-3 w-3 text-indigo-400" />
                      <span>انتخاب فایل</span>
                    </button>
                  </div>
                </div>

                <textarea
                  dir="ltr"
                  rows={4}
                  value={rawImportText}
                  onChange={(e) => setRawImportText(e.target.value)}
                  placeholder='Id,Tz,From,To,Hours,Rating,Cycles,DeepSleep,Comment  یا JSON از Automate...'
                  className="w-full rounded-xl border p-2.5 text-[11px] font-mono focus:outline-none focus:border-indigo-500"
                  style={{ backgroundColor: inputBg, borderColor: hairline, color: fg }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    className="inline-flex items-center gap-1.5 text-[10.5px]"
                    style={{ color: fgMuted }}
                  >
                    <Smartphone className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                    <span>
                      {hcStatus?.status === "framework_available" ||
                      hcStatus?.status === "app_installed"
                        ? "Health Connect روی گوشی نصب است · پل آفلاین Automate: focusflow://sleep"
                        : "پل آفلاین بدون اینترنت: فایل CSV یا لینک focusflow://sleep?... از Automate"}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleImportPayload}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 text-xs font-bold text-white transition-colors cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>ایمپورت و همگام‌سازی نوت</span>
                  </button>
                </div>
              </div>

              {/* Recent sleep logs */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>شب‌های ثبت‌شده اخیر ({toPersianDigits(logs.length)})</span>
                  <button
                    type="button"
                    onClick={handleManualSyncNote}
                    className="text-[11px] font-medium text-indigo-400 hover:underline cursor-pointer"
                  >
                    به‌روزرسانی نوت خواب
                  </button>
                </div>

                {logs.length === 0 ? (
                  <div
                    className="rounded-xl border border-dashed p-4 text-center text-xs"
                    style={{ borderColor: hairline, color: fgMuted }}
                  >
                    هنوز رکورد خوابی ثبت نشده است.
                  </div>
                ) : (
                  <div
                    className="rounded-xl border divide-y max-h-56 overflow-y-auto"
                    style={{ borderColor: hairline, backgroundColor: subSurfaceBg }}
                  >
                    {logs.slice(0, 20).map((log) => (
                      <div
                        key={log.id}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        style={{ borderColor: hairline }}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                            <span className="font-bold font-sans" style={{ color: fg }}>
                              {toShamsiShort(log.date)}
                            </span>
                            <span style={{ color: fgMuted }}>
                              {toPersianDigits(log.bedtime)} → {toPersianDigits(log.wakeTime)}
                            </span>
                            <span className="font-bold text-indigo-400">
                              {toPersianDigits(formatSleepDurationCompact(log.durationMinutes))}
                            </span>
                            <span
                              className={
                                log.experimentGroup === "6h"
                                  ? "text-amber-400 font-sans font-semibold"
                                  : log.experimentGroup === "7h"
                                    ? "text-emerald-400 font-sans font-semibold"
                                    : "text-zinc-400 font-sans"
                              }
                            >
                              {log.experimentGroup === "6h"
                                ? "۶ ساعته"
                                : log.experimentGroup === "7h"
                                  ? "۷ ساعته"
                                  : "سایر"}
                            </span>
                          </div>
                          <div className="text-[10.5px] flex flex-wrap items-center gap-2" style={{ color: fgMuted }}>
                            <span className="font-mono tabular-nums">
                              سرحالی: {toPersianDigits(log.morningAlertness)}/۱۰
                            </span>
                            {log.deepSleepMinutes !== undefined && (
                              <span className="font-mono tabular-nums">
                                · عمیق: {toPersianDigits(log.deepSleepMinutes)}د
                              </span>
                            )}
                            <span>· {SOURCE_BADGES[log.source]}</span>
                            {log.note && <span className="truncate max-w-[180px]">· {log.note}</span>}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleDeleteLog(log)}
                          aria-label={`حذف رکورد خواب ${toShamsiShort(log.date)}`}
                          className="p-1.5 rounded-lg hover:bg-rose-500/15 text-zinc-400 hover:text-rose-400 transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
