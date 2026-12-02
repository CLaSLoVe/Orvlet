// Orvlet's per-user online installer. The build embeds the release manifest and application files.
package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"time"
)

//go:embed manifest.json
var manifestJSON []byte

//go:embed app.zip
var appZIP []byte

type part struct {
	Offset, Size int64
	Hash         string
}

type component struct {
	Name, URL, Hash string
	Size            int64
	Parts           []part
}

type entry struct {
	Path, Source, Member, Hash string
	Size                       int64
}

type release struct {
	Version                   string
	Desktop, Browser          component
	HeaderSize, UnchangedSize int64
	Files                     []entry
}

type progress struct {
	name        string
	done, total int64
	last        int
}

func (p *progress) Write(b []byte) (int, error) {
	p.done += int64(len(b))
	percent := int(100 * p.done / p.total)
	if percent >= p.last+2 || percent == 100 {
		fmt.Printf("\r%s  %d%%  (%d / %d MB)    ", p.name, percent, p.done/1e6, p.total/1e6)
		p.last = percent
	}
	return len(b), nil
}

func download(ctx context.Context, client *http.Client, item component, out *os.File) error {
	var total int64
	for _, p := range item.Parts {
		total += p.Size
	}
	meter := &progress{name: item.Name, total: total, last: -2}
	defer fmt.Println()
	for _, p := range item.Parts {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.URL, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Accept-Encoding", "identity")
		partial := p.Size != item.Size
		end := p.Offset + p.Size - 1
		if partial {
			req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", p.Offset, end))
			// Give caching proxies a distinct URL for each part of the snapshot.
			q := req.URL.Query()
			q.Set("orvlet-range", fmt.Sprintf("%d-%d", p.Offset, end))
			req.URL.RawQuery = q.Encode()
		}
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		offset, size, expected := p.Offset, p.Size, p.Hash
		whole := resp.StatusCode == http.StatusOK
		if whole {
			offset, size, expected = 0, item.Size, item.Hash
			meter.done, meter.total, meter.last = 0, size, -2
		} else if !partial || resp.StatusCode != http.StatusPartialContent ||
			resp.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", p.Offset, end, item.Size) {
			resp.Body.Close()
			return fmt.Errorf("%s: unexpected download response (%s)", item.Name, resp.Status)
		}
		if _, err = out.Seek(offset, io.SeekStart); err != nil {
			resp.Body.Close()
			return err
		}
		hash := sha256.New()
		n, err := io.Copy(io.MultiWriter(out, hash, meter), io.LimitReader(resp.Body, size+1))
		resp.Body.Close()
		if err != nil {
			return err
		}
		if n != size || hex.EncodeToString(hash.Sum(nil)) != expected {
			return fmt.Errorf("%s: download is incomplete or its SHA-256 does not match", item.Name)
		}
		if whole {
			break
		}
	}
	return nil
}

func index(z *zip.Reader) map[string]*zip.File {
	files := make(map[string]*zip.File)
	for _, f := range z.File {
		files[f.Name] = f
	}
	return files
}

func copyMember(out io.Writer, f *zip.File) error {
	if f == nil {
		return errors.New("missing application resource")
	}
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	_, err = io.Copy(out, r)
	return err
}

func writeEntry(path string, e entry, spec release, files map[string]map[string]*zip.File) error {
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	out, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	hash := sha256.New()
	w := io.MultiWriter(out, hash)
	f := files[e.Source][e.Member]
	if f == nil {
		out.Close()
		return fmt.Errorf("missing %s", e.Member)
	}
	if e.Path == "Orvlet.exe" {
		// Electron's unchanged PE sections come from its pinned upstream ZIP.
		// The header, icon/version resources and tail come from the portable release.
		err = copyMember(w, files["app"]["branding/head"])
		if err == nil {
			var r io.ReadCloser
			r, err = f.Open()
			if err == nil {
				_, err = io.CopyN(io.Discard, r, spec.HeaderSize)
				if err == nil {
					_, err = io.CopyN(w, r, spec.UnchangedSize)
				}
				r.Close()
			}
		}
		if err == nil {
			err = copyMember(w, files["app"]["branding/tail"])
		}
	} else {
		err = copyMember(w, f)
	}
	closeErr := out.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if hex.EncodeToString(hash.Sum(nil)) != e.Hash {
		return fmt.Errorf("installed file failed verification: %s", e.Path)
	}
	return nil
}

