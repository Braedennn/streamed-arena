package com.streamed.arena;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Process;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;

/** Raw browser-network reads through the WebView's loopback debugger. */
final class CdpMedia {
    private static final String ALLOWED_PAGE = "https://taifood-blog.asia";
    private static final java.util.regex.Pattern EMBED_HOST =
        java.util.regex.Pattern.compile("^[a-z0-9-]+\\.tiktokcdn-eu\\.st$", java.util.regex.Pattern.CASE_INSENSITIVE);
    private static final int MAX_MEDIA_BYTES = 24 * 1024 * 1024;
    private static final SecureRandom RANDOM = new SecureRandom();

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

    private CdpMedia() {
    }

    static Reply fetch(String target) {
        try {
            String debuggerPath = findEmbedDebugger();
            try (WebSocket socket = WebSocket.connect(debuggerPath)) {
                return socket.load(target);
            }
        } catch (Exception error) {
            return Reply.failed(error.getMessage() == null ? String.valueOf(error) : error.getMessage());
        }
    }

    private static String findEmbedDebugger() throws Exception {
        String body = httpGet("/json/list");
        JSONArray targets = new JSONArray(body);
        for (int index = 0; index < targets.length(); index += 1) {
            JSONObject target = targets.getJSONObject(index);
            String url = target.optString("url");
            String debugger = target.optString("webSocketDebuggerUrl");
            if ("page".equals(target.optString("type")) && !debugger.isEmpty()
                && (url.startsWith(ALLOWED_PAGE) || isAllowedPage(url))) {
                return URI.create(debugger).getRawPath();
            }
        }
        throw new IOException("the provider page is not open");
    }

    private static LocalSocket openSocket() throws IOException {
        LocalSocket socket = new LocalSocket();
        socket.connect(new LocalSocketAddress(
            "webview_devtools_remote_" + Process.myPid(), LocalSocketAddress.Namespace.ABSTRACT));
        socket.setSoTimeout(35_000);
        return socket;
    }

    private static String httpGet(String path) throws Exception {
        try (LocalSocket socket = openSocket()) {
            OutputStream output = socket.getOutputStream();
            output.write(("GET " + path + " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .getBytes(StandardCharsets.ISO_8859_1));
            output.flush();
            InputStream input = socket.getInputStream();
            String head = readHead(input);
            HttpResponse response = HttpResponse.parse(head);
            if (response.status != 200) throw new IOException("debugger returned " + response.status);
            byte[] body = readHttpBody(input, response.headers);
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    private static String readHead(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) >= 0) {
            bytes.write(value);
            int size = bytes.size();
            if (size > 32_768) throw new IOException("debugger header too large");
            byte[] data = bytes.toByteArray();
            if (size >= 4 && data[size - 4] == '\r' && data[size - 3] == '\n'
                && data[size - 2] == '\r' && data[size - 1] == '\n') {
                return bytes.toString(StandardCharsets.ISO_8859_1.name());
            }
        }
        throw new EOFException("debugger closed the response");
    }

    private static byte[] readHttpBody(InputStream input, Map<String, String> headers) throws IOException {
        String length = headers.get("content-length");
        if (length != null) {
            byte[] body = new byte[Integer.parseInt(length)];
            readFully(input, body);
            return body;
        }
        if ("chunked".equalsIgnoreCase(headers.get("transfer-encoding"))) {
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            for (;;) {
                int size = Integer.parseInt(readLine(input).split(";", 2)[0], 16);
                if (size == 0) {
                    readLine(input);
                    return body.toByteArray();
                }
                byte[] chunk = new byte[size];
                readFully(input, chunk);
                body.write(chunk);
                if (input.read() != '\r' || input.read() != '\n') throw new IOException("bad chunk ending");
            }
        }
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = input.read(buffer)) >= 0) body.write(buffer, 0, read);
        return body.toByteArray();
    }

    private static final class WebSocket implements Closeable {
        private final LocalSocket socket;
        private final InputStream input;
        private final OutputStream output;
        private int nextId;

