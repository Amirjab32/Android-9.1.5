package com.focusflow.app;

import android.app.ActivityOptions;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;

public class StayFocusedCallService extends Service {

    public static final String ACTION_START = "com.focusflow.app.ACTION_START_CALL_SERVICE";
    public static final String ACTION_START_RINGING_CALL = "com.focusflow.app.ACTION_START_RINGING_CALL";
    public static final String ACTION_STOP_RINGING = "com.focusflow.app.ACTION_STOP_RINGING";
    public static final String ACTION_STOP = "com.focusflow.app.ACTION_STOP_CALL_SERVICE";
    public static final String EXTRA_LOCK_GEN = "extra_lock_gen";
    public static final String EXTRA_TITLE = "extra_call_title";
    public static final String EXTRA_BODY = "extra_call_body";

    private static final String LEGACY_CHANNEL_ID = "focusflow_call_fgs_channel";
    private static final String CHANNEL_ID = "focusflow_call_fgs_silent";
    private static final String INCOMING_CALL_CHANNEL_ID = "focusflow_call_incoming_fgs";
    private static final String CALL_TRIGGER_CHANNEL_ID = "focusflow_call_enforcer";
    private static final int NOTIFICATION_ID = 1949999001;
    private static final int CALL_NOTIFICATION_ID_MIN = 1950000000;
    private static final int LEGACY_URGENT_RETURN_NOTIF_ID = 1990000000;
    private static final int SELF_RESTART_REQUEST_CODE = 1949999009;

    private static final String STATIC_FGS_TITLE = "FocusFlow — تماس صوتی فعال";
    private static final String STATIC_FGS_BODY = "حالت تمرکز فعال است";

    private static final long WATCHDOG_INTERVAL_MS = 1000L;
    private static final long AUTO_RELAUNCH_COOLDOWN_MS = 4000L;
    private static final long RINGING_WAKELOCK_TIMEOUT_MS = 10 * 60 * 1000L;

    private static volatile boolean serviceRunning = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private long lastAutoBringToFrontMs = 0L;
    private boolean watchdogActive = false;
    private boolean foregroundStarted = false;
    private PowerManager.WakeLock ringingWakeLock = null;

    private final Runnable watchdogRunnable = new Runnable() {
        @Override
        public void run() {
            Context appCtx = getApplicationContext();
            if (!watchdogActive || !CallGuardState.isCallLocked) {
                watchdogActive = false;
                StayFocusedOverlayManager.hideWhitelistReturnPill(appCtx);
                StayFocusedOverlayManager.hideOverlay(appCtx);
                if (!CallGuardState.isCallLocked) {
                    IncomingCallActivity.finishIfActive();
                    stopServiceCleanly();
                }
                return;
            }

            boolean hadBypass = CallGuardState.whitelistBypassUntilMs > 0L;
            boolean bypassActive = CallGuardState.isWhitelistBypassActive();
            if (hadBypass && !bypassActive) {
                CallGuardState.clearWhitelistBypass();
                StayFocusedOverlayManager.hideWhitelistReturnPill(appCtx);
            }

            boolean isRinging = "ringing".equals(CallGuardState.activeStepStatus);
            if (bypassActive) {
                releaseRingingWakeLock();
            } else if (isRinging && !CallRingtoneController.isPlaying()) {
                acquireRingingWakeLock();
                CallRingtoneController.play(
                    appCtx,
                    CallGuardState.ringtoneMode,
                    CallGuardState.ringtoneLocalPath,
                    true
                );
            }
            if ("timer_running".equals(CallGuardState.activeStepStatus)) {
                StayFocusedOverlayManager.checkAndCompleteNativeTimerIfExpired(appCtx);
            }

            long nowRt = SystemClock.elapsedRealtime();
            if (CallGuardState.isMainUiVisible || CallGuardState.isIncomingCallActivityVisible) {
                StayFocusedOverlayManager.hideWhitelistReturnPill(appCtx);
                StayFocusedOverlayManager.hideOverlay(appCtx);
            } else if (bypassActive) {
                StayFocusedOverlayManager.hideOverlay(appCtx);
                StayFocusedOverlayManager.showWhitelistReturnPill(appCtx);
            } else if (nowRt < CallGuardState.guidedViewsTransitionUntilMs) {
                StayFocusedOverlayManager.hideWhitelistReturnPill(appCtx);
                StayFocusedOverlayManager.hideOverlay(appCtx);
            } else {
                StayFocusedOverlayManager.hideWhitelistReturnPill(appCtx);
                boolean keyguardLocked = MainActivity.isDeviceKeyguardLocked(appCtx);
                boolean canOverlay = StayFocusedOverlayManager.canDrawOverlays(appCtx);
                if (isRinging) {
                    if (nowRt - lastAutoBringToFrontMs >= AUTO_RELAUNCH_COOLDOWN_MS) {
                        lastAutoBringToFrontMs = nowRt;
                        IncomingCallActivity.launchFromBackground(appCtx);
                    }
                    if (canOverlay && !keyguardLocked && !CallGuardState.isIncomingCallActivityVisible) {
                        StayFocusedOverlayManager.showOverlay(appCtx);
                    }
                } else if (StayFocusedOverlayManager.shouldAutoBringMainActivityToFront()) {
                    if (!CallGuardState.isMainUiResumed && !keyguardLocked) {
                        if (nowRt - lastAutoBringToFrontMs >= AUTO_RELAUNCH_COOLDOWN_MS) {
                            lastAutoBringToFrontMs = nowRt;
                            CallGuardState.guidedViewsTransitionUntilMs = nowRt + 3500L;
                            StayFocusedOverlayManager.hideOverlay(appCtx);
                            StayFocusedOverlayManager.bringMainActivityToFront(appCtx);
                        }
                    } else if (canOverlay && !keyguardLocked) {
                        StayFocusedOverlayManager.showOverlay(appCtx);
                    }
                } else if (keyguardLocked || !canOverlay) {
                    if (nowRt - lastAutoBringToFrontMs >= AUTO_RELAUNCH_COOLDOWN_MS) {
                        lastAutoBringToFrontMs = nowRt;
                        IncomingCallActivity.launchFromBackground(appCtx);
                    }
                } else {
                    StayFocusedOverlayManager.showOverlay(appCtx);
                }
            }

            mainHandler.postDelayed(this, WATCHDOG_INTERVAL_MS);
        }
    };

