package tailnet

import (
	"bufio"
	"context"
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// the proxy wants its secret, tunnels to allowed addresses only, and only with CONNECT
func TestProxy(t *testing.T) {
	echo, _ := net.Listen("tcp", "127.0.0.1:0")
	go func() {
		for {
			c, err := echo.Accept()
			if err != nil {
				return
			}
			go func() { io.Copy(c, c); c.Close() }()
		}
	}()
	dial = func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, echo.Addr().String())
	}
	allowed = map[string]bool{"homebot.ts.net:18443": true}
	s := httptest.NewServer(http.HandlerFunc(proxy))
	defer s.Close()
	host := strings.TrimPrefix(s.URL, "http://")

	ask := func(line string) (*bufio.Reader, net.Conn, string) {
		c, err := net.Dial("tcp", host)
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(c, line)
		r := bufio.NewReader(c)
		first, _ := r.ReadString('\n')
		return r, c, first
	}

	signed := "Proxy-Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte("homebot:"+Secret())) + "\r\n"
	for _, header := range []string{"", "Proxy-Authorization: Basic aG9tZWJvdDp3cm9uZw==\r\n"} {
		_, c, first := ask("CONNECT homebot.ts.net:18443 HTTP/1.1\r\nHost: homebot.ts.net:18443\r\n" + header + "\r\n")
		if !strings.Contains(first, " 407 ") {
			t.Fatalf("without the secret: %q", first)
		}
		c.Close()
	}

	r, c, first := ask("CONNECT homebot.ts.net:18443 HTTP/1.1\r\nHost: homebot.ts.net:18443\r\n" + signed + "\r\nhello\n")
	if !strings.Contains(first, " 200 ") {
		t.Fatalf("allowed CONNECT: %q", first)
	}
	r.ReadString('\n') // blank line after the status
	if got, _ := r.ReadString('\n'); got != "hello\n" {
		t.Fatalf("tunnel echoed %q", got)
	}
	c.Close()

	for _, line := range []string{
		"CONNECT 100.100.100.100:22 HTTP/1.1\r\nHost: 100.100.100.100:22\r\n" + signed + "\r\n",
		"GET http://homebot.ts.net:18443/ HTTP/1.1\r\nHost: homebot.ts.net:18443\r\n" + signed + "\r\n",
	} {
		_, c, first := ask(line)
		if !strings.Contains(first, " 403 ") {
			t.Fatalf("%q answered %q", strings.Fields(line)[1], first)
		}
		c.Close()
	}
}

func TestParseInterfaces(t *testing.T) {
	got := parseInterfaces("wlan0 30 1500 51 192.168.1.20/24 fe80::1/64\nlo 1 65536 37 127.0.0.1/8\nbad\n")
	if len(got) != 2 || got[0].Name != "wlan0" || got[0].Index != 30 || !got[0].IsUp() || !got[1].IsUp() || !got[1].IsLoopback() {
		t.Fatalf("%+v", got)
	}
	addrs, _ := got[0].Addrs()
	if len(addrs) != 2 || addrs[0].String() != "192.168.1.20/24" {
		t.Fatalf("addresses %v", addrs)
	}
}

// a client that stalls before showing the secret is dropped, big headers are refused, and a tunnel outlives the timeouts
func TestServerLimits(t *testing.T) {
	echo, _ := net.Listen("tcp", "127.0.0.1:0")
	go func() {
		c, err := echo.Accept()
		if err == nil {
			io.Copy(c, c)
		}
	}()
	dial = func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, echo.Addr().String())
	}
	allowed = map[string]bool{"homebot.ts.net:18443": true}
	s := server()
	s.ReadTimeout, s.IdleTimeout = 100*time.Millisecond, 100*time.Millisecond
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	go s.Serve(ln)
	defer s.Close()
	open := func(text string) (net.Conn, *bufio.Reader) {
		c, err := net.Dial("tcp", ln.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		c.SetDeadline(time.Now().Add(5 * time.Second))
		io.WriteString(c, text)
		return c, bufio.NewReader(c)
	}

	stalled, r := open("CONNECT homebot.ts.net:18443 HTTP/1.1\r\n")
	if _, err := io.ReadAll(r); err != nil {
		t.Fatalf("a stalled client was kept: %v", err)
	}
	stalled.Close()

	big, r := open("GET / HTTP/1.1\r\nHost: x\r\nX: " + strings.Repeat("a", 20<<10) + "\r\n\r\n")
	if first, _ := r.ReadString('\n'); !strings.Contains(first, " 431 ") {
		t.Fatalf("big headers: %q", first)
	}
	big.Close()

	signed := "Proxy-Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte("homebot:"+Secret())) + "\r\n"
	tunnel, r := open("CONNECT homebot.ts.net:18443 HTTP/1.1\r\nHost: homebot.ts.net:18443\r\n" + signed + "\r\n")
	defer tunnel.Close()
	r.ReadString('\n')
	r.ReadString('\n')
	time.Sleep(300 * time.Millisecond)
	io.WriteString(tunnel, "still here\n")
	if got, err := r.ReadString('\n'); got != "still here\n" {
		t.Fatalf("the tunnel was cut: %q %v", got, err)
	}
}
