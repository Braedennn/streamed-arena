package com.streamed.arena;

import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private EmbedResolver embedResolver;
    private ArenaUpdater arenaUpdater;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView.setWebContentsDebuggingEnabled(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        WebView webView = getBridge().getWebView();
        webView.getSettings().setDomStorageEnabled(true);
        webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();

        embedResolver = new EmbedResolver(this);
        embedResolver.start();
        arenaUpdater = new ArenaUpdater(this);
        arenaUpdater.start();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (arenaUpdater != null) arenaUpdater.onResume();
    }

    @Override
    public void onDestroy() {
        if (arenaUpdater != null) arenaUpdater.close();
        if (embedResolver != null) embedResolver.close();
        super.onDestroy();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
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
}