func installed(dir string, spec release) bool {
	count := 0
	err := filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return errors.New("unexpected file type")
		}
		count++
		return nil
	})
	if err != nil || count != len(spec.Files) {
		return false
	}
	for _, e := range spec.Files {
		f, err := os.Open(filepath.Join(dir, filepath.FromSlash(e.Path)))
		if err != nil {
			return false
		}
		h := sha256.New()
		n, err := io.Copy(h, f)
		f.Close()
		if err != nil || n != e.Size || hex.EncodeToString(h.Sum(nil)) != e.Hash {
			return false
		}
	}
	return len(spec.Files) > 0
}

func install(ctx context.Context, parent, buildID string, spec release, client *http.Client) (string, error) {
	dest := filepath.Join(parent, buildID)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return "", err
	}
	dirs, err := os.ReadDir(parent)
	if err != nil {
		return "", err
	}
	for _, d := range dirs {
		if d.IsDir() && (d.Name() == buildID || strings.HasPrefix(d.Name(), buildID+"-repair-")) {
			candidate := filepath.Join(parent, d.Name())
			if installed(candidate, spec) {
				return candidate, nil
			}
		}
	}
	work, err := os.MkdirTemp(parent, ".install-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(work)
	stage := filepath.Join(work, "Orvlet")
	app, err := zip.NewReader(bytes.NewReader(appZIP), int64(len(appZIP)))
	if err != nil {
		return "", err
	}
	files := map[string]map[string]*zip.File{"app": index(app)}
	for _, c := range []component{spec.Desktop, spec.Browser} {
		archive, err := os.CreateTemp(work, "runtime-")
		if err != nil {
			return "", err
		}
		defer archive.Close()
		if err = download(ctx, client, c, archive); err != nil {
			return "", err
		}
		reader, err := zip.NewReader(archive, c.Size)
		if err != nil {
			return "", err
		}
		files[c.Name] = index(reader)
	}
	fmt.Println("Verifying and installing Orvlet...")
	for _, e := range spec.Files {
		if err = ctx.Err(); err != nil {
			return "", err
		}
		if err = writeEntry(filepath.Join(stage, filepath.FromSlash(e.Path)), e, spec, files); err != nil {
			return "", err
		}
	}
	if err = os.Rename(stage, dest); err != nil {
		// Two setup processes may finish together. Only accept an intact winner.
		if installed(dest, spec) {
			return dest, nil
		}
		if _, statErr := os.Lstat(dest); statErr != nil {
			return "", err
		}
		// Leave an incomplete installation alone, including files a running app might hold open.
		dest = filepath.Join(parent, buildID+"-repair-"+strings.TrimPrefix(filepath.Base(work), ".install-"))
		if err = os.Rename(stage, dest); err != nil {
			return "", err
		}
	}
	return dest, nil
}

func run() error {
	var spec release
	if err := json.Unmarshal(manifestJSON, &spec); err != nil {
		return err
	}
	base, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	parent := filepath.Join(base, "Programs", "Orvlet")
	key := sha256.Sum256(manifestJSON)
	buildID := fmt.Sprintf("%s-%x", spec.Version, key[:6])
	fmt.Printf("Orvlet %s | Windows x64 online setup\n", spec.Version)
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	client := &http.Client{Timeout: 45 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 || req.URL.Scheme != "https" {
			return errors.New("invalid runtime download redirect")
		}
		return nil
	}}
	dir, err := install(ctx, parent, buildID, spec, client)
	if err != nil {
		return err
	}
	exe := filepath.Join(dir, "Orvlet.exe")
	// The path is data, never PowerShell source. The installed app can also run directly.
	const shortcut = "$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('Programs'),'Orvlet.lnk')); $s.TargetPath=$env:ORVLET_SETUP_TARGET; $s.WorkingDirectory=[IO.Path]::GetDirectoryName($s.TargetPath); $s.Save()"
	ps := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	link := exec.Command(ps, "-NoProfile", "-NonInteractive", "-Command", shortcut)
	link.Env = append(os.Environ(), "ORVLET_SETUP_TARGET="+exe)
	if err = link.Run(); err != nil {
		fmt.Println("Start menu shortcut unavailable. Open", exe)
	}
	cmd := exec.Command(exe)
	cmd.Dir = dir
	return cmd.Start()
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "Orvlet setup:", err)
		fmt.Fprintln(os.Stderr, "Check your connection and disk space, then run setup again. Press Enter to close.")
		_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
		os.Exit(1)
	}
}
