package com.streamed.arena;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

/** The browser-only provider door, hosted entirely inside the TV app. */
final class EmbedResolver {
    private static final String TAG = "ArenaResolver";
    private static final String ALLOWED_PAGE = "https://taifood-blog.asia";
    private static final String DOOR_REFERER = ALLOWED_PAGE + "/";
    private static final Pattern EMBED_HOST = Pattern.compile("^[a-z0-9-]+\\.tiktokcdn-eu\\.st$", Pattern.CASE_INSENSITIVE);
    private static final Pattern MEDIA_HOST = Pattern.compile("(^|\\.)indianservers\\.st$", Pattern.CASE_INSENSITIVE);
    private static final Pattern ALLOWED_RESOURCE_HOST =
        Pattern.compile("(^|\\.)(?:tiktokcdn-eu\\.st|indianservers\\.st|taifood-blog\\.asia|ppv\\.st)$", Pattern.CASE_INSENSITIVE);
    private static final int PORT = MainActivity.PHONE ? 3913 : 3911;
    private static final int RESOLVE_TIMEOUT_MS = 20_000;
    private static final int RESOLVE_TTL_MS = 5 * 60_000;
    private static final int WINDOW_KEEP_MS = 5_000;
    private static final int REFRESH_COOLDOWN_MS = 15_000;

    private final Activity activity;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService workers = Executors.newFixedThreadPool(6);
    private final ExecutorService resolverRunner = Executors.newSingleThreadExecutor();
    private final Map<String, Cached> cache = new ConcurrentHashMap<>();
    private final Map<String, FutureTask<ResolveAnswer>> pendingResolves = new HashMap<>();
    private final Map<String, PageRequest> pageViews = new HashMap<>();
    private final Map<String, String> dirByPage = new ConcurrentHashMap<>();
    private final Map<String, String> pageByDir = new ConcurrentHashMap<>();
    private final Map<String, String> prefixByPage = new ConcurrentHashMap<>();
    private final Map<String, String> prefixMoves = new ConcurrentHashMap<>();
    private final Map<String, Long> lastRefresh = new ConcurrentHashMap<>();
    private final Object fetchLock = new Object();

    private volatile boolean closed;
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private WebView fetchView;
    private CountDownLatch fetchReady = new CountDownLatch(1);

    EmbedResolver(Activity activity) {
        this.activity = activity;
    }

