package com.streamed.arena;

import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;

/** Keep the schedule and navigation in the WebView, but present live frames on a SurfaceView. */
@UnstableApi
final class ArenaPlayback {
    private static final String ORIGIN = MainActivity.PHONE ? "http://127.0.0.1:3002" : "http://127.0.0.1:3000";
    private static final String WATCH = ORIGIN + (MainActivity.PHONE ? "/phone/watch?" : "/tv/watch?");
    private final MainActivity activity;
    private final WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private PlayerView view;
    private ExoPlayer player;
    private JavaScriptReplyProxy reply;
    private boolean background;
    private boolean viewerPaused;
    private long lastProgress;
    private int lastFrames;
    private int restarts;
    private boolean rendered;

    ArenaPlayback(MainActivity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, "ArenaVideo", Collections.singleton(ORIGIN),
            (sender, message, origin, mainFrame, proxy) -> {
                if (!mainFrame) return;
                String data = message.getData();
                if ("stop".equals(data)) {
                    close();
                } else if (data != null && data.matches("[a-zA-Z0-9._-]{1,160}(&since=[0-9]{1,15})?") &&
                        sender.getUrl() != null && sender.getUrl().startsWith(WATCH)) {
                    close();
                    reply = proxy;
                    try { start(data); }
                    catch (RuntimeException error) {
                        Log.w("ArenaVideo", "Native playback unavailable", error);
                        fallback();
                    }
                }
            });
    }

    private void start(String channel) {
        view = new PlayerView(activity);
        view.setBackgroundColor(Color.BLACK);
        view.setUseController(MainActivity.PHONE);
        if (MainActivity.PHONE) {
            int size = Math.round(48 * activity.getResources().getDisplayMetrics().density);
            android.widget.ImageButton back = new android.widget.ImageButton(activity);
            back.setImageResource(android.R.drawable.ic_menu_close_clear_cancel);
            back.setContentDescription("Close player");
            back.setBackgroundColor(0x88000000);
            back.setOnClickListener(v -> activity.leavePlayer());
            view.addView(back, new android.widget.FrameLayout.LayoutParams(size, size,
                android.view.Gravity.TOP | android.view.Gravity.START));
            view.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) back::setVisibility);
        }
        view.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        activity.addContentView(view, new ViewGroup.LayoutParams(-1, -1));
        viewerPaused = false;
        rendered = false;
        lastFrames = restarts = 0;
        lastProgress = SystemClock.elapsedRealtime();
        player = new ExoPlayer.Builder(activity)
            .setLoadControl(new DefaultLoadControl.Builder()
                .setBufferDurationsMs(30000, 90000, 6000, 10000).build())
            .build();
        view.setPlayer(player);
        player.addListener(new Player.Listener() {
            @Override public void onPlayWhenReadyChanged(boolean ready, int reason) {
                if (!background) viewerPaused = !ready;
            }
            @Override public void onPlayerError(PlaybackException error) {
                Log.w("ArenaVideo", error.getErrorCodeName());
                recover();
            }
            @Override public void onRenderedFirstFrame() {
                rendered = true;
                if (reply != null) reply.postMessage("playing");
            }
        });
        player.setMediaItem(new MediaItem.Builder()
            .setUri(ORIGIN + "/api/media/manifest?channel=" + channel)
            .setMimeType(MimeTypes.APPLICATION_M3U8)
            .setLiveConfiguration(new MediaItem.LiveConfiguration.Builder()
                .setTargetOffsetMs(75000).setMinPlaybackSpeed(1f).setMaxPlaybackSpeed(1f).build())
            .build());
        player.setPlayWhenReady(!background);
        player.prepare();
        handler.postDelayed(this::checkFrames, 5000);
    }

    private void checkFrames() {
        if (player == null) return;
        DecoderCounters counters = player.getVideoDecoderCounters();
        if (counters != null) counters.ensureUpdated();
        int frames = counters == null ? 0 : counters.renderedOutputBufferCount;
        long now = SystemClock.elapsedRealtime();
        if (frames > lastFrames) {
            lastProgress = now;
            if (frames - lastFrames > 50) restarts = 0;
        }
        if (background || viewerPaused) lastProgress = now;
        lastFrames = frames;
        if (BuildConfig.DEBUG) Log.d("ArenaVideo", "rendered=" + frames + " dropped=" +
            (counters == null ? 0 : counters.droppedBufferCount) + " bufferMs=" +
            player.getTotalBufferedDuration() + " audio=" + (player.getAudioFormat() != null));
        if (now - lastProgress >= (frames == 0 ? 30000 : 10000)) recover();
        if (player != null) handler.postDelayed(this::checkFrames, 5000);
    }

    private void recover() {
        if (player == null) return;
        // Seeking to the live default on a stuck playlist replays the same
        // short window. Reopen only after the server has collected new media.
        if (rendered) {
            if (reply != null) reply.postMessage("starved");
            close();
            return;
        }
        if (++restarts > 2) {
            fallback();
            return;
        }
        lastProgress = SystemClock.elapsedRealtime();
        player.prepare();
    }

    private void fallback() {
        if (reply != null) reply.postMessage("fallback");
        close();
    }

    boolean handle(KeyEvent event) {
        if (player == null) return false;
        switch (event.getKeyCode()) {
            case KeyEvent.KEYCODE_BACK:
                if (event.getAction() == KeyEvent.ACTION_UP) close();
                return false;
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                if (event.getAction() == KeyEvent.ACTION_UP) {
                    viewerPaused = event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_PAUSE ||
                        (event.getKeyCode() != KeyEvent.KEYCODE_MEDIA_PLAY && !viewerPaused);
                    player.setPlayWhenReady(!viewerPaused && !background);
                }
                return true;
            default: return false;
        }
    }

    void pause() {
        background = true;
        if (player != null) player.pause();
    }

    void resume() {
        background = false;
        if (player != null && !viewerPaused) player.play();
    }

    void close() {
        handler.removeCallbacksAndMessages(null);
        reply = null;
        if (view != null) {
            view.setPlayer(null);
            if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
            view = null;
            web.requestFocus();
        }
        if (player != null) {
            player.release();
            player = null;
        }
    }
}
