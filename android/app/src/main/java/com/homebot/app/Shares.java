package com.homebot.app;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.concurrent.Callable;

/** What Homebot takes from another app's share. Plain Java, so it is tested without a phone. */
final class Shares {
    // the files are held in memory as base64 on their way to the page
    static final int MOST_FILES = 20, MOST_EACH = 15 * 1024 * 1024, MOST_TOGETHER = 30 * 1024 * 1024;

    /** owner: the package whose content provider serves the address, or null if Android does not say. */
    static boolean allowed(String scheme, String owner, String own) { return "content".equals(scheme) && !own.equals(owner); }

    /** All of it, or null if it is longer than most or cannot be read. */
    static byte[] read(Callable<InputStream> open, int most) {
        try (InputStream in = open.call()) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] block = new byte[65536];
            for (int n = in.read(block); n >= 0; n = in.read(block)) {
                out.write(block, 0, n);
                if (out.size() > most) return null;
            }
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }
}
