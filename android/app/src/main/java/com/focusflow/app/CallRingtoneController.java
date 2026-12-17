package com.focusflow.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import java.io.File;
import java.io.FileInputStream;

public final class CallRingtoneController {

    private static final Object LOCK = new Object();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final long[] VIBRATION_PATTERN = new long[] { 0L, 420L, 240L, 420L, 1250L };

    private static long sessionCounter = 0L;
    private static boolean isStopped = true;
    private static String activeMode = "";
    private static String activeLocalPath = "";

    private static Ringtone activeRingtone = null;
    private static MediaPlayer activeMediaPlayer = null;
    private static AudioTrack activeAudioTrack = null;
    private static Runnable legacyLoopRunnable = null;
    private static Vibrator activeVibrator = null;

    // Gentle Xiaomi-inspired marimba pentatonic notes (E5, G5, A5, G5 / E5, D5, G5, E5)
    private static final double[][] MARIMBA_NOTES = new double[][] {
        { 659.25, 0.00, 0.30, 0.85 },
        { 783.99, 0.19, 0.30, 0.90 },
        { 880.00, 0.38, 0.34, 0.95 },
        { 783.99, 0.58, 0.38, 0.80 },
        { 659.25, 0.96, 0.28, 0.85 },
        { 587.33, 1.15, 0.28, 0.85 },
        { 783.99, 1.34, 0.32, 0.92 },
        { 659.25, 1.55, 0.40, 0.88 }
    };
    private static final double MARIMBA_CYCLE_SEC = 3.35;

    private CallRingtoneController() {}

    public static boolean isPlaying() {
        synchronized (LOCK) {
            return !isStopped
                && (activeRingtone != null || activeMediaPlayer != null || activeAudioTrack != null);
        }
    }

    public static boolean play(
        Context context,
        String rawMode,
        String rawLocalPath,
        boolean withVibration
    ) {
        if (context == null) return false;
        final Context appContext = context.getApplicationContext();
        final String mode = normalizeMode(rawMode);
        final String localPath = rawLocalPath != null ? rawLocalPath.trim() : "";

        final long mySession;
        synchronized (LOCK) {
            if (!isStopped
                && (activeRingtone != null || activeMediaPlayer != null || activeAudioTrack != null)
                && mode.equals(activeMode)
                && localPath.equals(activeLocalPath)) {
                if (withVibration && activeVibrator == null) {
                    startVibrationLocked(appContext);
                }
                return true;
            }
            mySession = ++sessionCounter;
            stopLocked();
        }

        if (withVibration) {
            synchronized (LOCK) {
                if (mySession == sessionCounter) {
                    startVibrationLocked(appContext);
                }
            }
        }

        boolean started = false;

        if ("local".equals(mode) && !localPath.isEmpty()) {
            started = tryStartLocalFile(appContext, localPath, mySession, mode);
        }

        if (!started && "xiaomi".equals(mode)) {
            started = tryStartMarimbaTrack(appContext, mySession, mode, localPath);
        }

        if (!started) {
            started = tryStartSystemRingtone(appContext, mySession, mode, localPath);
        }

        if (!started) {
            started = tryStartMarimbaTrack(appContext, mySession, mode, localPath);
        }

        if (!started) {
            synchronized (LOCK) {
                if (mySession == sessionCounter) {
                    stopLocked();
                }
            }
        }

        return started;
    }

    public static void stop(Context context) {
        synchronized (LOCK) {
            sessionCounter++;
            stopLocked();
        }
        if (context != null) {
            try {
                Vibrator v = resolveVibrator(context.getApplicationContext());
                if (v != null) {
                    v.cancel();
                }
            } catch (Throwable ignored) {}
        }
    }

