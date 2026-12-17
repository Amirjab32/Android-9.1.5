package com.focusflow.app;

import android.app.ActivityOptions;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

public final class StayFocusedOverlayManager {

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final long TIMER_TICK_INTERVAL_MS = 500L;
    private static final long TYPEWRITER_INTERVAL_MS = 34L;
    private static final long FALLBACK_ACTIVITY_COOLDOWN_MS = 4000L;

    private static final int COLOR_BACKDROP = Color.parseColor("#0d0d0d");
    private static final int COLOR_CARD_BG = Color.parseColor("#111114");
    private static final int COLOR_CARD_BORDER = Color.argb(26, 255, 255, 255); // rgba(255,255,255,0.1)
    private static final int COLOR_INNER_BG = Color.argb(10, 255, 255, 255);
    private static final int COLOR_INNER_BORDER = Color.argb(22, 255, 255, 255);
    private static final int COLOR_INDIGO = Color.parseColor("#6366f1");
    private static final int COLOR_EMERALD = Color.parseColor("#10b981");
    private static final int COLOR_AMBER = Color.parseColor("#f59e0b");
    private static final int COLOR_AMBER_BG = Color.argb(32, 245, 158, 11);
    private static final int COLOR_AMBER_BORDER = Color.argb(115, 245, 158, 11);
    private static final int COLOR_INDIGO_SOFT_BG = Color.argb(28, 99, 102, 241);
    private static final int COLOR_INDIGO_SOFT_BORDER = Color.argb(102, 99, 102, 241);
    private static final int COLOR_EMERALD_SOFT_BG = Color.argb(28, 16, 185, 129);
    private static final int COLOR_EMERALD_SOFT_BORDER = Color.argb(102, 16, 185, 129);
    private static final int COLOR_TEXT_PRIMARY = Color.parseColor("#fafafa");
    private static final int COLOR_TEXT_MUTED = Color.parseColor("#a1a1aa");
    private static final int COLOR_TRACK_BG = Color.argb(26, 255, 255, 255);
    private static final int COLOR_ROSE = Color.parseColor("#e11d48");
    private static final int COLOR_ROSE_LIGHT = Color.parseColor("#fb7185");
    private static final int COLOR_ROSE_DARK_BG = Color.parseColor("#240d14");
    private static final int COLOR_ROSE_SOFT_BG = Color.argb(28, 244, 63, 94);
    private static final int COLOR_ROSE_BORDER = Color.argb(140, 244, 63, 94);
    private static final int COLOR_INPUT_BG = Color.parseColor("#18181D");
    private static final int COLOR_INPUT_BORDER = Color.argb(46, 255, 255, 255);

    private static View overlayView = null;
    private static LinearLayout cardContainer = null;
    private static View whitelistPillView = null;
    private static TextView whitelistPillTextView = null;
    private static boolean whitelistedAppsExpanded = false;
    private static TextView stepInstructionTextView = null;
    private static TextView timerClockTextView = null;
    private static View timerProgressFillView = null;
    private static FrameLayout timerProgressTrackView = null;
    private static WindowManager cachedWindowManager = null;
    private static Context timerContext = null;
    private static boolean timerTickerActive = false;
    private static String lastRenderedSnapshotKey = "";

    private static boolean typewriterActive = false;
    private static String lastAnimatedStepKey = "";
    private static String typewriterFullText = "";
    private static int typewriterCharOffset = 0;
    private static volatile long lastFallbackActivityLaunchMs = 0L;

    private static final Runnable TYPEWRITER_RUNNABLE = new Runnable() {
        @Override
        public void run() {
            if (!typewriterActive) return;
            TextView tv = stepInstructionTextView;
            if (overlayView == null
                || tv == null
                || !CallGuardState.isCallLocked
                || CallGuardState.isMainUiVisible
                || CallGuardState.isIncomingCallActivityVisible
                || !"active_step".equals(CallGuardState.activeStepStatus)
                || CallGuardState.hasStepAudio) {
                stopTypewriterAnimation(true);
                return;
            }

            if (typewriterCharOffset < typewriterFullText.length()) {
                int codePoint = Character.codePointAt(typewriterFullText, typewriterCharOffset);
                int charCount = Character.charCount(codePoint);
                typewriterCharOffset = Math.min(
                    typewriterFullText.length(),
                    typewriterCharOffset + charCount
                );
                tv.setText(typewriterFullText.substring(0, typewriterCharOffset));
                CallDialogueBlipPlayer.playBlip(codePoint);
            }

            if (typewriterCharOffset >= typewriterFullText.length()) {
                typewriterActive = false;
                MAIN_HANDLER.removeCallbacks(this);
                CallDialogueBlipPlayer.scheduleIdleRelease();
            } else {
                MAIN_HANDLER.postDelayed(this, TYPEWRITER_INTERVAL_MS);
            }
        }
    };

    private static final Runnable TIMER_TICK_RUNNABLE = new Runnable() {
        @Override
        public void run() {
            if (!timerTickerActive) return;
            Context ctx = timerContext;
            if (ctx == null
                || overlayView == null
                || !CallGuardState.isCallLocked
                || CallGuardState.isMainUiVisible
                || CallGuardState.isIncomingCallActivityVisible
                || !"timer_running".equals(CallGuardState.activeStepStatus)) {
                stopTimerTicker();
                return;
            }

            if (checkAndCompleteNativeTimerIfExpired(ctx)) {
                stopTimerTicker();
                return;
            }

            updateTimerViewsOnly();
            MAIN_HANDLER.postDelayed(this, TIMER_TICK_INTERVAL_MS);
        }
    };

    private StayFocusedOverlayManager() {}

    public static boolean isOverlayShowing() {
        View view = overlayView;
        return view != null && view.isAttachedToWindow();
    }