        private WebSocket(LocalSocket socket) {
            this.socket = socket;
            try {
                this.input = socket.getInputStream();
                this.output = socket.getOutputStream();
            } catch (IOException error) {
                throw new IllegalStateException(error);
            }
        }

        static WebSocket connect(String path) throws Exception {
            LocalSocket socket = openSocket();
            boolean connected = false;
            try {
                byte[] nonce = new byte[16];
                RANDOM.nextBytes(nonce);
                String key = Base64.encodeToString(nonce, Base64.NO_WRAP);
                String request = "GET " + path + " HTTP/1.1\r\nHost: localhost\r\n"
                    + "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                    + "Sec-WebSocket-Key: " + key + "\r\n\r\n";
                OutputStream output = socket.getOutputStream();
                output.write(request.getBytes(StandardCharsets.ISO_8859_1));
                output.flush();
                HttpResponse response = HttpResponse.parse(readHead(socket.getInputStream()));
                if (response.status != 101) throw new IOException("debugger websocket returned " + response.status);
                connected = true;
                return new WebSocket(socket);
            } finally {
                if (!connected) socket.close();
            }
        }

        Reply load(String target) throws Exception {
            JSONObject tree = call("Page.getFrameTree", new JSONObject());
            String frameId = tree.getJSONObject("frameTree").getJSONObject("frame").getString("id");
            JSONObject options = new JSONObject()
                .put("disableCache", true)
                .put("includeCredentials", true);
            JSONObject params = new JSONObject()
                .put("frameId", frameId)
                .put("url", target)
                .put("options", options);
            JSONObject result = call("Network.loadNetworkResource", params);
            JSONObject resource = result.getJSONObject("resource");
            int status = resource.optInt("httpStatusCode", 0);
            JSONObject headers = resource.optJSONObject("headers");
            String type = headers == null ? "" : headers.optString("Content-Type", headers.optString("content-type"));
            if (!resource.optBoolean("success") || !resource.has("stream")) {
                // Chromium reports HTTP failures as an unsuccessful load with
                // no stream. Keep the door's real status: 403/410 is the
                // resolver's signal to refresh the page and rotate its token.
                if (status > 0) return new Reply(status, type, new byte[0], null);
                return Reply.failed("browser network error " + resource.optString("netError", "unknown"));
            }

            String stream = resource.getString("stream");
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            try {
                for (;;) {
                    JSONObject chunk = call("IO.read", new JSONObject().put("handle", stream).put("size", 1_048_576));
                    String data = chunk.optString("data");
                    byte[] bytes = chunk.optBoolean("base64Encoded")
                        ? Base64.decode(data, Base64.DEFAULT)
                        : data.getBytes(StandardCharsets.UTF_8);
                    if (body.size() + bytes.length > MAX_MEDIA_BYTES) return Reply.failed("media response too large");
                    body.write(bytes);
                    if (chunk.optBoolean("eof")) break;
                }
            } finally {
                call("IO.close", new JSONObject().put("handle", stream));
            }
            return new Reply(status, type, body.toByteArray(), null);
        }

        private JSONObject call(String method, JSONObject params) throws Exception {
            int id = ++nextId;
            JSONObject request = new JSONObject().put("id", id).put("method", method).put("params", params);
            sendText(request.toString());
            for (;;) {
                JSONObject answer = new JSONObject(readText());
                if (answer.optInt("id", -1) != id) continue;
                if (answer.has("error")) throw new IOException(answer.getJSONObject("error").optString("message"));
                return answer.optJSONObject("result") == null ? new JSONObject() : answer.getJSONObject("result");
            }
        }

        @Override
        public void close() throws IOException {
            socket.close();
        }

        private void sendText(String text) throws IOException {
            sendFrame(1, text.getBytes(StandardCharsets.UTF_8));
        }

