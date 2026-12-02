package main

import "testing"

func TestVisibleAndParkedViewport(t *testing.T) {
	frame := rect{-900, 30, -100, 630}
	view := rect{-900, 131, -100, 630}
	expected := insets{0, 101, 0, 0}
	visible, ok := nativeInsets(frame, view)
	if !ok || visible != expected {
		t.Fatalf("visible: %v", visible)
	}
	if _, ok = nativeInsets(frame, rect{-32000, -32000, -31999, -31999}); ok {
		t.Fatal("accepted a parked accessibility window")
	}
	if _, ok = measuredInsets(frame, viewportSize{}); ok {
		t.Fatal("accepted a zero-size page")
	}
	hidden, ok := measuredInsets(frame, viewportSize{800, 499})
	if !ok || hidden != expected {
		t.Fatalf("hidden: %v", hidden)
	}
}

func TestFractionalRoundingAndMonitorOffsets(t *testing.T) {
	frame := rect{-640, 40, -240, 275}
	clip := rect{-640, 80, -240, 275} // 320 x 156 DIPs at 125%; 40 physical toolbar pixels
	chrome, ok := measuredInsets(frame, viewportSize{401, 196})
	if !ok {
		t.Fatal("failed to measure rounded viewport")
	}
	var placement placement
	if _, move := placement.next(frame, clip, chrome); move {
		t.Fatal("one pixel of compositor rounding triggered a repaint")
	}
}

func TestNarrowPanelDoesNotContinuouslyResizeAConstrainedBrowser(t *testing.T) {
	frame := rect{100, 100, 740, 580}
	clip := rect{100, 132, 420, 352}
	var placement placement
	size, move := placement.next(frame, clip, insets{0, 85, 0, 0})
	if !move || size != (rect{0, -85, 320, 220}) {
		t.Fatalf("initial placement: %v, %v", size, move)
	}
	for i := 0; i < 20; i++ {
		if _, move := placement.next(frame, clip, insets{0, 85, 0, 0}); move {
			t.Fatal("repositioned a stationary child again")
		}
	}
	clip.right += 40
	if _, move := placement.next(frame, clip, insets{0, 85, 0, 0}); !move {
		t.Fatal("missed a panel resize")
	}
}
