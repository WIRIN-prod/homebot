package com.homebot.app;

import static com.homebot.app.Sites.Kind.APP;
import static com.homebot.app.Sites.Kind.HOMEBOT;
import static com.homebot.app.Sites.Kind.OTHER;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;

import org.junit.Test;

public class SitesTest {
    private final Sites sites = new Sites(Arrays.asList("https://homebot.local:18443", "https://192.0.2.10:18443", "https://box.example.ts.net"), "18500-18539");

    private void is(Sites.Kind kind, String... urls) {
        for (String url : urls) assertEquals(url, kind, sites.kind(url));
    }

    @Test
    public void homebot() {
        is(HOMEBOT, "https://homebot.local:18443", "https://homebot.local:18443/?app=todo", "HTTPS://Homebot.Local:18443/x",
                "https://192.0.2.10:18443/", "https://box.example.ts.net/", "https://box.example.ts.net:443/");
    }

    @Test
    public void apps() {
        is(APP, "https://todo.homebot.local:18443/", "https://homebot.local:18500", "https://homebot.local:18539/api/items?x=1",
                "https://192.0.2.10:18507/", "https://box.example.ts.net:18500/", "https://my-todo2.box.example.ts.net/");
    }

    @Test
    public void lookAlikeNames() {
        is(OTHER, "https://homebot.local.example.com:18443/", "https://evilhomebot.local:18443/", "https://homebot.localx:18500/",
                "https://a.b.homebot.local:18443/", "https://.homebot.local:18443/", "https://1x.homebot.local:18443/",
                "https://todo.192.0.2.10:18443/", "https://homebot.local@evil.example:18443/", "https://evil.example@homebot.local:18443/",
                "https://homebot.local:18443.evil.example/", "https://evil.example/https://homebot.local:18443",
                "https://evil.example\\@homebot.local:18443/", "https://homebot.local.:18443/", "https://homebot%2elocal:18443/");
    }

    @Test
    public void otherPorts() {
        is(OTHER, "https://homebot.local/", "https://homebot.local:18499/", "https://homebot.local:18540/", "https://homebot.local:4200/",
                "https://todo.homebot.local:18500/", "https://todo.homebot.local/", "https://homebot.local:99999/");
    }

    @Test
    public void otherSchemes() {
        is(OTHER, "http://homebot.local:18443/", "http://homebot.local:18500/", "wss://homebot.local:18443/", "file:///etc/hosts",
                "content://homebot.local/x", "javascript:alert(1)", "blob:https://homebot.local:18443/1", "intent://homebot.local:18443/", "about:blank", "");
        is(OTHER, (String) null);
    }

    @Test
    public void onlyTheSignInPageShowsInAnAppsWindow() {
        assertTrue(sites.signsIn("https://homebot.local:18443/open-app?app=todo&by=port&to=%2F"));
        assertFalse(sites.signsIn("https://homebot.local:18443/"));
        assertFalse(sites.signsIn("https://homebot.local:18443/open-apps"));
        assertFalse(sites.signsIn("https://homebot.local:18500/open-app"));
    }

    @Test
    public void reachesTheSiteAndTheAppsPorts() {
        Sites few = new Sites(Arrays.asList("https://box.example.ts.net:18443"), "18500-18501\n");
        assertEquals(Arrays.asList("box.example.ts.net:18443", "box.example.ts.net:18500", "box.example.ts.net:18501"), few.reach("https://box.example.ts.net:18443"));
    }
}
