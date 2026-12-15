package com.homebot.app;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.database.Cursor;
import android.util.Base64;
import android.graphics.Bitmap;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Homebot in a window of its own: finds whichever of the server's addresses answers, and shows it. */
public class MainActivity extends Activity {
    private final List<String> sites = new ArrayList<>();
    private final ExecutorService background = Executors.newCachedThreadPool();
    private static final int PICK_FILES = 1, ASK_NOTIFY = 2;
    private static final int BACKGROUND = Color.rgb(30, 30, 30); // the theme's #1e1e1e
    private String volumeScript = "";
    private String backScript = "";
    private volatile boolean volumeScroll = true; // the page's setting
    private ValueCallback<Uri[]> picked;           // the page waiting for chosen files
    private String site = "";          // the address on screen
    private boolean connecting;
    private final List<String> shares = new ArrayList<>(); // what was shared to Homebot, until a Homebot page is there to take it
    private boolean pageReady;
    private static final int MOST_SHARED = 15 * 1024 * 1024; // per file
    private WebView web;
    private LinearLayout offline;
    private TextView status;
    private Button retry;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (disconnecting(getIntent())) return;
        sites.addAll(lines("sites.txt"));
        volumeScript = String.join("\n", lines("volume.js"));
        backScript = String.join("\n", lines("back.js"));

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);
        web = new WebView(this);
        web.setBackgroundColor(BACKGROUND);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.setWebViewClient(new Client());
        web.setDownloadListener((url, agent, disposition, type, length) -> download(url, disposition, type));
        web.addJavascriptInterface(new Bridge(), "HomebotNative");
        web.setWebChromeClient(new Chooser());
        root.addView(web);

        offline = new LinearLayout(this);
        offline.setOrientation(LinearLayout.VERTICAL);
        offline.setGravity(Gravity.CENTER);
        offline.setPadding(64, 64, 64, 64);
        offline.setBackgroundColor(BACKGROUND);
        status = new TextView(this);
        status.setTextColor(Color.rgb(229, 229, 229));
        status.setGravity(Gravity.CENTER);
        retry = new Button(this);
        retry.setText("Try again");
        retry.setOnClickListener((v) -> connect());
        offline.addView(status);
        offline.addView(retry, new LinearLayout.LayoutParams(-2, -2));
        root.addView(offline);

        // newer Android draws under the system bars and the keyboard unless the app makes room
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((View view, WindowInsets insets) -> {
                Insets room = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(room.left, room.top, room.right, room.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        take(getIntent());
        connect();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (disconnecting(intent)) return;
        setIntent(intent);
        take(intent);
    }

    /** The notification's Disconnect button: stop the service and close the app. */
    private boolean disconnecting(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(KeepAlive.DISCONNECT, false)) return false;
        stopService(new Intent(this, KeepAlive.class));
        finishAndRemoveTask();
        return true;
    }

    /** Text and pictures shared from another app: opens a new chat with them, once a Homebot page is showing. */
    @SuppressWarnings("deprecation")
    private void take(Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        List<Uri> streams = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri one = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : (Uri) intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (one != null) streams.add(one);
        } else {
            ArrayList<Uri> many = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class) : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) streams.addAll(many);
        }
        background.execute(() -> {
            try {
                JSONObject out = new JSONObject();
                if (text != null) out.put("text", text.toString());
                JSONArray files = new JSONArray();
                for (Uri uri : streams) {
                    byte[] bytes = bytesOf(uri);
                    if (bytes == null) { runOnUiThread(() -> toast("A shared file was too large or could not be read.")); continue; }
                    JSONObject file = new JSONObject();
                    file.put("name", nameOf(uri));
                    String type = getContentResolver().getType(uri);
                    file.put("type", type == null ? "application/octet-stream" : type);
                    file.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    files.put(file);
                }
                out.put("files", files);
                runOnUiThread(() -> { shares.add(out.toString()); deliver(); });
            } catch (Exception e) {
                runOnUiThread(() -> toast("Could not share that to Homebot: " + e.getMessage()));
            }
        });
    }

    private byte[] bytesOf(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return null;
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] block = new byte[65536];
            for (int n = in.read(block); n >= 0; n = in.read(block)) {
                out.write(block, 0, n);
                if (out.size() > MOST_SHARED) return null;
            }
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    private String nameOf(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception ignored) { /* the last part of the address will do */ }
        String last = uri.getLastPathSegment();
        return last == null ? "shared" : last;
    }

    // the page takes these from window.__share when it starts, or at once when it is already there
    private void deliver() {
        if (!pageReady || web == null) return;
        for (String each : shares) web.evaluateJavascript("(window.__share=window.__share||[]).push(" + each + ");window.dispatchEvent(new Event('homebot-share'))", null);
        shares.clear();
    }

    private List<String> lines(String asset) {
        List<String> out = new ArrayList<>();
        try (BufferedReader in = new BufferedReader(new InputStreamReader(getAssets().open(asset), StandardCharsets.UTF_8))) {
            for (String line = in.readLine(); line != null; line = in.readLine()) if (!line.trim().isEmpty()) out.add(line);
        } catch (IOException e) {
            throw new IllegalStateException("missing " + asset, e);
        }
        return out;
    }

    private static boolean answers(String address) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(address + "/api/health").openConnection();
            c.setConnectTimeout(3000);
            c.setReadTimeout(3000);
            return c.getResponseCode() == 200;
        } catch (IOException e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** The address used last time (you are signed in there), else whichever of the others answers first. */
    private String find(String last) {
        if (sites.contains(last) && answers(last)) return last;
        List<Callable<String>> tries = new ArrayList<>();
        for (String each : sites) tries.add(() -> { if (answers(each)) return each; throw new IOException(each); });
        try {
            return background.invokeAny(tries, 10, TimeUnit.SECONDS);
        } catch (Exception e) {
            return "";
        }
    }

    private void connect() {
        if (connecting) return;
        connecting = true;
        show("Looking for Homebot…", false);
        SharedPreferences saved = getPreferences(MODE_PRIVATE);
        String last = saved.getString("site", "");
        background.execute(() -> {
            String found = find(last);
            runOnUiThread(() -> {
                connecting = false;
                if (found.isEmpty()) {
                    show("Can't reach Homebot.\n\nJoin your home Wi-Fi or turn on Tailscale, then try again.\n\nTried:\n" + String.join("\n", sites), true);
                    return;
                }
                saved.edit().putString("site", found).apply();
                String path = site.isEmpty() || web.getUrl() == null ? "/" : web.getUrl().substring(site.length());
                site = found;
                offline.setVisibility(View.GONE);
                web.loadUrl(found + (path.startsWith("/") ? path : "/"));
            });
        });
    }

    private void show(String message, boolean canRetry) {
        status.setText(message);
        retry.setVisibility(canRetry ? View.VISIBLE : View.GONE);
        offline.setVisibility(View.VISIBLE);
    }

    private boolean ours(Uri url) {
        String origin = url.getScheme() + "://" + url.getAuthority();
        return sites.contains(origin);
    }

    /** What the page can ask of the phone: window.HomebotNative. Only Homebot's own pages run scripts here. */
    private class Bridge {
        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException e) {
                return "0";
            }
        }

        @JavascriptInterface
        public void setVolumeScroll(boolean on) { volumeScroll = on; }

        @JavascriptInterface
        public boolean canNotify() { return Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED; }

        @JavascriptInterface
        public void askNotify() {
            if (!canNotify()) runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, ASK_NOTIFY));
        }

        @JavascriptInterface
        public void notify(String title, String body, String tag) {
            if (!canNotify()) return;
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel("agents", "Agents", NotificationManager.IMPORTANCE_HIGH));
            Intent open = new Intent(MainActivity.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            manager.notify(tag, 1, new Notification.Builder(MainActivity.this, "agents")
                    .setSmallIcon(R.drawable.notice).setContentTitle(title).setContentText(body).setAutoCancel(true)
                    .setContentIntent(PendingIntent.getActivity(MainActivity.this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                    .build());
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == ASK_NOTIFY) web.evaluateJavascript("window.dispatchEvent(new Event('homebot-permission'))", null);
    }

    // Attach: the phone's own file and photo picker
    private class Chooser extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picked != null) picked.onReceiveValue(null);
            picked = callback;
            Intent intent = params.createIntent();
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(intent, PICK_FILES);
            } catch (Exception e) {
                picked = null;
                return false;
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code != PICK_FILES || picked == null) return;
        Uri[] files = null;
        ClipData many = data == null ? null : data.getClipData();
        if (result == RESULT_OK && many != null) {
            files = new Uri[many.getItemCount()];
            for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
        } else if (result == RESULT_OK && data != null && data.getData() != null) {
            files = new Uri[] { data.getData() };
        }
        picked.onReceiveValue(files); // null = cancelled; the page must always hear back
        picked = null;
    }

    // Saved to Downloads by the app itself: the system downloader would not trust your server's certificate.
    private void download(String url, String disposition, String type) {
        Uri from = Uri.parse(url);
        if (!ours(from)) {
            toast("Only files from your Homebot can be downloaded.");
            return;
        }
        int encoded = disposition == null ? -1 : disposition.indexOf("filename*=UTF-8''");
        String name = encoded >= 0 ? Uri.decode(disposition.substring(encoded + 17)) : URLUtil.guessFileName(url, disposition, type);
        String cookie = CookieManager.getInstance().getCookie(url);
        boolean update = "/api/app".equals(from.getPath());
        toast("Downloading " + name + "…");
        background.execute(() -> {
            ContentResolver files = getContentResolver();
            Uri saved = null;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(5000);
                c.setReadTimeout(30000);
                if (cookie != null) c.setRequestProperty("Cookie", cookie);
                if (c.getResponseCode() != 200) throw new IOException("answer " + c.getResponseCode());
                ContentValues entry = new ContentValues();
                entry.put(MediaStore.Downloads.DISPLAY_NAME, name);
                if (type != null && !type.isEmpty()) entry.put(MediaStore.Downloads.MIME_TYPE, type);
                entry.put(MediaStore.Downloads.IS_PENDING, 1);
                saved = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, entry);
                if (saved == null) throw new IOException("no room in Downloads");
                try (InputStream in = c.getInputStream(); OutputStream out = files.openOutputStream(saved)) {
                    byte[] block = new byte[65536];
                    for (int n = in.read(block); n >= 0; n = in.read(block)) out.write(block, 0, n);
                }
                entry.clear();
                entry.put(MediaStore.Downloads.IS_PENDING, 0);
                files.update(saved, entry, null, null);
                Uri done = saved;
                runOnUiThread(() -> {
                    if (update) install(done); else toast("Saved to Downloads: " + name);
                });
            } catch (Exception e) {
                if (saved != null) files.delete(saved, null, null);
                runOnUiThread(() -> toast("Download failed: " + e.getMessage()));
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    // Android asks before installing, and refuses a build signed with a different key
    private void install(Uri apk) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(apk, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (Exception e) {
            toast("Open the file in Downloads to install it.");
        }
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private class Client extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) { pageReady = false; }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = url != null && ours(Uri.parse(url));
            if (pageReady) startForegroundService(new Intent(MainActivity.this, KeepAlive.class));
            deliver();
        }

        // only your server's pages stay in the app; other links open in the browser
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (ours(url)) return false;
            String scheme = url.getScheme();
            if ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme)) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, url)); } catch (Exception ignored) { /* nothing can open it */ }
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) show("Homebot didn't load: " + error.getDescription(), true);
        }
    }

    // back from another app, possibly on another network: move to an address that answers
    @Override
    protected void onResume() {
        super.onResume();
        String current = site;
        if (current.isEmpty() || connecting) return;
        background.execute(() -> {
            // one failed check is common while the network reconnects after doze
            for (int i = 0; i < 4; i++) {
                if (answers(current)) return;
                if (i < 3) try { Thread.sleep(1500); } catch (InterruptedException e) { return; }
            }
            runOnUiThread(this::connect);
        });
    }

    @Override
    protected void onDestroy() {
        if (isFinishing()) stopService(new Intent(this, KeepAlive.class));
        super.onDestroy();
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        if (volumeScroll && offline.getVisibility() != View.VISIBLE && (key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) { // holding the button repeats
                web.evaluateJavascript(volumeScript + "(" + (key == KeyEvent.KEYCODE_VOLUME_UP ? -1 : 1) + ")", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (offline.getVisibility() == View.VISIBLE) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript(backScript, (closed) -> {
            if ("true".equals(closed)) return;
            if (web.canGoBack()) web.goBack(); else finish();
        });
    }
}