        private void sendFrame(int opcode, byte[] payload) throws IOException {
            output.write(0x80 | opcode);
            int length = payload.length;
            if (length <= 125) {
                output.write(0x80 | length);
            } else if (length <= 65_535) {
                output.write(0x80 | 126);
                writeUInt(length, 2);
            } else {
                output.write(0x80 | 127);
                writeUInt(length, 8);
            }
            byte[] mask = new byte[4];
            RANDOM.nextBytes(mask);
            output.write(mask);
            byte[] masked = new byte[length];
            for (int index = 0; index < length; index += 1) masked[index] = (byte) (payload[index] ^ mask[index % 4]);
            output.write(masked);
            output.flush();
        }

        private void writeUInt(long value, int bytes) throws IOException {
            for (int index = bytes - 1; index >= 0; index -= 1) output.write((int) (value >>> (index * 8)) & 0xff);
        }

        private String readText() throws IOException {
            ByteArrayOutputStream message = new ByteArrayOutputStream();
            for (;;) {
                int first = input.read();
                int second = input.read();
                if (first < 0 || second < 0) throw new EOFException("debugger websocket closed");
                boolean finished = (first & 0x80) != 0;
                int opcode = first & 0x0f;
                boolean masked = (second & 0x80) != 0;
                long length = second & 0x7f;
                if (length == 126) length = readUInt(2);
                else if (length == 127) length = readUInt(8);
                if (length < 0 || length > MAX_MEDIA_BYTES * 2L) throw new IOException("debugger message too large");
                byte[] mask = new byte[4];
                if (masked) readFully(input, mask);
                byte[] payload = new byte[(int) length];
                readFully(input, payload);
                if (masked) {
                    for (int index = 0; index < payload.length; index += 1) {
                        payload[index] = (byte) (payload[index] ^ mask[index % 4]);
                    }
                }
                if (opcode == 8) throw new EOFException("debugger websocket closed");
                if (opcode == 9) {
                    sendFrame(10, payload);
                    continue;
                }
                if (opcode == 0 || opcode == 1) message.write(payload);
                if (finished && (opcode == 0 || opcode == 1)) {
                    return message.toString(StandardCharsets.UTF_8.name());
                }
            }
        }

        private long readUInt(int bytes) throws IOException {
            long value = 0;
            for (int index = 0; index < bytes; index += 1) {
                int next = input.read();
                if (next < 0) throw new EOFException("short debugger frame");
                value = (value << 8) | next;
            }
            return value;
        }
    }

    private static String readLine(InputStream input) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) >= 0) {
            if (value == '\n') return line.toString(StandardCharsets.ISO_8859_1.name()).trim();
            line.write(value);
            if (line.size() > 8192) throw new IOException("debugger line too long");
        }
        throw new EOFException("short debugger response");
    }

    private static void readFully(InputStream input, byte[] target) throws IOException {
        int offset = 0;
        while (offset < target.length) {
            int read = input.read(target, offset, target.length - offset);
            if (read < 0) throw new EOFException("short debugger response");
            offset += read;
        }
    }

    private static final class HttpResponse {
        final int status;
        final Map<String, String> headers;

        HttpResponse(int status, Map<String, String> headers) {
            this.status = status;
            this.headers = headers;
        }

        static HttpResponse parse(String head) throws IOException {
            String[] lines = head.split("\\r\\n");
            if (lines.length == 0) throw new IOException("empty debugger response");
            String[] status = lines[0].split(" ");
            if (status.length < 2) throw new IOException("bad debugger response");
            Map<String, String> headers = new HashMap<>();
            for (int index = 1; index < lines.length; index += 1) {
                int cut = lines[index].indexOf(':');
                if (cut > 0) headers.put(lines[index].substring(0, cut).toLowerCase(), lines[index].substring(cut + 1).trim());
            }
            return new HttpResponse(Integer.parseInt(status[1]), headers);
        }
    }

    static final class Reply {
        final int status;
        final String type;
        final byte[] body;
        final String error;

        Reply(int status, String type, byte[] body, String error) {
            this.status = status;
            this.type = type;
            this.body = body == null ? new byte[0] : body;
            this.error = error;
        }

        static Reply failed(String error) {
            return new Reply(0, "", new byte[0], error);
        }
    }
}
