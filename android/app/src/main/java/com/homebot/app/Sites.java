package com.homebot.app;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** What an address is: Homebot itself, one of its apps, or somewhere else. Plain Java, so it is tested without a phone. */
final class Sites {
    enum Kind { HOMEBOT, APP, OTHER }

    // deliberately strict: https, a plain host and port. A user name, a trailing dot, escapes or backslashes make it somewhere else.
    private static final Pattern ADDRESS = Pattern.compile("https://([a-z0-9._-]+|\\[[0-9a-f:.]+\\])(?::([0-9]{1,5}))?([/?#].*)?", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern APP_ID = Pattern.compile("[a-z][a-z0-9-]{1,40}"); // as the agent service names apps
    private final List<Address> homebot = new ArrayList<>();
    private final int from, to; // the apps' ports, one each

    private static final class Address {
        final String host, rest;
        final int port;
        Address(String host, int port, String rest) { this.host = host; this.port = port; this.rest = rest; }
    }

    /** sites: Homebot's addresses; ports: the apps' pool, "18500-18539". */
    Sites(List<String> sites, String ports) {
        for (String site : sites) {
            Address a = parse(site);
            if (a != null) homebot.add(a);
        }
        String[] range = ports.trim().split("-");
        from = Integer.parseInt(range[0]);
        to = Integer.parseInt(range[1]);
    }

    private static Address parse(String url) {
        Matcher m = url == null ? null : ADDRESS.matcher(url);
        if (m == null || !m.matches()) return null;
        int port = m.group(2) == null ? 443 : Integer.parseInt(m.group(2));
        return new Address(m.group(1).toLowerCase(Locale.ROOT), port, m.group(3) == null ? "/" : m.group(3));
    }

    Kind kind(String url) {
        Address a = parse(url);
        if (a == null) return Kind.OTHER;
        for (Address h : homebot) if (a.host.equals(h.host) && a.port == h.port) return Kind.HOMEBOT;
        for (Address h : homebot) {
            if (a.host.equals(h.host) && a.port >= from && a.port <= to) return Kind.APP; // the plain link
            // <app>.<Homebot name>, on Homebot's port. An IP address has no names under it.
            if (a.port == h.port && isName(h.host) && a.host.endsWith("." + h.host)
                    && APP_ID.matcher(a.host.substring(0, a.host.length() - h.host.length() - 1)).matches()) return Kind.APP;
        }
        return Kind.OTHER;
    }

    /** The one page of Homebot's an app's window may show: where an app sends a visitor to be signed in. */
    boolean signsIn(String url) {
        if (kind(url) != Kind.HOMEBOT) return false;
        String rest = parse(url).rest;
        return rest.equals("/open-app") || rest.startsWith("/open-app?");
    }

    private static boolean isName(String host) { return !host.startsWith("[") && !host.matches("[0-9.]+"); }

    /** What Homebot's Tailscale connection may reach for this site: itself and the apps' ports, as "host:port". */
    List<String> reach(String site) {
        List<String> out = new ArrayList<>();
        Address a = parse(site);
        if (a == null) return out;
        out.add(a.host + ":" + a.port);
        for (int port = from; port <= to; port++) out.add(a.host + ":" + port);
        return out;
    }
}