    public static boolean canDrawOverlays(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            return Settings.canDrawOverlays(context.getApplicationContext());
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static void syncState(Context context) {
        if (context == null) return;
        final Context appContext = context.getApplicationContext();
        runOnMainThread(new Runnable() {
            @Override
            public void run() {
                if (CallGuardState.isWhitelistBypassActive()
                    && !CallGuardState.isMainUiVisible
                    && !CallGuardState.isIncomingCallActivityVisible) {
                    hideOverlayOnMainThread(appContext);
                    showWhitelistReturnPillOnMainThread(appContext);
                    return;
                }
                hideWhitelistReturnPillOnMainThread(appContext);
                if (CallGuardState.isCallLocked
                    && !CallGuardState.isMainUiVisible
                    && !CallGuardState.isIncomingCallActivityVisible
                    && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs) {
                    showOverlayOnMainThread(appContext);
                } else {
                    hideOverlayOnMainThread(appContext);
                }
            }
        });
    }

    public static void enforceIfLocked(Context context) {
        if (context == null) return;
        if (CallGuardState.isWhitelistBypassActive()
            && !CallGuardState.isMainUiVisible
            && !CallGuardState.isIncomingCallActivityVisible) {
            final Context appContext = context.getApplicationContext();
            runOnMainThread(new Runnable() {
                @Override
                public void run() {
                    hideOverlayOnMainThread(appContext);
                    showWhitelistReturnPillOnMainThread(appContext);
                }
            });
            return;
        }
        if (!CallGuardState.isCallLocked
            || CallGuardState.isMainUiVisible
            || CallGuardState.isIncomingCallActivityVisible
            || SystemClock.elapsedRealtime() < CallGuardState.guidedViewsTransitionUntilMs) {
            return;
        }
        final Context appContext = context.getApplicationContext();
        runOnMainThread(new Runnable() {
            @Override
            public void run() {
                if (!CallGuardState.isCallLocked
                    || CallGuardState.isMainUiVisible
                    || CallGuardState.isIncomingCallActivityVisible) {
                    hideOverlayOnMainThread(appContext);
                    return;
                }
                if (CallGuardState.isWhitelistBypassActive()) {
                    hideOverlayOnMainThread(appContext);
                    showWhitelistReturnPillOnMainThread(appContext);
                    return;
                }
                if (SystemClock.elapsedRealtime() < CallGuardState.guidedViewsTransitionUntilMs) {
                    return;
                }
                showOverlayOnMainThread(appContext);
            }
        });
    }

    public static boolean shouldAutoBringMainActivityToFront() {
        return "guided_views".equals(CallGuardState.stepType)
            && "guided_views".equals(CallGuardState.activeStepStatus);
    }

    public static void showOverlay(Context context) {
        if (context == null) return;
        final Context appContext = context.getApplicationContext();
        runOnMainThread(new Runnable() {
            @Override
            public void run() {
                showOverlayOnMainThread(appContext);
            }
        });
    }

    public static void hideOverlay(Context context) {
        if (context == null) return;
        final Context appContext = context.getApplicationContext();
        runOnMainThread(new Runnable() {
            @Override
            public void run() {
                hideOverlayOnMainThread(appContext);
            }
        });
    }

    public static void showWhitelistReturnPill(Context context) {
        if (context == null) return;
        final Context appContext = context.getApplicationContext();
        runOnMainThread(new Runnable() {
            @Override
            public void run() {
                showWhitelistReturnPillOnMainThread(appContext);
            }
        });
    }

    public static void hideWhitelistReturnPill(Context context) {
        if (context == null) return;
        final Context appContext = context.getApplicationContext();
        runOnMainThread(new Runnable() {
            @Override
            public void run() {
                hideWhitelistReturnPillOnMainThread(appContext);
            }
        });
    }

    public static int computeRemainingSecondsNative() {
        int target = Math.max(0, CallGuardState.timerTargetSec);
        if (target <= 0) return 0;

        int elapsed = Math.max(0, CallGuardState.timerElapsedSec);
        long nowRt = SystemClock.elapsedRealtime();
        if (CallGuardState.timerElapsedRealtimeAtStart > 0L
            && nowRt >= CallGuardState.timerElapsedRealtimeAtStart) {
            int rtElapsed = Math.max(0, CallGuardState.timerBaselineElapsedSec)
                + (int) ((nowRt - CallGuardState.timerElapsedRealtimeAtStart) / 1000L);
            elapsed = Math.max(elapsed, rtElapsed);
        } else if (CallGuardState.timerStartedAt > 0L) {
            long nowWall = System.currentTimeMillis();
            if (nowWall > CallGuardState.timerStartedAt) {
                int wallElapsed = Math.max(0, CallGuardState.timerBaselineElapsedSec)
                    + (int) ((nowWall - CallGuardState.timerStartedAt) / 1000L);
                elapsed = Math.max(elapsed, wallElapsed);
            }
        }
        return Math.max(0, target - elapsed);
    }

    public static synchronized boolean checkAndCompleteNativeTimerIfExpired(Context context) {
        if (context == null) return false;
        if (!CallGuardState.isCallLocked || !"timer_running".equals(CallGuardState.activeStepStatus)) {
            return false;
        }
        int remaining = computeRemainingSecondsNative();
        if (remaining > 0) {
            return false;
        }
        Context appContext = context.getApplicationContext();
        int targetSec = Math.max(1, CallGuardState.timerTargetSec);
        CallGuardState.timerElapsedSec = targetSec;
        CallGuardState.activeStepStatus = "timer_finished";
        CallGuardState.persist(appContext);

        CallRingtoneController.playCompletionChime(appContext);

        try {
            JSONObject action = new JSONObject();
            action.put("type", "timer_finished");
            action.put("callId", CallGuardState.activeCallId);
            action.put("stepIndex", CallGuardState.currentStepIndex);
            action.put("dateStr", CallGuardState.dateStr);
            action.put("timerTargetSec", targetSec);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        syncState(appContext);
        IncomingCallActivity.refreshIfActive();
        return true;
    }

    @SuppressWarnings("deprecation")
    private static void showOverlayOnMainThread(Context appContext) {
        if (!CallGuardState.isCallLocked
            || CallGuardState.isMainUiVisible
            || CallGuardState.isIncomingCallActivityVisible) {
            hideOverlayOnMainThread(appContext);
            return;
        }
        if (CallGuardState.isWhitelistBypassActive()) {
            hideOverlayOnMainThread(appContext);
            showWhitelistReturnPillOnMainThread(appContext);
            return;
        }
        if (SystemClock.elapsedRealtime() < CallGuardState.guidedViewsTransitionUntilMs) {
            return;
        }
        if (!canDrawOverlays(appContext)) {
            hideOverlayOnMainThread(appContext);
            launchFallbackIncomingActivityRateLimited(appContext);
            return;
        }

        WindowManager wm = getWindowManager(appContext);
        if (wm == null) return;

        if (overlayView != null) {
            String currentSnapshot = buildRenderSnapshotKey();
            if (!currentSnapshot.equals(lastRenderedSnapshotKey)) {
                renderOverlayContentOnMainThread(appContext);
            } else if ("timer_running".equals(CallGuardState.activeStepStatus)) {
                if (!checkAndCompleteNativeTimerIfExpired(appContext) && !timerTickerActive) {
                    updateTimerViewsOnly();
                    startTimerTicker(appContext);
                }
            }
            return;
        }

        boolean isDismissReason = "dismiss_reason".equals(CallGuardState.activeStepStatus);
        OverlayRootLayout root = new OverlayRootLayout(appContext);
        root.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        root.setBackgroundColor(COLOR_BACKDROP);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        root.setDescendantFocusability(ViewGroup.FOCUS_AFTER_DESCENDANTS);
        root.setClickable(true);
        root.setFocusable(true);
        root.setFocusableInTouchMode(!isDismissReason);
        root.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View v, MotionEvent event) {
                return true;
            }
        });
        root.setOnKeyListener(new View.OnKeyListener() {
            @Override
            public boolean onKey(View v, int keyCode, KeyEvent event) {
                return isBlockedHardwareKey(keyCode);
            }
        });

