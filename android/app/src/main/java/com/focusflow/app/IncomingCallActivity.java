package com.focusflow.app;

import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.ActivityOptions;
import android.app.KeyguardManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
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
import java.lang.ref.WeakReference;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

public class IncomingCallActivity extends Activity {

    public static final String CALLER_DISPLAY_NAME = "آینده خوب";

    private static final long TIMER_TICK_INTERVAL_MS = 500L;
    private static final long TYPEWRITER_INTERVAL_MS = 34L;

    private static final int COLOR_BACKDROP = Color.parseColor("#0d0d0d");
    private static final int COLOR_TOP_GLOW = Color.parseColor("#181822");
    private static final int COLOR_CARD_BG = Color.parseColor("#111114");
    private static final int COLOR_CARD_BORDER = Color.argb(26, 255, 255, 255); // rgba(255,255,255,0.1)
    private static final int COLOR_INNER_BG = Color.argb(10, 255, 255, 255);
    private static final int COLOR_INNER_BORDER = Color.argb(22, 255, 255, 255);
    private static final int COLOR_INDIGO = Color.parseColor("#6366f1");
    private static final int COLOR_INDIGO_LIGHT = Color.parseColor("#a5b4fc");
    private static final int COLOR_EMERALD = Color.parseColor("#10b981");
    private static final int COLOR_AMBER = Color.parseColor("#f59e0b");
    private static final int COLOR_AMBER_DARK_BG = Color.parseColor("#21180a");
    private static final int COLOR_AMBER_BG = Color.argb(32, 245, 158, 11);
    private static final int COLOR_AMBER_BORDER = Color.argb(128, 245, 158, 11);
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

    private static volatile WeakReference<IncomingCallActivity> activeInstance = new WeakReference<>(null);

    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private FrameLayout rootLayout = null;
    private LinearLayout contentContainer = null;
    private TextView stepInstructionTextView = null;
    private TextView timerClockTextView = null;
    private View timerProgressFillView = null;
    private FrameLayout timerProgressTrackView = null;
    private ObjectAnimator avatarPulseAnimator = null;
    private String lastRenderedSnapshotKey = "";

    private boolean timerTickerActive = false;
    private boolean whitelistedAppsExpanded = false;
    private boolean typewriterActive = false;
    private String lastAnimatedStepKey = "";
    private String typewriterFullText = "";
    private int typewriterCharOffset = 0;

    private final Runnable typewriterRunnable = new Runnable() {
        @Override
        public void run() {
            if (!typewriterActive) return;
            TextView tv = stepInstructionTextView;
            if (isFinishing()
                || isDestroyed()
                || tv == null
                || !CallGuardState.isCallLocked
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
                uiHandler.removeCallbacks(this);
                CallDialogueBlipPlayer.scheduleIdleRelease();
            } else {
                uiHandler.postDelayed(this, TYPEWRITER_INTERVAL_MS);
            }
        }
    };

    private final Runnable timerTickRunnable = new Runnable() {
        @Override
        public void run() {
            if (!timerTickerActive) return;
            if (isFinishing()
                || isDestroyed()
                || !CallGuardState.isCallLocked
                || !"timer_running".equals(CallGuardState.activeStepStatus)) {
                stopTimerTicker();
                return;
            }

            Context appCtx = getApplicationContext();
            if (StayFocusedOverlayManager.checkAndCompleteNativeTimerIfExpired(appCtx)) {
                stopTimerTicker();
                renderCurrentState(true);
                return;
            }

            updateTimerViewsOnly();
            uiHandler.postDelayed(this, TIMER_TICK_INTERVAL_MS);
        }
    };

