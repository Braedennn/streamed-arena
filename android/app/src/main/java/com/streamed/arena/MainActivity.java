package com.streamed.arena;

import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private EmbedResolver embedResolver;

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
    }

    @Override
    public void onDestroy() {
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