        final int basePadH = dp(appContext, 16);
        final int basePadV = dp(appContext, 18);
        root.setPadding(basePadH, basePadV, basePadH, basePadV);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    int insetTop = 0;
                    int insetBottom = 0;
                    int insetLeft = 0;
                    int insetRight = 0;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        Insets sys = insets.getInsets(
                            WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                        );
                        insetTop = sys.top;
                        insetBottom = sys.bottom;
                        insetLeft = sys.left;
                        insetRight = sys.right;
                    } else {
                        insetTop = insets.getSystemWindowInsetTop();
                        insetBottom = insets.getSystemWindowInsetBottom();
                        insetLeft = insets.getSystemWindowInsetLeft();
                        insetRight = insets.getSystemWindowInsetRight();
                    }
                    v.setPadding(
                        basePadH + insetLeft,
                        basePadV + insetTop,
                        basePadH + insetRight,
                        basePadV + insetBottom
                    );
                    return insets;
                }
            });
        }

        LinearLayout card = new LinearLayout(appContext);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int padH = dp(appContext, 22);
        int padV = dp(appContext, 22);
        card.setPadding(padH, padV, padH, padV);

        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(COLOR_CARD_BG);
        cardBg.setCornerRadius(dp(appContext, 16));
        cardBg.setStroke(dp(appContext, 1), COLOR_CARD_BORDER);
        card.setBackground(cardBg);

        int screenW = appContext.getResources().getDisplayMetrics().widthPixels;
        int maxCardW = Math.min(screenW - dp(appContext, 36), dp(appContext, 440));
        FrameLayout.LayoutParams cardParams = new FrameLayout.LayoutParams(
            Math.max(dp(appContext, 280), maxCardW),
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        card.setLayoutParams(cardParams);
        root.addView(card);

        overlayView = root;
        cardContainer = card;
        renderOverlayContentOnMainThread(appContext);

        int windowType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            : WindowManager.LayoutParams.TYPE_PHONE;

        int flags = WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
            | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;

        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            windowType,
            flags,
            PixelFormat.TRANSLUCENT
        );
        params.gravity = Gravity.CENTER;
        params.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            params.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        try {
            wm.addView(root, params);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                root.requestApplyInsets();
            }
            if (!"dismiss_reason".equals(CallGuardState.activeStepStatus)) {
                root.requestFocus();
            }
        } catch (Throwable ignored) {
            stopTypewriterAnimation(true);
            resetOverlayRefs();
            stopTimerTicker();
        }
    }

    private static void hideOverlayOnMainThread(Context appContext) {
        stopTimerTicker();
        stopTypewriterAnimation(true);
        if (!CallGuardState.isCallLocked) {
            resetTypewriterMemory();
            whitelistedAppsExpanded = false;
            hideWhitelistReturnPillOnMainThread(appContext);
        }
        View view = overlayView;
        resetOverlayRefs();
        if (view == null) return;

        WindowManager wm = getWindowManager(appContext);
        if (wm == null) return;

        try {
            wm.removeViewImmediate(view);
        } catch (Throwable err) {
            try {
                wm.removeView(view);
            } catch (Throwable ignored) {}
        }
    }

    @SuppressWarnings("deprecation")
    private static void showWhitelistReturnPillOnMainThread(final Context appContext) {
        if (!CallGuardState.isWhitelistBypassActive()
            || CallGuardState.isMainUiVisible
            || CallGuardState.isIncomingCallActivityVisible
            || !canDrawOverlays(appContext)) {
            hideWhitelistReturnPillOnMainThread(appContext);
            return;
        }
        WindowManager wm = getWindowManager(appContext);
        if (wm == null) return;

        int remainSec = CallGuardState.getRemainingWhitelistBypassSeconds();
        String pillText = "بازگشت به تماس FocusFlow (" + toPersianDigits(remainSec) + "ث)";

        if (whitelistPillView != null) {
            if (whitelistPillTextView != null) {
                whitelistPillTextView.setText(pillText);
            }
            return;
        }

        LinearLayout pill = new LinearLayout(appContext);
        pill.setOrientation(LinearLayout.HORIZONTAL);
        pill.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(appContext, 14), dp(appContext, 9), dp(appContext, 14), dp(appContext, 9));

        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(Color.parseColor("#EE111114"));
        pillBg.setCornerRadius(dp(appContext, 999));
        pillBg.setStroke(dp(appContext, 1), COLOR_INDIGO);
        pill.setBackground(pillBg);
        pill.setClickable(true);
        pill.setFocusable(false);

        TextView label = new TextView(appContext);
        label.setText(pillText);
        label.setTextColor(COLOR_TEXT_PRIMARY);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        label.setTypeface(Typeface.DEFAULT_BOLD);
        pill.addView(label);

        pill.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                CallGuardState.clearWhitelistBypass();
                hideWhitelistReturnPillOnMainThread(appContext);
                if (!CallGuardState.isCallLocked) return;
                if ("ringing".equals(CallGuardState.activeStepStatus)
                    || MainActivity.isDeviceKeyguardLocked(appContext)
                    || !canDrawOverlays(appContext)) {
                    IncomingCallActivity.launchFromBackground(appContext);
                } else if (shouldAutoBringMainActivityToFront()) {
                    CallGuardState.guidedViewsTransitionUntilMs = SystemClock.elapsedRealtime() + 3500L;
                    bringMainActivityToFront(appContext);
                } else {
                    showOverlayOnMainThread(appContext);
                }
            }
        });

        int windowType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            : WindowManager.LayoutParams.TYPE_PHONE;

        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
            | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;

        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            windowType,
            flags,
            PixelFormat.TRANSLUCENT
        );
        params.gravity = Gravity.TOP | Gravity.END;
        params.x = dp(appContext, 12);
        params.y = dp(appContext, 44);

        try {
            wm.addView(pill, params);
            whitelistPillView = pill;
            whitelistPillTextView = label;
        } catch (Throwable ignored) {
            whitelistPillView = null;
            whitelistPillTextView = null;
        }
    }

    private static void hideWhitelistReturnPillOnMainThread(Context appContext) {
        View view = whitelistPillView;
        whitelistPillView = null;
        whitelistPillTextView = null;
        if (view == null || appContext == null) return;

        WindowManager wm = getWindowManager(appContext);
        if (wm == null) return;
        try {
            wm.removeViewImmediate(view);
        } catch (Throwable err) {
            try {
                wm.removeView(view);
            } catch (Throwable ignored) {}
        }
    }

    private static void resetOverlayRefs() {
        overlayView = null;
        cardContainer = null;
        stepInstructionTextView = null;
        timerClockTextView = null;
        timerProgressFillView = null;
        timerProgressTrackView = null;
        lastRenderedSnapshotKey = "";
    }

    private static void stopTypewriterAnimation(boolean releaseAudio) {
        typewriterActive = false;
        MAIN_HANDLER.removeCallbacks(TYPEWRITER_RUNNABLE);
        if (releaseAudio) {
            CallDialogueBlipPlayer.stopAndRelease();
        }
    }

    private static void resetTypewriterMemory() {
        lastAnimatedStepKey = "";
        typewriterFullText = "";
        typewriterCharOffset = 0;
    }

    private static String buildRenderSnapshotKey() {
        return String.valueOf(CallGuardState.lockGeneration)
            + "|" + CallGuardState.activeCallId
            + "|" + CallGuardState.activeTitle
            + "|" + CallGuardState.activeStepStatus
            + "|" + CallGuardState.currentStepIndex
            + "|" + CallGuardState.totalSteps
            + "|" + CallGuardState.stepType
            + "|" + CallGuardState.stepText
            + "|" + CallGuardState.hasStepAudio
            + "|" + CallGuardState.allowSnooze
            + "|" + CallGuardState.snoozeMinutes
            + "|" + CallGuardState.snoozeCountToday
            + "|" + CallGuardState.maxDailyDismissals
            + "|" + CallGuardState.hasNextStep
            + "|" + CallGuardState.durationMinutes
            + "|" + CallGuardState.timerTargetSec
            + "|" + CallGuardState.timerStartedAt
            + "|" + CallGuardState.isPreview
            + "|" + CallGuardState.whitelistedAppsJson;
    }

    private static void renderOverlayContentOnMainThread(final Context appContext) {
        LinearLayout card = cardContainer;
        if (card == null) return;

        lastRenderedSnapshotKey = buildRenderSnapshotKey();
        stopTimerTicker();
        stepInstructionTextView = null;
        timerClockTextView = null;
        timerProgressFillView = null;
        timerProgressTrackView = null;
        card.removeAllViews();

        String status = CallGuardState.activeStepStatus != null ? CallGuardState.activeStepStatus : "";
        if (status.isEmpty()) {
            status = "ringing";
        }
        if (overlayView != null) {
            boolean isDismissReason = "dismiss_reason".equals(status);
            overlayView.setFocusableInTouchMode(!isDismissReason);
            if (isDismissReason && overlayView.hasFocus()) {
                overlayView.clearFocus();
            }
        }
        String title = CallGuardState.activeTitle != null && !CallGuardState.activeTitle.trim().isEmpty()
            ? CallGuardState.activeTitle.trim()
            : CallGuardState.DEFAULT_TITLE;
        int totalSteps = Math.max(1, CallGuardState.totalSteps);
        int currentStepNum = Math.min(totalSteps, Math.max(1, CallGuardState.currentStepIndex + 1));

        // Header Row
        LinearLayout headerRow = new LinearLayout(appContext);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);
        headerRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        LinearLayout.LayoutParams headerParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        headerParams.bottomMargin = dp(appContext, 12);

        LinearLayout headerTextCol = new LinearLayout(appContext);
        headerTextCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams hTextParams = new LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            1f
        );

        TextView badge = new TextView(appContext);
        badge.setText("FocusFlow — قفل تماس فعال");
        badge.setTextColor(COLOR_INDIGO);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        headerTextCol.addView(badge);

        TextView titleView = new TextView(appContext);
        titleView.setText(title);
        titleView.setTextColor(COLOR_TEXT_PRIMARY);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams titleP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        titleP.topMargin = dp(appContext, 2);
        headerTextCol.addView(titleView, titleP);
        headerRow.addView(headerTextCol, hTextParams);

        TextView stepCounter = new TextView(appContext);
        stepCounter.setText("مرحله " + toPersianDigits(currentStepNum) + " از " + toPersianDigits(totalSteps));
        stepCounter.setTextColor(COLOR_TEXT_MUTED);
        stepCounter.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        stepCounter.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        headerRow.addView(stepCounter);

        card.addView(headerRow, headerParams);

        // Divider
        View divider = new View(appContext);
        divider.setBackgroundColor(COLOR_CARD_BORDER);
        LinearLayout.LayoutParams divParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(appContext, 1)
        );
        divParams.bottomMargin = dp(appContext, 12);
        card.addView(divider, divParams);

        // Step Progress Strip
        LinearLayout progressStrip = new LinearLayout(appContext);
        progressStrip.setOrientation(LinearLayout.HORIZONTAL);
        progressStrip.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        LinearLayout.LayoutParams stripParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(appContext, 6)
        );
        stripParams.bottomMargin = dp(appContext, 16);
        int barCount = Math.min(12, totalSteps);
        int activeBarIdx = Math.min(barCount - 1, Math.max(0, CallGuardState.currentStepIndex));
        for (int i = 0; i < barCount; i++) {
            View seg = new View(appContext);
            GradientDrawable segBg = new GradientDrawable();
            segBg.setCornerRadius(dp(appContext, 3));
            if (i == activeBarIdx) {
                segBg.setColor(COLOR_INDIGO);
            } else if (i < activeBarIdx) {
                segBg.setColor(COLOR_EMERALD);
            } else {
                segBg.setColor(COLOR_TRACK_BG);
            }
            seg.setBackground(segBg);
            LinearLayout.LayoutParams segP = new LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.MATCH_PARENT,
                1f
            );
            if (i < barCount - 1) {
                segP.setMarginEnd(dp(appContext, 4));
            }
            progressStrip.addView(seg, segP);
        }
        card.addView(progressStrip, stripParams);

        // Body based on activeStepStatus
        if ("ringing".equals(status)) {
            stopTypewriterAnimation(true);
            resetTypewriterMemory();
            renderRingingContent(appContext, card, title, totalSteps);
            if (!CallGuardState.isPreview) {
                renderWhitelistedAppsSection(appContext, card);
            }
        } else if ("dismiss_reason".equals(status)) {
            stopTypewriterAnimation(true);
            renderDismissReasonContent(appContext, card);
        } else {
            renderStepInstructionBox(appContext, card, status);
            if ("timer_running".equals(status)) {
                renderTimerRunningContent(appContext, card);
            } else if ("timer_finished".equals(status)) {
                renderTimerFinishedContent(appContext, card);
            } else if ("guided_views".equals(status)) {
                renderGuidedViewsContent(appContext, card, true);
            } else {
                // active_step
                String stepType = CallGuardState.stepType != null ? CallGuardState.stepType : "confirm";
                if ("timer".equals(stepType)) {
                    renderTimerReadyContent(appContext, card);
                } else if ("guided_views".equals(stepType)) {
                    renderGuidedViewsContent(appContext, card, false);
                } else {
                    renderConfirmContent(appContext, card);
                }
            }
            if (!CallGuardState.isPreview) {
                renderWhitelistedAppsSection(appContext, card);
            }
        }
    }

    private static void renderWhitelistedAppsSection(final Context appContext, LinearLayout parent) {
        final List<CallGuardState.WhitelistedApp> whitelist = CallGuardState.parseWhitelistedApps();
        if (whitelist.isEmpty()) return;

        LinearLayout section = new LinearLayout(appContext);
        section.setOrientation(LinearLayout.VERTICAL);
        section.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        LinearLayout.LayoutParams secP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        secP.topMargin = dp(appContext, 12);

        final LinearLayout listBox = new LinearLayout(appContext);
        listBox.setOrientation(LinearLayout.VERTICAL);
        listBox.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        listBox.setVisibility(whitelistedAppsExpanded ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams listP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        listP.topMargin = dp(appContext, 8);

        Button toggleBtn = createStyledButton(
            appContext,
            "برنامه‌های مجاز (وایت‌لیست · " + toPersianDigits(whitelist.size()) + ")",
            COLOR_INNER_BG,
            COLOR_INNER_BORDER,
            COLOR_TEXT_MUTED
        );
        toggleBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        toggleBtn.setMinimumHeight(dp(appContext, 40));
        toggleBtn.setPadding(dp(appContext, 12), dp(appContext, 8), dp(appContext, 12), dp(appContext, 8));
        toggleBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                whitelistedAppsExpanded = !whitelistedAppsExpanded;
                listBox.setVisibility(whitelistedAppsExpanded ? View.VISIBLE : View.GONE);
            }
        });
        section.addView(toggleBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        for (final CallGuardState.WhitelistedApp item : whitelist) {
            Button appBtn = createStyledButton(
                appContext,
                "باز کردن " + item.label,
                COLOR_INDIGO_SOFT_BG,
                COLOR_INDIGO_SOFT_BORDER,
                COLOR_TEXT_PRIMARY
            );
            appBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            appBtn.setMinimumHeight(dp(appContext, 40));
            appBtn.setPadding(dp(appContext, 12), dp(appContext, 8), dp(appContext, 12), dp(appContext, 8));
            appBtn.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    whitelistedAppsExpanded = false;
                    StayFocusedPlugin.launchWhitelistedAppFromCall(appContext, item.packageName);
                }
            });
            LinearLayout.LayoutParams btnP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            btnP.bottomMargin = dp(appContext, 6);
            listBox.addView(appBtn, btnP);
        }

        section.addView(listBox, listP);
        parent.addView(section, secP);
    }

    private static void renderRingingContent(
        final Context appContext,
        LinearLayout card,
        String title,
        int totalSteps
    ) {
        FrameLayout avatarCircle = new FrameLayout(appContext);
        GradientDrawable avatarBg = new GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            new int[] { Color.parseColor("#1a1c28"), COLOR_CARD_BG }
        );
        avatarBg.setShape(GradientDrawable.OVAL);
        avatarBg.setStroke(dp(appContext, 2), COLOR_INDIGO);
        avatarCircle.setBackground(avatarBg);
        IncomingCallActivity.PhoneHandsetIconView emblem =
            new IncomingCallActivity.PhoneHandsetIconView(appContext, Color.WHITE, false);
        avatarCircle.addView(emblem, new FrameLayout.LayoutParams(dp(appContext, 34), dp(appContext, 34), Gravity.CENTER));
        LinearLayout.LayoutParams avatarP = new LinearLayout.LayoutParams(dp(appContext, 76), dp(appContext, 76));
        avatarP.gravity = Gravity.CENTER_HORIZONTAL;
        avatarP.topMargin = dp(appContext, 6);
        avatarP.bottomMargin = dp(appContext, 14);
        card.addView(avatarCircle, avatarP);

        TextView callerName = new TextView(appContext);
        callerName.setText(IncomingCallActivity.CALLER_DISPLAY_NAME);
        callerName.setTextColor(COLOR_TEXT_PRIMARY);
        callerName.setTextSize(TypedValue.COMPLEX_UNIT_SP, 23);
        callerName.setTypeface(Typeface.DEFAULT_BOLD);
        callerName.setGravity(Gravity.CENTER);
        callerName.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        LinearLayout.LayoutParams callerP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        callerP.bottomMargin = dp(appContext, 6);
        card.addView(callerName, callerP);

        TextView stepInfo = new TextView(appContext);
        stepInfo.setText(title + "  •  " + toPersianDigits(totalSteps) + " مرحله برای انجام");
        stepInfo.setTextColor(COLOR_TEXT_MUTED);
        stepInfo.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        stepInfo.setGravity(Gravity.CENTER);
        stepInfo.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        LinearLayout.LayoutParams stepInfoP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        stepInfoP.bottomMargin = dp(appContext, 10);
        card.addView(stepInfo, stepInfoP);

        if (!CallGuardState.allowSnooze) {
            TextView noSnoozeNote = new TextView(appContext);
            noSnoozeNote.setText("غیرقابل تعویق");
            noSnoozeNote.setTextColor(COLOR_AMBER);
            noSnoozeNote.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            noSnoozeNote.setTypeface(Typeface.DEFAULT_BOLD);
            noSnoozeNote.setGravity(Gravity.CENTER);
            noSnoozeNote.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
            LinearLayout.LayoutParams noSnoozeP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            noSnoozeP.bottomMargin = dp(appContext, 14);
            card.addView(noSnoozeNote, noSnoozeP);
        }

        LinearLayout actionsRow = new LinearLayout(appContext);
        actionsRow.setOrientation(LinearLayout.HORIZONTAL);
        actionsRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        actionsRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams actionsRowP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        actionsRowP.topMargin = dp(appContext, 14);
        actionsRowP.bottomMargin = dp(appContext, 4);

        LinearLayout answerCol = new LinearLayout(appContext);
        answerCol.setOrientation(LinearLayout.VERTICAL);
        answerCol.setGravity(Gravity.CENTER_HORIZONTAL);

        FrameLayout answerCircle = new FrameLayout(appContext);
        GradientDrawable ansBg = new GradientDrawable();
        ansBg.setShape(GradientDrawable.OVAL);
        ansBg.setColor(COLOR_EMERALD);
        answerCircle.setBackground(ansBg);
        answerCircle.setClickable(true);
        answerCircle.setFocusable(true);
        answerCircle.setContentDescription("پاسخ به تماس");
        IncomingCallActivity.PhoneHandsetIconView ansIcon =
            new IncomingCallActivity.PhoneHandsetIconView(appContext, Color.WHITE, false);
        answerCircle.addView(ansIcon, new FrameLayout.LayoutParams(dp(appContext, 28), dp(appContext, 28), Gravity.CENTER));
        answerCircle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleAnswerClick(appContext);
            }
        });
        answerCol.addView(answerCircle, new LinearLayout.LayoutParams(dp(appContext, 64), dp(appContext, 64)));

        TextView answerLbl = new TextView(appContext);
        answerLbl.setText("پاسخ");
        answerLbl.setTextColor(COLOR_TEXT_PRIMARY);
        answerLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        answerLbl.setTypeface(Typeface.DEFAULT_BOLD);
        answerLbl.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams ansLblP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        ansLblP.topMargin = dp(appContext, 8);
        answerCol.addView(answerLbl, ansLblP);

        actionsRow.addView(answerCol, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        if (CallGuardState.allowSnooze && !CallGuardState.isPreview) {
            View gap = new View(appContext);
            actionsRow.addView(gap, new LinearLayout.LayoutParams(dp(appContext, 36), dp(appContext, 1)));

            final int snoozeMins = Math.max(1, CallGuardState.snoozeMinutes);
            final int maxDaily = CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals);
            final int nextAttempt = Math.max(0, CallGuardState.snoozeCountToday) + 1;
            final boolean isFinalAttempt = nextAttempt >= maxDaily;

            LinearLayout snoozeCol = new LinearLayout(appContext);
            snoozeCol.setOrientation(LinearLayout.VERTICAL);
            snoozeCol.setGravity(Gravity.CENTER_HORIZONTAL);

            FrameLayout snoozeCircle = new FrameLayout(appContext);
            GradientDrawable snBg = new GradientDrawable();
            snBg.setShape(GradientDrawable.OVAL);
            snBg.setColor(isFinalAttempt ? COLOR_ROSE_DARK_BG : Color.parseColor("#21180a"));
            snBg.setStroke(dp(appContext, 1), isFinalAttempt ? COLOR_ROSE_BORDER : COLOR_AMBER_BORDER);
            snoozeCircle.setBackground(snBg);
            snoozeCircle.setClickable(true);
            snoozeCircle.setFocusable(true);
            snoozeCircle.setContentDescription(isFinalAttempt ? "لغو امروز و ثبت علت" : "تعویق تماس");
            if (isFinalAttempt) {
                IncomingCallActivity.PhoneHandsetIconView hangupIcon =
                    new IncomingCallActivity.PhoneHandsetIconView(appContext, COLOR_ROSE_LIGHT, false);
                hangupIcon.setRotation(135f);
                snoozeCircle.addView(hangupIcon, new FrameLayout.LayoutParams(dp(appContext, 24), dp(appContext, 24), Gravity.CENTER));
            } else {
                IncomingCallActivity.ClockIconView snoozeIcon =
                    new IncomingCallActivity.ClockIconView(appContext, COLOR_AMBER);
                snoozeCircle.addView(snoozeIcon, new FrameLayout.LayoutParams(dp(appContext, 24), dp(appContext, 24), Gravity.CENTER));
            }
            snoozeCircle.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    handleSnoozeClick(appContext, snoozeMins);
                }
            });
            snoozeCol.addView(snoozeCircle, new LinearLayout.LayoutParams(dp(appContext, 58), dp(appContext, 58)));

            TextView snoozeLbl = new TextView(appContext);
            String labelText = isFinalAttempt
                ? "لغو امروز ("
                    + toPersianDigits(nextAttempt)
                    + "/"
                    + toPersianDigits(maxDaily)
                    + " · ثبت علت)"
                : "تعویق "
                    + toPersianDigits(snoozeMins)
                    + "د ("
                    + toPersianDigits(nextAttempt)
                    + "/"
                    + toPersianDigits(maxDaily)
                    + ")";
            snoozeLbl.setText(labelText);
            snoozeLbl.setTextColor(isFinalAttempt ? COLOR_ROSE_LIGHT : COLOR_AMBER);
            snoozeLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            snoozeLbl.setTypeface(Typeface.DEFAULT_BOLD);
            snoozeLbl.setGravity(Gravity.CENTER);
            snoozeLbl.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
            snoozeLbl.setMaxWidth(dp(appContext, 145));
            LinearLayout.LayoutParams snLblP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            snLblP.topMargin = dp(appContext, 8);
            snoozeCol.addView(snoozeLbl, snLblP);

            actionsRow.addView(snoozeCol, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ));
        }

        card.addView(actionsRow, actionsRowP);
    }

    private static void renderStepInstructionBox(Context appContext, LinearLayout card, String status) {
        LinearLayout box = new LinearLayout(appContext);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(appContext, 14);
        box.setPadding(pad, pad, pad, pad);

        GradientDrawable boxBg = new GradientDrawable();
        boxBg.setColor(COLOR_INNER_BG);
        boxBg.setCornerRadius(dp(appContext, 12));
        boxBg.setStroke(dp(appContext, 1), COLOR_INNER_BORDER);
        box.setBackground(boxBg);

        TextView label = new TextView(appContext);
        label.setText("دستورالعمل این مرحله:");
        label.setTextColor(COLOR_TEXT_MUTED);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        LinearLayout.LayoutParams lblP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        lblP.bottomMargin = dp(appContext, 6);
        box.addView(label, lblP);

        BoundedScrollView scroll = new BoundedScrollView(appContext, dp(appContext, 190));
        scroll.setVerticalScrollBarEnabled(true);
        TextView text = new TextView(appContext);
        String rawContent = CallGuardState.stepText != null && !CallGuardState.stepText.trim().isEmpty()
            ? CallGuardState.stepText.trim()
            : CallGuardState.activeBody;
        String content = rawContent != null ? rawContent : "";

        text.setTextColor(COLOR_TEXT_PRIMARY);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        text.setTypeface(Typeface.DEFAULT_BOLD);
        text.setLineSpacing(dp(appContext, 4), 1.2f);
        scroll.addView(text, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
        box.addView(scroll, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        String callId = CallGuardState.activeCallId != null ? CallGuardState.activeCallId : "";
        String stepKey = callId + ":" + CallGuardState.currentStepIndex;
        boolean shouldTypewrite = "active_step".equals(status)
            && !CallGuardState.hasStepAudio
            && !content.isEmpty();

        stepInstructionTextView = text;

        if (!shouldTypewrite) {
            stopTypewriterAnimation(true);
            text.setText(content);
        } else if (!stepKey.equals(lastAnimatedStepKey)) {
            stopTypewriterAnimation(true);
            lastAnimatedStepKey = stepKey;
            typewriterFullText = content;
            typewriterCharOffset = 0;
            typewriterActive = true;
            text.setText("\u200c");
            MAIN_HANDLER.postDelayed(TYPEWRITER_RUNNABLE, TYPEWRITER_INTERVAL_MS);
        } else if (typewriterActive && content.equals(typewriterFullText)) {
            int safeOffset = Math.min(typewriterCharOffset, content.length());
            text.setText(safeOffset > 0 ? content.substring(0, safeOffset) : "\u200c");
        } else {
            stopTypewriterAnimation(false);
            text.setText(content);
        }

        LinearLayout.LayoutParams boxP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        boxP.bottomMargin = dp(appContext, 14);
        card.addView(box, boxP);
    }

    private static void renderConfirmContent(final Context appContext, LinearLayout card) {
        boolean hasNext = CallGuardState.hasNextStep;
        String label = hasNext ? "تکمیل مرحله و مرحله بعد" : "تکمیل مرحله و پایان تماس";
        int bgColor = hasNext ? COLOR_INDIGO : COLOR_EMERALD;
        Button btn = createStyledButton(appContext, label, bgColor, 0, Color.WHITE);
        btn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleCompleteStepClick(appContext);
            }
        });
        card.addView(btn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
    }

    private static void renderTimerReadyContent(final Context appContext, LinearLayout card) {
        final int mins = Math.max(1, CallGuardState.durationMinutes);
        Button startBtn = createStyledButton(
            appContext,
            "شروع تایمر (" + toPersianDigits(mins) + " دقیقه)",
            COLOR_INDIGO,
            0,
            Color.WHITE
        );
        startBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleStartTimerClick(appContext, mins * 60, false);
            }
        });
        card.addView(startBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView hint = new TextView(appContext);
        hint.setText("تایمر داخلی مستقل است و با ساعت واقعی سیستم محاسبه می‌شود.");
        hint.setTextColor(COLOR_TEXT_MUTED);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        hint.setGravity(Gravity.CENTER);
        hint.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        LinearLayout.LayoutParams hintP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        hintP.topMargin = dp(appContext, 8);
        card.addView(hint, hintP);
    }

    private static void renderTimerRunningContent(final Context appContext, LinearLayout card) {
        LinearLayout timerBox = new LinearLayout(appContext);
        timerBox.setOrientation(LinearLayout.VERTICAL);
        timerBox.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = dp(appContext, 16);
        timerBox.setPadding(pad, pad, pad, pad);

        GradientDrawable tBg = new GradientDrawable();
        tBg.setColor(COLOR_INDIGO_SOFT_BG);
        tBg.setCornerRadius(dp(appContext, 12));
        tBg.setStroke(dp(appContext, 1), COLOR_INDIGO_SOFT_BORDER);
        timerBox.setBackground(tBg);

        TextView tLabel = new TextView(appContext);
        tLabel.setText("زمان باقیمانده مرحله");
        tLabel.setTextColor(COLOR_TEXT_MUTED);
        tLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tLabel.setGravity(Gravity.CENTER);
        timerBox.addView(tLabel);

        TextView clock = new TextView(appContext);
        clock.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        clock.setTextColor(COLOR_TEXT_PRIMARY);
        clock.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
        clock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        clock.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams clockP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        clockP.topMargin = dp(appContext, 6);
        clockP.bottomMargin = dp(appContext, 12);
        timerBox.addView(clock, clockP);

        FrameLayout track = new FrameLayout(appContext);
        track.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        GradientDrawable trackBg = new GradientDrawable();
        trackBg.setColor(COLOR_TRACK_BG);
        trackBg.setCornerRadius(dp(appContext, 4));
        track.setBackground(trackBg);

        View fill = new View(appContext);
        GradientDrawable fillBg = new GradientDrawable();
        fillBg.setColor(COLOR_INDIGO);
        fillBg.setCornerRadius(dp(appContext, 4));
        fill.setBackground(fillBg);
        track.addView(fill, new FrameLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout.LayoutParams trackP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(appContext, 8)
        );
        timerBox.addView(track, trackP);

        card.addView(timerBox, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        timerClockTextView = clock;
        timerProgressFillView = fill;
        timerProgressTrackView = track;

        if (!checkAndCompleteNativeTimerIfExpired(appContext)) {
            updateTimerViewsOnly();
            startTimerTicker(appContext);
        }
    }

    private static void renderTimerFinishedContent(final Context appContext, LinearLayout card) {
        TextView doneBanner = new TextView(appContext);
        doneBanner.setText(CallGuardState.hasNextStep
            ? "زمان این مرحله به پایان رسید! آیا می‌خواهید ادامه دهید یا به مرحله بعدی بروید؟"
            : "زمان این مرحله به پایان رسید! آیا می‌خواهید ادامه دهید یا تماس قطع شود؟");
        doneBanner.setTextColor(COLOR_EMERALD);
        doneBanner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        doneBanner.setTypeface(Typeface.DEFAULT_BOLD);
        doneBanner.setGravity(Gravity.CENTER);
        doneBanner.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        int bPad = dp(appContext, 12);
        doneBanner.setPadding(bPad, bPad, bPad, bPad);
        GradientDrawable doneBg = new GradientDrawable();
        doneBg.setColor(COLOR_EMERALD_SOFT_BG);
        doneBg.setCornerRadius(dp(appContext, 12));
        doneBg.setStroke(dp(appContext, 1), COLOR_EMERALD_SOFT_BORDER);
        doneBanner.setBackground(doneBg);

        LinearLayout.LayoutParams bannerP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        bannerP.bottomMargin = dp(appContext, 12);
        card.addView(doneBanner, bannerP);

        Button extendBtn = createStyledButton(
            appContext,
            "ادامه دادن (۵ دقیقه بیشتر)",
            COLOR_INDIGO_SOFT_BG,
            COLOR_INDIGO_SOFT_BORDER,
            COLOR_INDIGO
        );
        extendBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleStartTimerClick(appContext, 5 * 60, true);
            }
        });
        LinearLayout.LayoutParams extP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        extP.bottomMargin = dp(appContext, 10);
        card.addView(extendBtn, extP);

        String finishLabel = CallGuardState.hasNextStep ? "مرحله بعدی" : "پایان و قطع تماس";
        Button nextBtn = createStyledButton(appContext, finishLabel, COLOR_EMERALD, 0, Color.WHITE);
        nextBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleCompleteStepClick(appContext);
            }
        });
        card.addView(nextBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
    }

    private static void renderGuidedViewsContent(
        final Context appContext,
        LinearLayout card,
        boolean alreadyInGuidedMode
    ) {
        Button enterBtn = createStyledButton(
            appContext,
            "ورود به صفحات مجاز FocusFlow",
            COLOR_INDIGO,
            0,
            Color.WHITE
        );
        enterBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleEnterGuidedViewsClick(appContext);
            }
        });
        card.addView(enterBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView fallbackNote = new TextView(appContext);
        fallbackNote.setText("در صورت باز نشدن خودکار، از نوتیفیکیشن بالای صفحه وارد FocusFlow شوید");
        fallbackNote.setTextColor(COLOR_TEXT_MUTED);
        fallbackNote.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        fallbackNote.setGravity(Gravity.CENTER);
        fallbackNote.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        fallbackNote.setLineSpacing(dp(appContext, 3), 1.15f);
        LinearLayout.LayoutParams noteP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        noteP.topMargin = dp(appContext, 10);
        card.addView(fallbackNote, noteP);

        if (alreadyInGuidedMode) {
            String completeLabel = CallGuardState.hasNextStep
                ? "تکمیل مرحله و مرحله بعد"
                : "تکمیل مرحله و پایان تماس";
            Button finishBtn = createStyledButton(
                appContext,
                completeLabel,
                COLOR_EMERALD_SOFT_BG,
                COLOR_EMERALD_SOFT_BORDER,
                COLOR_EMERALD
            );
            finishBtn.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    handleCompleteStepClick(appContext);
                }
            });
            LinearLayout.LayoutParams finP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            finP.topMargin = dp(appContext, 10);
            card.addView(finishBtn, finP);
        }
    }

    private static void renderDismissReasonContent(final Context appContext, LinearLayout card) {
        int maxDaily = CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals);

        BoundedScrollView scroll = new BoundedScrollView(appContext, dp(appContext, 420));
        scroll.setVerticalScrollBarEnabled(true);

        LinearLayout inner = new LinearLayout(appContext);
        inner.setOrientation(LinearLayout.VERTICAL);
        inner.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        TextView banner = new TextView(appContext);
        banner.setText(
            "آخرین فرصت تعویق ("
                + toPersianDigits(maxDaily)
                + "/"
                + toPersianDigits(maxDaily)
                + ") — زنگ کاملاً قطع شد. علت لغو امروز را در حداقل ۳ خط غیرخالی بنویسید."
        );
        banner.setTextColor(COLOR_ROSE_LIGHT);
        banner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        banner.setTypeface(Typeface.DEFAULT_BOLD);
        banner.setLineSpacing(dp(appContext, 3), 1.2f);
        banner.setPadding(dp(appContext, 12), dp(appContext, 10), dp(appContext, 12), dp(appContext, 10));
        GradientDrawable bannerBg = new GradientDrawable();
        bannerBg.setColor(COLOR_ROSE_SOFT_BG);
        bannerBg.setCornerRadius(dp(appContext, 10));
        bannerBg.setStroke(dp(appContext, 1), COLOR_ROSE_BORDER);
        banner.setBackground(bannerBg);
        LinearLayout.LayoutParams bannerP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        bannerP.bottomMargin = dp(appContext, 10);
        inner.addView(banner, bannerP);

        final TextView counterView = new TextView(appContext);
        counterView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        counterView.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams counterP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        counterP.bottomMargin = dp(appContext, 6);
        inner.addView(counterView, counterP);

        final EditText reasonInput = new EditText(appContext);
        reasonInput.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        reasonInput.setTextDirection(View.TEXT_DIRECTION_RTL);
        reasonInput.setGravity(Gravity.TOP | Gravity.START);
        reasonInput.setTextColor(COLOR_TEXT_PRIMARY);
        reasonInput.setHintTextColor(COLOR_TEXT_MUTED);
        reasonInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        reasonInput.setLineSpacing(dp(appContext, 4), 1.2f);
        reasonInput.setMinLines(4);
        reasonInput.setMaxLines(7);
        reasonInput.setSingleLine(false);
        reasonInput.setHorizontallyScrolling(false);
        reasonInput.setInputType(
            InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        );
        reasonInput.setHint("خط اول: وضعیت الان\nخط دوم: مانع واقعی انجام تماس\nخط سوم: زمان جبران امروز");
        reasonInput.setPadding(dp(appContext, 12), dp(appContext, 10), dp(appContext, 12), dp(appContext, 10));

        GradientDrawable inputBg = new GradientDrawable();
        inputBg.setColor(COLOR_INPUT_BG);
        inputBg.setCornerRadius(dp(appContext, 12));
        inputBg.setStroke(dp(appContext, 1), COLOR_INPUT_BORDER);
        reasonInput.setBackground(inputBg);

        if (CallGuardState.draftDismissReason != null && !CallGuardState.draftDismissReason.isEmpty()) {
            reasonInput.setText(CallGuardState.draftDismissReason);
            reasonInput.setSelection(reasonInput.getText().length());
        }

        LinearLayout.LayoutParams inputP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        inputP.bottomMargin = dp(appContext, 8);
        inner.addView(reasonInput, inputP);

        final TextView errorView = new TextView(appContext);
        errorView.setTextColor(COLOR_ROSE_LIGHT);
        errorView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        errorView.setTypeface(Typeface.DEFAULT_BOLD);
        errorView.setVisibility(View.GONE);
        errorView.setPadding(dp(appContext, 10), dp(appContext, 8), dp(appContext, 10), dp(appContext, 8));
        GradientDrawable errBg = new GradientDrawable();
        errBg.setColor(COLOR_ROSE_SOFT_BG);
        errBg.setCornerRadius(dp(appContext, 8));
        errBg.setStroke(dp(appContext, 1), COLOR_ROSE_BORDER);
        errorView.setBackground(errBg);
        LinearLayout.LayoutParams errP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        errP.bottomMargin = dp(appContext, 10);
        inner.addView(errorView, errP);

        final Runnable updateCounter = new Runnable() {
            @Override
            public void run() {
                String txt = reasonInput.getText() != null ? reasonInput.getText().toString() : "";
                int validLines = CallGuardState.countValidDismissLines(txt);
                boolean isValid = CallGuardState.validateDismissReason(txt) == null;
                counterView.setText(
                    "خطوط معتبر: "
                        + toPersianDigits(validLines)
                        + " از ۳ خط الزامی (پیشنهادی ۳ تا ۵ خط)"
                );
                counterView.setTextColor(isValid ? COLOR_EMERALD : COLOR_AMBER);
            }
        };
        updateCounter.run();

        reasonInput.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable s) {
                CallGuardState.draftDismissReason = s != null ? s.toString() : "";
                errorView.setVisibility(View.GONE);
                updateCounter.run();
            }
        });

        Button backToStepBtn = createStyledButton(
            appContext,
            "منصرف شدم، انجام می‌دهم",
            COLOR_EMERALD,
            0,
            Color.WHITE
        );
        backToStepBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                hideSoftKeyboard(appContext, reasonInput);
                handleCancelDismissReasonClick(appContext);
            }
        });
        LinearLayout.LayoutParams backP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        backP.bottomMargin = dp(appContext, 8);
        inner.addView(backToStepBtn, backP);

        Button submitBtn = createStyledButton(
            appContext,
            "ثبت علت و لغو برای امروز",
            COLOR_ROSE,
            0,
            Color.WHITE
        );
        submitBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String text = reasonInput.getText() != null ? reasonInput.getText().toString() : "";
                String err = CallGuardState.validateDismissReason(text);
                if (err != null) {
                    errorView.setText(err);
                    errorView.setVisibility(View.VISIBLE);
                    return;
                }
                hideSoftKeyboard(appContext, reasonInput);
                handleSubmitDismissReasonClick(appContext, text.trim());
            }
        });
        inner.addView(submitBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        scroll.addView(inner, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
        card.addView(scroll, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        reasonInput.post(new Runnable() {
            @Override
            public void run() {
                if (overlayView == null || !overlayView.isAttachedToWindow()) return;
                reasonInput.requestFocus();
                try {
                    InputMethodManager imm = (InputMethodManager) appContext.getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) {
                        imm.showSoftInput(reasonInput, InputMethodManager.SHOW_IMPLICIT);
                    }
                } catch (Throwable ignored) {}
            }
        });
    }

    private static void hideSoftKeyboard(Context appContext, View view) {
        if (appContext == null || view == null) return;
        try {
            InputMethodManager imm = (InputMethodManager) appContext.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.hideSoftInputFromWindow(view.getWindowToken(), 0);
            }
        } catch (Throwable ignored) {}
    }

    private static void handleAnswerClick(Context appContext) {
        CallRingtoneController.stop(appContext);
        notifyServiceStopRinging(appContext);

        CallGuardState.activeStepStatus = "active_step";
        CallGuardState.persist(appContext);

        try {
            JSONObject action = new JSONObject();
            action.put("type", "answer");
            action.put("callId", CallGuardState.activeCallId);
            action.put("stepIndex", CallGuardState.currentStepIndex);
            action.put("dateStr", CallGuardState.dateStr);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        renderOverlayContentOnMainThread(appContext);
    }

    private static void handleSnoozeClick(Context appContext, int snoozeMins) {
        if (!CallGuardState.allowSnooze || CallGuardState.isPreview) return;

        CallRingtoneController.stop(appContext);
        int maxDaily = CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals);
        int nextAttempt = Math.max(0, CallGuardState.snoozeCountToday) + 1;

        if (nextAttempt >= maxDaily) {
            CallGuardState.activeStepStatus = "dismiss_reason";
            CallGuardState.draftDismissReason = "";
            CallGuardState.persist(appContext);
            notifyServiceStopRinging(appContext);

            try {
                JSONObject action = new JSONObject();
                action.put("type", "enter_dismiss_reason");
                action.put("callId", CallGuardState.activeCallId);
                action.put("dateStr", CallGuardState.dateStr);
                StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
            } catch (Throwable ignored) {}

            renderOverlayContentOnMainThread(appContext);
            return;
        }

        CallGuardState.snoozeCountToday = nextAttempt;
        CallGuardState.persist(appContext);
        long snoozedUntil = System.currentTimeMillis() + Math.max(1, snoozeMins) * 60_000L;

        try {
            JSONObject action = new JSONObject();
            action.put("type", "snooze");
            action.put("callId", CallGuardState.activeCallId);
            action.put("snoozeMinutes", snoozeMins);
            action.put("snoozedUntil", snoozedUntil);
            action.put("snoozeCount", nextAttempt);
            action.put("dateStr", CallGuardState.dateStr);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        CallAlarmScheduler.scheduleNativeSnoozeAlarm(appContext, snoozedUntil);
        CallGuardState.clearLock(appContext);
        resetTypewriterMemory();
        hideOverlayOnMainThread(appContext);
        MainActivity.syncWindowFlagsForActiveActivity();
        stopCallServiceCleanly(appContext);
    }

    private static void handleCancelDismissReasonClick(Context appContext) {
        CallRingtoneController.stop(appContext);
        CallGuardState.activeStepStatus = "active_step";
        CallGuardState.draftDismissReason = "";
        CallGuardState.persist(appContext);

        try {
            JSONObject action = new JSONObject();
            action.put("type", "cancel_dismiss_reason");
            action.put("callId", CallGuardState.activeCallId);
            action.put("dateStr", CallGuardState.dateStr);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        renderOverlayContentOnMainThread(appContext);
    }

    private static void handleSubmitDismissReasonClick(Context appContext, String reason) {
        CallRingtoneController.stop(appContext);
        int maxDaily = CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals);
        int finalCount = Math.max(maxDaily, Math.max(0, CallGuardState.snoozeCountToday) + 1);

        try {
            JSONObject action = new JSONObject();
            action.put("type", "submit_dismiss_reason");
            action.put("callId", CallGuardState.activeCallId);
            action.put("dateStr", CallGuardState.dateStr);
            action.put("snoozeCount", finalCount);
            action.put("reason", reason);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        CallGuardState.clearLock(appContext);
        resetTypewriterMemory();
        hideOverlayOnMainThread(appContext);
        MainActivity.syncWindowFlagsForActiveActivity();
        stopCallServiceCleanly(appContext);
    }

    private static void handleStartTimerClick(Context appContext, int targetSec, boolean isExtend) {
        int safeTarget = Math.max(1, targetSec);
        long nowWall = System.currentTimeMillis();
        long nowRt = SystemClock.elapsedRealtime();

        CallGuardState.timerTargetSec = safeTarget;
        CallGuardState.timerStartedAt = nowWall;
        CallGuardState.timerElapsedRealtimeAtStart = nowRt;
        CallGuardState.timerBaselineElapsedSec = 0;
        CallGuardState.timerElapsedSec = 0;
        CallGuardState.activeStepStatus = "timer_running";
        CallGuardState.persist(appContext);

        try {
            JSONObject action = new JSONObject();
            action.put("type", isExtend ? "extend_timer" : "start_timer");
            action.put("callId", CallGuardState.activeCallId);
            action.put("stepIndex", CallGuardState.currentStepIndex);
            action.put("dateStr", CallGuardState.dateStr);
            action.put("timerTargetSec", safeTarget);
            action.put("timerStartedAt", nowWall);
            action.put("timerElapsedRealtimeAtStart", nowRt);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        renderOverlayContentOnMainThread(appContext);
    }

    private static void handleEnterGuidedViewsClick(Context appContext) {
        CallGuardState.activeStepStatus = "guided_views";
        CallGuardState.guidedViewsTransitionUntilMs = SystemClock.elapsedRealtime() + 3500L;
        CallGuardState.persist(appContext);

        try {
            JSONObject action = new JSONObject();
            action.put("type", "enter_guided_views");
            action.put("callId", CallGuardState.activeCallId);
            action.put("stepIndex", CallGuardState.currentStepIndex);
            action.put("dateStr", CallGuardState.dateStr);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        // CRITICAL: remove focusable overlay BEFORE launching MainActivity so window focus isn't stolen
        hideOverlayOnMainThread(appContext);
        bringMainActivityToFront(appContext);
    }

    private static void handleCompleteStepClick(Context appContext) {
        CallRingtoneController.stop(appContext);

        String completedCallId = CallGuardState.activeCallId;
        int completedStepIndex = CallGuardState.currentStepIndex;
        String completedDateStr = CallGuardState.dateStr;
        boolean hadNext = CallGuardState.hasNextStep;

        try {
            JSONObject action = new JSONObject();
            action.put("type", "complete_step");
            action.put("callId", completedCallId);
            action.put("stepIndex", completedStepIndex);
            action.put("dateStr", completedDateStr);
            StayFocusedPlugin.emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        if (!hadNext) {
            CallGuardState.clearLock(appContext);
            resetTypewriterMemory();
            hideOverlayOnMainThread(appContext);
            MainActivity.syncWindowFlagsForActiveActivity();
            stopCallServiceCleanly(appContext);
            return;
        }

        if (CallGuardState.advanceToNextStepFromStepsJson(appContext)) {
            renderOverlayContentOnMainThread(appContext);
        }
    }

    private static void notifyServiceStopRinging(Context appContext) {
        if (!StayFocusedCallService.isRunning()) return;
        try {
            Intent stopRingingIntent = new Intent(appContext, StayFocusedCallService.class);
            stopRingingIntent.setAction(StayFocusedCallService.ACTION_STOP_RINGING);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appContext.startForegroundService(stopRingingIntent);
            } else {
                appContext.startService(stopRingingIntent);
            }
        } catch (Throwable ignored) {}
    }

    private static void stopCallServiceCleanly(Context appContext) {
        StayFocusedCallService.cancelAllCallNotifications(appContext);
        try {
            Intent stopIntent = new Intent(appContext, StayFocusedCallService.class);
            stopIntent.setAction(StayFocusedCallService.ACTION_STOP);
            if (StayFocusedCallService.isRunning()) {
                appContext.startService(stopIntent);
            } else {
                appContext.stopService(stopIntent);
            }
        } catch (Throwable ignored) {
            try {
                appContext.stopService(new Intent(appContext, StayFocusedCallService.class));
            } catch (Throwable ignored2) {}
        }
    }

    private static void startTimerTicker(Context appContext) {
        timerContext = appContext.getApplicationContext();
        timerTickerActive = true;
        MAIN_HANDLER.removeCallbacks(TIMER_TICK_RUNNABLE);
        MAIN_HANDLER.postDelayed(TIMER_TICK_RUNNABLE, TIMER_TICK_INTERVAL_MS);
    }

    private static void stopTimerTicker() {
        timerTickerActive = false;
        MAIN_HANDLER.removeCallbacks(TIMER_TICK_RUNNABLE);
    }

    private static void updateTimerViewsOnly() {
        final TextView clock = timerClockTextView;
        final View fill = timerProgressFillView;
        final FrameLayout track = timerProgressTrackView;
        if (clock == null) return;

        int target = Math.max(1, CallGuardState.timerTargetSec);
        int remaining = computeRemainingSecondsNative();
        clock.setText(formatTimerClock(remaining));

        if (fill != null && track != null) {
            final float ratio = Math.min(1f, Math.max(0f, (float) (target - remaining) / (float) target));
            int width = track.getWidth();
            if (width > 0) {
                ViewGroup.LayoutParams lp = fill.getLayoutParams();
                int nextW = Math.round(width * ratio);
                if (lp.width != nextW) {
                    lp.width = nextW;
                    fill.setLayoutParams(lp);
                }
            } else {
                track.post(new Runnable() {
                    @Override
                    public void run() {
                        int w = track.getWidth();
                        if (w > 0 && fill.getParent() == track) {
                            ViewGroup.LayoutParams lp = fill.getLayoutParams();
                            lp.width = Math.round(w * ratio);
                            fill.setLayoutParams(lp);
                        }
                    }
                });
            }
        }
    }

    private static Button createStyledButton(
        Context context,
        String label,
        int bgColor,
        int strokeColor,
        int textColor
    ) {
        Button btn = new Button(context);
        btn.setText(label);
        btn.setTextColor(textColor);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setAllCaps(false);
        btn.setGravity(Gravity.CENTER);
        btn.setMinimumHeight(dp(context, 48));
        btn.setPadding(dp(context, 18), dp(context, 12), dp(context, 18), dp(context, 12));

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(context, 12));
        if (strokeColor != 0) {
            bg.setStroke(dp(context, 1), strokeColor);
        }
        btn.setBackground(bg);
        return btn;
    }

    public static String toPersianDigits(int value) {
        return toPersianDigits(String.valueOf(value));
    }

    public static String toPersianDigits(String input) {
        if (input == null || input.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(input.length());
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c >= '0' && c <= '9') {
                sb.append((char) ('\u06F0' + (c - '0')));
            } else if (c >= '\u0660' && c <= '\u0669') {
                sb.append((char) ('\u06F0' + (c - '\u0660')));
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    public static String formatTimerClock(int totalSeconds) {
        int safe = Math.max(0, totalSeconds);
        int mins = safe / 60;
        int secs = safe % 60;
        return toPersianDigits(String.format(Locale.US, "%02d:%02d", mins, secs));
    }

    private static boolean isBlockedHardwareKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_BACK
            || keyCode == KeyEvent.KEYCODE_HOME
            || keyCode == KeyEvent.KEYCODE_APP_SWITCH;
    }

    private static final class OverlayRootLayout extends FrameLayout {
        public OverlayRootLayout(Context context) {
            super(context);
        }

        @Override
        public boolean dispatchKeyEvent(KeyEvent event) {
            if (event != null && isBlockedHardwareKey(event.getKeyCode())) {
                return true;
            }
            return super.dispatchKeyEvent(event);
        }
    }

    private static final class BoundedScrollView extends ScrollView {
        private final int maxHeightPx;

        public BoundedScrollView(Context context, int maxHeightPx) {
            super(context);
            this.maxHeightPx = maxHeightPx;
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int boundedSpec = MeasureSpec.makeMeasureSpec(maxHeightPx, MeasureSpec.AT_MOST);
            super.onMeasure(widthMeasureSpec, boundedSpec);
        }
    }

    private static WindowManager getWindowManager(Context appContext) {
        if (cachedWindowManager != null) return cachedWindowManager;
        try {
            Object service = appContext.getSystemService(Context.WINDOW_SERVICE);
            if (service instanceof WindowManager) {
                cachedWindowManager = (WindowManager) service;
            }
        } catch (Throwable ignored) {}
        return cachedWindowManager;
    }

    public static boolean bringMainActivityToFront(Context context) {
        if (context == null) return false;
        Context appContext = context.getApplicationContext();

        Intent launchIntent = new Intent(appContext, MainActivity.class);
        launchIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
        );

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Bundle optionsBundle = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ActivityOptions opts = ActivityOptions.makeBasic();
            opts.setPendingIntentBackgroundActivityStartMode(
                ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
            );
            optionsBundle = opts.toBundle();
        }

        try {
            PendingIntent pendingIntent = PendingIntent.getActivity(
                appContext,
                1949,
                launchIntent,
                piFlags,
                optionsBundle
            );
            if (optionsBundle != null) {
                pendingIntent.send(appContext, 0, null, null, null, null, optionsBundle);
            } else {
                pendingIntent.send();
            }
            return true;
        } catch (Throwable err) {
            try {
                if (optionsBundle != null) {
                    appContext.startActivity(launchIntent, optionsBundle);
                } else {
                    appContext.startActivity(launchIntent);
                }
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }
    }

    private static void launchFallbackIncomingActivityRateLimited(Context appContext) {
        if (appContext == null
            || !CallGuardState.isCallLocked
            || CallGuardState.isPreview
            || CallGuardState.isMainUiVisible
            || CallGuardState.isIncomingCallActivityVisible
            || CallGuardState.isWhitelistBypassActive()
            || shouldAutoBringMainActivityToFront()) {
            return;
        }
        long nowRt = SystemClock.elapsedRealtime();
        if (nowRt - lastFallbackActivityLaunchMs < FALLBACK_ACTIVITY_COOLDOWN_MS) {
            return;
        }
        lastFallbackActivityLaunchMs = nowRt;
        IncomingCallActivity.launchFromBackground(appContext);
    }

    private static void runOnMainThread(Runnable runnable) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            runnable.run();
        } else {
            MAIN_HANDLER.post(runnable);
        }
    }

    private static int dp(Context context, int dpValue) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dpValue,
            context.getResources().getDisplayMetrics()
        ));
    }
}
