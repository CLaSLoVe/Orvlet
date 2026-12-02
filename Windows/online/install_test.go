package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

type countedResponse struct {
	http.ResponseWriter
	count *atomic.Int64
}

func (r countedResponse) Write(data []byte) (int, error) {
	n, err := r.ResponseWriter.Write(data)
	r.count.Add(int64(n))
	return n, err
}

func TestInstallPortableRelease(t *testing.T) {
	var spec release
	if err := json.Unmarshal(manifestJSON, &spec); err != nil {
		t.Fatal(err)
	}
	electron, chromium, portable := os.Getenv("ORVLET_SETUP_ELECTRON"), os.Getenv("ORVLET_SETUP_CHROMIUM"), os.Getenv("ORVLET_SETUP_PORTABLE")
	if electron == "" || chromium == "" || portable == "" {
		t.Fatal("run the online build to supply the pinned release archives")
	}
	var transferred atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file := map[string]string{"/desktop": electron, "/browser": chromium}[r.URL.Path]
		if file == "" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(countedResponse{w, &transferred}, r, file)
	}))
	defer server.Close()
	spec.Desktop.URL = server.URL + "/desktop"
	spec.Browser.URL = server.URL + "/browser"
	parent := filepath.Join(t.TempDir(), "install folder")
	// An incomplete old installation must remain recoverable and must never be launched.
	old := filepath.Join(parent, "fixture")
	if err := os.MkdirAll(old, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(old, "incomplete"), []byte("test"), 0644); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	dir, err := install(ctx, parent, "fixture", spec, server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if dir == old {
		t.Fatal("reused damaged installation")
	}
	var expected int64
	for _, c := range []component{spec.Desktop, spec.Browser} {
		for _, p := range c.Parts {
			expected += p.Size
		}
	}
	if transferred.Load() != expected {
		t.Fatalf("transferred %d, expected %d", transferred.Load(), expected)
	}
	// Compare installed bytes directly with the original offline release.
	original, err := zip.OpenReader(portable)
	if err != nil {
		t.Fatal(err)
	}
	defer original.Close()
	for _, member := range original.File {
		name := strings.TrimPrefix(member.Name, "Orvlet/")
		path := filepath.Join(dir, filepath.FromSlash(name))
		actual, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		reference, err := member.Open()
		if err != nil {
			actual.Close()
			t.Fatal(err)
		}
		h1, h2 := sha256.New(), sha256.New()
		_, e1 := io.Copy(h1, actual)
		_, e2 := io.Copy(h2, reference)
		actual.Close()
		reference.Close()
		if e1 != nil || e2 != nil || !bytes.Equal(h1.Sum(nil), h2.Sum(nil)) {
			t.Fatalf("different installed file: %s", name)
		}
	}
	server.Close()
	next, err := install(ctx, parent, "fixture", spec, server.Client())
	if err != nil || next != dir {
		t.Fatalf("offline reuse: %s %v", next, err)
	}
}

func TestRangeFallbackAndIntegrity(t *testing.T) {
	raw := []byte("complete upstream bytes")
	sum := sha256.Sum256(raw)
	partial := sha256.Sum256(raw[:5])
	for _, tc := range []struct {
		name     string
		body     []byte
		succeeds bool
	}{
		{"server ignores Range", raw, true},
		{"truncated file", raw[:3], false},
		{"incorrect bytes", bytes.Repeat([]byte("x"), len(raw)), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Range") != "bytes=0-4" {
					t.Error("incorrect range")
				}
				w.Write(tc.body)
			}))
			defer server.Close()
			item := component{URL: server.URL, Size: int64(len(raw)), Name: "test", Hash: hex.EncodeToString(sum[:]), Parts: []part{{0, 5, hex.EncodeToString(partial[:])}}}
			out, err := os.CreateTemp(t.TempDir(), "runtime")
			if err != nil {
				t.Fatal(err)
			}
			defer out.Close()
			err = download(context.Background(), server.Client(), item, out)
			if (err == nil) != tc.succeeds {
				t.Fatalf("unexpected result: %v", err)
			}
		})
	}
}
