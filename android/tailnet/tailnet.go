// Package tailnet lets the Homebot app join your tailnet by itself: no VPN and no Tailscale app needed.
// The app reaches Homebot through a proxy on 127.0.0.1 that only goes to Homebot's own addresses,
// and only for who knows this run's secret, which other apps on the phone do not.
package tailnet

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/netutil"
	"tailscale.com/envknob"
	"tailscale.com/net/netmon"
	"tailscale.com/tsnet"
)

var (
	mu      sync.Mutex
	srv     *tsnet.Server
	port    int
	secret  = rand.Text() // the proxy's password, new on every run
	allowed = map[string]bool{}
	ifaces  atomic.Value // string, see SetInterfaces
	dial    func(ctx context.Context, network, address string) (net.Conn, error)
)

func init() {
	// Android does not let apps list network interfaces the way Go does, so the app hands them over
	netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
		list, _ := ifaces.Load().(string)
		return parseInterfaces(list), nil
	})
}

// CrashLog makes Go write its report to path if it crashes, so the app can show it next time.
func CrashLog(path string) {
	if f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600); err == nil {
		debug.SetCrashOutput(f, debug.CrashOptions{}) // keeps its own copy of f
		f.Close()
	}
}

// SetInterfaces takes the phone's network interfaces, one per line: "name index mtu flags addr/bits addr/bits ...",
// with flags as Go's net.Flags bits.
func SetInterfaces(list string) { ifaces.Store(list) }

func parseInterfaces(list string) []netmon.Interface {
	var out []netmon.Interface
	for _, line := range strings.Split(list, "\n") {
		f := strings.Fields(line)
		if len(f) < 4 {
			continue
		}
		index, _ := strconv.Atoi(f[1])
		mtu, _ := strconv.Atoi(f[2])
		flags, _ := strconv.Atoi(f[3])
		addrs := []net.Addr{} // non-nil: an interface without addresses must not fall back to the OS
		for _, a := range f[4:] {
			if ip, n, err := net.ParseCIDR(a); err == nil {
				n.IP = ip
				addrs = append(addrs, n)
			}
		}
		out = append(out, netmon.Interface{
			Interface: &net.Interface{Index: index, MTU: mtu, Name: f[0], Flags: net.Flags(flags)},
			AltAddrs:  addrs,
		})
	}
	return out
}

// Start joins the tailnet, keeping its sign-in in dir, and returns the proxy's port.
// sites lists the host:port addresses the proxy may reach, one per line. Calling it again returns the same port.
func Start(dir, sites string) (int, error) {
	mu.Lock()
	defer mu.Unlock()
	for _, s := range strings.Fields(sites) {
		allowed[s] = true
	}
	if srv != nil {
		return port, nil
	}
	envknob.SetNoLogsNoSupport() // don't upload this phone's logs to Tailscale
	// an Android app may only write in its own folder: Tailscale panics if it finds nowhere for its log state
	for env, sub := range map[string]string{"TS_LOGS_DIR": "logs", "TMPDIR": "tmp"} {
		if err := os.MkdirAll(dir+"/"+sub, 0o700); err != nil {
			return 0, err
		}
		os.Setenv(env, dir+"/"+sub)
	}
	s := &tsnet.Server{Dir: dir, Hostname: "homebot-app", Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {}}
	if err := s.Start(); err != nil {
		return 0, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		s.Close()
		return 0, err
	}
	srv, dial, port = s, s.Dial, ln.Addr().(*net.TCPAddr).Port
	go server().Serve(netutil.LimitListener(ln, maxConns))
	return port, nil
}

// Any app on the phone can reach the port, so what it can hold open before showing the secret is bounded. A tunnel
// is taken over from the server and keeps none of these timeouts.
const maxConns = 256

func server() *http.Server {
	return &http.Server{Handler: http.HandlerFunc(proxy), ReadTimeout: 5 * time.Second, WriteTimeout: 30 * time.Second,
		IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8 << 10}
}

func status() (state, authURL string) {
	mu.Lock()
	s := srv
	mu.Unlock()
	if s == nil {
		return "", ""
	}
	lc, err := s.LocalClient()
	if err != nil {
		return "", ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	st, err := lc.StatusWithoutPeers(ctx)
	if err != nil {
		return "", ""
	}
	return st.BackendState, st.AuthURL
}

// Ready says whether the tailnet is up.
func Ready() bool { state, _ := status(); return state == "Running" }

// LoginURL is where to sign in to Tailscale (needed once); empty when signed in or not known yet.
func LoginURL() string {
	state, url := status()
	if state != "NeedsLogin" {
		return ""
	}
	return url
}

// Secret is the password the proxy asks for, with "homebot" as the user.
func Secret() string { return secret }

// proxy tunnels HTTPS (CONNECT) to Homebot's own addresses over the tailnet; it refuses everything else
func proxy(w http.ResponseWriter, r *http.Request) {
	want := "Basic " + base64.StdEncoding.EncodeToString([]byte("homebot:"+secret))
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Proxy-Authorization")), []byte(want)) != 1 {
		w.Header().Set("Proxy-Authenticate", `Basic realm="homebot"`)
		http.Error(w, "Homebot's proxy is for Homebot", http.StatusProxyAuthRequired)
		return
	}
	mu.Lock()
	ok := allowed[r.Host]
	d := dial
	mu.Unlock()
	if r.Method != http.MethodConnect || !ok {
		http.Error(w, "Homebot's proxy only reaches Homebot", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	up, err := d(ctx, "tcp", r.Host)
	cancel()
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer up.Close()
	down, buf, err := w.(http.Hijacker).Hijack()
	if err != nil {
		return
	}
	defer down.Close()
	fmt.Fprint(down, "HTTP/1.1 200 Connection established\r\n\r\n")
	go func() { io.Copy(up, buf.Reader); up.Close(); down.Close() }() // buf may hold bytes sent right after CONNECT
	io.Copy(down, up)
}