    public static boolean isRunning() {
        return serviceRunning;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        CallGuardState.restore(getApplicationContext());
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Context appContext = getApplicationContext();
        CallGuardState.restore(appContext);

        String action = intent != null ? intent.getAction() : null;

        if (ACTION_STOP.equals(action)) {
            cancelScheduledSelfRestart(appContext);
            CallRingtoneController.stop(appContext);
            releaseRingingWakeLock();
            StayFocusedOverlayManager.hideWhitelistReturnPill(appContext);
            StayFocusedOverlayManager.hideOverlay(appContext);
            CallGuardState.clearLock(appContext);
            IncomingCallActivity.finishIfActive();
            MainActivity.syncWindowFlagsForActiveActivity();
            stopServiceCleanly();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_RINGING.equals(action)) {
            CallRingtoneController.stop(appContext);
            releaseRingingWakeLock();
            if ("ringing".equals(CallGuardState.activeStepStatus)) {
                CallGuardState.activeStepStatus = "active_step";
                CallGuardState.persist(appContext);
            }
            IncomingCallActivity.refreshIfActive();
            if (!CallGuardState.isCallLocked) {
                stopServiceCleanly();
                return START_NOT_STICKY;
            }
            try {
                ensureChannel(appContext);
                Notification quietNotif = buildStaticNotification();
                startForegroundCompat(quietNotif);
                foregroundStarted = true;
                serviceRunning = true;
            } catch (Throwable ignored) {}
            startWatchdog();
            return START_STICKY;
        }

        long intentGen = intent != null ? intent.getLongExtra(EXTRA_LOCK_GEN, -1L) : -1L;
        boolean staleIntent = intent != null && intentGen != -1L && intentGen != CallGuardState.lockGeneration;

        if (!CallGuardState.isCallLocked || staleIntent) {
            if (intent != null
                && (ACTION_START.equals(action) || ACTION_START_RINGING_CALL.equals(action))
                && !foregroundStarted
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    ensureChannel(appContext);
                    startForegroundCompat(buildStaticNotification());
                    foregroundStarted = true;
                } catch (Throwable ignored) {}
            }
            stopServiceCleanly();
            return START_NOT_STICKY;
        }

