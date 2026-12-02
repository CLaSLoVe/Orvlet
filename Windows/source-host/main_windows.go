// SourceHost embeds one task's Chromium window in Orvlet's side panel.
// Its parent Electron process owns both the panel and Chromium.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32                   = syscall.NewLazyDLL("user32.dll")
	getWindow                = user32.NewProc("GetWindow")
	getTopWindow             = user32.NewProc("GetTopWindow")
	getWindowText            = user32.NewProc("GetWindowTextW")
	getClassName             = user32.NewProc("GetClassNameW")
	getWindowThreadProcessID = user32.NewProc("GetWindowThreadProcessId")
	getWindowLong            = user32.NewProc("GetWindowLongPtrW")
	setWindowLong            = user32.NewProc("SetWindowLongPtrW")
	getParent                = user32.NewProc("GetParent")
	setParent                = user32.NewProc("SetParent")
	createWindow             = user32.NewProc("CreateWindowExW")
	destroyWindow            = user32.NewProc("DestroyWindow")
	showWindow               = user32.NewProc("ShowWindow")
	setWindowPos             = user32.NewProc("SetWindowPos")
	getClientRect            = user32.NewProc("GetClientRect")

	isWindowVisible  = user32.NewProc("IsWindowVisible")
	getWindowRect    = user32.NewProc("GetWindowRect")
	getDPI           = user32.NewProc("GetDpiForWindow")
	windowDPIContext = user32.NewProc("GetWindowDpiAwarenessContext")
	threadDPIContext = user32.NewProc("SetThreadDpiAwarenessContext")
	enumChildWindows = user32.NewProc("EnumChildWindows")
	peekMessage      = user32.NewProc("PeekMessageW")
	translateMessage = user32.NewProc("TranslateMessage")
	dispatchMessage  = user32.NewProc("DispatchMessageW")
	getForeground    = user32.NewProc("GetForegroundWindow")
	getGUIThreadInfo = user32.NewProc("GetGUIThreadInfo")
	isChild          = user32.NewProc("IsChild")
	getKey           = user32.NewProc("GetAsyncKeyState")
)

const (
	gwlStyle       = ^uintptr(15)
	wsChild        = 0x40000000
	wsVisible      = 0x10000000
	wsClipChildren = 0x02000000
	wsClipSiblings = 0x04000000
	// WS_POPUP, CAPTION, THICKFRAME, SYSMENU, MINIMIZE/MAXIMIZE, and their buttons.
	topLevelBits    = 0xA1CF0000
	swpNoActivate   = 0x10
	swpNoZOrder     = 0x4
	swpFrameChanged = 0x20
)

func bounds(proc *syscall.LazyProc, hwnd uintptr) (rect, bool) {
	var r rect
	ok, _, _ := proc.Call(hwnd, uintptr(unsafe.Pointer(&r)))
	return r, ok != 0
}

func pid(hwnd uintptr) uint32 {
	var id uint32
	getWindowThreadProcessID.Call(hwnd, uintptr(unsafe.Pointer(&id)))
	return id
}

func childProcess(id, parent uint32) bool {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(snapshot)
	var e syscall.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = syscall.Process32First(snapshot, &e); err == nil; err = syscall.Process32Next(snapshot, &e) {
		if e.ProcessID == id {
			return e.ParentProcessID == parent
		}
	}
	return false
}

func windowText(proc *syscall.LazyProc, hwnd uintptr) string {
	var buf [512]uint16
	n, _, _ := proc.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return syscall.UTF16ToString(buf[:n])
}

func findBrowser(browserPID uint32, marker string) uintptr {
	hwnd, _, _ := getTopWindow.Call(0)
	for i := 0; hwnd != 0 && i < 8192; i++ {
		if pid(hwnd) == browserPID && windowText(getClassName, hwnd) == "Chrome_WidgetWin_1" &&
			strings.Contains(windowText(getWindowText, hwnd), marker) {
			return hwnd
		}
		hwnd, _, _ = getWindow.Call(hwnd, 2) // GW_HWNDNEXT
	}
	return 0
}

// This accessibility HWND tracks the actual web viewport in Chromium's Windows
// compositor, including changes to the tab strip, title bar, bookmarks or DPI.
var foundViewport uintptr
var visitChild = syscall.NewCallback(func(window, unused uintptr) uintptr {
	if windowText(getClassName, window) == "Chrome_RenderWidgetHostHWND" {
		style, _, _ := getWindowLong.Call(window, gwlStyle)
		r, ok := bounds(getWindowRect, window)
		if style&wsVisible != 0 && ok && r.width() > 1 && r.height() > 1 {
			foundViewport = window
			return 0
		}
	}
	return 1
})