    public static boolean launchFromBackground(Context context) {
        if (context == null) return false;
        Context appContext = context.getApplicationContext();

        Intent intent = new Intent(appContext, IncomingCallActivity.class);
        intent.setAction("com.focusflow.app.ACTION_SHOW_INCOMING_CALL");
        intent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_NO_USER_ACTION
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
                1952,
                intent,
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
                    appContext.startActivity(intent, optionsBundle);
                } else {
                    appContext.startActivity(intent);
                }
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }
    }

    public static void syncOrFinishIfUnlocked(Context context) {
        if (context != null) {
            CallGuardState.restore(context.getApplicationContext());
        }
        refreshIfActive();
    }

    public static void refreshIfActive() {
        final IncomingCallActivity act = activeInstance.get();
        if (act == null || act.isFinishing() || act.isDestroyed()) return;
        try {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (act.isFinishing() || act.isDestroyed()) return;
                    if (!CallGuardState.isCallLocked || CallGuardState.isPreview) {
                        act.finishCleanly();
                    } else {
                        act.renderCurrentState(false);
                    }
                }
            });
        } catch (Throwable ignored) {}
    }

    public static void finishIfActive() {
        final IncomingCallActivity act = activeInstance.get();
        if (act == null || act.isFinishing() || act.isDestroyed()) return;
        try {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    act.finishCleanly();
                }
            });
        } catch (Throwable ignored) {}
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<>(this);
        CallGuardState.restore(getApplicationContext());

        if (!CallGuardState.isCallLocked || CallGuardState.isPreview) {
            finishCleanly();
            return;
        }

        applyLockscreenWakeFlags();
        applyDarkSystemBars();
        try {
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        } catch (Throwable ignored) {}
        buildRootScaffold();
        renderCurrentState(true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        activeInstance = new WeakReference<>(this);
        CallGuardState.restore(getApplicationContext());

        if (!CallGuardState.isCallLocked || CallGuardState.isPreview) {
            finishCleanly();
            return;
        }

        applyLockscreenWakeFlags();
        renderCurrentState(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeInstance = new WeakReference<>(this);
        CallGuardState.restore(getApplicationContext());

        if (!CallGuardState.isCallLocked || CallGuardState.isPreview) {
            CallGuardState.isIncomingCallActivityVisible = false;
            finishCleanly();
            return;
        }

        CallGuardState.isIncomingCallActivityVisible = true;
        CallGuardState.clearWhitelistBypass();
        StayFocusedOverlayManager.hideWhitelistReturnPill(getApplicationContext());
        StayFocusedOverlayManager.hideOverlay(getApplicationContext());
        renderCurrentState(false);
    }

    @Override
    protected void onPause() {
        CallGuardState.isIncomingCallActivityVisible = false;
        stopTimerTicker();
        stopTypewriterAnimation(true);
        stopAvatarPulse();
        super.onPause();
        Context appCtx = getApplicationContext();
        if (CallGuardState.isCallLocked
            && !CallGuardState.isPreview
            && CallGuardState.isWhitelistBypassActive()
            && !isChangingConfigurations()
            && !CallGuardState.isMainUiVisible) {
            StayFocusedOverlayManager.hideOverlay(appCtx);
            StayFocusedOverlayManager.showWhitelistReturnPill(appCtx);
        }
    }

    @Override
    protected void onStop() {
        CallGuardState.isIncomingCallActivityVisible = false;
        stopTimerTicker();
        stopTypewriterAnimation(true);
        stopAvatarPulse();
        super.onStop();
        Context appCtx = getApplicationContext();
        if (CallGuardState.isCallLocked
            && !CallGuardState.isPreview
            && !isChangingConfigurations()) {
            if (CallGuardState.isWhitelistBypassActive() && !CallGuardState.isMainUiVisible) {
                StayFocusedOverlayManager.hideOverlay(appCtx);
                StayFocusedOverlayManager.showWhitelistReturnPill(appCtx);
            } else if (!CallGuardState.isWhitelistBypassActive()
                && !isFinishing()
                && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs
                && !"guided_views".equals(CallGuardState.activeStepStatus)
                && !MainActivity.isDeviceKeyguardLocked(appCtx)) {
                StayFocusedOverlayManager.enforceIfLocked(appCtx);
            }
        }
    }

    @Override
    protected void onDestroy() {
        CallGuardState.isIncomingCallActivityVisible = false;
        stopTimerTicker();
        stopTypewriterAnimation(true);
        stopAvatarPulse();
        if (activeInstance.get() == this) {
            activeInstance = new WeakReference<>(null);
        }
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (CallGuardState.isCallLocked) {
            return;
        }
        super.onBackPressed();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (CallGuardState.isCallLocked && event != null && event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @SuppressWarnings("deprecation")
    private void applyLockscreenWakeFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        try {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            );
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    private void applyDarkSystemBars() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                getWindow().setStatusBarColor(COLOR_BACKDROP);
                getWindow().setNavigationBarColor(COLOR_BACKDROP);
            }
        } catch (Throwable ignored) {}
    }

    private void finishCleanly() {
        CallGuardState.isIncomingCallActivityVisible = false;
        stopTimerTicker();
        stopTypewriterAnimation(true);
        stopAvatarPulse();
        if (!isFinishing() && !isDestroyed()) {
            finish();
        }
    }

    private void buildRootScaffold() {
        FrameLayout root = new FrameLayout(this);
        root.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        GradientDrawable backdrop = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { COLOR_TOP_GLOW, COLOR_BACKDROP, COLOR_BACKDROP }
        );
        root.setBackground(backdrop);

        final int baseSide = dp(16);
        final int baseTop = dp(16);
        final int baseBottom = dp(18);
        root.setPadding(baseSide, baseTop, baseSide, baseBottom);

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
                        baseSide + insetLeft,
                        baseTop + insetTop,
                        baseSide + insetRight,
                        baseBottom + insetBottom
                    );
                    return insets;
                }
            });
        }

        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int maxW = Math.min(
            getResources().getDisplayMetrics().widthPixels - dp(24),
            dp(440)
        );
        FrameLayout.LayoutParams containerParams = new FrameLayout.LayoutParams(
            Math.max(dp(280), maxW),
            ViewGroup.LayoutParams.MATCH_PARENT,
            Gravity.CENTER_HORIZONTAL
        );
        container.setLayoutParams(containerParams);
        root.addView(container);

        rootLayout = root;
        contentContainer = container;
        setContentView(root);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
            root.requestApplyInsets();
        }
    }

    private String buildRenderSnapshotKey() {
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

    private void renderCurrentState(boolean force) {
        if (contentContainer == null) return;
        String snapshot = buildRenderSnapshotKey();
        if (!force && snapshot.equals(lastRenderedSnapshotKey)) {
            if ("timer_running".equals(CallGuardState.activeStepStatus) && !timerTickerActive) {
                if (!StayFocusedOverlayManager.checkAndCompleteNativeTimerIfExpired(getApplicationContext())) {
                    updateTimerViewsOnly();
                    startTimerTicker();
                }
            }
            return;
        }
        lastRenderedSnapshotKey = snapshot;

        stopTimerTicker();
        stopAvatarPulse();
        stepInstructionTextView = null;
        timerClockTextView = null;
        timerProgressFillView = null;
        timerProgressTrackView = null;
        contentContainer.removeAllViews();

        String status = CallGuardState.activeStepStatus != null ? CallGuardState.activeStepStatus : "";
        if (status.isEmpty()) {
            status = "ringing";
        }
        String title = CallGuardState.activeTitle != null && !CallGuardState.activeTitle.trim().isEmpty()
            ? CallGuardState.activeTitle.trim()
            : CallGuardState.DEFAULT_TITLE;
        int totalSteps = Math.max(1, CallGuardState.totalSteps);

        if ("ringing".equals(status)) {
            stopTypewriterAnimation(true);
            resetTypewriterMemory();
            renderXiaomiRingingScreen(title, totalSteps);
        } else if ("dismiss_reason".equals(status)) {
            stopTypewriterAnimation(true);
            renderDismissReasonCard(title, totalSteps);
        } else {
            renderActiveStepCard(status, title, totalSteps);
        }
    }

    private void renderXiaomiRingingScreen(String scenarioTitle, int totalSteps) {
        LinearLayout container = contentContainer;
        container.setGravity(Gravity.CENTER_HORIZONTAL);

        // Top subtle status pill
        TextView topPill = new TextView(this);
        topPill.setText("تماس صوتی ورودی • FocusFlow");
        topPill.setTextColor(COLOR_INDIGO_LIGHT);
        topPill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        topPill.setTypeface(Typeface.DEFAULT_BOLD);
        topPill.setGravity(Gravity.CENTER);
        topPill.setPadding(dp(16), dp(7), dp(16), dp(7));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(COLOR_INDIGO_SOFT_BG);
        pillBg.setCornerRadius(dp(999));
        pillBg.setStroke(dp(1), COLOR_INDIGO_SOFT_BORDER);
        topPill.setBackground(pillBg);
        LinearLayout.LayoutParams pillP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        pillP.topMargin = dp(20);
        container.addView(topPill, pillP);

        // Top flexible spacer
        View topSpacer = new View(this);
        container.addView(topSpacer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        ));

        // Caller center block
        LinearLayout callerBlock = new LinearLayout(this);
        callerBlock.setOrientation(LinearLayout.VERTICAL);
        callerBlock.setGravity(Gravity.CENTER_HORIZONTAL);

        // Outer pulsing ring + 92dp circular caller avatar
        FrameLayout avatarFrame = new FrameLayout(this);
        int outerSize = dp(116);
        int innerSize = dp(92);

        View pulseRing = new View(this);
        GradientDrawable ringBg = new GradientDrawable();
        ringBg.setShape(GradientDrawable.OVAL);
        ringBg.setColor(Color.argb(18, 99, 102, 241));
        ringBg.setStroke(dp(2), Color.argb(95, 16, 185, 129));
        pulseRing.setBackground(ringBg);
        FrameLayout.LayoutParams ringP = new FrameLayout.LayoutParams(outerSize, outerSize, Gravity.CENTER);
        avatarFrame.addView(pulseRing, ringP);

        FrameLayout avatarCircle = new FrameLayout(this);
        GradientDrawable avatarBg = new GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            new int[] { Color.parseColor("#1a1c28"), COLOR_CARD_BG }
        );
        avatarBg.setShape(GradientDrawable.OVAL);
        avatarBg.setStroke(dp(2), COLOR_INDIGO);
        avatarCircle.setBackground(avatarBg);
        PhoneHandsetIconView emblem = new PhoneHandsetIconView(this, Color.WHITE, false);
        avatarCircle.addView(emblem, new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER));
        avatarFrame.addView(avatarCircle, new FrameLayout.LayoutParams(innerSize, innerSize, Gravity.CENTER));

        startAvatarPulse(pulseRing);

        LinearLayout.LayoutParams avatarFrameP = new LinearLayout.LayoutParams(outerSize, outerSize);
        avatarFrameP.bottomMargin = dp(20);
        callerBlock.addView(avatarFrame, avatarFrameP);

        TextView callerName = new TextView(this);
        callerName.setText(CALLER_DISPLAY_NAME);
        callerName.setTextColor(COLOR_TEXT_PRIMARY);
        callerName.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        callerName.setTypeface(Typeface.DEFAULT_BOLD);
        callerName.setGravity(Gravity.CENTER);
        callerName.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        LinearLayout.LayoutParams nameP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        nameP.bottomMargin = dp(8);
        callerBlock.addView(callerName, nameP);

        TextView scenarioSubtitle = new TextView(this);
        scenarioSubtitle.setText(
            scenarioTitle + "  •  " + StayFocusedOverlayManager.toPersianDigits(totalSteps) + " مرحله برای انجام"
        );
        scenarioSubtitle.setTextColor(COLOR_TEXT_MUTED);
        scenarioSubtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        scenarioSubtitle.setGravity(Gravity.CENTER);
        scenarioSubtitle.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        scenarioSubtitle.setLineSpacing(dp(3), 1.15f);
        LinearLayout.LayoutParams subP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        subP.bottomMargin = dp(10);
        callerBlock.addView(scenarioSubtitle, subP);

        if (!CallGuardState.allowSnooze) {
            TextView noSnooze = new TextView(this);
            noSnooze.setText("غیرقابل تعویق");
            noSnooze.setTextColor(COLOR_AMBER);
            noSnooze.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            noSnooze.setTypeface(Typeface.DEFAULT_BOLD);
            noSnooze.setGravity(Gravity.CENTER);
            noSnooze.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
            callerBlock.addView(noSnooze, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ));
        }

        container.addView(callerBlock, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        // Bottom flexible spacer
        View bottomSpacer = new View(this);
        container.addView(bottomSpacer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1.2f
        ));

        // Bottom Xiaomi-style circular action row
        LinearLayout actionsRow = new LinearLayout(this);
        actionsRow.setOrientation(LinearLayout.HORIZONTAL);
        actionsRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        actionsRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams actionsRowP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        actionsRowP.bottomMargin = dp(32);

        // Answer circle button (emerald, 72dp)
        LinearLayout answerCol = new LinearLayout(this);
        answerCol.setOrientation(LinearLayout.VERTICAL);
        answerCol.setGravity(Gravity.CENTER_HORIZONTAL);

        FrameLayout answerCircle = new FrameLayout(this);
        GradientDrawable ansBg = new GradientDrawable();
        ansBg.setShape(GradientDrawable.OVAL);
        ansBg.setColor(COLOR_EMERALD);
        answerCircle.setBackground(ansBg);
        answerCircle.setClickable(true);
        answerCircle.setFocusable(true);
        answerCircle.setContentDescription("پاسخ به تماس");
        PhoneHandsetIconView ansIcon = new PhoneHandsetIconView(this, Color.WHITE, false);
        answerCircle.addView(ansIcon, new FrameLayout.LayoutParams(dp(32), dp(32), Gravity.CENTER));
        answerCircle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleAnswerClick();
            }
        });
        answerCol.addView(answerCircle, new LinearLayout.LayoutParams(dp(72), dp(72)));

        TextView answerLbl = new TextView(this);
        answerLbl.setText("پاسخ");
        answerLbl.setTextColor(COLOR_TEXT_PRIMARY);
        answerLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        answerLbl.setTypeface(Typeface.DEFAULT_BOLD);
        answerLbl.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams ansLblP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        ansLblP.topMargin = dp(10);
        answerCol.addView(answerLbl, ansLblP);

        actionsRow.addView(answerCol, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        if (CallGuardState.allowSnooze && !CallGuardState.isPreview) {
            View gap = new View(this);
            actionsRow.addView(gap, new LinearLayout.LayoutParams(dp(48), dp(1)));

            final int snoozeMins = Math.max(1, CallGuardState.snoozeMinutes);
            final int maxDaily = CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals);
            final int nextAttempt = Math.max(0, CallGuardState.snoozeCountToday) + 1;
            final boolean isFinalAttempt = nextAttempt >= maxDaily;

            LinearLayout snoozeCol = new LinearLayout(this);
            snoozeCol.setOrientation(LinearLayout.VERTICAL);
            snoozeCol.setGravity(Gravity.CENTER_HORIZONTAL);

            FrameLayout snoozeCircle = new FrameLayout(this);
            GradientDrawable snBg = new GradientDrawable();
            snBg.setShape(GradientDrawable.OVAL);
            snBg.setColor(isFinalAttempt ? COLOR_ROSE_DARK_BG : COLOR_AMBER_DARK_BG);
            snBg.setStroke(dp(1), isFinalAttempt ? COLOR_ROSE_BORDER : COLOR_AMBER_BORDER);
            snoozeCircle.setBackground(snBg);
            snoozeCircle.setClickable(true);
            snoozeCircle.setFocusable(true);
            snoozeCircle.setContentDescription(isFinalAttempt ? "لغو امروز و ثبت علت" : "تعویق تماس");
            if (isFinalAttempt) {
                PhoneHandsetIconView hangupIcon = new PhoneHandsetIconView(this, COLOR_ROSE_LIGHT, false);
                hangupIcon.setRotation(135f);
                snoozeCircle.addView(hangupIcon, new FrameLayout.LayoutParams(dp(26), dp(26), Gravity.CENTER));
            } else {
                ClockIconView snoozeIcon = new ClockIconView(this, COLOR_AMBER);
                snoozeCircle.addView(snoozeIcon, new FrameLayout.LayoutParams(dp(26), dp(26), Gravity.CENTER));
            }
            snoozeCircle.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    handleSnoozeClick(snoozeMins);
                }
            });
            snoozeCol.addView(snoozeCircle, new LinearLayout.LayoutParams(dp(64), dp(64)));

            TextView snoozeLbl = new TextView(this);
            String labelText = isFinalAttempt
                ? "لغو امروز ("
                    + StayFocusedOverlayManager.toPersianDigits(nextAttempt)
                    + "/"
                    + StayFocusedOverlayManager.toPersianDigits(maxDaily)
                    + " · ثبت علت)"
                : "تعویق "
                    + StayFocusedOverlayManager.toPersianDigits(snoozeMins)
                    + "د ("
                    + StayFocusedOverlayManager.toPersianDigits(nextAttempt)
                    + "/"
                    + StayFocusedOverlayManager.toPersianDigits(maxDaily)
                    + ")";
            snoozeLbl.setText(labelText);
            snoozeLbl.setTextColor(isFinalAttempt ? COLOR_ROSE_LIGHT : COLOR_AMBER);
            snoozeLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            snoozeLbl.setTypeface(Typeface.DEFAULT_BOLD);
            snoozeLbl.setGravity(Gravity.CENTER);
            snoozeLbl.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
            snoozeLbl.setMaxWidth(dp(150));
            LinearLayout.LayoutParams snLblP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            snLblP.topMargin = dp(10);
            snoozeCol.addView(snoozeLbl, snLblP);

            actionsRow.addView(snoozeCol, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ));
        }

        container.addView(actionsRow, actionsRowP);

        if (!CallGuardState.isPreview) {
            renderWhitelistedAppsSection(container, true);
        }
    }

    private void renderActiveStepCard(String status, String title, int totalSteps) {
        LinearLayout container = contentContainer;
        container.setGravity(Gravity.CENTER);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(22);
        card.setPadding(pad, pad, pad, pad);

        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(COLOR_CARD_BG);
        cardBg.setCornerRadius(dp(16));
        cardBg.setStroke(dp(1), COLOR_CARD_BORDER);
        card.setBackground(cardBg);

        int currentStepNum = Math.min(totalSteps, Math.max(1, CallGuardState.currentStepIndex + 1));

        // Header Row
        LinearLayout headerRow = new LinearLayout(this);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);
        headerRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        LinearLayout.LayoutParams headerParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        headerParams.bottomMargin = dp(12);

        LinearLayout headerTextCol = new LinearLayout(this);
        headerTextCol.setOrientation(LinearLayout.VERTICAL);

        TextView badge = new TextView(this);
        badge.setText(CALLER_DISPLAY_NAME + " • قفل تماس فعال");
        badge.setTextColor(COLOR_INDIGO);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        headerTextCol.addView(badge);

        TextView titleView = new TextView(this);
        titleView.setText(title);
        titleView.setTextColor(COLOR_TEXT_PRIMARY);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams titleP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        titleP.topMargin = dp(2);
        headerTextCol.addView(titleView, titleP);
        headerRow.addView(headerTextCol, new LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            1f
        ));

        TextView stepCounter = new TextView(this);
        stepCounter.setText(
            "مرحله "
                + StayFocusedOverlayManager.toPersianDigits(currentStepNum)
                + " از "
                + StayFocusedOverlayManager.toPersianDigits(totalSteps)
        );
        stepCounter.setTextColor(COLOR_TEXT_MUTED);
        stepCounter.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        stepCounter.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        headerRow.addView(stepCounter);

        card.addView(headerRow, headerParams);

        // Divider
        View divider = new View(this);
        divider.setBackgroundColor(COLOR_CARD_BORDER);
        LinearLayout.LayoutParams divParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(1)
        );
        divParams.bottomMargin = dp(12);
        card.addView(divider, divParams);

        // Step Progress Strip
        LinearLayout progressStrip = new LinearLayout(this);
        progressStrip.setOrientation(LinearLayout.HORIZONTAL);
        progressStrip.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        LinearLayout.LayoutParams stripParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(6)
        );
        stripParams.bottomMargin = dp(16);
        int barCount = Math.min(12, totalSteps);
        int activeBarIdx = Math.min(barCount - 1, Math.max(0, CallGuardState.currentStepIndex));
        for (int i = 0; i < barCount; i++) {
            View seg = new View(this);
            GradientDrawable segBg = new GradientDrawable();
            segBg.setCornerRadius(dp(3));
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
                segP.setMarginEnd(dp(4));
            }
            progressStrip.addView(seg, segP);
        }
        card.addView(progressStrip, stripParams);

        renderStepInstructionBox(card, status);

        if ("timer_running".equals(status)) {
            renderTimerRunningContent(card);
        } else if ("timer_finished".equals(status)) {
            renderTimerFinishedContent(card);
        } else if ("guided_views".equals(status)) {
            renderGuidedViewsContent(card, true);
        } else {
            String stepType = CallGuardState.stepType != null ? CallGuardState.stepType : "confirm";
            if ("timer".equals(stepType)) {
                renderTimerReadyContent(card);
            } else if ("guided_views".equals(stepType)) {
                renderGuidedViewsContent(card, false);
            } else {
                renderConfirmContent(card);
            }
        }

        if (!CallGuardState.isPreview) {
            renderWhitelistedAppsSection(card, false);
        }

        container.addView(card, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
    }

    private void renderWhitelistedAppsSection(LinearLayout parent, boolean centeredCompact) {
        final List<CallGuardState.WhitelistedApp> whitelist = CallGuardState.parseWhitelistedApps();
        if (whitelist.isEmpty()) return;

        LinearLayout section = new LinearLayout(this);
        section.setOrientation(LinearLayout.VERTICAL);
        section.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        section.setGravity(centeredCompact ? Gravity.CENTER_HORIZONTAL : Gravity.NO_GRAVITY);
        LinearLayout.LayoutParams secP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        secP.topMargin = centeredCompact ? dp(4) : dp(12);
        if (centeredCompact) {
            secP.bottomMargin = dp(8);
        }

        final LinearLayout listBox = new LinearLayout(this);
        listBox.setOrientation(LinearLayout.VERTICAL);
        listBox.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        listBox.setVisibility(whitelistedAppsExpanded ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams listP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        listP.topMargin = dp(8);

        Button toggleBtn = createStyledButton(
            "برنامه‌های مجاز (وایت‌لیست · " + StayFocusedOverlayManager.toPersianDigits(whitelist.size()) + ")",
            COLOR_INNER_BG,
            COLOR_INNER_BORDER,
            COLOR_TEXT_MUTED
        );
        toggleBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        toggleBtn.setMinimumHeight(dp(40));
        toggleBtn.setPadding(dp(14), dp(8), dp(14), dp(8));
        toggleBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                whitelistedAppsExpanded = !whitelistedAppsExpanded;
                listBox.setVisibility(whitelistedAppsExpanded ? View.VISIBLE : View.GONE);
            }
        });
        section.addView(toggleBtn, new LinearLayout.LayoutParams(
            centeredCompact ? ViewGroup.LayoutParams.WRAP_CONTENT : ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        for (final CallGuardState.WhitelistedApp item : whitelist) {
            Button appBtn = createStyledButton(
                "باز کردن " + item.label,
                COLOR_INDIGO_SOFT_BG,
                COLOR_INDIGO_SOFT_BORDER,
                COLOR_TEXT_PRIMARY
            );
            appBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            appBtn.setMinimumHeight(dp(40));
            appBtn.setPadding(dp(12), dp(8), dp(12), dp(8));
            appBtn.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    handleWhitelistAppClick(item);
                }
            });
            LinearLayout.LayoutParams btnP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            btnP.bottomMargin = dp(6);
            listBox.addView(appBtn, btnP);
        }

        section.addView(listBox, listP);
        parent.addView(section, secP);
    }

    private void handleWhitelistAppClick(final CallGuardState.WhitelistedApp item) {
        if (item == null || CallGuardState.isPreview) return;
        whitelistedAppsExpanded = false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null && km.isKeyguardLocked()) {
                    km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                        @Override
                        public void onDismissSucceeded() {
                            launchWhitelistAppAndFinish(item);
                        }

                        @Override
                        public void onDismissError() {
                            launchWhitelistAppAndFinish(item);
                        }

                        @Override
                        public void onDismissCancelled() {
                            // Remain on call UI
                        }
                    });
                    return;
                }
            } catch (Throwable ignored) {}
        }

        launchWhitelistAppAndFinish(item);
    }

    private void launchWhitelistAppAndFinish(CallGuardState.WhitelistedApp item) {
        boolean launched = StayFocusedPlugin.launchWhitelistedAppFromCall(
            getApplicationContext(),
            item.packageName
        );
        if (launched) {
            finishCleanly();
        }
    }

    private void renderStepInstructionBox(LinearLayout card, String status) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(14);
        box.setPadding(pad, pad, pad, pad);

        GradientDrawable boxBg = new GradientDrawable();
        boxBg.setColor(COLOR_INNER_BG);
        boxBg.setCornerRadius(dp(12));
        boxBg.setStroke(dp(1), COLOR_INNER_BORDER);
        box.setBackground(boxBg);

        TextView label = new TextView(this);
        label.setText("دستورالعمل این مرحله:");
        label.setTextColor(COLOR_TEXT_MUTED);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        LinearLayout.LayoutParams lblP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        lblP.bottomMargin = dp(6);
        box.addView(label, lblP);

        BoundedScrollView scroll = new BoundedScrollView(this, dp(200));
        scroll.setVerticalScrollBarEnabled(true);
        TextView text = new TextView(this);
        String rawContent = CallGuardState.stepText != null && !CallGuardState.stepText.trim().isEmpty()
            ? CallGuardState.stepText.trim()
            : CallGuardState.activeBody;
        String content = rawContent != null ? rawContent : "";

        text.setTextColor(COLOR_TEXT_PRIMARY);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        text.setTypeface(Typeface.DEFAULT_BOLD);
        text.setLineSpacing(dp(4), 1.2f);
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
            uiHandler.postDelayed(typewriterRunnable, TYPEWRITER_INTERVAL_MS);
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
        boxP.bottomMargin = dp(14);
        card.addView(box, boxP);
    }

    private void renderConfirmContent(LinearLayout card) {
        boolean hasNext = CallGuardState.hasNextStep;
        String label = hasNext ? "تکمیل مرحله و مرحله بعد" : "تکمیل مرحله و پایان تماس";
        int bgColor = hasNext ? COLOR_INDIGO : COLOR_EMERALD;
        Button btn = createStyledButton(label, bgColor, 0, Color.WHITE);
        btn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleCompleteStepClick();
            }
        });
        card.addView(btn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
    }

    private void renderTimerReadyContent(LinearLayout card) {
        final int mins = Math.max(1, CallGuardState.durationMinutes);
        Button startBtn = createStyledButton(
            "شروع تایمر (" + StayFocusedOverlayManager.toPersianDigits(mins) + " دقیقه)",
            COLOR_INDIGO,
            0,
            Color.WHITE
        );
        startBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleStartTimerClick(mins * 60, false);
            }
        });
        card.addView(startBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView hint = new TextView(this);
        hint.setText("تایمر داخلی مستقل است و با ساعت واقعی سیستم محاسبه می‌شود.");
        hint.setTextColor(COLOR_TEXT_MUTED);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        hint.setGravity(Gravity.CENTER);
        hint.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        LinearLayout.LayoutParams hintP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        hintP.topMargin = dp(8);
        card.addView(hint, hintP);
    }

    private void renderTimerRunningContent(LinearLayout card) {
        LinearLayout timerBox = new LinearLayout(this);
        timerBox.setOrientation(LinearLayout.VERTICAL);
        timerBox.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = dp(16);
        timerBox.setPadding(pad, pad, pad, pad);

        GradientDrawable tBg = new GradientDrawable();
        tBg.setColor(COLOR_INDIGO_SOFT_BG);
        tBg.setCornerRadius(dp(12));
        tBg.setStroke(dp(1), COLOR_INDIGO_SOFT_BORDER);
        timerBox.setBackground(tBg);

        TextView tLabel = new TextView(this);
        tLabel.setText("زمان باقیمانده مرحله");
        tLabel.setTextColor(COLOR_TEXT_MUTED);
        tLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tLabel.setGravity(Gravity.CENTER);
        timerBox.addView(tLabel);

        TextView clock = new TextView(this);
        clock.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        clock.setTextColor(COLOR_TEXT_PRIMARY);
        clock.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
        clock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        clock.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams clockP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        clockP.topMargin = dp(6);
        clockP.bottomMargin = dp(12);
        timerBox.addView(clock, clockP);

        FrameLayout track = new FrameLayout(this);
        track.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        GradientDrawable trackBg = new GradientDrawable();
        trackBg.setColor(COLOR_TRACK_BG);
        trackBg.setCornerRadius(dp(4));
        track.setBackground(trackBg);

        View fill = new View(this);
        GradientDrawable fillBg = new GradientDrawable();
        fillBg.setColor(COLOR_INDIGO);
        fillBg.setCornerRadius(dp(4));
        fill.setBackground(fillBg);
        track.addView(fill, new FrameLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT));

        timerBox.addView(track, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(8)
        ));

        card.addView(timerBox, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        timerClockTextView = clock;
        timerProgressFillView = fill;
        timerProgressTrackView = track;

        if (StayFocusedOverlayManager.checkAndCompleteNativeTimerIfExpired(getApplicationContext())) {
            renderCurrentState(true);
        } else {
            updateTimerViewsOnly();
            startTimerTicker();
        }
    }

    private void renderTimerFinishedContent(LinearLayout card) {
        TextView doneBanner = new TextView(this);
        doneBanner.setText(CallGuardState.hasNextStep
            ? "زمان این مرحله به پایان رسید! آیا می‌خواهید ادامه دهید یا به مرحله بعدی بروید؟"
            : "زمان این مرحله به پایان رسید! آیا می‌خواهید ادامه دهید یا تماس قطع شود؟");
        doneBanner.setTextColor(COLOR_EMERALD);
        doneBanner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        doneBanner.setTypeface(Typeface.DEFAULT_BOLD);
        doneBanner.setGravity(Gravity.CENTER);
        doneBanner.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        int bPad = dp(12);
        doneBanner.setPadding(bPad, bPad, bPad, bPad);
        GradientDrawable doneBg = new GradientDrawable();
        doneBg.setColor(COLOR_EMERALD_SOFT_BG);
        doneBg.setCornerRadius(dp(12));
        doneBg.setStroke(dp(1), COLOR_EMERALD_SOFT_BORDER);
        doneBanner.setBackground(doneBg);

        LinearLayout.LayoutParams bannerP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        bannerP.bottomMargin = dp(12);
        card.addView(doneBanner, bannerP);

        Button extendBtn = createStyledButton(
            "ادامه دادن (۵ دقیقه بیشتر)",
            COLOR_INDIGO_SOFT_BG,
            COLOR_INDIGO_SOFT_BORDER,
            COLOR_INDIGO
        );
        extendBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleStartTimerClick(5 * 60, true);
            }
        });
        LinearLayout.LayoutParams extP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        extP.bottomMargin = dp(10);
        card.addView(extendBtn, extP);

        String finishLabel = CallGuardState.hasNextStep ? "مرحله بعدی" : "پایان و قطع تماس";
        Button nextBtn = createStyledButton(finishLabel, COLOR_EMERALD, 0, Color.WHITE);
        nextBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleCompleteStepClick();
            }
        });
        card.addView(nextBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
    }

    private void renderGuidedViewsContent(LinearLayout card, boolean alreadyInGuidedMode) {
        Button enterBtn = createStyledButton(
            "ورود به صفحات مجاز FocusFlow",
            COLOR_INDIGO,
            0,
            Color.WHITE
        );
        enterBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                handleEnterGuidedViewsClick();
            }
        });
        card.addView(enterBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        if (alreadyInGuidedMode) {
            String completeLabel = CallGuardState.hasNextStep
                ? "تکمیل مرحله و مرحله بعد"
                : "تکمیل مرحله و پایان تماس";
            Button finishBtn = createStyledButton(
                completeLabel,
                COLOR_EMERALD_SOFT_BG,
                COLOR_EMERALD_SOFT_BORDER,
                COLOR_EMERALD
            );
            finishBtn.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    handleCompleteStepClick();
                }
            });
            LinearLayout.LayoutParams finP = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            );
            finP.topMargin = dp(10);
            card.addView(finishBtn, finP);
        }
    }

    private void renderDismissReasonCard(String title, int totalSteps) {
        LinearLayout container = contentContainer;
        container.setGravity(Gravity.CENTER);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(true);

        LinearLayout scrollInner = new LinearLayout(this);
        scrollInner.setOrientation(LinearLayout.VERTICAL);
        scrollInner.setGravity(Gravity.CENTER);
        scrollInner.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(20);
        card.setPadding(pad, pad, pad, pad);

        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(COLOR_CARD_BG);
        cardBg.setCornerRadius(dp(16));
        cardBg.setStroke(dp(1), COLOR_ROSE_BORDER);
        card.setBackground(cardBg);

        int maxDaily = CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals);

        TextView badge = new TextView(this);
        badge.setText(
            "آخرین فرصت تعویق ("
                + StayFocusedOverlayManager.toPersianDigits(maxDaily)
                + "/"
                + StayFocusedOverlayManager.toPersianDigits(maxDaily)
                + ") — ثبت علت برای لغو امروز"
        );
        badge.setTextColor(COLOR_ROSE_LIGHT);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        card.addView(badge);

        TextView titleView = new TextView(this);
        titleView.setText(title + " • " + StayFocusedOverlayManager.toPersianDigits(totalSteps) + " مرحله");
        titleView.setTextColor(COLOR_TEXT_PRIMARY);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams titleP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        titleP.topMargin = dp(4);
        titleP.bottomMargin = dp(8);
        card.addView(titleView, titleP);

        TextView infoBox = new TextView(this);
        infoBox.setText("زنگ تماس کاملاً قطع شد. برای لغو فقط امروزِ این تماس، علت دقیق را در حداقل ۳ خط غیرخالی بنویسید تا در گزارش تحلیلی ثبت شود، یا به انجام مرحله برگردید.");
        infoBox.setTextColor(COLOR_TEXT_MUTED);
        infoBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        infoBox.setLineSpacing(dp(3), 1.2f);
        infoBox.setPadding(dp(12), dp(10), dp(12), dp(10));
        GradientDrawable infoBg = new GradientDrawable();
        infoBg.setColor(COLOR_ROSE_SOFT_BG);
        infoBg.setCornerRadius(dp(10));
        infoBg.setStroke(dp(1), COLOR_ROSE_BORDER);
        infoBox.setBackground(infoBg);
        LinearLayout.LayoutParams infoP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        infoP.bottomMargin = dp(12);
        card.addView(infoBox, infoP);

        final TextView counterView = new TextView(this);
        counterView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        counterView.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams counterP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        counterP.bottomMargin = dp(6);
        card.addView(counterView, counterP);

        final EditText reasonInput = new EditText(this);
        reasonInput.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        reasonInput.setTextDirection(View.TEXT_DIRECTION_RTL);
        reasonInput.setGravity(Gravity.TOP | Gravity.START);
        reasonInput.setTextColor(COLOR_TEXT_PRIMARY);
        reasonInput.setHintTextColor(COLOR_TEXT_MUTED);
        reasonInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        reasonInput.setLineSpacing(dp(4), 1.2f);
        reasonInput.setMinLines(4);
        reasonInput.setMaxLines(8);
        reasonInput.setSingleLine(false);
        reasonInput.setHorizontallyScrolling(false);
        reasonInput.setInputType(
            InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        );
        reasonInput.setHint("خط اول: الان دقیقاً در چه وضعیتی هستم؟\nخط دوم: چه مانعی اجازه انجام این تماس را نداد؟\nخط سوم: برنامه جایگزین یا زمان جبران امروز چیست؟");
        reasonInput.setPadding(dp(12), dp(12), dp(12), dp(12));

        GradientDrawable inputBg = new GradientDrawable();
        inputBg.setColor(COLOR_INPUT_BG);
        inputBg.setCornerRadius(dp(12));
        inputBg.setStroke(dp(1), COLOR_INPUT_BORDER);
        reasonInput.setBackground(inputBg);

        if (CallGuardState.draftDismissReason != null && !CallGuardState.draftDismissReason.isEmpty()) {
            reasonInput.setText(CallGuardState.draftDismissReason);
            reasonInput.setSelection(reasonInput.getText().length());
        }

        LinearLayout.LayoutParams inputP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        inputP.bottomMargin = dp(8);
        card.addView(reasonInput, inputP);

        final TextView errorView = new TextView(this);
        errorView.setTextColor(COLOR_ROSE_LIGHT);
        errorView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        errorView.setTypeface(Typeface.DEFAULT_BOLD);
        errorView.setVisibility(View.GONE);
        errorView.setPadding(dp(10), dp(8), dp(10), dp(8));
        GradientDrawable errBg = new GradientDrawable();
        errBg.setColor(COLOR_ROSE_SOFT_BG);
        errBg.setCornerRadius(dp(8));
        errBg.setStroke(dp(1), COLOR_ROSE_BORDER);
        errorView.setBackground(errBg);
        LinearLayout.LayoutParams errP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        errP.bottomMargin = dp(10);
        card.addView(errorView, errP);

        final Runnable updateCounter = new Runnable() {
            @Override
            public void run() {
                String txt = reasonInput.getText() != null ? reasonInput.getText().toString() : "";
                int validLines = CallGuardState.countValidDismissLines(txt);
                boolean isValid = CallGuardState.validateDismissReason(txt) == null;
                counterView.setText(
                    "خطوط معتبر: "
                        + StayFocusedOverlayManager.toPersianDigits(validLines)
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
            "منصرف شدم، انجام می‌دهم",
            COLOR_EMERALD,
            0,
            Color.WHITE
        );
        backToStepBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                hideSoftKeyboard(reasonInput);
                handleCancelDismissReasonClick();
            }
        });
        LinearLayout.LayoutParams backP = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        backP.topMargin = dp(4);
        backP.bottomMargin = dp(8);
        card.addView(backToStepBtn, backP);

        Button submitBtn = createStyledButton(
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
                hideSoftKeyboard(reasonInput);
                handleSubmitDismissReasonClick(text.trim());
            }
        });
        card.addView(submitBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        scrollInner.addView(card, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
        scroll.addView(scrollInner, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));
        container.addView(scroll, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        reasonInput.post(new Runnable() {
            @Override
            public void run() {
                if (isFinishing() || isDestroyed()) return;
                reasonInput.requestFocus();
                try {
                    InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) {
                        imm.showSoftInput(reasonInput, InputMethodManager.SHOW_IMPLICIT);
                    }
                } catch (Throwable ignored) {}
            }
        });
    }

    private void hideSoftKeyboard(View view) {
        if (view == null) return;
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.hideSoftInputFromWindow(view.getWindowToken(), 0);
            }
        } catch (Throwable ignored) {}
    }

    private void handleAnswerClick() {
        Context appContext = getApplicationContext();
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

        renderCurrentState(true);
    }

    private void handleSnoozeClick(int snoozeMins) {
        if (!CallGuardState.allowSnooze || CallGuardState.isPreview) return;
        Context appContext = getApplicationContext();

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

            renderCurrentState(true);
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
        StayFocusedOverlayManager.hideOverlay(appContext);
        MainActivity.syncWindowFlagsForActiveActivity();
        stopCallServiceCleanly(appContext);
        finishCleanly();
    }

    private void handleCancelDismissReasonClick() {
        Context appContext = getApplicationContext();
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

        renderCurrentState(true);
    }

    private void handleSubmitDismissReasonClick(String reason) {
        Context appContext = getApplicationContext();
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
        StayFocusedOverlayManager.hideOverlay(appContext);
        MainActivity.syncWindowFlagsForActiveActivity();
        stopCallServiceCleanly(appContext);
        finishCleanly();
    }

    private void handleStartTimerClick(int targetSec, boolean isExtend) {
        Context appContext = getApplicationContext();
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

        renderCurrentState(true);
    }

    private void handleEnterGuidedViewsClick() {
        final Context appContext = getApplicationContext();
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

        StayFocusedOverlayManager.hideOverlay(appContext);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null && km.isKeyguardLocked()) {
                    km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                        @Override
                        public void onDismissSucceeded() {
                            launchMainActivityAndFinish();
                        }

                        @Override
                        public void onDismissError() {
                            launchMainActivityAndFinish();
                        }

                        @Override
                        public void onDismissCancelled() {
                            CallGuardState.guidedViewsTransitionUntilMs = 0L;
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    renderCurrentState(true);
                                }
                            });
                        }
                    });
                    return;
                }
            } catch (Throwable ignored) {}
        }

        launchMainActivityAndFinish();
    }

    private void launchMainActivityAndFinish() {
        Context appContext = getApplicationContext();
        CallGuardState.guidedViewsTransitionUntilMs = SystemClock.elapsedRealtime() + 3500L;
        StayFocusedOverlayManager.hideOverlay(appContext);
        StayFocusedOverlayManager.bringMainActivityToFront(appContext);
        finishCleanly();
    }

    private void handleCompleteStepClick() {
        Context appContext = getApplicationContext();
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
            StayFocusedOverlayManager.hideOverlay(appContext);
            MainActivity.syncWindowFlagsForActiveActivity();
            stopCallServiceCleanly(appContext);
            finishCleanly();
            return;
        }

        if (CallGuardState.advanceToNextStepFromStepsJson(appContext)) {
            renderCurrentState(true);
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

    private void startAvatarPulse(View target) {
        stopAvatarPulse();
        try {
            ObjectAnimator anim = ObjectAnimator.ofPropertyValuesHolder(
                target,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 0.94f, 1.09f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.94f, 1.09f),
                PropertyValuesHolder.ofFloat(View.ALPHA, 0.9f, 0.3f)
            );
            anim.setDuration(1350L);
            anim.setRepeatCount(ValueAnimator.INFINITE);
            anim.setRepeatMode(ValueAnimator.REVERSE);
            anim.start();
            avatarPulseAnimator = anim;
        } catch (Throwable ignored) {}
    }

    private void stopAvatarPulse() {
        if (avatarPulseAnimator != null) {
            try {
                avatarPulseAnimator.cancel();
            } catch (Throwable ignored) {}
            avatarPulseAnimator = null;
        }
    }

    private void startTimerTicker() {
        timerTickerActive = true;
        uiHandler.removeCallbacks(timerTickRunnable);
        uiHandler.postDelayed(timerTickRunnable, TIMER_TICK_INTERVAL_MS);
    }

    private void stopTimerTicker() {
        timerTickerActive = false;
        uiHandler.removeCallbacks(timerTickRunnable);
    }

    private void stopTypewriterAnimation(boolean releaseAudio) {
        typewriterActive = false;
        uiHandler.removeCallbacks(typewriterRunnable);
        if (releaseAudio) {
            CallDialogueBlipPlayer.stopAndRelease();
        }
    }

    private void resetTypewriterMemory() {
        lastAnimatedStepKey = "";
        typewriterFullText = "";
        typewriterCharOffset = 0;
    }

    private void updateTimerViewsOnly() {
        final TextView clock = timerClockTextView;
        final View fill = timerProgressFillView;
        final FrameLayout track = timerProgressTrackView;
        if (clock == null) return;

        int target = Math.max(1, CallGuardState.timerTargetSec);
        int remaining = StayFocusedOverlayManager.computeRemainingSecondsNative();
        clock.setText(StayFocusedOverlayManager.formatTimerClock(remaining));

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

    private Button createStyledButton(
        String label,
        int bgColor,
        int strokeColor,
        int textColor
    ) {
        Button btn = new Button(this);
        btn.setText(label);
        btn.setTextColor(textColor);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setAllCaps(false);
        btn.setGravity(Gravity.CENTER);
        btn.setMinimumHeight(dp(48));
        btn.setPadding(dp(18), dp(12), dp(18), dp(12));

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(12));
        if (strokeColor != 0) {
            bg.setStroke(dp(1), strokeColor);
        }
        btn.setBackground(bg);
        return btn;
    }

    private int dp(int dpValue) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dpValue,
            getResources().getDisplayMetrics()
        ));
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

    public static final class PhoneHandsetIconView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        public PhoneHandsetIconView(Context context, int color, boolean filled) {
            super(context);
            paint.setColor(color);
            paint.setStyle(filled ? Paint.Style.FILL : Paint.Style.STROKE);
            paint.setStrokeWidth(Math.max(3f, context.getResources().getDisplayMetrics().density * 2.2f));
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth();
            float h = getHeight();
            if (w <= 0 || h <= 0) return;
            path.reset();
            // Clean Lucide-style telephone handset path normalized in 24x24 viewport
            float sx = w / 24f;
            float sy = h / 24f;
            path.moveTo(22f * sx, 16.92f * sy);
            path.lineTo(22f * sx, 19.92f * sy);
            path.cubicTo(22f * sx, 21.02f * sy, 21.11f * sx, 21.92f * sy, 20.01f * sx, 21.92f * sy);
            path.cubicTo(10.61f * sx, 20.90f * sy, 3.10f * sx, 13.39f * sy, 2.08f * sx, 3.99f * sy);
            path.cubicTo(2.08f * sx, 2.89f * sy, 2.98f * sx, 2.00f * sy, 4.08f * sx, 2.00f * sy);
            path.lineTo(7.08f * sx, 2.00f * sy);
            path.cubicTo(8.02f * sx, 2.00f * sy, 8.83f * sx, 2.66f * sy, 9.02f * sx, 3.58f * sy);
            path.cubicTo(9.18f * sx, 4.50f * sy, 9.42f * sx, 5.40f * sy, 9.73f * sx, 6.26f * sy);
            path.cubicTo(9.99f * sx, 6.97f * sy, 9.81f * sx, 7.77f * sy, 9.28f * sx, 8.31f * sy);
            path.lineTo(7.99f * sx, 9.60f * sy);
            path.cubicTo(9.41f * sx, 12.10f * sy, 11.49f * sx, 14.18f * sy, 14.00f * sx, 15.60f * sy);
            path.lineTo(15.29f * sx, 14.31f * sy);
            path.cubicTo(15.83f * sx, 13.78f * sy, 16.63f * sx, 13.60f * sy, 17.34f * sx, 13.86f * sy);
            path.cubicTo(18.20f * sx, 14.17f * sy, 19.10f * sx, 14.41f * sy, 20.02f * sx, 14.57f * sy);
            path.cubicTo(20.96f * sx, 14.76f * sy, 22f * sx, 15.96f * sy, 22f * sx, 16.92f * sy);
            path.close();
            canvas.drawPath(path, paint);
        }
    }

    public static final class ClockIconView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF oval = new RectF();

        public ClockIconView(Context context, int color) {
            super(context);
            paint.setColor(color);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(Math.max(2.5f, context.getResources().getDisplayMetrics().density * 2.0f));
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth();
            float h = getHeight();
            if (w <= 0 || h <= 0) return;
            float pad = paint.getStrokeWidth();
            oval.set(pad, pad, w - pad, h - pad);
            canvas.drawOval(oval, paint);
            float cx = w / 2f;
            float cy = h / 2f;
            canvas.drawLine(cx, cy - h * 0.24f, cx, cy, paint);
            canvas.drawLine(cx, cy, cx + w * 0.18f, cy + h * 0.10f, paint);
        }
    }
}
