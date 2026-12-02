package main

type rect struct{ left, top, right, bottom int32 }

func (r rect) width() int32  { return r.right - r.left }
func (r rect) height() int32 { return r.bottom - r.top }
func (r rect) matches(other rect) bool {
	near := func(a, b int32) bool { return a-b >= -1 && a-b <= 1 }
	return near(r.left, other.left) && near(r.top, other.top) && near(r.right, other.right) && near(r.bottom, other.bottom)
}

type viewportSize struct{ width, height int32 }
type insets struct{ left, top, right, bottom int32 }

func nativeInsets(frame, view rect) (insets, bool) {
	if view.width() <= 1 || view.height() <= 1 || view.left < frame.left || view.top < frame.top || view.right > frame.right || view.bottom > frame.bottom {
		return insets{}, false
	}
	return insets{view.left - frame.left, view.top - frame.top, frame.right - view.right, frame.bottom - view.bottom}, true
}

func measuredInsets(frame rect, view viewportSize) (insets, bool) {
	dx, dy := frame.width()-view.width, frame.height()-view.height
	if view.width <= 0 || view.height <= 0 || dx < -2 || dy < -2 {
		return insets{}, false
	}
	dx, dy = max(dx, 0), max(dy, 0)
	left := dx / 2
	bottom := min(left, dy)
	return insets{left, dy - bottom, dx - left, bottom}, true
}

// SetWindowPos receives child coordinates. Measurements are in screen pixels.
type placement struct {
	last, observed rect
}

func (p *placement) next(frame, clip rect, chrome insets) (rect, bool) {
	child := rect{-chrome.left, -chrome.top, clip.width() + chrome.right, clip.height() + chrome.bottom}
	want := rect{clip.left + child.left, clip.top + child.top, clip.left + child.right, clip.top + child.bottom}
	// Chromium can constrain a size or defer a resize while occluded. Reissuing
	// an identical Win32 placement every frame repaints the same surface.
	changed := !frame.matches(want) && !(p.last == want && p.observed == frame)
	p.last, p.observed = want, frame
	return child, changed
}
