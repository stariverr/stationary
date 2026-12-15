# Web Media Viewer Gestures

> [简体中文](./web_media_gestures.zh-Hans.md)

How zoom, pan, bounds clamping, inertia, and swipe handoff work in the web media stage (`PostDetail.vue`, `UniversalMediaViewer.vue`), and why the gesture and physics layers use `@use-gesture/vanilla` and `motion`.

- **Governs**: `apps/web/app/composables/useImageZoomPan.ts`, gesture/transform wiring in `apps/web/app/components/UniversalMediaViewer.vue`, zoom range in `apps/web/app/components/PostDetail.vue`, and handoff with `apps/web/app/composables/useSwipeNavigation.ts`.
- **Read before**: changing zoom, pan, pinch, wheel, double-tap, edge bounce, or stage swipe behavior in `apps/web`.
- **Not covered**: `MediaLightbox.vue` carousel pagination (`swiper`), video playback (`MediaVideoPlayer.vue`), or progressive image layer loading (`UniversalMediaViewer.vue`).

## Rules

1. **Zoom floor is fit-to-screen (`1`).** Users can rubber-band slightly past `1` or `maxZoom` while pinching, and the viewer springs back into `[1, maxZoom]` on release.
2. **Pan stays within the rendered image bounds.** On any axis where the scaled image fits inside the stage container, the offset stays centered at `0` (with elastic resistance during active drag/pinch and spring return on release). On any axis that overflows, the offset is bounded by `±(scaledSize - containerSize) / 2`.
3. **Never apply a CSS `transition` to `transform` on the media layers.** Gestures and `motion` animations drive `transform` frame-by-frame; only `opacity` uses a CSS transition for progressive layer fade-in.
4. **Swipe navigation keeps ownership at rest (`scale <= 1`).** When `scale <= 1`, `useImageZoomPan` leaves non-ctrl wheel events unprevented and yields pointer capture to `useSwipeNavigation` (`lostpointercapture` cancels any tap). When `scale > 1`, `useImageZoomPan` owns pointer panning and two-finger trackpad panning (`wheel` with `passive: false`).
5. **Safari gestures and trackpad pinches are normalized across engines.** Desktop Safari trackpad pinches arrive via WebKit `GestureEvent` (`gesturestart`, `gesturechange`, `gestureend`), Chromium/Firefox trackpad pinches arrive via `wheel` with `ctrlKey`, and iOS/Android pinches arrive via multi-touch `touch`/`pointer` events; `touchstart`-capable Safari also prevents default on `gesturestart`/`gesturechange` so the browser never zooms the whole page.

## Why it is this way

Browser pinch-to-zoom and panning behavior differs across WebKit and Blink/Gecko: desktop Safari emits proprietary `GestureEvent` (`gesturestart`/`gesturechange`/`gestureend`) for trackpad pinches, Chromium and Firefox emit `wheel` with `ctrlKey: true`, and touch browsers emit multi-touch pointer/touch sequences. Writing and maintaining cross-browser event normalization, elastic rubber-banding, and release inertia/spring physics by hand is fragile and tends to lag or conflict with parent swipe navigation.

- **`@use-gesture/vanilla`** provides mature, MIT-licensed cross-browser gesture recognition (`dragAction`, `pinchAction`, `wheelAction`), natively handles Safari `GestureEvent` alongside `wheel + ctrlKey` and touch pinch, supports dynamic `bounds` and `rubberbandIfOutOfBounds`, and distinguishes taps from drags (`filterTaps`).
- **`motion`** provides framework-agnostic `animate()` with `inertia` (velocity-based exponential deceleration that smoothly transitions into a boundary spring on edge collision) and `spring` animations for double-tap zoom and out-of-bounds return, without requiring React at runtime.

Splitting recognition (`@use-gesture/vanilla`) from physics (`motion`) fits Vue's reactivity cleanly, keeps full control over `UniversalMediaViewer.vue`'s progressive `HeicImage` layers and `LivePhotoPlayer`, and integrates directly with `useSwipeNavigation.ts` without stealing unzoomed swipes.

## Rejected alternatives

- **`@fancyapps/ui` (Panzoom)**: Supports bounds, bounce, inertia, and pinch, but uses a commercial proprietary license unsuitable for a self-hostable open-source application.
- **`@zoompinch/vue` / `@zoompinch/core`**: MIT-licensed and Vue-friendly, but inspection of `0.0.46` showed `handleGesturechange` only reads `event.rotation` (not `event.scale`), omits `preventDefault()` on `gesturestart`/`gesturechange`, attaches non-passive global `window` listeners, unconditionally prevents default on `touchstart` (breaking swipe handoff), and lacks inertia and edge bounce.
- **`zoomist`**: Supports `bounds` and CSS-damped drag, but its `pinchable` mode is mobile-touch-only, lacks Safari `GestureEvent` support, treats all `wheel` events as zoom without checking `ctrlKey` (breaking trackpad panning and swipe), and has no inertia or edge bounce.
- **`@panzoom/panzoom` and `anvaka/panzoom`**: Mature DOM pan/zoom utilities, but neither handles Safari `GestureEvent`, and neither provides iOS-style rubber-band edge bounce and bounded pan inertia.
- **`pinch-zoom-element` and `@zoom-image/core`**: Lack Safari `GestureEvent` support, edge bounce, and pan inertia, and intercept wheel/pointer streams in ways that conflict with unzoomed swipe navigation.
- **`swiper` Zoom module (already in `apps/web`)**: Requires wrapping slides in a `Swiper` carousel rather than working standalone inside `UniversalMediaViewer.vue`, and only supports two-finger pointer pinch without `wheel + ctrlKey` or Safari `GestureEvent`.
- **`photoswipe`**: Provides strong touch/wheel physics, but is a full-viewport modal gallery that owns its own slide/image DOM rather than an embeddable stage controller wrapping `LivePhotoPlayer` and progressive `HeicImage` layers, and also lacks Safari `GestureEvent` listeners.
- **`@egjs/axes`**: Provides deceleration and bounce on abstract axes, but lacks Safari `GestureEvent` support and focal-point pinch zooming.
