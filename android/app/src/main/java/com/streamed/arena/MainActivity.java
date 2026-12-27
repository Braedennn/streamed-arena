package com.streamed.arena;

import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    static final boolean PHONE = "phone".equals(BuildConfig.FLAVOR);
    private EmbedResolver embedResolver;
    private ArenaUpdater arenaUpdater;
    private ArenaPlayback playback;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        WebView webView = getBridge().getWebView();
        webView.getSettings().setDomStorageEnabled(true);
        webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();
        playback = new ArenaPlayback(this, webView);
        if (PHONE) {
            ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content), (view, insets) -> {
                androidx.core.graphics.Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override public void handleOnBackPressed() {
                    if (webView.getUrl() != null && webView.getUrl().contains("/phone/watch")) {
                        leavePlayer();
                    } else {
                        moveTaskToBack(true);
                    }
                }
            });
        }

        embedResolver = new EmbedResolver(this);
        embedResolver.start();
        arenaUpdater = new ArenaUpdater(this);
        arenaUpdater.start();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (playback != null) playback.resume();
        if (arenaUpdater != null) arenaUpdater.onResume();
    }

    @Override
    public void onPause() {
        if (playback != null) playback.pause();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (playback != null) playback.close();
        if (arenaUpdater != null) arenaUpdater.close();
        if (embedResolver != null) embedResolver.close();
        super.onDestroy();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (PHONE && event.getKeyCode() == KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event);
        if (playback != null && playback.handle(event)) return true;
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP && event.getRepeatCount() == 0) {
                WebView webView = getBridge() == null ? null : getBridge().getWebView();
                if (webView != null) {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new KeyboardEvent('keydown',{key:'GoBack',code:'GoBack',bubbles:true,cancelable:true}))",
                        null
                    );
                    return true;
                }
            } else if (event.getAction() == KeyEvent.ACTION_DOWN) {
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    void leavePlayer() {
        playback.close();
        WebView web = getBridge().getWebView();
        if (web.canGoBack()) web.goBack();
        else web.loadUrl("http://127.0.0.1:3002/phone");
    }
}
