package com.glassdesk.remote;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Ephemeral loopback-only HTTP server (`127.0.0.1`) inside the GlassDesk Android APK.
 *
 * Serves `assets/apk-auth.html` on `http://localhost:<port>/auth` (which is pre-authorized
 * in every Firebase project's Authorized Domains by default!) so Google Sign-In works 24/7
 * inside the phone's real browser with zero dependency on external hosting URLs, zero 404s,
 * zero WebView `disallowed_useragent`, and zero `missing initial state` errors.
 */
public class LocalAuthBridgeServer {

    public interface AuthTokenListener {
        void onTokensReceived(String idToken, String accessToken, String state);
    }

    private final Context appContext;
    private final String expectedState;
    private final AuthTokenListener listener;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean delivered = new AtomicBoolean(false);
    private ServerSocket serverSocket;
    private ExecutorService executor;
    private int boundPort = -1;

    public LocalAuthBridgeServer(
            Context context,
            String expectedState,
            AuthTokenListener listener
    ) {
        this.appContext = context.getApplicationContext();
        this.expectedState = expectedState != null ? expectedState : "";
        this.listener = listener;
    }

    public int start() throws IOException {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        try {
            serverSocket = new ServerSocket(48912, 16, loopback);
        } catch (IOException busy) {
            serverSocket = new ServerSocket(0, 16, loopback);
        }
        serverSocket.setSoTimeout(300_000); // Auto-expire after 5 minutes
        boundPort = serverSocket.getLocalPort();
        running.set(true);

        executor = Executors.newCachedThreadPool();
        executor.execute(this::acceptLoop);
        return boundPort;
    }

    public int getPort() {
        return boundPort;
    }

    public void stop() {
        running.set(false);
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
                // ignore
            }
            serverSocket = null;
        }
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
    }

    private void acceptLoop() {
        while (running.get() && serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket client = serverSocket.accept();
                if (executor != null && !executor.isShutdown()) {
                    executor.execute(() -> handleClient(client));
                } else {
                    client.close();
                }
            } catch (IOException e) {
                break;
            }
        }
        stop();
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(10_000);
            InputStream in = s.getInputStream();
            OutputStream out = s.getOutputStream();

            String rawHeader = readHeaders(in);
            if (rawHeader.isEmpty()) return;

            String[] lines = rawHeader.split("\r\n");
            if (lines.length == 0) return;

            String[] requestLine = lines[0].split(" ");
            if (requestLine.length < 2) return;

            String method = requestLine[0].toUpperCase();
            String fullPath = requestLine[1];
            String pathOnly = fullPath.contains("?")
                    ? fullPath.substring(0, fullPath.indexOf('?'))
                    : fullPath;

            int contentLength = 0;
            String hostHeader = "";
            String originHeader = "";
            for (int i = 1; i < lines.length; i++) {
                String lower = lines[i].toLowerCase();
                if (lower.startsWith("content-length:")) {
                    try {
                        contentLength = Integer.parseInt(lines[i].substring(15).trim());
                    } catch (NumberFormatException ignored) {
                        contentLength = 0;
                    }
                } else if (lower.startsWith("host:")) {
                    hostHeader = lines[i].substring(5).trim().toLowerCase();
                } else if (lower.startsWith("origin:")) {
                    originHeader = lines[i].substring(7).trim().toLowerCase();
                }
            }

            // Block DNS rebinding by requiring exact loopback Host header
            String allowedHost1 = "localhost:" + boundPort;
            String allowedHost2 = "127.0.0.1:" + boundPort;
            if (!allowedHost1.equals(hostHeader) && !allowedHost2.equals(hostHeader)) {
                writeResponse(
                        out,
                        "403 Forbidden",
                        "text/plain; charset=utf-8",
                        "Forbidden Host".getBytes(StandardCharsets.UTF_8)
                );
                return;
            }

            if ("GET".equals(method) && ("/".equals(pathOnly) || "/auth".equals(pathOnly))) {
                byte[] html = readAuthAssetHtml();
                writeResponse(out, "200 OK", "text/html; charset=utf-8", html);
                return;
            }

            if ("POST".equals(method) && "/callback".equals(pathOnly)) {
                // Block cross-site POST attempts from arbitrary websites
                String allowedOrigin1 = "http://localhost:" + boundPort;
                String allowedOrigin2 = "http://127.0.0.1:" + boundPort;
                if (!originHeader.isEmpty()
                        && !allowedOrigin1.equals(originHeader)
                        && !allowedOrigin2.equals(originHeader)) {
                    writeResponse(
                            out,
                            "403 Forbidden",
                            "application/json; charset=utf-8",
                            "{\"ok\":false}".getBytes(StandardCharsets.UTF_8)
                    );
                    return;
                }

                int safeLen = Math.min(Math.max(contentLength, 0), 65_536);
                byte[] bodyBytes = readFixedBytes(in, safeLen);
                String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);

                JSONObject json = new JSONObject(bodyStr);
                String idToken = json.optString("idToken", "").trim();
                String accessToken = json.optString("accessToken", "").trim();
                String state = json.optString("state", "").trim();

                if ((idToken.isEmpty() && accessToken.isEmpty())
                        || expectedState.isEmpty()
                        || !expectedState.equals(state)) {
                    writeResponse(
                            out,
                            "400 Bad Request",
                            "application/json; charset=utf-8",
                            "{\"ok\":false}".getBytes(StandardCharsets.UTF_8)
                    );
                    return;
                }

                writeResponse(
                        out,
                        "200 OK",
                        "application/json; charset=utf-8",
                        "{\"ok\":true}".getBytes(StandardCharsets.UTF_8)
                );

                if (delivered.compareAndSet(false, true) && listener != null) {
                    listener.onTokensReceived(idToken, accessToken, state);
                }
                return;
            }

            writeResponse(
                    out,
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    "Not Found".getBytes(StandardCharsets.UTF_8)
            );
        } catch (Exception ignored) {
            // Ignore malformed or closed client sockets
        }
    }

    private byte[] readAuthAssetHtml() {
        try (InputStream assetStream = appContext.getAssets().open("apk-auth.html");
             ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            int n;
            while ((n = assetStream.read(chunk)) != -1) {
                buffer.write(chunk, 0, n);
            }
            return buffer.toByteArray();
        } catch (IOException e) {
            String fallback = "<!doctype html><html lang='ar' dir='rtl'><body style='background:#090d16;color:#fff;font-family:sans-serif;padding:32px;text-align:center'><h2>تعذر تحميل صفحة الربط المحلية</h2></body></html>";
            return fallback.getBytes(StandardCharsets.UTF_8);
        }
    }

    private static String readHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int b;
        int matched = 0;
        while ((b = in.read()) != -1) {
            buf.write(b);
            if (buf.size() > 16_384) break;
            if ((matched == 0 || matched == 2) && b == '\r') {
                matched++;
            } else if ((matched == 1 || matched == 3) && b == '\n') {
                matched++;
                if (matched == 4) break;
            } else {
                matched = (b == '\r') ? 1 : 0;
            }
        }
        return buf.toString("UTF-8");
    }

    private static byte[] readFixedBytes(InputStream in, int len) throws IOException {
        byte[] data = new byte[len];
        int offset = 0;
        while (offset < len) {
            int read = in.read(data, offset, len - offset);
            if (read == -1) break;
            offset += read;
        }
        return data;
    }

    private static void writeResponse(
            OutputStream out,
            String status,
            String contentType,
            byte[] body
    ) throws IOException {
        String headers = "HTTP/1.1 " + status + "\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }
}