        boolean isRingingMode =
            ACTION_START_RINGING_CALL.equals(action)
                || (action == null && "ringing".equals(CallGuardState.activeStepStatus));

        try {
            if (isRingingMode) {
                ensureIncomingCallChannel(appContext);
                ensureChannel(appContext);
                Notification incomingNotif = buildIncomingCallNotification();
                startForegroundCompat(incomingNotif);
                foregroundStarted = true;
                serviceRunning = true;
            } else if (!foregroundStarted || ACTION_START.equals(action)) {
                ensureChannel(appContext);
                Notification staticNotif = buildStaticNotification();
                startForegroundCompat(staticNotif);
                foregroundStarted = true;
                serviceRunning = true;
            } else {
                serviceRunning = true;
            }
        } catch (Throwable ignored) {
            stopServiceCleanly();
            return START_NOT_STICKY;
        }

        if (isRingingMode) {
            acquireRingingWakeLock();
            CallRingtoneController.play(
                appContext,
                CallGuardState.ringtoneMode,
                CallGuardState.ringtoneLocalPath,
                true
            );
            if (!CallGuardState.isMainUiVisible && !CallGuardState.isIncomingCallActivityVisible) {
                lastAutoBringToFrontMs = SystemClock.elapsedRealtime();
                IncomingCallActivity.launchFromBackground(appContext);
            } else {
                StayFocusedOverlayManager.hideOverlay(appContext);
            }
        } else {
            if (!"ringing".equals(CallGuardState.activeStepStatus)) {
                CallRingtoneController.stop(appContext);
                releaseRingingWakeLock();
            }
            if (!CallGuardState.isMainUiVisible
                && !CallGuardState.isIncomingCallActivityVisible
                && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs
                && !MainActivity.isDeviceKeyguardLocked(appContext)) {
                StayFocusedOverlayManager.enforceIfLocked(appContext);
            } else {
                StayFocusedOverlayManager.hideOverlay(appContext);
            }
        }

        startWatchdog();
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        Context appContext = getApplicationContext();
        CallGuardState.restore(appContext);
        if (CallGuardState.isCallLocked && !CallGuardState.isPreview) {
            CallGuardState.persist(appContext);
            if (!CallGuardState.isWhitelistBypassActive()) {
                StayFocusedOverlayManager.enforceIfLocked(appContext);
            }
            scheduleSelfRestart(appContext);
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        // Never unlock CallGuardState.isCallLocked here; only ACTION_STOP unlocks an active call.
        serviceRunning = false;
        foregroundStarted = false;
        stopWatchdog();
        releaseRingingWakeLock();
        CallRingtoneController.stop(this);
        StayFocusedOverlayManager.hideWhitelistReturnPill(getApplicationContext());
        StayFocusedOverlayManager.hideOverlay(getApplicationContext());
        stopForegroundCompat();
        cancelServiceNotifications(this);
        super.onDestroy();
    }

