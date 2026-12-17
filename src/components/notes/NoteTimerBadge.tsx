import { useEffect, useState } from "react";
import { Timer, X } from "lucide-react";
import {
  NoteTimerToken,
  formatRemainingNoteTimer,
  formatShamsiTargetDateTime,
} from "@/lib/noteTimers";
import { useThemeStyles } from "@/lib/useThemeStyles";

interface NoteTimerBadgeProps {
  timer: NoteTimerToken;
  onRemoveExpired?: (timer: NoteTimerToken) => void;
}

const ONE_DAY_PLUS_BUFFER_MS = 24 * 60 * 60 * 1000 + 65 * 1000;

export default function NoteTimerBadge({ timer, onRemoveExpired }: NoteTimerBadgeProps) {
  const { isDark } = useThemeStyles();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const remaining = formatRemainingNoteTimer(timer.targetMs, nowMs);
  const isNearDayBoundary = !remaining.expired && remaining.remainingMs <= ONE_DAY_PLUS_BUFFER_MS;

  useEffect(() => {
    setNowMs(Date.now());
  }, [timer.targetMs]);

  useEffect(() => {
    if (remaining.expired) return;

    const intervalMs = isNearDayBoundary ? 1000 : 15000;
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);

    return () => clearInterval(id);
  }, [remaining.expired, isNearDayBoundary, timer.targetMs]);

  const tooltip = `پایان: ${formatShamsiTargetDateTime(timer.targetMs)}`;

  const toneClasses = remaining.expired
    ? isDark
      ? "border-rose-500/35 bg-rose-500/10 text-rose-400"
      : "border-rose-500/35 bg-rose-500/10 text-rose-600"
    : isDark
      ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-300"
      : "border-indigo-500/30 bg-indigo-500/10 text-indigo-600";

  if (remaining.expired && onRemoveExpired) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onRemoveExpired(timer);
        }}
        title={`${tooltip} — کلیک برای حذف تایمر`}
        aria-label="حذف تایمر تمام‌شده"
        dir="rtl"
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 mx-1 rounded-md border text-[11px] font-medium font-mono tabular-nums align-middle select-none transition-colors hover:bg-rose-500/20 cursor-pointer ${toneClasses}`}
      >
        <Timer className="h-3 w-3 shrink-0" strokeWidth={1.75} />
        <span>{remaining.text}</span>
        <X className="h-3 w-3 shrink-0 opacity-80" strokeWidth={2} />
      </button>
    );
  }

  return (
    <span
      title={tooltip}
      dir="rtl"
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 mx-1 rounded-md border text-[11px] font-medium font-mono tabular-nums align-middle select-none transition-colors ${toneClasses}`}
    >
      <Timer className="h-3 w-3 shrink-0" strokeWidth={1.75} />
      <span>{remaining.text}</span>
    </span>
  );
}
