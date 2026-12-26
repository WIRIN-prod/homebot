package com.homebot.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipboardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioAttributes;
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
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.CookieManager;
import android.webkit.HttpAuthHandler;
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

import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Authenticator;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.net.PasswordAuthentication;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import tailnet.Tailnet;

/** Homebot in a window of its own: finds whichever of the server's addresses answers, and shows it. */
public class MainActivity extends Activity {
    private final List<String> sites = new ArrayList<>();
    private Sites known;               // which addresses are Homebot's, and which an app's
    private FrameLayout root;
    private WebView appWeb;            // an app's page, in a window of its own with nothing of the phone's; else null
    private LinearLayout appScreen;    // that window and its way back
    private final String bridgeKey = random(); // only Homebot's own top page is given it: see bridge.js
    private final ExecutorService background = Executors.newCachedThreadPool();
    private static final int PICK_FILES = 1, ASK_NOTIFY = 2;
    private static final int BACKGROUND = Color.rgb(30, 30, 30); // the theme's #1e1e1e
    private String volumeScript = "";
    private String backScript = "";
    private volatile boolean volumeScroll = true; // the page's setting
    private ValueCallback<Uri[]> picked;           // the page waiting for chosen files
    private String site = "";          // the address on screen
    private String opening;            // a tapped notification's path, until a Homebot page can load it
    static final String OPEN = "url";
    private boolean connecting;
    private final List<String> shares = new ArrayList<>(); // what was shared to Homebot, until a Homebot page is there to take it
    private boolean pageReady;
    static volatile boolean resumed; // in front: the page tells you things itself, so KeepAlive needn't
    private volatile boolean retrying; // one onResume check at a time
    private WebView web;
    private LinearLayout offline;
    private TextView status;
    private Button retry;
    private Button signIn;
    // Homebot's own way onto your tailnet, so the Tailscale app needn't be on: a proxy port once started
    // static: tsnet lives as long as the process, which can outlast this activity (KeepAlive), and Go can't start it twice
    private static volatile int tunnelPort;
    static volatile boolean tailnetOn; // started (or starting) in this process
    private static volatile boolean tailnetTried;
    private boolean tunneled; // the site on screen is reached through it
    static final String VIA = "tailnet ";
    private static final String PROXY_USER = "homebot"; // tailnet.go's user name and realm

    private static String random() {
        byte[] bytes = new byte[24];
        new SecureRandom().nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.NO_WRAP | Base64.URL_SAFE);
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        channels();
        sites.addAll(lines(this, "sites.txt"));
        volumeScript = String.join("\n", lines(this, "volume.js"));
        backScript = String.join("\n", lines(this, "back.js"));
        known = known(this, sites);

