package com.focusflow.app;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import java.util.Random;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Lightweight native dialogue typewriter blip synthesizer matching src/lib/callAudio.ts
 * (playDialogueBlipTick). Uses a single reusable MODE_STREAM AudioTrack on a dedicated
 * HandlerThread so rapid character ticks never exhaust AudioTrack handles or block the UI thread.
 */
public final class CallDialogueBlipPlayer {

    private static final int SAMPLE_RATE = 22050;
    private static final double BLIP_DURATION_SEC = 0.037; // ~37ms subtle blip
    private static final double ATTACK_SEC = 0.004;        // 4ms fade-in
    private static final double LOWPASS_CUTOFF_HZ = 920.0;
    private static final double PEAK_GAIN = 0.16;
    private static final int BLIP_SAMPLE_COUNT = (int) Math.round(BLIP_DURATION_SEC * SAMPLE_RATE);
    private static final long MAX_QUEUED_FRAMES = (long) (SAMPLE_RATE * 0.09); // ~90ms cap
    private static final long IDLE_RELEASE_DELAY_MS = 420L;

    private static final String SKIP_PUNCTUATION =
        ".,،؛:!؟?-–—…()[]{}«»\"'`~@#$%^&*+=/\\|<>";

    private static final Object TRACK_LOCK = new Object();
    private static final AtomicLong GENERATION = new AtomicLong(0L);
    private static final Random RANDOM = new Random();

    private static HandlerThread audioThread = null;
    private static Handler audioHandler = null;
    private static AudioTrack audioTrack = null;
    private static long totalFramesWritten = 0L;
    private static final short[] REUSABLE_PCM = new short[BLIP_SAMPLE_COUNT];

    private static final Runnable IDLE_RELEASE_RUNNABLE = new Runnable() {
        @Override
        public void run() {
            synchronized (TRACK_LOCK) {
                releaseTrackLocked();
            }
        }
    };

    private CallDialogueBlipPlayer() {}

    public static boolean shouldSkipBlip(int codePoint) {
        if (Character.isWhitespace(codePoint) || Character.isSpaceChar(codePoint)) {
            return true;
        }
        int type = Character.getType(codePoint);
        if (type == Character.CONTROL || type == Character.FORMAT) {
            return true;
        }
        return codePoint <= 0xFFFF && SKIP_PUNCTUATION.indexOf((char) codePoint) >= 0;
    }

    public static void playBlip(final int codePoint) {
        if (shouldSkipBlip(codePoint)) {
            return;
        }
        final Handler handler = ensureHandler();
        if (handler == null) {
            return;
        }
        final long myGen = GENERATION.get();
        handler.post(new Runnable() {
            @Override
            public void run() {
                synchronized (TRACK_LOCK) {
                    if (myGen != GENERATION.get()) {
                        return;
                    }
                    AudioTrack track = ensureTrackLocked();
                    if (track == null) {
                        return;
                    }
                    handler.removeCallbacks(IDLE_RELEASE_RUNNABLE);
                    handler.postDelayed(IDLE_RELEASE_RUNNABLE, IDLE_RELEASE_DELAY_MS);

                    long queuedFrames = totalFramesWritten - safeGetPlaybackHeadFrames(track);
                    if (queuedFrames > MAX_QUEUED_FRAMES) {
                        return;
                    }

                    synthesizeBlipPcm(codePoint, REUSABLE_PCM);
                    try {
                        if (track.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
                            track.play();
                        }
                        int written = track.write(REUSABLE_PCM, 0, REUSABLE_PCM.length);
                        if (written > 0) {
                            totalFramesWritten += written;
                        }
                    } catch (Throwable ignored) {
                        releaseTrackLocked();
                    }
                }
            }
        });
    }

    public static void scheduleIdleRelease() {
        Handler handler;
        synchronized (TRACK_LOCK) {
            handler = audioHandler;
        }
        if (handler != null) {
            handler.removeCallbacks(IDLE_RELEASE_RUNNABLE);
            handler.postDelayed(IDLE_RELEASE_RUNNABLE, IDLE_RELEASE_DELAY_MS);
        }
    }

