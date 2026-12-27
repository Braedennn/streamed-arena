package com.streamed.arena;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Checks GitHub Releases and hands newer APKs to Android's package installer. */
public final class ArenaUpdater {
    private static final String TAG = "ArenaUpdater";
    private static final String LATEST_RELEASE_URL =
        "https://api.github.com/repos/Braedennn/streamed-arena/releases/latest";
    private static final String RELEASE_FEED_URL =
        "https://github.com/Braedennn/streamed-arena/releases.atom";
    private static final String APK_ASSET_NAME = MainActivity.PHONE
        ? "Streamed-Arena-Phone.apk" : "Streamed-Arena-TV.apk";
    private static final long CHECK_INTERVAL_MS = 60_000L;

    private final Activity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean destroyed;
    private boolean checking;
    private boolean downloading;
    private boolean unknownSourcesRequested;
    private boolean installRequested;
    private Update pending;
    private String lastFeedFingerprint;

    private static final class Update {
        final String tag;
        final String url;
        final long size;
        final String sha256;
        File apk;

        Update(String tag, String url, long size, String sha256) {
            this.tag = tag;
            this.url = url;
            this.size = size;
            this.sha256 = sha256;
        }
    }

    private final Runnable scheduledCheck = new Runnable() {
        @Override
        public void run() {
            if (destroyed) return;
            checkForUpdate();
            main.postDelayed(this, CHECK_INTERVAL_MS);
        }
    };

    public ArenaUpdater(Activity activity) {
        this.activity = activity;
    }

    void start() {
        main.post(scheduledCheck);
    }

    void onResume() {
        if (Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls()) {
            unknownSourcesRequested = false;
        }
        installIfPossible();
    }

    void close() {
        destroyed = true;
        main.removeCallbacksAndMessages(null);
        worker.shutdownNow();
    }

    private void checkForUpdate() {
        if (checking || destroyed) return;
        checking = true;
        worker.execute(() -> {
            try {
                String fingerprint = fetchReleaseFeedFingerprint();
                if (fingerprint.equals(lastFeedFingerprint)) {
                    Log.d(TAG, "Release feed unchanged: " + fingerprint);
                    main.post(() -> checking = false);
                    return;
                }
                Update update = fetchLatestRelease();
                lastFeedFingerprint = fingerprint;
                String current = currentVersionName();
                if (update == null || !isNewerVersion(update.tag, current)) {
                    String latest = update == null ? "no APK asset" : update.tag;
                    Log.i(TAG, "No update available: current=" + current + ", latest=" + latest);
                    main.post(() -> checking = false);
                    return;
                }
                main.post(() -> {
                    checking = false;
                    if (destroyed) return;
                    pending = update;
                    downloadPending();
                });
            } catch (Exception error) {
                main.post(() -> {
                    checking = false;
                    if (!destroyed) Log.w(TAG, "Update check failed", error);
                });
            }
        });
    }

    private void downloadPending() {
        if (pending == null || pending.apk != null || downloading || destroyed) {
            installIfPossible();
            return;
        }
        downloading = true;
        Update update = pending;
        toast("Downloading Streamed Arena " + update.tag + "…");
        worker.execute(() -> {
            try {
                File file = download(update);
                verifyArchive(file);
                main.post(() -> {
                    downloading = false;
                    if (destroyed || pending != update) return;
                    update.apk = file;
                    installIfPossible();
                });
            } catch (Exception error) {
                main.post(() -> {
                    downloading = false;
                    if (pending == update) pending = null;
                    if (!destroyed) Log.w(TAG, "APK download failed", error);
                });
            }
        });
    }

