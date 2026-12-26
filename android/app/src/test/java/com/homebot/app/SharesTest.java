package com.homebot.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;

import org.junit.Test;

public class SharesTest {
    @Test
    public void onlyOtherAppsContent() {
        assertTrue(Shares.allowed("content", "com.example.photos", "com.homebot.app"));
        assertTrue(Shares.allowed("content", null, "com.homebot.app"));
        assertFalse(Shares.allowed("content", "com.homebot.app", "com.homebot.app"));
        assertFalse(Shares.allowed("file", null, "com.homebot.app"));
        assertFalse(Shares.allowed("android.resource", null, "com.homebot.app"));
        assertFalse(Shares.allowed(null, null, "com.homebot.app"));
    }

    @Test
    public void readsUpToTheLimit() {
        assertArrayEquals(new byte[] { 1, 2, 3 }, Shares.read(() -> new ByteArrayInputStream(new byte[] { 1, 2, 3 }), 3));
        assertNull(Shares.read(() -> new ByteArrayInputStream(new byte[4]), 3));
        assertNull(Shares.read(() -> null, 3));
    }
}