        root = new FrameLayout(this);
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
        // Android puts an interface in every frame, previewed pages included, so each call takes a key that bridge.js
        // gets in Homebot's top page alone. A WebView too old for that gets no bridge, and works as a browser does.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            Set<String> origins = new HashSet<>();
            for (String each : sites) origins.add(Uri.parse(each).getScheme() + "://" + Uri.parse(each).getEncodedAuthority());
            web.addJavascriptInterface(new Bridge(), "HomebotBridge");
            WebViewCompat.addDocumentStartJavaScript(web, String.join("\n", lines(this, "bridge.js")) + "('" + bridgeKey + "')", origins);
        }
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
        signIn = new Button(this);
        signIn.setText("Sign in to Tailscale");
        signIn.setOnClickListener((v) -> {
            String url = Tailnet.loginURL();
            if (!url.isEmpty()) try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { /* no browser */ }
        });
        offline.addView(signIn, new LinearLayout.LayoutParams(-2, -2));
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
        opening = linkIn(getIntent());
        startTailnet(getApplicationContext(), sites, (text) -> runOnUiThread(() -> { if (!isFinishing() && !isDestroyed()) crashed(text); }));
        connect();
    }

    /** One per kind of notification, so each has its own sound and switch in Android's settings. Android keeps what a channel was created with: a new sound needs a new id. */
    private void channels() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.deleteNotificationChannel("agents"); // the only one before 1.3.3
        channel(manager, "needs_you", "Needs you", NotificationManager.IMPORTANCE_HIGH);
        channel(manager, "finished", "Finished", NotificationManager.IMPORTANCE_HIGH);
        channel(manager, "usage", "Usage", NotificationManager.IMPORTANCE_DEFAULT);
        channel(manager, "board", "Board", NotificationManager.IMPORTANCE_DEFAULT);
        channel(manager, "apps", "Apps", NotificationManager.IMPORTANCE_HIGH);
    }

    private void channel(NotificationManager manager, String id, String name, int importance) {
        NotificationChannel channel = new NotificationChannel(id, name, importance);
        // res/raw/<id>.wav by name: its number changes between builds, and Android keeps the address
        channel.setSound(Uri.parse("android.resource://" + getPackageName() + "/raw/" + id), new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
        manager.createNotificationChannel(channel);
    }

    /** What the app remembers, shared with KeepAlive. The name is the one getPreferences used before 1.4.0. */
    static SharedPreferences saved(Context context) { return context.getSharedPreferences("MainActivity", MODE_PRIVATE); }

    static Sites known(Context context, List<String> sites) { return new Sites(sites, lines(context, "app-ports.txt").get(0)); }

    static boolean onTailnet(String site) {
        String host = Uri.parse(site).getHost();
        if (host == null) return false;
        if (host.endsWith(".ts.net")) return true;
        String[] parts = host.split("\\.");
        if (parts.length != 4 || !"100".equals(parts[0])) return false;
        try { int second = Integer.parseInt(parts[1]); return second >= 64 && second < 128; } catch (NumberFormatException e) { return false; } // 100.64.0.0/10
    }

    /** crashed: shows why it failed; null when there is no screen to show it on, and then a later call may try again. */
    static void startTailnet(Context context, List<String> sites, Consumer<String> crashed) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) return; // older WebView: the Tailscale app it is
        Sites known = known(context, sites);
        StringBuilder allowed = new StringBuilder();
        for (String each : sites) {
            if (onTailnet(each)) for (String address : known.reach(each)) allowed.append(address).append('\n');
        }
        if (allowed.length() == 0 || tailnetTried) return; // already running (or failed) in this process: reuse it
        // a crash in the Go part takes the whole app down: if the last start never got past it, skip it this time and say why
        SharedPreferences saved = saved(context);
        File report = new File(context.getFilesDir(), "tailnet-crash.txt");
        boolean failed = saved.getBoolean("tailnetStarting", false);
        if (failed && crashed == null) return; // left for the next time Homebot is opened
        tailnetTried = true;
        if (failed) {
            saved.edit().putBoolean("tailnetStarting", false).commit();
            String text;
            try { text = new String(Files.readAllBytes(report.toPath()), StandardCharsets.UTF_8); } catch (IOException e) { text = ""; }
            crashed.accept(text.isEmpty() ? "(no report: it crashed before it could write one)" : text);
            return;
        }
        saved.edit().putBoolean("tailnetStarting", true).commit(); // commit, not apply: it must be on disk before a crash
        tailnetOn = true;
        new Thread(() -> {
            try {
                Tailnet.crashLog(report.getPath());
                Tailnet.setInterfaces(interfaces());
                int port = (int) Tailnet.start(context.getFilesDir() + "/tailnet", allowed.toString());
                signInToProxy(port, Tailnet.secret());
                tunnelPort = port;
            } catch (Throwable e) { // Throwable: a library that won't load is an Error, and would crash the app
                tailnetOn = false;
                if (crashed != null) crashed.accept(android.util.Log.getStackTraceString(e)); else tailnetTried = false;
            }
            // shortcut: only crashes in the first 20 s are noticed, enough for start-up; a later one just restarts the app
            // main looper, not the WebView: it must still run if this activity is gone by then
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> saved.edit().putBoolean("tailnetStarting", false).apply(), 20000);
        }).start();
    }

    // for HttpURLConnection; the WebViews answer in onReceivedHttpAuthRequest
    private static void signInToProxy(int port, String secret) {
        Authenticator.setDefault(new Authenticator() {
            @Override
            protected PasswordAuthentication getPasswordAuthentication() {
                if (getRequestorType() != RequestorType.PROXY || getRequestingPort() != port || !"127.0.0.1".equals(getRequestingHost())) return null;
                return new PasswordAuthentication(PROXY_USER, secret.toCharArray());
            }
        });
    }

    // no page of Homebot's or an app's can be at 127.0.0.1 (cleartext is off), so only the proxy asks this
    private static void answerProxy(HttpAuthHandler handler, String host, String realm) {
        if (tunnelPort > 0 && "127.0.0.1".equals(host) && PROXY_USER.equals(realm)) handler.proceed(PROXY_USER, Tailnet.secret());
        else handler.cancel(); // what a WebViewClient does by default
    }

    private void crashed(String text) {
        new AlertDialog.Builder(this)
                .setTitle("Homebot's Tailscale connection failed")
                .setMessage("Homebot opened without it, so join your home Wi-Fi for now. It will try again next time.\n\n" + text)
                .setPositiveButton("Copy report", (d, w) -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Homebot report", text)))
                .setNegativeButton("Close", null)
                .show();
    }

    // Android won't let Go list the network interfaces, so Java does it: "name index mtu flags addr/bits ...", flags as Go's net.Flags
    private static String interfaces() {
        StringBuilder out = new StringBuilder();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                int flags = (n.isUp() ? 1 | 32 : 0) | (n.isLoopback() ? 4 : 0) | (n.isPointToPoint() ? 8 : 0) | (n.supportsMulticast() ? 16 : 0);
                out.append(n.getName()).append(' ').append(n.getIndex()).append(' ').append(n.getMTU()).append(' ').append(flags);
                for (InterfaceAddress a : n.getInterfaceAddresses()) {
                    out.append(' ').append(a.getAddress().getHostAddress().replaceAll("%.*", "")).append('/').append(a.getNetworkPrefixLength());
                }
                out.append('\n');
            }
        } catch (Exception ignored) { /* none known: Tailscale waits for a network */ }
        return out.toString();
    }

    /** Tells Homebot's Tailscale connection which networks the phone is on now. */
    static void networkChanged() { if (tunnelPort > 0) Tailnet.setInterfaces(interfaces()); }

    static Proxy tunnel() {
        return new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", tunnelPort));
    }

    private Proxy route() {
        return tunneled ? tunnel() : Proxy.NO_PROXY;
    }

    /** Until the app has joined your tailnet once, signing in to Tailscale comes first: the sign-in address, else "". */
    private String needsLogin() {
        SharedPreferences saved = saved(this);
        if (saved.getBoolean("tailnetIn", false)) return "";
        try {
            for (int i = 0; i < 40 && tailnetOn; i++) { // up to 12 s for Tailscale to say which
                if (tunnelPort > 0) {
                    if (Tailnet.ready()) { saved.edit().putBoolean("tailnetIn", true).apply(); return ""; }
                    String url = Tailnet.loginURL();
                    if (!url.isEmpty()) return url;
                }
                Thread.sleep(300);
            }
        } catch (InterruptedException e) { /* look for Homebot anyway */ }
        return "";
    }

    // up to 15 s for Homebot's Tailscale connection; false at once when it needs you to sign in
    static boolean tunnelReady() throws InterruptedException {
        for (int i = 0; i < 50; i++) {
            if (tunnelPort > 0 && Tailnet.ready()) return true;
            if (tunnelPort > 0 && !Tailnet.loginURL().isEmpty()) return false;
            Thread.sleep(300);
        }
        return false;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        take(intent);
        String path = linkIn(intent);
        if (path != null || Intent.ACTION_SEND.equals(intent.getAction()) || Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) closeApp();
        if (path == null) return;
        // connected: load it on the site (and proxy route) already in use; otherwise connect() picks it up
        if (!site.isEmpty() && !connecting && offline.getVisibility() != View.VISIBLE) web.loadUrl(site + path);
        else opening = path;
    }

    /** A tapped notification's chat: its path and query, only if the link is on one of Homebot's sites; else null. */
    private String linkIn(Intent intent) {
        String url = intent == null ? null : intent.getStringExtra(OPEN);
        if (url == null) return null;
        Uri link = Uri.parse(url);
        if (link.getScheme() == null || link.getAuthority() == null || !ours(link)) return null;
        // this activity is exported: any app could send this extra, so it only ever opens a screen to look at (a chat, terminal, app, ticket, file or folder), nothing else
        String path = link.getEncodedPath() == null || link.getEncodedPath().isEmpty() ? "/" : link.getEncodedPath();
        String query = link.getEncodedQuery();
        if (!"/".equals(path) || query == null || !query.matches("(s|term|app|chat|ticket|file|path)=[A-Za-z0-9_.:%!'()*~/+-]{0,200}")) return null;
        return "/?" + query;
    }

    /** The "connected" service, once a Homebot page shows: only while in front, as Android 12+ refuses it from the background. */
    private void keepAlive() {
        if (!resumed || !pageReady || KeepAlive.running || isFinishing()) return;
        try { startForegroundService(new Intent(this, KeepAlive.class)); } catch (Exception e) { /* refused: the next resume tries again */ }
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
                int room = Shares.MOST_TOGETHER;
                if (streams.size() > Shares.MOST_FILES) runOnUiThread(() -> toast("Only the first " + Shares.MOST_FILES + " shared files were taken."));
                for (Uri uri : streams.subList(0, Math.min(streams.size(), Shares.MOST_FILES))) {
                    byte[] bytes = fromAnotherApp(uri) ? Shares.read(() -> getContentResolver().openInputStream(uri), Math.min(room, Shares.MOST_EACH)) : null;
                    if (bytes == null) { runOnUiThread(() -> toast("A shared file was too large or could not be read.")); continue; }
                    room -= bytes.length;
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

    /** Homebot reads with its own rights, so a share must not point it at what is its own. */
    private boolean fromAnotherApp(Uri uri) {
        ProviderInfo owner = uri.getHost() == null ? null : getPackageManager().resolveContentProvider(uri.getHost(), 0);
        return Shares.allowed(uri.getScheme(), owner == null ? null : owner.packageName, getPackageName());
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

    static List<String> lines(Context context, String asset) {
        List<String> out = new ArrayList<>();
        try (BufferedReader in = new BufferedReader(new InputStreamReader(context.getAssets().open(asset), StandardCharsets.UTF_8))) {
            for (String line = in.readLine(); line != null; line = in.readLine()) if (!line.trim().isEmpty()) out.add(line);
        } catch (IOException e) {
            throw new IllegalStateException("missing " + asset, e);
        }
        return out;
    }

    private static boolean answers(String address, Proxy via) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(address + "/api/health").openConnection(via);
            c.setConnectTimeout(3000);
            c.setReadTimeout(3000);
            return c.getResponseCode() == 200;
        } catch (IOException e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** The address used last time (you are signed in there), else whichever answers first, directly or through
     *  Homebot's own Tailscale connection (those come back starting with VIA). */
    private String find(String last) {
        if (sites.contains(last) && answers(last, Proxy.NO_PROXY)) return last;
        List<Callable<String>> tries = new ArrayList<>();
        for (String each : sites) {
            tries.add(() -> { if (answers(each, Proxy.NO_PROXY)) return each; throw new IOException(each); });
            if (onTailnet(each) && WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
                tries.add(() -> { if (tunnelReady() && answers(each, tunnel())) return VIA + each; throw new IOException(each); });
            }
        }
        try {
            return background.invokeAny(tries, 20, TimeUnit.SECONDS);
        } catch (Exception e) {
            return "";
        }
    }

    private void connect() {
        if (connecting) return;
        closeApp(); // it may be on an address that no longer answers
        connecting = true;
        show("Looking for Homebot…", false);
        SharedPreferences saved = saved(this);
        String last = saved.getString("site", "");
        background.execute(() -> {
            if (!needsLogin().isEmpty()) {
                runOnUiThread(() -> {
                    connecting = false;
                    show("Welcome to Homebot.\n\nFirst, add this app to your Tailscale network: sign in with the Tailscale account your server uses, then come back here.\n\nAfter that, sign in to Homebot with your passphrase.", false);
                    signIn.setVisibility(View.VISIBLE);
                });
                return;
            }
            String answer = find(last);
            String login = tunnelPort > 0 ? Tailnet.loginURL() : "";
            runOnUiThread(() -> {
                connecting = false;
                if (isDestroyed()) return;
                if (answer.isEmpty()) {
                    if (!login.isEmpty()) {
                        show("Can't reach Homebot.\n\nSign in to Tailscale once and Homebot reaches your server from anywhere, without the Tailscale app. Or join your home Wi-Fi.", true);
                        signIn.setVisibility(View.VISIBLE);
                        return;
                    }
                    show("Can't reach Homebot.\n\nJoin your home Wi-Fi or check that the server is online, then try again.\n\nTried:\n" + String.join("\n", sites), true);
                    return;
                }
                boolean through = answer.startsWith(VIA);
                String found = through ? answer.substring(VIA.length()) : answer;
                saved.edit().putString("site", found).apply();
                String path = opening != null ? opening : site.isEmpty() || web.getUrl() == null ? "/" : web.getUrl().substring(site.length());
                opening = null;
                site = found;
                tunneled = through;
                offline.setVisibility(View.GONE);
                Runnable load = () -> web.loadUrl(found + (path.startsWith("/") ? path : "/"));
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) load.run();
                else if (through) ProxyController.getInstance().setProxyOverride(tailnetProxy(), this::runOnUiThread, load);
                else ProxyController.getInstance().clearProxyOverride(this::runOnUiThread, load);
            });
        });
    }

    // Only the tailnet's addresses go through the proxy, which refuses everything else: an app's page may load from the internet.
    // shortcut: a WebView too old for reverse bypass sends everything to the proxy, and such loads fail when away from home
    private ProxyConfig tailnetProxy() {
        ProxyConfig.Builder config = new ProxyConfig.Builder().addProxyRule("127.0.0.1:" + tunnelPort);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS)) {
            config.setReverseBypassEnabled(true);
            for (String each : sites) if (onTailnet(each)) config.addBypassRule(Uri.parse(each).getHost());
        }
        return config.build();
    }

    private void show(String message, boolean canRetry) {
        status.setText(message);
        retry.setVisibility(canRetry ? View.VISIBLE : View.GONE);
        signIn.setVisibility(View.GONE);
        offline.setVisibility(View.VISIBLE);
    }

    private boolean ours(Uri url) { return known.kind(url.toString()) == Sites.Kind.HOMEBOT; }

    /** Another app, or anything else on the web, opens outside; nothing else (a phone call, another app's link) opens at all. */
    private void browse(Uri url) {
        String scheme = url.getScheme();
        if ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme)) {
            try { startActivity(new Intent(Intent.ACTION_VIEW, url)); } catch (Exception ignored) { /* nothing can open it */ }
        }
    }

    /** An app gets a window of its own: no script bridge, notifications, sharing or downloads, only the file picker. */
    private void openApp(Uri url) {
        closeApp();
        appWeb = new WebView(this);
        WebSettings settings = appWeb.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        appWeb.setWebChromeClient(new Chooser());
        appWeb.setDownloadListener((from, agent, disposition, type, length) -> toast("The Android app can't download from apps. Open this one in your browser."));

        Button back = new Button(this);
        back.setText("← Homebot");
        back.setOnClickListener((v) -> closeApp());
        TextView where = new TextView(this); // whose page this is
        where.setTextColor(Color.rgb(229, 229, 229));
        where.setSingleLine();
        where.setEllipsize(android.text.TextUtils.TruncateAt.START);
        where.setPadding(24, 0, 24, 0);
        where.setText(url.getAuthority());
        appWeb.setWebViewClient(new AppClient(where));

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.addView(back);
        bar.addView(where, new LinearLayout.LayoutParams(0, -2, 1));
        appScreen = new LinearLayout(this);
        appScreen.setOrientation(LinearLayout.VERTICAL);
        appScreen.setBackgroundColor(BACKGROUND);
        appScreen.addView(bar);
        appScreen.addView(appWeb, new LinearLayout.LayoutParams(-1, 0, 1));
        root.addView(appScreen);
        web.setVisibility(View.INVISIBLE); // hidden from screen readers and the keyboard too
        appWeb.requestFocus();
        appWeb.loadUrl(url.toString());
    }

    private void closeApp() {
        if (appWeb == null) return;
        root.removeView(appScreen);
        ((ViewGroup) appWeb.getParent()).removeView(appWeb);
        appWeb.destroy();
        appWeb = null;
        appScreen = null;
        web.setVisibility(View.VISIBLE);
    }

    private class AppClient extends WebViewClient {
        private final TextView where;

        AppClient(TextView where) { this.where = where; }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            Sites.Kind kind = known.kind(url.toString());
            // frames are the app's own business (an embedded map, say): there is nothing here for them to reach
            if (!request.isForMainFrame() || kind == Sites.Kind.APP || known.signsIn(url.toString())) return false;
            if (view != appWeb) return true;
            if (kind == Sites.Kind.HOMEBOT) closeApp(); // a link back: Homebot is shown as it was left, never at the app's choice of page
            else browse(url);
            return true;
        }

        @Override
        public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String realm) { answerProxy(handler, host, realm); }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reload) { where.setText(Uri.parse(url).getAuthority()); }
    }

    /** What the page can ask of the phone, through window.HomebotNative (bridge.js). A call without the key does nothing. */
    private class Bridge {
        private boolean homebot(String key) { return bridgeKey.equals(key); }

        @JavascriptInterface
        public String version(String key) {
            if (!homebot(key)) return "0";
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException e) {
                return "0";
            }
        }

        @JavascriptInterface
        public void setVolumeScroll(String key, boolean on) { if (homebot(key)) volumeScroll = on; }

        @JavascriptInterface
        public boolean canNotify(String key) { return homebot(key) && allowedToNotify(); }

        private boolean allowedToNotify() { return Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED; }

        @JavascriptInterface
        public void askNotify(String key) {
            if (homebot(key) && !allowedToNotify()) runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, ASK_NOTIFY));
        }

        /** kind: the id of a channel above; url: the chat to open when tapped, loaded only if it is on one of Homebot's sites. */
        @JavascriptInterface
        public void notifyAs(String key, String kind, String title, String body, String tag, String url) {
            if (!canNotify(key)) return;
            KeepAlive.post(MainActivity.this, kind, title, body, tag, url);
        }

        /** Since 1.4.0: which notifications you want, for when the page is closed. See KeepAlive.watch and noticed. */
        @JavascriptInterface
        public void watch(String key, boolean on, String off) { if (homebot(key)) KeepAlive.watch(MainActivity.this, on, off); }

        @JavascriptInterface
        public long noticed(String key, long id) { return homebot(key) ? KeepAlive.noticed(MainActivity.this, id) : id; }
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
        Proxy via = route();
        toast("Downloading " + name + "…");
        background.execute(() -> {
            ContentResolver files = getContentResolver();
            Uri saved = null;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection(via);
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
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            pageReady = false;
            // a way in that shouldOverrideUrlLoading never saw: an app must not load beside the bridge
            if (url != null && known.kind(url) == Sites.Kind.APP) {
                view.stopLoading();
                openApp(Uri.parse(url));
            }
        }

        @Override
        public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String realm) { answerProxy(handler, host, realm); }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = url != null && ours(Uri.parse(url));
            keepAlive();
            deliver();
        }

        // Homebot's pages stay here, apps open in their own window, other links open in the browser
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (ours(url)) return false;
            if (!request.isForMainFrame() && !request.hasGesture()) return true; // a frame opens nothing on its own
            if (known.kind(url.toString()) == Sites.Kind.APP) openApp(url);
            else browse(url);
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
        resumed = true;
        keepAlive();
        String current = site;
        if (connecting || retrying || isFinishing()) return;
        background.execute(MainActivity::networkChanged);
        // back from signing in to Tailscale (or anywhere) with nothing on screen: look again
        if (current.isEmpty() || offline.getVisibility() == View.VISIBLE) {
            if (retry.getVisibility() == View.VISIBLE || signIn.getVisibility() == View.VISIBLE) connect();
            return;
        }
        Proxy via = route();
        retrying = true;
        background.execute(() -> {
            try {
                // one failed check is common while the network reconnects after doze
                for (int i = 0; i < 4; i++) {
                    if (answers(current, via)) return;
                    if (i < 3) Thread.sleep(1500);
                }
                runOnUiThread(() -> { if (!isDestroyed() && !isFinishing()) connect(); });
            } catch (InterruptedException e) {
                // shutting down
            } finally {
                retrying = false;
            }
        });
    }

    // the process lives on (KeepAlive): without this the closed page would go on running, and notify beside a new one
    @Override
    protected void onDestroy() {
        if (web != null) {
            closeApp();
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }

    @Override
    protected void onPause() {
        resumed = false;
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        if (volumeScroll && appWeb == null && offline.getVisibility() != View.VISIBLE && (key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN)) {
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
        if (appWeb != null) {
            if (appWeb.canGoBack()) appWeb.goBack(); else closeApp();
            return;
        }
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