    public static void stopAndRelease() {
        GENERATION.incrementAndGet();
        Handler handler;
        synchronized (TRACK_LOCK) {
            handler = audioHandler;
        }
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
            handler.post(new Runnable() {
                @Override
                public void run() {
                    synchronized (TRACK_LOCK) {
                        releaseTrackLocked();
                    }
                }
            });
        } else {
            synchronized (TRACK_LOCK) {
                releaseTrackLocked();
            }
        }
    }

    private static Handler ensureHandler() {
        synchronized (TRACK_LOCK) {
            if (audioThread == null || !audioThread.isAlive()) {
                audioThread = new HandlerThread("FocusFlowDialogueBlip");
                audioThread.setDaemon(true);
                audioThread.start();
                audioHandler = new Handler(audioThread.getLooper());
            } else if (audioHandler == null) {
                audioHandler = new Handler(audioThread.getLooper());
            }
            return audioHandler;
        }
    }

    @SuppressWarnings("deprecation")
    private static AudioTrack ensureTrackLocked() {
        if (audioTrack != null) {
            if (audioTrack.getState() == AudioTrack.STATE_INITIALIZED) {
                return audioTrack;
            }
            releaseTrackLocked();
        }
        try {
            int minBufBytes = AudioTrack.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            if (minBufBytes <= 0) {
                minBufBytes = BLIP_SAMPLE_COUNT * 4;
            }
            int bufferBytes = Math.max(minBufBytes, (SAMPLE_RATE / 3) * 2);

            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();

            AudioFormat format = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();

            AudioTrack track;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                track = new AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(bufferBytes)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build();
            } else {
                track = new AudioTrack(
                    attrs,
                    format,
                    bufferBytes,
                    AudioTrack.MODE_STREAM,
                    AudioManager.AUDIO_SESSION_ID_GENERATE
                );
            }

            if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                try {
                    track.release();
                } catch (Throwable ignored) {}
                return null;
            }

            totalFramesWritten = 0L;
            track.play();
            audioTrack = track;
            return track;
        } catch (Throwable ignored) {
            audioTrack = null;
            return null;
        }
    }

    private static void releaseTrackLocked() {
        AudioTrack track = audioTrack;
        audioTrack = null;
        totalFramesWritten = 0L;
        if (track == null) return;
        try {
            track.pause();
        } catch (Throwable ignored) {}
        try {
            track.flush();
        } catch (Throwable ignored) {}
        try {
            track.stop();
        } catch (Throwable ignored) {}
        try {
            track.release();
        } catch (Throwable ignored) {}
    }

    private static long safeGetPlaybackHeadFrames(AudioTrack track) {
        try {
            return track.getPlaybackHeadPosition() & 0xFFFFFFFFL;
        } catch (Throwable ignored) {
            return 0L;
        }
    }

    private static void synthesizeBlipPcm(int codePoint, short[] out) {
        int mod = Math.floorMod(codePoint, 17);
        double jitter = RANDOM.nextDouble() * 12.0 - 6.0;
        double startFreq = Math.min(225.0, Math.max(140.0, 145.0 + mod * 4.5 + jitter));
        double endFreq = Math.max(95.0, startFreq * 0.82);

        double dt = 1.0 / SAMPLE_RATE;
        double rc = 1.0 / (2.0 * Math.PI * LOWPASS_CUTOFF_HZ);
        double lpAlpha = dt / (rc + dt);
        double lpState = 0.0;
        double phase = 0.0;

        int attackSamples = Math.max(1, (int) Math.round(ATTACK_SEC * SAMPLE_RATE));
        int tailSamples = Math.max(1, (int) Math.round(0.002 * SAMPLE_RATE));
        int n = out.length;

        for (int i = 0; i < n; i++) {
            double t = i * dt;
            double progress = Math.min(1.0, t / BLIP_DURATION_SEC);
            double freq = startFreq * Math.pow(endFreq / startFreq, progress);

            phase += freq * dt;
            if (phase >= 1.0) {
                phase -= Math.floor(phase);
            }

            // Triangle wave in [-1, 1]
            double tri = 4.0 * Math.abs(phase - 0.5) - 1.0;
            // 1-pole 920Hz lowpass filter
            lpState += lpAlpha * (tri - lpState);

            double env;
            if (i < attackSamples) {
                env = (double) i / attackSamples;
            } else {
                double decayProgress = (t - ATTACK_SEC) / Math.max(0.001, BLIP_DURATION_SEC - ATTACK_SEC);
                env = Math.exp(-6.5 * decayProgress);
            }
            if (i >= n - tailSamples) {
                env *= (double) (n - 1 - i) / Math.max(1, tailSamples);
            }

            double sample = lpState * env * PEAK_GAIN;
            int pcmVal = (int) Math.round(sample * 32767.0);
            if (pcmVal > 32767) pcmVal = 32767;
            if (pcmVal < -32768) pcmVal = -32768;
            out[i] = (short) pcmVal;
        }
    }
}