    private void installIfPossible() {
        if (destroyed || installRequested || pending == null || pending.apk == null) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            if (unknownSourcesRequested) return;
            unknownSourcesRequested = true;
            toast("Allow Streamed Arena to install updates, then return to the app.");
            activity.startActivity(new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + activity.getPackageName())
            ));
            return;
        }

        Uri uri = FileProvider.getUriForFile(
            activity,
            activity.getPackageName() + ".fileprovider",
            pending.apk
        );
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            activity.startActivity(install);
            installRequested = true;
            toast("Streamed Arena " + pending.tag + " is ready to install.");
        } catch (RuntimeException error) {
            Log.w(TAG, "Could not open Android's package installer", error);
        }
    }

    private String fetchReleaseFeedFingerprint() throws IOException {
        HttpURLConnection connection = open(RELEASE_FEED_URL, 15_000, 20_000);
        connection.setRequestProperty("Accept", "application/atom+xml");
        try {
            requireSuccess(connection);
            String fingerprint = releaseFeedFingerprint(readText(connection.getInputStream()));
            if (fingerprint == null) throw new IOException("Could not read GitHub's release feed");
            return fingerprint;
        } finally {
            connection.disconnect();
        }
    }

    static String releaseFeedFingerprint(String xml) {
        if (xml == null) return null;
        int entryStart = xml.indexOf("<entry>");
        if (entryStart < 0) return null;
        int entryEnd = xml.indexOf("</entry>", entryStart);
        if (entryEnd < 0) return null;
        String entry = xml.substring(entryStart, entryEnd);
        String id = feedElement(entry, "id");
        String updated = feedElement(entry, "updated");
        if (id == null || updated == null) return null;
        String tag = id.substring(id.lastIndexOf('/') + 1).trim();
        return tag.isEmpty() ? null : tag + "@" + updated.trim();
    }

    private static String feedElement(String entry, String name) {
        String opening = "<" + name + ">";
        String closing = "</" + name + ">";
        int start = entry.indexOf(opening);
        if (start < 0) return null;
        start += opening.length();
        int end = entry.indexOf(closing, start);
        return end < 0 ? null : entry.substring(start, end);
    }

    private Update fetchLatestRelease() throws IOException, JSONException {
        HttpURLConnection connection = open(LATEST_RELEASE_URL, 15_000, 20_000);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        connection.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
        try {
            requireSuccess(connection);
            JSONObject release = new JSONObject(readText(connection.getInputStream()));
            if (release.optBoolean("draft") || release.optBoolean("prerelease")) return null;
            String tag = release.optString("tag_name").trim();
            JSONArray assets = release.optJSONArray("assets");
            if (tag.isEmpty() || assets == null) return null;
            for (int index = 0; index < assets.length(); index += 1) {
                JSONObject asset = assets.getJSONObject(index);
                if (!APK_ASSET_NAME.equals(asset.optString("name"))) continue;
                String url = asset.optString("browser_download_url").trim();
                if (url.isEmpty()) return null;
                String digest = asset.optString("digest");
                String sha256 = digest.startsWith("sha256:") ? digest.substring(7) : null;
                return new Update(tag, url, asset.optLong("size", -1), sha256);
            }
            return null;
        } finally {
            connection.disconnect();
        }
    }

    private File download(Update update) throws Exception {
        File directory = new File(activity.getCacheDir(), "updates");
        if (!directory.exists() && !directory.mkdirs()) {
            throw new IOException("Could not create the update directory");
        }
        File apk = new File(directory, APK_ASSET_NAME);
        File part = new File(directory, APK_ASSET_NAME + ".part");
        if (part.exists() && !part.delete()) throw new IOException("Could not replace the partial download");

        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        long bytes = 0;
        HttpURLConnection connection = open(update.url, 20_000, 30_000);
        try {
            requireSuccess(connection);
            try (
                InputStream input = connection.getInputStream();
                FileOutputStream output = new FileOutputStream(part)
            ) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    if (destroyed || Thread.currentThread().isInterrupted()) {
                        throw new IOException("Update download cancelled");
                    }
                    output.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    bytes += read;
                }
            }
        } finally {
            connection.disconnect();
        }

        if (update.size >= 0 && bytes != update.size) {
            part.delete();
            throw new IOException("APK size mismatch: downloaded " + bytes + ", expected " + update.size);
        }
        if (update.sha256 != null && !update.sha256.equalsIgnoreCase(hex(digest.digest()))) {
            part.delete();
            throw new IOException("APK SHA-256 mismatch");
        }
        if (apk.exists() && !apk.delete()) throw new IOException("Could not replace the previous APK");
        if (!part.renameTo(apk)) throw new IOException("Could not finish the APK download");
        return apk;
    }

    private void verifyArchive(File apk) throws IOException {
        PackageManager packages = activity.getPackageManager();
        PackageInfo archive = packages.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
        if (archive == null || !activity.getPackageName().equals(archive.packageName)) {
            apk.delete();
            throw new IOException("The downloaded update is not a Streamed Arena APK");
        }
        try {
            if (versionCode(archive) <= versionCode(installedInfo())) {
                apk.delete();
                throw new IOException("The downloaded APK is not newer than the installed app");
            }
        } catch (PackageManager.NameNotFoundException error) {
            throw new IOException("Could not read the installed app version", error);
        }
    }

    private PackageInfo installedInfo() throws PackageManager.NameNotFoundException {
        return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
    }

    private String currentVersionName() throws PackageManager.NameNotFoundException {
        return installedInfo().versionName;
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static HttpURLConnection open(String url, int connectTimeout, int readTimeout) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(connectTimeout);
        connection.setReadTimeout(readTimeout);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestProperty("User-Agent", "streamed-arena-android-updater");
        return connection;
    }

    private static void requireSuccess(HttpURLConnection connection) throws IOException {
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) throw new IOException("Update server replied HTTP " + status);
    }

    private static String readText(InputStream input) throws IOException {
        try (input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String hex(byte[] bytes) {
        char[] digits = "0123456789abcdef".toCharArray();
        char[] result = new char[bytes.length * 2];
        for (int index = 0; index < bytes.length; index += 1) {
            int value = bytes[index] & 0xff;
            result[index * 2] = digits[value >>> 4];
            result[index * 2 + 1] = digits[value & 15];
        }
        return new String(result);
    }

    private void toast(String message) {
        if (!destroyed) Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
    }

    static boolean isNewerVersion(String candidate, String current) {
        if (candidate == null || current == null) return false;
        int[] a = versionNumbers(candidate);
        int[] b = versionNumbers(current);
        for (int index = 0; index < 3; index += 1) {
            if (a[index] != b[index]) return a[index] > b[index];
        }
        return false;
    }

    private static int[] versionNumbers(String version) {
        String normalized = version.trim().replaceFirst("^[vV]", "");
        String[] parts = normalized.split("\\.");
        int[] numbers = new int[3];
        for (int index = 0; index < numbers.length && index < parts.length; index += 1) {
            String part = parts[index];
            int end = 0;
            while (end < part.length() && Character.isDigit(part.charAt(end))) end += 1;
            if (end == 0) continue;
            try {
                numbers[index] = Integer.parseInt(part.substring(0, end));
            } catch (NumberFormatException ignored) {
                numbers[index] = 0;
            }
        }
        return numbers;
    }
}