func place(hwnd uintptr, x, y, w, h int32, flags uintptr) error {
	ok, _, err := setWindowPos.Call(hwnd, 0, uintptr(x), uintptr(y), uintptr(w), uintptr(h), swpNoActivate|flags)
	if ok == 0 {
		return fmt.Errorf("position source window: %w", err)
	}
	return nil
}

type message struct {
	window         uintptr
	id             uint32
	wParam, lParam uintptr
	time           uint32
	x, y           int32
	private        uint32
}

type guiThreadInfo struct {
	size, flags                                 uint32
	active, focus, capture, menu, moving, caret uintptr
	caretRect                                   rect
}

// Chromium's own Ctrl+L accelerator focuses its cropped omnibox. Forward this
// single shortcut only while Windows reports real keyboard focus in our tab.
func wantsAddress(owner, browser uintptr) bool {
	foreground, _, _ := getForeground.Call()
	if foreground != owner {
		return false
	}
	var state guiThreadInfo
	state.size = uint32(unsafe.Sizeof(state))
	ok, _, _ := getGUIThreadInfo.Call(0, uintptr(unsafe.Pointer(&state)))
	if ok == 0 || state.focus == 0 {
		return false
	}
	if state.focus != browser {
		inside, _, _ := isChild.Call(browser, state.focus)
		if inside == 0 {
			return false
		}
	}
	pressed := func(key uintptr) bool {
		state, _, _ := getKey.Call(key)
		return state&0x8000 != 0
	}
	return pressed(0x11) && pressed('L') && !pressed(0x10) && !pressed(0x12)
}