    @SuppressWarnings("deprecation")
    public static void playCompletionChime(Context context) {
        if (context == null) return;
        final Context appContext = context.getApplicationContext();

        try {
            Vibrator v = resolveVibrator(appContext);
            if (v != null && v.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createOneShot(360L, VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    v.vibrate(360L);
                }
            }
        } catch (Throwable ignored) {}

        try {
            final int sampleRate = 22050;
            final double durationSec = 0.65;
            final int frameCount = (int) Math.round(durationSec * sampleRate);
            short[] pcm = new short[frameCount];
            double[][] chimeNotes = new double[][] {
                { 659.25, 0.00, 0.25, 0.85 },
                { 880.00, 0.16, 0.40, 0.95 }
            };
            for (double[] note : chimeNotes) {
                double freq = note[0];
                int startSample = (int) Math.round(note[1] * sampleRate);
                int lenSamples = (int) Math.round(note[2] * sampleRate);
                int attackSamples = Math.max(1, (int) Math.round(0.010 * sampleRate));
                for (int i = 0; i < lenSamples; i++) {
                    int idx = startSample + i;
                    if (idx >= frameCount) break;
                    double t = (double) i / sampleRate;
                    double env = i < attackSamples
                        ? ((double) i / attackSamples)
                        : Math.exp(-5.0 * (t - 0.010) / Math.max(0.05, note[2]));
                    double sample = Math.sin(2.0 * Math.PI * freq * t) * env * note[3] * 0.30;
                    int mixed = pcm[idx] + (int) Math.round(sample * 32767.0);
                    if (mixed > 32767) mixed = 32767;
                    if (mixed < -32768) mixed = -32768;
                    pcm[idx] = (short) mixed;
                }
            }
            AudioAttributes attrs = buildCallAudioAttributes(appContext, false);
            AudioFormat format = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();
            final AudioTrack track = new AudioTrack(
                attrs,
                format,
                pcm.length * 2,
                AudioTrack.MODE_STATIC,
                AudioManager.AUDIO_SESSION_ID_GENERATE
            );
            track.write(pcm, 0, pcm.length);
            track.play();
            MAIN_HANDLER.postDelayed(new Runnable() {
                @Override
                public void run() {
                    try {
                        track.stop();
                    } catch (Throwable ignored) {}
                    try {
                        track.release();
                    } catch (Throwable ignored) {}
                }
            }, 900L);
        } catch (Throwable ignored) {}
    }

    private static String normalizeMode(String raw) {
        if ("local".equals(raw)) return "local";
        if ("xiaomi".equals(raw)) return "xiaomi";
        return "system";
    }