    void start() {
        try {
            serverSocket = new ServerSocket();
            serverSocket.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT));
            acceptThread = new Thread(this::acceptLoop, "arena-resolver");
            acceptThread.start();
            Log.i(TAG, "listening on 127.0.0.1:" + PORT);
        } catch (IOException error) {
            Log.e(TAG, "could not start", error);
        }
    }

    void close() {
        closed = true;
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {
        }
        workers.shutdownNow();
        resolverRunner.shutdownNow();
        ui.post(() -> {
            for (PageRequest page : pageViews.values()) destroyPage(page);
            pageViews.clear();
            if (fetchView != null) destroyView(fetchView);
            fetchView = null;
        });
    }

    private void acceptLoop() {
        while (!closed) {
            try {
                Socket socket = serverSocket.accept();
                workers.execute(() -> handle(socket));
            } catch (IOException error) {
                if (!closed) Log.e(TAG, "accept failed", error);
                break;
            }
        }
    }

    private void handle(Socket socket) {
        try (Socket connection = socket) {
            connection.setSoTimeout(35_000);
            String head = readHead(connection.getInputStream());
            if (head == null) return;
            String requestLine = head.substring(0, head.indexOf("\r\n"));
            String[] parts = requestLine.split(" ");
            if (parts.length < 2 || !"GET".equals(parts[0])) {
                sendJson(connection, 405, errorJson("method not allowed"));
                return;
            }

            URI uri = URI.create("http://127.0.0.1:" + PORT + parts[1]);
            Map<String, String> query = queryOf(uri.getRawQuery());
            String path = uri.getPath();
            if ("/health".equals(path)) {
                sendJson(connection, 200, "{\"ok\":true,\"port\":" + PORT
                    + ",\"pid\":" + android.os.Process.myPid() + "}");
                return;
            }
            if ("/resolve".equals(path)) {
                String page = allowedPage(query.get("url"));
                if (page == null) {
                    sendJson(connection, 404, errorJson("that page is not one the app opens"));
                    return;
                }
                ResolveAnswer answer = resolve(page, "1".equals(query.get("fresh")));
                if (answer.url == null) {
                    sendJson(connection, 404, errorJson(answer.error));
                } else {
                    sendJson(connection, 200, new JSONObject()
                        .put("url", answer.url)
                        .put("cached", answer.cached)
                        .put("ms", answer.ms).toString());
                }
                return;
            }
            if ("/forget".equals(path)) {
                String page = allowedPage(query.get("url"));
                sendJson(connection, 200, "{\"forgotten\":" + (page != null && cache.remove(page) != null) + "}");
                return;
            }
            if ("/fetch".equals(path)) {
                readPlaylist(connection, query.get("url"));
                return;
            }
            if ("/media".equals(path)) {
                readMedia(connection, query.get("url"), query.get("referer"));
                return;
            }
            sendJson(connection, 404, errorJson("not found"));
        } catch (Exception error) {
            Log.w(TAG, "request failed", error);
            try {
                sendJson(socket, 502, errorJson(error.getMessage() == null ? String.valueOf(error) : error.getMessage()));
            } catch (IOException ignored) {
            }
        }
    }

    private void readPlaylist(Socket connection, String rawUrl) throws Exception {
        String target = allowedMedia(rawUrl, true);
        if (target == null) {
            sendJson(connection, 404, errorJson("that address is not one the app reads"));
            return;
        }
        target = rewrite(target);
        FetchResult answer = browserFetch(target, "application/vnd.apple.mpegurl,*/*", DOOR_REFERER);
        if (answer.error != null) {
            sendJson(connection, 502, errorJson(answer.error));
            return;
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("x-arena-source", target);
        String page = pageFor(target);
        if (page != null) {
            headers.put("x-arena-page", page);
            if (answer.status < 200 || answer.status >= 300) refreshPage(page);
        }
        send(connection, answer.status, answer.contentType("application/octet-stream"), answer.body, headers);
    }

    private void readMedia(Socket connection, String rawUrl, String referer) throws Exception {
        String target = allowedMedia(rawUrl, false);
        if (target == null) {
            sendJson(connection, 404, errorJson("that address is not one the app reads"));
            return;
        }
        String wantedReferer = referer != null && referer.startsWith(DOOR_REFERER) ? referer : DOOR_REFERER;
        FetchResult answer = browserFetch(target, "*/*", wantedReferer);
        if (answer.error != null) {
            sendJson(connection, 502, errorJson(answer.error));
            return;
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("x-arena-source", target);
        send(connection, answer.status, answer.contentType("video/mp2t"), answer.body, headers);
    }

    private static String readHead(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) >= 0) {
            bytes.write(value);
            int size = bytes.size();
            if (size > 16_384) throw new IOException("request header too large");
            byte[] data = bytes.toByteArray();
            if (size >= 4 && data[size - 4] == '\r' && data[size - 3] == '\n'
                && data[size - 2] == '\r' && data[size - 1] == '\n') {
                return bytes.toString(StandardCharsets.ISO_8859_1.name());
            }
        }
        return null;
    }

    private static Map<String, String> queryOf(String raw) {
        Map<String, String> query = new HashMap<>();
        if (raw == null || raw.isEmpty()) return query;
        for (String pair : raw.split("&")) {
            int cut = pair.indexOf('=');
            try {
                String key = URLDecoder.decode(cut < 0 ? pair : pair.substring(0, cut), "UTF-8");
                String value = URLDecoder.decode(cut < 0 ? "" : pair.substring(cut + 1), "UTF-8");
                query.put(key, value);
            } catch (Exception ignored) {
            }
        }
        return query;
    }

    private static void sendJson(Socket connection, int status, String json) throws IOException {
        Map<String, String> headers = new HashMap<>();
        send(connection, status, "application/json; charset=utf-8",
            json.getBytes(StandardCharsets.UTF_8), headers);
    }

    private static void send(Socket connection, int status, String contentType, byte[] body,
        Map<String, String> extraHeaders) throws IOException {
        OutputStream output = connection.getOutputStream();
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
        head.append("content-type: ").append(contentType).append("\r\n");
        head.append("content-length: ").append(body.length).append("\r\n");
        head.append("cache-control: no-store\r\nconnection: close\r\n");
        for (Map.Entry<String, String> header : extraHeaders.entrySet()) {
            head.append(header.getKey()).append(": ").append(header.getValue()).append("\r\n");
        }
        head.append("\r\n");
        output.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        output.write(body);
        output.flush();
    }

    private static String reason(int status) {
        if (status == 200) return "OK";
        if (status == 204) return "No Content";
        if (status == 400) return "Bad Request";
        if (status == 404) return "Not Found";
        if (status == 405) return "Method Not Allowed";
        if (status == 502) return "Bad Gateway";
        return "Response";
    }

    private static String errorJson(String message) {
        return "{\"error\":" + JSONObject.quote(message == null ? "request failed" : message) + "}";
    }

    private static boolean isPpvEmbed(String raw) {
        if (raw == null) return false;
        try {
            String host = URI.create(raw).getHost();
            return host != null && EMBED_HOST.matcher(host).matches();
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isAllowedPage(String raw) {
        if (raw == null) return false;
        try {
            URI uri = URI.create(raw);
            if (!"https".equals(uri.getScheme())) return false;
            String host = uri.getHost();
            String path = uri.getPath();
            if (host == null || path == null || !path.startsWith("/embed/")) return false;
            int port = uri.getPort();
            if (port != -1 && port != 443) return false;
            return "taifood-blog.asia".equalsIgnoreCase(host) || EMBED_HOST.matcher(host).matches();
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String allowedPage(String raw) {
        return isAllowedPage(raw) ? raw : null;
    }

    private static boolean isProviderMedia(String raw) {
        try {
            URI uri = URI.create(raw);
            return "https".equals(uri.getScheme())
                && MEDIA_HOST.matcher(uri.getHost() == null ? "" : uri.getHost()).find();
        } catch (Exception error) {
            return false;
        }
    }

    private static String allowedMedia(String raw, boolean playlist) {
        if (raw == null || !isProviderMedia(raw)) return null;
        try {
            String path = URI.create(raw).getPath();
            path = path == null ? "" : path.toLowerCase();
            if (playlist ? path.endsWith(".m3u8") : isSegment(raw)) return raw;
        } catch (Exception ignored) {
        }
        return null;
    }

    private static boolean isPlaylist(String raw) {
        return allowedMedia(raw, true) != null;
    }

    private static boolean isSegment(String raw) {
        try {
            String path = URI.create(raw).getPath();
            if (path == null) return false;
            path = path.toLowerCase();
            return path.endsWith(".ts") || path.endsWith(".m4s") || path.endsWith(".mp4")
                || path.endsWith(".webm") || path.contains("~tplv");
        } catch (Exception error) {
            return false;
        }
    }

    private static String tokenDir(String raw) {
        try {
            URI uri = URI.create(raw);
            String path = uri.getRawPath();
            int mark = path.indexOf("/secure/");
            if (mark >= 0) {
                String rest = path.substring(mark + 8);
                int slash = rest.indexOf('/');
                if (slash > 0) return origin(uri) + path.substring(0, mark + 8 + slash + 1);
            }
            int cut = path.lastIndexOf('/');
            return origin(uri) + path.substring(0, cut + 1);
        } catch (Exception error) {
            return "";
        }
    }

    private static String origin(URI uri) {
        return uri.getScheme() + "://" + uri.getAuthority();
    }

    private static String windowPrefix(String raw) {
        try {
            URI uri = URI.create(raw);
            String path = uri.getRawPath();
            int mark = path.indexOf("/secure/");
            if (mark < 0) return "";
            String[] parts = path.substring(mark + 8).split("/");
            if (parts.length < 4 || parts[0].isEmpty() || parts[2].isEmpty()) return "";
            return origin(uri) + path.substring(0, mark + 8) + parts[0] + "/" + parts[1] + "/" + parts[2] + "/";
        } catch (Exception error) {
            return "";
        }
    }

    private String rewrite(String raw) {
        String target = raw;
        for (int step = 0; step < 8; step += 1) {
            String from = "";
            String to = "";
            for (Map.Entry<String, String> move : prefixMoves.entrySet()) {
                if (target.startsWith(move.getKey()) && move.getKey().length() > from.length()) {
                    from = move.getKey();
                    to = move.getValue();
                }
            }
            if (from.isEmpty()) break;
            target = to + target.substring(from.length());
        }
        return target;
    }

    private String pageFor(String raw) {
        String best = "";
        String page = null;
        for (Map.Entry<String, String> entry : pageByDir.entrySet()) {
            if (raw.startsWith(entry.getKey()) && entry.getKey().length() > best.length()) {
                best = entry.getKey();
                page = entry.getValue();
            }
        }
        return page;
    }

    private ResolveAnswer resolve(String page, boolean fresh) throws Exception {
        Cached known = cache.get(page);
        if (!fresh && known != null && System.currentTimeMillis() - known.at < RESOLVE_TTL_MS) {
            return ResolveAnswer.cached(known.url);
        }

        FutureTask<ResolveAnswer> task;
        synchronized (pendingResolves) {
            task = pendingResolves.get(page);
            if (task == null) {
                task = new FutureTask<>(() -> openPage(page));
                pendingResolves.put(page, task);
                resolverRunner.execute(task);
            }
        }
        try {
            return task.get(RESOLVE_TIMEOUT_MS + 5_000L, TimeUnit.MILLISECONDS);
        } finally {
            synchronized (pendingResolves) {
                if (pendingResolves.get(page) == task && task.isDone()) pendingResolves.remove(page);
            }
        }
    }

    private ResolveAnswer openPage(String page) {
        long started = System.currentTimeMillis();
        String previous = prefixByPage.get(page);
        PageRequest request = new PageRequest();
        request.blockExternal = isPpvEmbed(page);
        ui.post(() -> {
            if (closed) {
                request.ready.countDown();
                return;
            }
            WebView view = fetchView == null ? new WebView(activity) : fetchView;
            request.view = view;
            configureView(view);
            view.setWebViewClient(new WebViewClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView webView, WebResourceRequest resource) {
                    String url = resource.getUrl().toString();
                    if (request.blockExternal) {
                        WebResourceResponse blocked = interceptResolverResource(url);
                        if (blocked != null) return blocked;
                    } else if (isSegment(url)) {
                        return emptySegment();
                    }
                    if (request.committed && isPlaylist(url) && request.url.compareAndSet(null, url)) {
                        // Capture the event playlist as soon as the page asks for
                        // it; waiting for onPageFinished delays resolution when
                        // the embed keeps loading ads or analytics.
                        request.ready.countDown();
                    }
                    return null;
                }

                @Override
                public void onPageCommitVisible(WebView webView, String url) {
                    if (isAllowedPage(url) && request.view == webView) {
                        request.committed = true;
                        request.pageReady = true;
                        pollPlaylist(webView, request, started);
                    }
                }

                @Override
                public void onPageFinished(WebView webView, String url) {
                    if (isAllowedPage(url) && request.view == webView) {
                        request.committed = true;
                        request.pageReady = true;
                        pollPlaylist(webView, request, started);
                    }
                }
            });
            view.loadUrl(page);
        });

        try {
            request.ready.await(RESOLVE_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        }
        String url = request.url.get();
        if (url == null) {
            keepPage(page, request, 1_000);
            return ResolveAnswer.failed("the page did not ask for a playlist");
        }

        String current = windowPrefix(url);
        if (previous != null && !previous.isEmpty() && !current.isEmpty() && !previous.equals(current)) {
            prefixMoves.put(previous, current);
        }
        prefixByPage.put(page, current);
        String dir = tokenDir(url);
        dirByPage.put(page, dir);
        if (!dir.isEmpty()) pageByDir.put(dir, page);
        cache.put(page, new Cached(url));
        keepPage(page, request, WINDOW_KEEP_MS);
        return ResolveAnswer.found(url, System.currentTimeMillis() - started);
    }

    private void pollPlaylist(WebView view, PageRequest request, long started) {
        if (closed || !request.committed || request.url.get() != null || request.view != view) return;
        if (System.currentTimeMillis() - started >= RESOLVE_TIMEOUT_MS) return;
        view.evaluateJavascript(
            "(function(){try{return JSON.stringify(performance.getEntriesByType('resource').map(function(e){return e.name;}).filter(function(u){return /\\.m3u8(?:\\?|$)/i.test(u);}));}catch(e){return '[]';}})()",
            value -> {
                try {
                    String decoded = decodeJavascriptString(value);
                    JSONArray urls = new JSONArray(decoded);
                    for (int index = 0; index < urls.length(); index += 1) {
                        String url = urls.optString(index);
                        if (isPlaylist(url) && request.url.compareAndSet(null, url)) {
                            request.ready.countDown();
                            return;
                        }
                    }
                } catch (Exception error) {
                    Log.d(TAG, "resource read failed", error);
                }
                if (!closed && request.url.get() == null && request.view == view) {
                    ui.postDelayed(() -> pollPlaylist(view, request, started), 200);
                }
            }
        );
    }

    private void keepPage(String page, PageRequest request, int delayMs) {
        ui.post(() -> {
            PageRequest old = pageViews.put(page, request);
            if (old != null && old != request) destroyPage(old);
            request.cleanup = () -> {
                if (pageViews.get(page) == request) pageViews.remove(page);
                destroyPage(request);
            };
            ui.postDelayed(request.cleanup, delayMs);
        });
    }

    private void refreshPage(String page) {
        Long last = lastRefresh.get(page);
        long now = System.currentTimeMillis();
        if (last != null && now - last < REFRESH_COOLDOWN_MS) return;
        lastRefresh.put(page, now);
        workers.execute(() -> {
            try {
                resolve(page, true);
            } catch (Exception error) {
                Log.w(TAG, "refresh failed", error);
            }
        });
    }

    private FetchResult browserFetch(String target, String accept, String referer) throws Exception {
        ensureBrowserView();
        CdpMedia.Reply answer = CdpMedia.fetch(target);
        if (answer.error != null) return FetchResult.failed(answer.error);
        return new FetchResult(answer.status, answer.type, answer.body, null);
    }

    private void ensureBrowserView() throws Exception {
        CountDownLatch ready;
        synchronized (fetchLock) {
            if (fetchView == null) {
                fetchReady = new CountDownLatch(1);
                ui.post(this::adoptFetchView);
            }
            ready = fetchReady;
        }
        if (!ready.await(15_000, TimeUnit.MILLISECONDS)) throw new IOException("browser did not become ready");
    }

    private void adoptFetchView() {
        synchronized (fetchLock) {
            if (fetchView != null) return;
            for (PageRequest page : pageViews.values()) {
                if (page.view != null) {
                    fetchView = page.view;
                    fetchReady.countDown();
                    return;
                }
            }
        }
        createFetchView();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void createFetchView() {
        if (closed) return;
        synchronized (fetchLock) {
            if (fetchView != null) return;
            fetchView = new WebView(activity);
            configureView(fetchView);
            fetchView.setWebViewClient(new WebViewClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest resource) {
                    return interceptResolverResource(resource.getUrl().toString());
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    if (url != null && (url.startsWith(ALLOWED_PAGE) || isAllowedPage(url))) fetchReady.countDown();
                }
            });
            fetchView.loadUrl(DOOR_REFERER);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private static void configureView(WebView view) {
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.getSettings().setMediaPlaybackRequiresUserGesture(false);
        view.getSettings().setAllowFileAccess(false);
        view.getSettings().setAllowContentAccess(false);
    }

    private static String decodeJavascriptString(String value) throws Exception {
        if (value == null || "null".equals(value)) return "";
        return new JSONArray("[" + value + "]").getString(0);
    }

    private static WebResourceResponse emptySegment() {
        return new WebResourceResponse("video/mp2t", "binary", 204, "No Content",
            new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private static boolean isAllowedResourceHost(String raw) {
        try {
            URI uri = URI.create(raw);
            String scheme = uri.getScheme();
            if (scheme == null) return true;
            String lower = scheme.toLowerCase();
            if (lower.equals("data") || lower.equals("blob") || lower.equals("about")) return true;
            if (!lower.equals("http") && !lower.equals("https")) return true;
            String host = uri.getHost();
            return host != null && ALLOWED_RESOURCE_HOST.matcher(host).find();
        } catch (Exception ignored) {
            return true;
        }
    }

    /** Blocks ad/tracker/cast requests so the event player can start sooner. */
    private static WebResourceResponse interceptResolverResource(String url) {
        if (!isAllowedResourceHost(url)) {
            return new WebResourceResponse("text/plain", "utf-8", 204, "No Content",
                new HashMap<>(), new ByteArrayInputStream(new byte[0]));
        }
        if (isSegment(url)) return emptySegment();
        return null;
    }

    private void destroyPage(PageRequest page) {
        if (page.cleanup != null) ui.removeCallbacks(page.cleanup);
        if (page.view == null) return;
        if (page.view != fetchView) {
            destroyView(page.view);
            return;
        }
        // Several resolutions can share the fetch view. An older cleanup must
        // not unload a newer page that is still inside its resolver window.
        for (PageRequest active : pageViews.values()) {
            if (active != page && active.view == page.view) return;
        }
        // CDP fetches need a provider-origin page, not the heavy embed itself.
        // Leaving the adopted view on the embed keeps its hidden player alive
        // after every board probe, including when nobody is watching a match.
        page.view.setWebViewClient(new WebViewClient());
        page.view.stopLoading();
        page.view.loadUrl(DOOR_REFERER);
    }

    private static void destroyView(WebView view) {
        view.stopLoading();
        view.loadUrl("about:blank");
        view.removeAllViews();
        view.destroy();
    }

    private static final class Cached {
        final long at = System.currentTimeMillis();
        final String url;

        Cached(String url) {
            this.url = url;
        }
    }

    private static final class ResolveAnswer {
        final String url;
        final String error;
        final boolean cached;
        final long ms;

        ResolveAnswer(String url, String error, boolean cached, long ms) {
            this.url = url;
            this.error = error;
            this.cached = cached;
            this.ms = ms;
        }

        static ResolveAnswer cached(String url) {
            return new ResolveAnswer(url, null, true, 0);
        }

        static ResolveAnswer found(String url, long ms) {
            return new ResolveAnswer(url, null, false, ms);
        }

        static ResolveAnswer failed(String error) {
            return new ResolveAnswer(null, error, false, 0);
        }
    }

    private static final class PageRequest {
        final CountDownLatch ready = new CountDownLatch(1);
        final AtomicReference<String> url = new AtomicReference<>();
        WebView view;
        Runnable cleanup;
        boolean pageReady;
        boolean blockExternal;
        boolean committed;
    }

    private static final class FetchResult {
        final int status;
        final String type;
        final byte[] body;
        final String error;

        FetchResult(int status, String type, byte[] body, String error) {
            this.status = status;
            this.type = type;
            this.body = body == null ? new byte[0] : body;
            this.error = error;
        }

        static FetchResult failed(String error) {
            return new FetchResult(502, "", new byte[0], error == null ? "browser request failed" : error);
        }

        String contentType(String fallback) {
            return type == null || type.isEmpty() ? fallback : type;
        }
    }
}
