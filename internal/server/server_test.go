package server

import (
	"bufio"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/tekikaito/kshows/internal/collector"
	"github.com/tekikaito/kshows/internal/model"
)

// emptySource is a Source that has not produced a snapshot yet.
type emptySource struct{}

func (emptySource) Latest() *model.Snapshot { return nil }
func (emptySource) Subscribe() (<-chan *model.Snapshot, func()) {
	return make(chan *model.Snapshot), func() {}
}

var testStatic = fstest.MapFS{
	"index.html": {Data: []byte("<!doctype html><title>t</title>")},
}

func newTestServer(t *testing.T, src collector.Source) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(New(src, testStatic).Handler())
	t.Cleanup(srv.Close)
	return srv
}

func get(t *testing.T, url string, hdr ...string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	// The default transport would add Accept-Encoding and transparently
	// decompress; the tests want to see the wire encoding.
	resp, err := (&http.Client{Transport: &http.Transport{DisableCompression: true}}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func TestSecurityHeadersOnEveryResponse(t *testing.T) {
	srv := newTestServer(t, collector.NewMock(1))
	for _, path := range []string{"/", "/api/v1/snapshot", "/api/v1/capabilities", "/healthz", "/readyz", "/metrics", "/nope"} {
		t.Run(path, func(t *testing.T) {
			resp := get(t, srv.URL+path)
			want := map[string]string{
				"X-Content-Type-Options": "nosniff",
				"X-Frame-Options":        "DENY",
				"Referrer-Policy":        "no-referrer",
			}
			for k, v := range want {
				if got := resp.Header.Get(k); got != v {
					t.Errorf("%s = %q, want %q", k, got, v)
				}
			}
			csp := resp.Header.Get("Content-Security-Policy")
			for _, directive := range []string{"default-src 'none'", "script-src 'self'", "font-src 'self'", "frame-ancestors 'none'"} {
				if !strings.Contains(csp, directive) {
					t.Errorf("CSP %q lacks %q", csp, directive)
				}
			}
			if strings.Contains(csp, "script-src 'self' 'unsafe-inline'") || strings.Contains(csp, "unsafe-eval") {
				t.Errorf("CSP %q permits inline or eval script", csp)
			}
			isAPI := strings.HasPrefix(path, "/api/")
			if got := resp.Header.Get("Cache-Control"); isAPI && got != "no-store" {
				t.Errorf("Cache-Control = %q on %s, want no-store", got, path)
			}
		})
	}
}

func TestSnapshotEncoding(t *testing.T) {
	src := collector.NewMock(1)
	srv := newTestServer(t, src)
	want, err := json.Marshal(src.Latest())
	if err != nil {
		t.Fatal(err)
	}

	t.Run("identity", func(t *testing.T) {
		resp := get(t, srv.URL+"/api/v1/snapshot")
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status %d", resp.StatusCode)
		}
		if ce := resp.Header.Get("Content-Encoding"); ce != "" {
			t.Errorf("Content-Encoding = %q without Accept-Encoding, want none", ce)
		}
		if got := resp.Header.Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
			t.Errorf("Vary = %q, want Accept-Encoding", got)
		}
		body, _ := io.ReadAll(resp.Body)
		if string(body) != string(want) {
			t.Error("body differs from the marshalled snapshot")
		}
	})

	t.Run("gzip", func(t *testing.T) {
		resp := get(t, srv.URL+"/api/v1/snapshot", "Accept-Encoding", "gzip")
		if ce := resp.Header.Get("Content-Encoding"); ce != "gzip" {
			t.Fatalf("Content-Encoding = %q, want gzip", ce)
		}
		if got := resp.Header.Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
			t.Errorf("Vary = %q, want Accept-Encoding", got)
		}
		gz, err := gzip.NewReader(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(gz)
		if err != nil {
			t.Fatal(err)
		}
		if string(body) != string(want) {
			t.Error("decompressed body differs from the marshalled snapshot")
		}
	})
}

func TestNoSnapshotYet(t *testing.T) {
	srv := newTestServer(t, emptySource{})
	for _, path := range []string{"/api/v1/snapshot", "/readyz"} {
		if resp := get(t, srv.URL+path); resp.StatusCode != http.StatusServiceUnavailable {
			t.Errorf("%s: status %d, want 503 before the first snapshot", path, resp.StatusCode)
		}
	}
	if resp := get(t, srv.URL+"/healthz"); resp.StatusCode != http.StatusOK {
		t.Errorf("/healthz: status %d, want 200 (liveness must not depend on the cluster)", resp.StatusCode)
	}
	resp := get(t, srv.URL+"/api/v1/capabilities")
	var caps model.Capabilities
	if err := json.NewDecoder(resp.Body).Decode(&caps); err != nil {
		t.Fatalf("capabilities before first snapshot: %v", err)
	}
}

func TestStreamSendsCurrentSnapshotFirst(t *testing.T) {
	src := collector.NewMock(1)
	srv := newTestServer(t, src)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/stream", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("Content-Type = %q", ct)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}

	r := bufio.NewReader(resp.Body)
	var event, data string
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("reading stream: %v", err)
		}
		line = strings.TrimRight(line, "\n")
		switch {
		case strings.HasPrefix(line, "event: "):
			event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case line == "":
			if event == "snapshot" {
				var snap model.Snapshot
				if err := json.Unmarshal([]byte(data), &snap); err != nil {
					t.Fatalf("first event is not a snapshot: %v", err)
				}
				if len(snap.Nodes) == 0 {
					t.Error("first snapshot has no nodes")
				}
				return
			}
		}
	}
}
