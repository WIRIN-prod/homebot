package com.homebot.app;

import android.annotation.SuppressLint;
import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps the app's process, and so its page connections and its Tailscale connection, alive in the background until you tap Disconnect.
 * While Homebot isn't in front it also asks the server for new notices and posts them itself: the page may be closed or asleep.
 */
public class KeepAlive extends Service {
    static final String DISCONNECT = "disconnect";
    private static final String LOOK = "com.homebot.app.LOOK";
    private static final String OFF = "noticesOff", SHOWN = "noticeShown", TOLD = "signInTold"; // in MainActivity.saved
    private static final long SCREEN_ON = 30_000, SCREEN_OFF = 180_000; // Android stretches the second to about 9 minutes once the phone has been still for long
    static volatile boolean running;
    private final ExecutorService background = Executors.newSingleThreadExecutor();
    private final AtomicBoolean looking = new AtomicBoolean();
    private List<String> sites;
    private String best = ""; // the way to the server that worked last time: a site, or VIA and a site
    private boolean shown;
    // a receiver, not a service start: Android keeps the phone awake until onReceive returns, by which time look() has its own wake lock
    private final BroadcastReceiver alarm = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) { next(); look(); }
    };

    @Override
    @SuppressLint("UnspecifiedRegisterReceiverFlag") // the flag is new in 33; before that our own signature permission does the same
    public void onCreate() {
        super.onCreate();
        running = true;
        sites = MainActivity.lines(this, "sites.txt");
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(alarm, new IntentFilter(LOOK), RECEIVER_NOT_EXPORTED);
        else registerReceiver(alarm, new IntentFilter(LOOK), LOOK, null); // LOOK is also the permission in the manifest
    }

    @Override
    public void onDestroy() {
        running = false;
        getSystemService(AlarmManager.class).cancel(again());
        unregisterReceiver(alarm);
        background.shutdownNow();
        super.onDestroy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.getBooleanExtra(DISCONNECT, false)) { // the notification's button: stop, and close the app
            for (ActivityManager.AppTask task : getSystemService(ActivityManager.class).getAppTasks()) task.finishAndRemoveTask();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (shown) return START_STICKY;
        try {
            connected();
        } catch (IllegalStateException e) { // Android restarted the app in the background and won't let it stay: opening Homebot starts it again
            stopSelf();
            return START_NOT_STICKY;
        }
        shown = true;
        next();
        look();
        return START_STICKY;
    }

    private void connected() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("homebot-connected", "Connection", NotificationManager.IMPORTANCE_LOW));
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        Intent off = new Intent(this, KeepAlive.class).putExtra(DISCONNECT, true);
        int immutable = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        Notification note = new Notification.Builder(this, "homebot-connected")
                .setSmallIcon(R.drawable.notice)
                .setContentTitle("Homebot is connected")
                .setContentText("Notifications keep coming. Disconnect stops them.")
                .setOngoing(true)
                .setContentIntent(PendingIntent.getActivity(this, 0, open, immutable))
                .addAction(new Notification.Action.Builder(null, "Disconnect", PendingIntent.getService(this, 1, off, immutable)).build())
                .build();
        // specialUse, not dataSync: Android 15 stops a dataSync service after 6 hours
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, note);
    }

    /** Swiped away: carry on, unless there is nothing to tell (notifications off, or Homebot locked). */
    @Override
    public void onTaskRemoved(Intent root) {
        if (MainActivity.saved(this).getString(OFF, null) == null) stopSelf();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    // ---- what the page and the service agree on ----

    /** The page's choices. off: the kinds turned off, comma-separated. The page is signed in when it calls this. */
    static void watch(Context context, boolean on, String off) {
        MainActivity.saved(context).edit().putString(OFF, on ? off : null).remove(TOLD).apply();
        context.getSystemService(NotificationManager.class).cancel("sign-in", 1);
    }

    /** Marks every notice up to this id as shown, and says which was the last before: whoever marks one first, page or service, shows it. */
    static synchronized long noticed(Context context, long id) {
        SharedPreferences saved = MainActivity.saved(context);
        long before = saved.getLong(SHOWN, -1);
        if (id > before) saved.edit().putLong(SHOWN, id).apply();
        return before;
    }

    /** channel: the id of one in MainActivity.channels; url: what a tap opens, if it is on one of Homebot's sites, or null. */
    static void post(Context context, String channel, String title, String body, String tag, String url) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager.getNotificationChannel(channel) == null) channel = "finished"; // Android drops one without a channel
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (url != null) open.putExtra(MainActivity.OPEN, url);
        manager.notify(tag, 1, new Notification.Builder(context, channel)
                .setSmallIcon(R.drawable.notice).setContentTitle(title).setContentText(body).setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(context, java.util.Objects.hashCode(tag), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build());
    }

    // ---- looking for notices ----

    private PendingIntent again() {
        return PendingIntent.getBroadcast(this, 2, new Intent(LOOK).setPackage(getPackageName()), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void next() {
        long wait = getSystemService(PowerManager.class).isInteractive() ? SCREEN_ON : SCREEN_OFF;
        getSystemService(AlarmManager.class).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + wait, again());
    }

    private void look() {
        String off = MainActivity.saved(this).getString(OFF, null);
        if (off == null || MainActivity.resumed || !looking.compareAndSet(false, true)) return;
        MainActivity.startTailnet(getApplicationContext(), sites, null); // already running, unless Android restarted the app without its page
        PowerManager.WakeLock awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "homebot:look");
        awake.setReferenceCounted(false);
        awake.acquire(60_000);
        background.execute(() -> {
            try {
                ask(off);
            } catch (InterruptedException e) {
                // disconnected
            } finally {
                looking.set(false);
                awake.release();
            }
        });
    }

    /** Tries each address you are signed in to, directly and through Homebot's Tailscale connection, until one answers. */
    private void ask(String off) throws InterruptedException {
        MainActivity.networkChanged();
        List<String> ways = new ArrayList<>(), tunneled = new ArrayList<>();
        for (String site : sites) {
            if (cookie(site) == null) continue;
            ways.add(site);
            if (MainActivity.onTailnet(site)) tunneled.add(MainActivity.VIA + site);
        }
        ways.addAll(tunneled);
        if (ways.remove(best)) ways.add(0, best);
        boolean refused = ways.isEmpty(); // Android drops the cookie once the sign-in has expired
        Boolean tunnel = null; // asked once: it can take 15 s
        for (String way : ways) {
            boolean through = way.startsWith(MainActivity.VIA);
            if (through && tunnel == null) tunnel = MainActivity.tailnetOn && MainActivity.tunnelReady();
            if (through && !tunnel) continue;
            int answer = fetch(through ? way.substring(MainActivity.VIA.length()) : way, through ? MainActivity.tunnel() : Proxy.NO_PROXY, off);
            if (answer == 200) {
                best = way;
                return;
            }
            if (answer == 401) refused = true;
        }
        SharedPreferences saved = MainActivity.saved(this);
        // asked again: you may have locked Homebot, or opened it, meanwhile
        if (!refused || MainActivity.resumed || saved.getString(OFF, null) == null || saved.getBoolean(TOLD, false)) return;
        saved.edit().putBoolean(TOLD, true).apply();
        post(this, "needs_you", "Sign in to Homebot again", "Your sign-in has expired. Notifications continue once you sign in.", "sign-in", null);
    }

    private static String cookie(String site) {
        String all = CookieManager.getInstance().getCookie(site);
        return all != null && all.contains("__Host-homebot_session=") ? all : null;
    }

    /** Posts what is new; returns the server's answer, 0 when there was none. */
    private int fetch(String site, Proxy via, String off) {
        HttpURLConnection c = null;
        try {
            long last = MainActivity.saved(this).getLong(SHOWN, -1);
            c = (HttpURLConnection) new URL(site + "/agents/api/notices?off=" + Uri.encode(off) + (last < 0 ? "" : "&after=" + last)).openConnection(via);
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(5000);
            c.setReadTimeout(10000);
            c.setRequestProperty("Cookie", cookie(site));
            int answer = c.getResponseCode();
            if (answer != 200) return answer;
            java.io.ByteArrayOutputStream text = new java.io.ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] block = new byte[8192];
                for (int n = in.read(block); n >= 0; n = in.read(block)) text.write(block, 0, n);
            }
            JSONObject found = new JSONObject(new String(text.toByteArray(), StandardCharsets.UTF_8));
            if (MainActivity.resumed || MainActivity.saved(this).getString(OFF, null) == null) return 200; // opened or locked meanwhile: the page shows them
            JSONArray notices = found.getJSONArray("notices");
            for (int i = 0; i < notices.length(); i++) {
                JSONObject n = notices.getJSONObject(i);
                long id = n.getLong("id");
                if (noticed(this, id) < id) post(this, n.getString("channel"), n.getString("title"), n.getString("text"), n.getString("tag"), site + n.getString("url"));
            }
            noticed(this, found.getLong("last"));
            return 200;
        } catch (IOException | org.json.JSONException e) {
            return 0; // the next look tries again
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
