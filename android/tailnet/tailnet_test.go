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