    private void acquireRingingWakeLock() {
        try {
            if (ringingWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    ringingWakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "FocusFlow:CallServiceRingingLock"
                    );
                    ringingWakeLock.setReferenceCounted(false);
                }
            }
            if (ringingWakeLock != null && !ringingWakeLock.isHeld()) {
                ringingWakeLock.acquire(RINGING_WAKELOCK_TIMEOUT_MS);
            }
        } catch (Throwable ignored) {}
    }

    private void releaseRingingWakeLock() {
        try {
            if (ringingWakeLock != null && ringingWakeLock.isHeld()) {
                ringingWakeLock.release();
            }
        } catch (Throwable ignored) {}
    }

    private void scheduleSelfRestart(Context appContext) {
        try {
            AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent restartIntent = new Intent(appContext, StayFocusedCallService.class);
            boolean isRinging = "ringing".equals(CallGuardState.activeStepStatus);
            restartIntent.setAction(isRinging ? ACTION_START_RINGING_CALL : ACTION_START);
            restartIntent.putExtra(EXTRA_LOCK_GEN, CallGuardState.lockGeneration);

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? PendingIntent.getForegroundService(appContext, SELF_RESTART_REQUEST_CODE, restartIntent, piFlags)
                : PendingIntent.getService(appContext, SELF_RESTART_REQUEST_CODE, restartIntent, piFlags);

            long triggerAt = System.currentTimeMillis() + 500L;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            }
        } catch (Throwable ignored) {}
    }

    private static void cancelScheduledSelfRestart(Context appContext) {
        try {
            AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent restartIntent = new Intent(appContext, StayFocusedCallService.class);
            int piFlags = PendingIntent.FLAG_NO_CREATE;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? PendingIntent.getForegroundService(appContext, SELF_RESTART_REQUEST_CODE, restartIntent, piFlags)
                : PendingIntent.getService(appContext, SELF_RESTART_REQUEST_CODE, restartIntent, piFlags);
            if (pi != null) {
                am.cancel(pi);
                pi.cancel();
            }
        } catch (Throwable ignored) {}
    }

    private void startWatchdog() {
        if (watchdogActive) return;
        watchdogActive = true;
        mainHandler.removeCallbacks(watchdogRunnable);
        mainHandler.postDelayed(watchdogRunnable, WATCHDOG_INTERVAL_MS);
    }

    private void stopWatchdog() {
        watchdogActive = false;
        mainHandler.removeCallbacks(watchdogRunnable);
    }

    private void startForegroundCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @SuppressWarnings("deprecation")
    private void stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
    }

    private void stopServiceCleanly() {
        serviceRunning = false;
        foregroundStarted = false;
        stopWatchdog();
        releaseRingingWakeLock();
        CallRingtoneController.stop(this);
        StayFocusedOverlayManager.hideWhitelistReturnPill(getApplicationContext());
        StayFocusedOverlayManager.hideOverlay(getApplicationContext());
        stopForegroundCompat();
        cancelServiceNotifications(this);
        stopSelf();
    }

    private static void ensureChannel(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        try {
            if (nm.getNotificationChannel(LEGACY_CHANNEL_ID) != null) {
                nm.deleteNotificationChannel(LEGACY_CHANNEL_ID);
            }
        } catch (Throwable ignored) {}
        NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
        if (existing == null) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "محافظت تماس فعال (بی‌صدا)",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("سرویس پس‌زمینه بی‌صدا برای نگهداری قفل تماس فعال");
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setVibrationPattern(null);
            ch.enableLights(false);
            ch.setShowBadge(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            nm.createNotificationChannel(ch);
        }
    }

    private static void ensureIncomingCallChannel(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel existing = nm.getNotificationChannel(INCOMING_CALL_CHANNEL_ID);
        if (existing == null) {
            NotificationChannel ch = new NotificationChannel(
                INCOMING_CALL_CHANNEL_ID,
                "تماس ورودی تمام‌صفحه FocusFlow",
                NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("نمایش تماس ورودی روی صفحه قفل و بیدار کردن صفحه");
            // Service plays looping ringtone + vibration directly via CallRingtoneController
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setVibrationPattern(null);
            ch.enableLights(true);
            ch.setShowBadge(true);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            try {
                ch.setBypassDnd(true);
            } catch (Throwable ignored) {}
            nm.createNotificationChannel(ch);
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildIncomingCallNotification() {
        Intent launchIntent = new Intent(this, IncomingCallActivity.class);
        launchIntent.setAction("com.focusflow.app.ACTION_INCOMING_CALL_UI");
        launchIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
        );
        launchIntent.putExtra("focusflow_from_call_alarm", true);
        launchIntent.putExtra("focusflow_call_id", CallGuardState.activeCallId);

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }

        Bundle optionsBundle = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ActivityOptions opts = ActivityOptions.makeBasic();
            opts.setPendingIntentBackgroundActivityStartMode(
                ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
            );
            optionsBundle = opts.toBundle();
        }

        PendingIntent pendingIntent = optionsBundle != null
            ? PendingIntent.getActivity(this, 1951, launchIntent, piFlags, optionsBundle)
            : PendingIntent.getActivity(this, 1951, launchIntent, piFlags);

        int iconRes = getApplicationInfo().icon;
        if (iconRes == 0) {
            iconRes = android.R.drawable.ic_lock_idle_alarm;
        }

        String scenarioTitle = CallGuardState.activeTitle != null && !CallGuardState.activeTitle.trim().isEmpty()
            ? CallGuardState.activeTitle.trim()
            : "تماس ورودی FocusFlow";
        String titleText = IncomingCallActivity.CALLER_DISPLAY_NAME + " — " + scenarioTitle;
        String bodyText = CallGuardState.stepText != null && !CallGuardState.stepText.trim().isEmpty()
            ? CallGuardState.stepText.trim()
            : (CallGuardState.activeBody != null && !CallGuardState.activeBody.trim().isEmpty()
                ? CallGuardState.activeBody.trim()
                : "برای پاسخ و شروع مراحل تماس ضربه بزنید.");

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(this, INCOMING_CALL_CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
            builder.setPriority(Notification.PRIORITY_MAX);
            builder.setSound(null);
            builder.setVibrate(null);
        }

        builder
            .setContentTitle(titleText)
            .setContentText(bodyText)
            .setSmallIcon(iconRes)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(pendingIntent)
            .setFullScreenIntent(pendingIntent, true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            builder.setCategory(Notification.CATEGORY_CALL);
            builder.setVisibility(Notification.VISIBILITY_PUBLIC);
        }

        Notification notification = builder.build();
        notification.flags |= Notification.FLAG_ONGOING_EVENT;
        return notification;
    }

    @SuppressWarnings("deprecation")
    private Notification buildStaticNotification() {
        boolean useIncomingActivity =
            !StayFocusedOverlayManager.canDrawOverlays(this)
                && CallGuardState.isCallLocked
                && !"guided_views".equals(CallGuardState.activeStepStatus);
        Intent launchIntent = new Intent(
            this,
            useIncomingActivity ? IncomingCallActivity.class : MainActivity.class
        );
        launchIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
        );

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent;
        if (useIncomingActivity && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ActivityOptions opts = ActivityOptions.makeBasic();
            opts.setPendingIntentBackgroundActivityStartMode(
                ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
            );
            pendingIntent = PendingIntent.getActivity(
                this,
                1950,
                launchIntent,
                piFlags,
                opts.toBundle()
            );
        } else {
            pendingIntent = PendingIntent.getActivity(
                this,
                useIncomingActivity ? 1950 : 0,
                launchIntent,
                piFlags
            );
        }

        int iconRes = getApplicationInfo().icon;
        if (iconRes == 0) {
            iconRes = android.R.drawable.ic_lock_idle_alarm;
        }

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
            builder.setPriority(Notification.PRIORITY_LOW);
            builder.setSound(null);
            builder.setVibrate(null);
        }

        builder
            .setContentTitle(STATIC_FGS_TITLE)
            .setContentText(STATIC_FGS_BODY)
            .setSmallIcon(iconRes)
            .setOnlyAlertOnce(true)
            .setAutoCancel(false)
            .setContentIntent(pendingIntent);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            builder.setCategory(Notification.CATEGORY_SERVICE);
            builder.setVisibility(Notification.VISIBILITY_PRIVATE);
        }

        Notification notification = builder.build();
        notification.flags &= ~(Notification.FLAG_NO_CLEAR | Notification.FLAG_INSISTENT);
        return notification;
    }

    public static void cancelServiceNotifications(Context context) {
        cancelInternal(context, false);
    }

    public static void cancelAllCallNotifications(Context context) {
        cancelInternal(context, true);
    }

    private static void cancelInternal(Context context, boolean includeScheduledCallNotifications) {
        if (context == null) return;
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            nm.cancel(NOTIFICATION_ID);
            nm.cancel(LEGACY_URGENT_RETURN_NOTIF_ID);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                StatusBarNotification[] active = nm.getActiveNotifications();
                if (active != null) {
                    for (StatusBarNotification sbn : active) {
                        if (sbn == null) continue;
                        int id = sbn.getId();
                        Notification n = sbn.getNotification();
                        String chId = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && n != null
                            ? n.getChannelId()
                            : null;
                        boolean isServiceNotif = id == NOTIFICATION_ID
                            || id == LEGACY_URGENT_RETURN_NOTIF_ID
                            || LEGACY_CHANNEL_ID.equals(chId)
                            || CHANNEL_ID.equals(chId)
                            || INCOMING_CALL_CHANNEL_ID.equals(chId);
                        boolean isCallTriggerNotif = includeScheduledCallNotifications
                            && (id >= CALL_NOTIFICATION_ID_MIN || CALL_TRIGGER_CHANNEL_ID.equals(chId));
                        if (isServiceNotif || isCallTriggerNotif) {
                            if (sbn.getTag() != null) {
                                nm.cancel(sbn.getTag(), id);
                            } else {
                                nm.cancel(id);
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
    }
}