func pump() {
	var m message
	for {
		ok, _, _ := peekMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0, 1)
		if ok == 0 {
			return
		}
		translateMessage.Call(uintptr(unsafe.Pointer(&m)))
		dispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func host(owner uintptr, browserPID uint32, marker string, toolbarDIPs uintptr, done <-chan struct{}, sizes <-chan viewportSize) error {
	parentPID := uint32(os.Getppid())
	if pid(owner) != parentPID || !childProcess(browserPID, parentPID) {
		return errors.New("source window and browser must belong to the calling Orvlet process")
	}
	context, _, _ := windowDPIContext.Call(owner)
	if previous, _, err := threadDPIContext.Call(context); previous == 0 {
		return fmt.Errorf("match side panel DPI: %w", err)
	}
	deadline := time.Now().Add(12 * time.Second)
	var browser uintptr
	for browser == 0 {
		select {
		case <-done:
			return nil
		default:
		}
		if time.Now().After(deadline) {
			return errors.New("could not identify the task's Chromium window")
		}
		browser = findBrowser(browserPID, marker)
		if browser == 0 {
			time.Sleep(35 * time.Millisecond)
		}
	}
	class, _ := syscall.UTF16PtrFromString("STATIC")
	clip, _, err := createWindow.Call(0, uintptr(unsafe.Pointer(class)), 0, wsChild|wsClipChildren|wsClipSiblings, 0, 0, 1, 1, owner, 0, 0, 0)
	if clip == 0 {
		return fmt.Errorf("create side panel viewport: %w", err)
	}
	defer destroyWindow.Call(clip)
	original, _, _ := getWindowLong.Call(browser, gwlStyle)
	style := uint32(original)&^uint32(topLevelBits) | wsChild | wsClipSiblings | wsClipChildren
	showWindow.Call(browser, 0)
	setWindowLong.Call(browser, gwlStyle, uintptr(style&^wsVisible))
	// Keep the same live Chromium tab if the side screen closes. Electron closes
	// the pipe and waits for us before destroying the parent BrowserWindow.
	defer func() {
		if pid(browser) != browserPID {
			return
		}
		showWindow.Call(browser, 0)
		setParent.Call(browser, 0)
		setWindowLong.Call(browser, gwlStyle, uintptr(uint32(original)&^wsVisible))
		setWindowPos.Call(browser, 0, 0, 0, 0, 0, 0x1|0x2|swpNoZOrder|swpNoActivate|swpFrameChanged)
	}()
	setParent.Call(browser, clip)
	if actual, _, _ := getParent.Call(browser); actual != clip {
		return errors.New("Chromium could not join the side panel")
	}
	if err := place(browser, 0, 0, 800, 600, swpFrameChanged); err != nil {
		return err
	}
	showWindow.Call(browser, 4) // SW_SHOWNOACTIVATE
	// Chromium is now a verified child of this Orvlet panel. Navigation and
	// background audio do not require a visible or measurable compositor.
	showWindow.Call(clip, 8) // SW_SHOWNA, inherits the panel's visibility
	fmt.Println("ATTACHED")
	var clipBounds, sampledFrame, sampledClip rect
	var positioning placement
	var measuredChrome insets
	var haveMeasure, measuring bool
	var nextMeasure time.Time
	addressDown := false
	for {
		select {
		case <-done:
			return nil
		default:
		}
		pump()
		if pid(owner) != parentPID || pid(browser) != browserPID {
			return nil
		}
		client, ok := bounds(getClientRect, owner)
		if !ok {
			return errors.New("could not measure side panel")
		}
		dpi, _, _ := getDPI.Call(owner)
		top := int32((toolbarDIPs*dpi + 48) / 96)
		target := rect{0, top, client.right, client.bottom}
		if target.width() > 0 && target.height() > 0 {
			if target != clipBounds {
				if err := place(clip, 0, top, target.width(), target.height(), 0); err != nil {
					return err
				}
				clipBounds = target
			}
			frame, fok := bounds(getWindowRect, browser)
			clipScreen, cok := bounds(getWindowRect, clip)
			foundViewport = 0
			enumChildWindows.Call(browser, visitChild, 0)
			view, vok := bounds(getWindowRect, foundViewport)
			chrome, native := nativeInsets(frame, view)
			native = native && vok && foundViewport != 0
			select {
			case sample := <-sizes:
				measuring = false
				// A move between monitors can change both scale and window chrome.
				if frame == sampledFrame {
					measuredChrome, haveMeasure = measuredInsets(frame, sample)
				}
			default:
			}
			if fok && cok {
				if native {
					measuredChrome, haveMeasure = chrome, true
				} else if !measuring && time.Now().After(nextMeasure) {
					visible, _, _ := isWindowVisible.Call(owner)
					if frame != sampledFrame || clipScreen != sampledClip || (!haveMeasure && visible != 0) {
						fmt.Println("MEASURE")
						sampledFrame, sampledClip, measuring = frame, clipScreen, true
						nextMeasure = time.Now().Add(250 * time.Millisecond)
					}
				}
				if haveMeasure {
					if child, changed := positioning.next(frame, clipScreen, measuredChrome); changed {
						if err := place(browser, child.left, child.top, child.width(), child.height(), swpNoZOrder); err != nil {
							return err
						}
					}
				}
			}
		}
		pressed := wantsAddress(owner, browser)
		if pressed && !addressDown {
			fmt.Println("FOCUS_ADDRESS")
		}
		addressDown = pressed
		foreground, _, _ := getForeground.Call()
		if foreground != owner {
			time.Sleep(80 * time.Millisecond)
		} else {
			time.Sleep(16 * time.Millisecond)
		}
	}
}

func run() error {
	if len(os.Args) == 2 && os.Args[1] == "--double-click-time" {
		ms, _, _ := user32.NewProc("GetDoubleClickTime").Call()
		fmt.Println(ms)
		return nil
	}
	if len(os.Args) != 5 {
		return errors.New("expected panel HWND, browser PID, window marker and toolbar height")
	}
	owner, err := strconv.ParseUint(os.Args[1], 10, 64)
	if err != nil || owner == 0 {
		return errors.New("invalid panel HWND")
	}
	browser, err := strconv.ParseUint(os.Args[2], 10, 32)
	if err != nil || browser == 0 {
		return errors.New("invalid browser PID")
	}
	marker := os.Args[3]
	if len(marker) < 16 || len(marker) > 100 {
		return errors.New("invalid task window marker")
	}
	toolbarDIPs, err := strconv.ParseUint(os.Args[4], 10, 8)
	if err != nil || toolbarDIPs == 0 {
		return errors.New("invalid source toolbar height")
	}
	done := make(chan struct{})
	sizes := make(chan viewportSize, 1)
	go func() {
		defer close(done)
		input := bufio.NewScanner(os.Stdin)
		for input.Scan() {
			var size viewportSize
			n, err := fmt.Sscanf(input.Text(), "VIEWPORT %d %d", &size.width, &size.height)
			if n == 2 && err == nil {
				select {
				case sizes <- size:
				default:
				}
			}
		}
	}()
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	return host(uintptr(owner), uint32(browser), marker, uintptr(toolbarDIPs), done, sizes)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