    private static AudioAttributes buildCallAudioAttributes(Context appContext, boolean forceAlarmUsage) {
        boolean useAlarm = forceAlarmUsage;
        if (!useAlarm) {
            try {
                AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
                if (am != null && am.getRingerMode() != AudioManager.RINGER_MODE_NORMAL) {
                    useAlarm = true;
                }
            } catch (Throwable ignored) {}
        }

        return new AudioAttributes.Builder()
            .setUsage(useAlarm ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
    }

    private static boolean tryStartLocalFile(
        Context appContext,
        String rawPath,
        long mySession,
        String mode
    ) {
        File file = resolveLocalAudioFile(appContext, rawPath);
        if (file == null || !file.exists() || !file.isFile() || file.length() <= 0) {
            return false;
        }

        MediaPlayer mp = new MediaPlayer();
        FileInputStream fis = null;
        try {
            mp.setAudioAttributes(buildCallAudioAttributes(appContext, true));
            mp.setWakeMode(appContext, PowerManager.PARTIAL_WAKE_LOCK);
            fis = new FileInputStream(file);
            mp.setDataSource(fis.getFD());
            mp.setLooping(true);
            mp.prepare();

            synchronized (LOCK) {
                if (mySession != sessionCounter) {
                    try {
                        mp.release();
                    } catch (Throwable ignored) {}
                    return false;
                }
                mp.start();
                activeMediaPlayer = mp;
                isStopped = false;
                activeMode = mode;
                activeLocalPath = rawPath;
                return true;
            }
        } catch (Throwable ignored) {
            try {
                mp.release();
            } catch (Throwable ignored2) {}
            return false;
        } finally {
            if (fis != null) {
                try {
                    fis.close();
                } catch (Throwable ignored) {}
            }
        }
    }

    private static boolean tryStartSystemRingtone(
        Context appContext,
        final long mySession,
        String mode,
        String localPath
    ) {
        Uri[] candidates = new Uri[] {
            safeGetActualDefaultRingtoneUri(appContext),
            safeGetDefaultUri(RingtoneManager.TYPE_RINGTONE),
            safeGetDefaultUri(RingtoneManager.TYPE_ALARM)
        };

        for (int i = 0; i < candidates.length; i++) {
            Uri uri = candidates[i];
            if (uri == null) continue;
            boolean forceAlarm = (i == 2);
            if (tryPlayRingtoneUri(appContext, uri, mySession, mode, localPath, forceAlarm)) {
                return true;
            }
            if (tryPlayUriWithMediaPlayer(appContext, uri, mySession, mode, localPath, forceAlarm)) {
                return true;
            }
        }

        return false;
    }

    private static boolean tryPlayRingtoneUri(
        Context appContext,
        Uri uri,
        final long mySession,
        String mode,
        String localPath,
        boolean forceAlarm
    ) {
        Ringtone ringtone = null;
        try {
            ringtone = RingtoneManager.getRingtone(appContext, uri);
            if (ringtone == null) return false;

            AudioAttributes attrs = buildCallAudioAttributes(appContext, forceAlarm);
            try {
                ringtone.setAudioAttributes(attrs);
            } catch (Throwable ignored) {}

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    ringtone.setLooping(true);
                } catch (Throwable ignored) {}
            }

            synchronized (LOCK) {
                if (mySession != sessionCounter) {
                    try {
                        ringtone.stop();
                    } catch (Throwable ignored) {}
                    return false;
                }

                ringtone.play();
                activeRingtone = ringtone;
                isStopped = false;
                activeMode = mode;
                activeLocalPath = localPath;

                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
                    final Ringtone target = ringtone;
                    legacyLoopRunnable = new Runnable() {
                        @Override
                        public void run() {
                            synchronized (LOCK) {
                                if (isStopped || mySession != sessionCounter || activeRingtone != target) {
                                    return;
                                }
                                try {
                                    if (!target.isPlaying()) {
                                        target.play();
                                    }
                                } catch (Throwable ignored) {}
                                MAIN_HANDLER.postDelayed(this, 1200L);
                            }
                        }
                    };
                    MAIN_HANDLER.postDelayed(legacyLoopRunnable, 1200L);
                }
                return true;
            }
        } catch (Throwable ignored) {
            if (ringtone != null) {
                try {
                    ringtone.stop();
                } catch (Throwable ignored2) {}
            }
            return false;
        }
    }

    private static boolean tryPlayUriWithMediaPlayer(
        Context appContext,
        Uri uri,
        long mySession,
        String mode,
        String localPath,
        boolean forceAlarm
    ) {
        MediaPlayer mp = new MediaPlayer();
        try {
            mp.setAudioAttributes(buildCallAudioAttributes(appContext, forceAlarm));
            mp.setWakeMode(appContext, PowerManager.PARTIAL_WAKE_LOCK);
            mp.setDataSource(appContext, uri);
            mp.setLooping(true);
            mp.prepare();

            synchronized (LOCK) {
                if (mySession != sessionCounter) {
                    try {
                        mp.release();
                    } catch (Throwable ignored) {}
                    return false;
                }
                mp.start();
                activeMediaPlayer = mp;
                isStopped = false;
                activeMode = mode;
                activeLocalPath = localPath;
                return true;
            }
        } catch (Throwable ignored) {
            try {
                mp.release();
            } catch (Throwable ignored2) {}
            return false;
        }
    }

    private static boolean tryStartMarimbaTrack(
        Context appContext,
        long mySession,
        String mode,
        String localPath
    ) {
        AudioTrack track = null;
        try {
            final int sampleRate = 22050;
            final int frameCount = (int) Math.round(MARIMBA_CYCLE_SEC * sampleRate);
            short[] pcm = new short[frameCount];

            for (double[] note : MARIMBA_NOTES) {
                double freq = note[0];
                double offsetSec = note[1];
                double decaySec = note[2];
                double velocity = note[3];

                int startSample = (int) Math.round(offsetSec * sampleRate);
                int lenSamples = (int) Math.round(decaySec * sampleRate);
                int attackSamples = Math.max(1, (int) Math.round(0.010 * sampleRate));

                for (int i = 0; i < lenSamples; i++) {
                    int idx = startSample + i;
                    if (idx >= frameCount) break;

                    double t = (double) i / sampleRate;
                    double env = i < attackSamples
                        ? ((double) i / attackSamples)
                        : Math.exp(-5.5 * (t - 0.010) / Math.max(0.05, decaySec));
                    double fundamental = Math.sin(2.0 * Math.PI * freq * t);
                    double harmonic = 0.18 * Math.sin(2.0 * Math.PI * (freq * 2.0) * t);
                    double sampleVal = (fundamental + harmonic) * env * velocity * 0.28;

                    int mixed = pcm[idx] + (int) Math.round(sampleVal * 32767.0);
                    if (mixed > 32767) mixed = 32767;
                    if (mixed < -32768) mixed = -32768;
                    pcm[idx] = (short) mixed;
                }
            }

            AudioAttributes attrs = buildCallAudioAttributes(appContext, false);
            AudioFormat format = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();

            track = new AudioTrack(
                attrs,
                format,
                pcm.length * 2,
                AudioTrack.MODE_STATIC,
                AudioManager.AUDIO_SESSION_ID_GENERATE
            );
            track.write(pcm, 0, pcm.length);
            track.setLoopPoints(0, frameCount, -1);

            synchronized (LOCK) {
                if (mySession != sessionCounter) {
                    try {
                        track.release();
                    } catch (Throwable ignored) {}
                    return false;
                }
                track.play();
                activeAudioTrack = track;
                isStopped = false;
                activeMode = mode;
                activeLocalPath = localPath;
                return true;
            }
        } catch (Throwable ignored) {
            if (track != null) {
                try {
                    track.release();
                } catch (Throwable ignored2) {}
            }
            return false;
        }
    }

    public static File resolveLocalAudioFile(Context context, String rawPathOrRef) {
        if (context == null || rawPathOrRef == null) return null;
        String clean = rawPathOrRef.trim();
        if (clean.isEmpty()) return null;

        try {
            if (clean.startsWith("file://")) {
                String p = Uri.parse(clean).getPath();
                if (p != null) {
                    File f = new File(p);
                    if (f.exists()) return f;
                }
            }
        } catch (Throwable ignored) {}

        if (clean.startsWith("/")) {
            File f = new File(clean);
            if (f.exists()) return f;
        }

        File filesDir = context.getFilesDir();
        if (filesDir != null) {
            File direct = new File(filesDir, clean);
            if (direct.exists()) return direct;

            String sanitized = clean.replaceAll("[^a-zA-Z0-9_-]", "_");
            File underCallAudio = new File(filesDir, "focusflow_call_audio/" + sanitized + ".bin");
            if (underCallAudio.exists()) return underCallAudio;
        }

        return null;
    }

    private static Uri safeGetActualDefaultRingtoneUri(Context context) {
        try {
            return RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static Uri safeGetDefaultUri(int type) {
        try {
            return RingtoneManager.getDefaultUri(type);
        } catch (Throwable ignored) {
            return null;
        }
    }

    @SuppressWarnings("deprecation")
    private static void startVibrationLocked(Context appContext) {
        try {
            Vibrator vibrator = resolveVibrator(appContext);
            if (vibrator == null || !vibrator.hasVibrator()) return;
            activeVibrator = vibrator;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                VibrationEffect effect = VibrationEffect.createWaveform(VIBRATION_PATTERN, 0);
                VibrationAttributes vAttrs = new VibrationAttributes.Builder()
                    .setUsage(VibrationAttributes.USAGE_RINGTONE)
                    .build();
                vibrator.vibrate(effect, vAttrs);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect = VibrationEffect.createWaveform(VIBRATION_PATTERN, 0);
                vibrator.vibrate(effect, buildCallAudioAttributes(appContext, false));
            } else {
                vibrator.vibrate(VIBRATION_PATTERN, 0);
            }
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    private static Vibrator resolveVibrator(Context appContext) {
        if (appContext == null) return null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) appContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    return vm.getDefaultVibrator();
                }
            }
            return (Vibrator) appContext.getSystemService(Context.VIBRATOR_SERVICE);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static void stopLocked() {
        isStopped = true;
        activeMode = "";
        activeLocalPath = "";

        if (legacyLoopRunnable != null) {
            MAIN_HANDLER.removeCallbacks(legacyLoopRunnable);
            legacyLoopRunnable = null;
        }

        if (activeRingtone != null) {
            try {
                activeRingtone.stop();
            } catch (Throwable ignored) {}
            activeRingtone = null;
        }

        if (activeMediaPlayer != null) {
            try {
                if (activeMediaPlayer.isPlaying()) {
                    activeMediaPlayer.stop();
                }
            } catch (Throwable ignored) {}
            try {
                activeMediaPlayer.release();
            } catch (Throwable ignored) {}
            activeMediaPlayer = null;
        }

        if (activeAudioTrack != null) {
            try {
                activeAudioTrack.pause();
                activeAudioTrack.flush();
            } catch (Throwable ignored) {}
            try {
                activeAudioTrack.release();
            } catch (Throwable ignored) {}
            activeAudioTrack = null;
        }

        if (activeVibrator != null) {
            try {
                activeVibrator.cancel();
            } catch (Throwable ignored) {}
            activeVibrator = null;
        }
    }
}
