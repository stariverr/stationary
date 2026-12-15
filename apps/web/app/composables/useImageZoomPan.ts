import { createGesture, dragAction, pinchAction, rubberbandIfOutOfBounds, wheelAction } from "@use-gesture/vanilla";
import { useEventListener, usePreferredReducedMotion } from "@vueuse/core";
import { animate } from "motion";
import { computed, onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from "vue";

export interface Size {
    width: number;
    height: number;
}

export interface PanBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

export interface ImageZoomPanOptions {
    enabled: MaybeRefOrGetter<boolean>;
    zoom: MaybeRefOrGetter<number>;
    maxZoom: MaybeRefOrGetter<number>;
    rotation: MaybeRefOrGetter<number>;
    containerSize: MaybeRefOrGetter<Size>;
    naturalSize: MaybeRefOrGetter<Size | null>;
    onZoomChange?: (zoom: number) => void;
    onClick?: () => void;
}

const MIN_SCALE = 1;
const SNAP_TO_ONE_EPSILON = 1.01;
const DOUBLE_TAP_ZOOM = 2;
const DOUBLE_TAP_WINDOW_MS = 300;
const DOUBLE_TAP_DISTANCE_PX = 30;
const SINGLE_TAP_DELAY_MS = 250;
const PINCH_TAP_COOLDOWN_MS = 250;
const RUBBERBAND_ELASTICITY = 0.15;

export function clampValue(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/**
 * Computes the fitted size of the image at zoom = 1 inside `container`, accounting for rotation.
 * Falls back to the container size while natural dimensions are still unknown.
 */
export function computeFittedSize(container: Size, natural: Size | null, rotationDeg = 0): Size {
    if (!container.width || !container.height) return { width: 0, height: 0 };
    if (!natural || !natural.width || !natural.height) {
        return { width: container.width, height: container.height };
    }
    const fit = Math.min(container.width / natural.width, container.height / natural.height);
    const baseW = natural.width * fit;
    const baseH = natural.height * fit;
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    return {
        width: baseW * cos + baseH * sin,
        height: baseW * sin + baseH * cos,
    };
}

/**
 * Computes the allowed pan translation bounds `[minX, maxX]` and `[minY, maxY]` around the center
 * so a scaled image stays flush with the viewport edges on any axis that overflows and centered on any axis that fits.
 */
export function computePanBounds(container: Size, natural: Size | null, scale: number, rotationDeg = 0): PanBounds {
    if (scale <= MIN_SCALE || !container.width || !container.height) {
        return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    }
    const fitted = computeFittedSize(container, natural, rotationDeg);
    const maxX = Math.max(0, (fitted.width * scale - container.width) / 2);
    const maxY = Math.max(0, (fitted.height * scale - container.height) / 2);
    return {
        minX: maxX === 0 ? 0 : -maxX,
        maxX,
        minY: maxY === 0 ? 0 : -maxY,
        maxY,
    };
}

export function clampPan(x: number, y: number, bounds: PanBounds): { x: number; y: number } {
    return {
        x: clampValue(x, bounds.minX, bounds.maxX),
        y: clampValue(y, bounds.minY, bounds.maxY),
    };
}

/**
 * Computes the new translation so the content point under `(focalOffsetX, focalOffsetY)` stays anchored
 * as scale changes from `currentScale` to `nextScale`, optionally shifting by `panDelta` for multi-touch pinches.
 */
export function computeFocalPan(params: {
    currentX: number;
    currentY: number;
    currentScale: number;
    nextScale: number;
    focalOffsetX: number;
    focalOffsetY: number;
    panDeltaX?: number;
    panDeltaY?: number;
}): { x: number; y: number } {
    const ratio = params.currentScale > 0 ? params.nextScale / params.currentScale : 1;
    return {
        x: params.focalOffsetX - (params.focalOffsetX - params.currentX) * ratio + (params.panDeltaX ?? 0),
        y: params.focalOffsetY - (params.focalOffsetY - params.currentY) * ratio + (params.panDeltaY ?? 0),
    };
}

/**
 * Computes the target `{ scale, x, y }` for a double-tap / double-click at `(clientX, clientY)`.
 */
export function computeDoubleTapTarget(params: {
    clientX: number;
    clientY: number;
    rect: Pick<DOMRect, "left" | "top" | "width" | "height">;
    currentX: number;
    currentY: number;
    currentScale: number;
    maxZoom: number;
    natural: Size | null;
    rotationDeg: number;
}): { scale: number; x: number; y: number } {
    if (params.currentScale > MIN_SCALE) {
        return { scale: MIN_SCALE, x: 0, y: 0 };
    }
    const nextScale = Math.min(Math.max(MIN_SCALE, params.maxZoom), DOUBLE_TAP_ZOOM);
    if (nextScale <= MIN_SCALE) {
        return { scale: MIN_SCALE, x: 0, y: 0 };
    }
    const focalOffsetX = params.clientX - (params.rect.left + params.rect.width / 2);
    const focalOffsetY = params.clientY - (params.rect.top + params.rect.height / 2);
    const raw = computeFocalPan({
        currentX: params.currentX,
        currentY: params.currentY,
        currentScale: params.currentScale,
        nextScale,
        focalOffsetX,
        focalOffsetY,
    });
    const bounds = computePanBounds(
        { width: params.rect.width, height: params.rect.height },
        params.natural,
        nextScale,
        params.rotationDeg,
    );
    const clamped = clampPan(raw.x, raw.y, bounds);
    return { scale: nextScale, x: clamped.x, y: clamped.y };
}

function isTouchLikePinchEvent(event: Event | undefined): boolean {
    if (!event) return false;
    if ("touches" in event) return true;
    return "pointerType" in event && (event as PointerEvent).pointerType !== "mouse";
}

function isSafariGestureEvent(event: Event | undefined): boolean {
    return !!event && event.type.startsWith("gesture");
}

const registerZoomPanGesture = createGesture([dragAction, pinchAction, wheelAction]);

/**
 * Gesture-driven zoom and pan controller for image and Live Photo viewers.
 *
 * Uses `@use-gesture/vanilla` to normalize touch pinch, `wheel + ctrlKey` trackpad pinch, Safari `GestureEvent`
 * (`gesturestart`/`gesturechange`/`gestureend`), pointer drag, and trackpad pan, and `motion` for release inertia
 * and edge spring-back. When `scale <= 1`, single-pointer drags and non-ctrl wheels are left untouched so parent
 * swipe navigation (`useSwipeNavigation`) keeps control.
 */
export function useImageZoomPan(target: MaybeRefOrGetter<HTMLElement | null | undefined>, options: ImageZoomPanOptions) {
    const x = ref(0);
    const y = ref(0);
    const scale = ref(MIN_SCALE);
    const isDragging = ref(false);
    const isPinching = ref(false);
    const reducedMotion = usePreferredReducedMotion();

    let animX: ReturnType<typeof animate> | null = null;
    let animY: ReturnType<typeof animate> | null = null;
    let animScale: ReturnType<typeof animate> | null = null;
    let lastEmittedZoom = MIN_SCALE;

    let pinchCooldownUntil = 0;
    let activePinchKind: "gesture" | "wheel" | "touch" | null = null;
    let lastPinchOrigin: [number, number] | null = null;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let singleTapTimer: ReturnType<typeof setTimeout> | null = null;

    const clearSingleTapTimer = () => {
        if (singleTapTimer) {
            clearTimeout(singleTapTimer);
            singleTapTimer = null;
        }
    };

    const stopAnimations = () => {
        animX?.stop();
        animY?.stop();
        animScale?.stop();
        animX = null;
        animY = null;
        animScale = null;
    };

    const emitZoom = (next: number) => {
        const clamped = clampValue(next, MIN_SCALE, Math.max(MIN_SCALE, toValue(options.maxZoom)));
        const rounded = Math.round(clamped * 100) / 100;
        if (rounded === lastEmittedZoom) return;
        lastEmittedZoom = rounded;
        options.onZoomChange?.(rounded);
    };

    const getBoundsFor = (targetScale: number): PanBounds =>
        computePanBounds(toValue(options.containerSize), toValue(options.naturalSize), targetScale, toValue(options.rotation));

    const springTo = (axis: "x" | "y" | "scale", targetValue: number) => {
        const source = axis === "x" ? x : axis === "y" ? y : scale;
        if (Math.abs(source.value - targetValue) < (axis === "scale" ? 0.0005 : 0.25)) {
            source.value = targetValue;
            return;
        }
        if (reducedMotion.value === "reduce") {
            source.value = targetValue;
            return;
        }
        const ctrl = animate(source.value, targetValue, {
            type: "spring",
            stiffness: 420,
            damping: 36,
            restDelta: axis === "scale" ? 0.001 : 0.5,
            restSpeed: axis === "scale" ? 0.01 : 0.5,
            onUpdate: (latest) => {
                source.value = latest;
            },
        });
        if (axis === "x") animX = ctrl;
        else if (axis === "y") animY = ctrl;
        else animScale = ctrl;
    };

    const inertiaTo = (axis: "x" | "y", min: number, max: number, velocityPxPerSec: number) => {
        const source = axis === "x" ? x : y;
        if (reducedMotion.value === "reduce") {
            source.value = clampValue(source.value, min, max);
            return;
        }
        const ctrl = animate(source.value, source.value, {
            type: "inertia",
            velocity: velocityPxPerSec,
            min,
            max,
            power: 0.35,
            timeConstant: 240,
            bounceStiffness: 450,
            bounceDamping: 38,
            restDelta: 0.5,
            onUpdate: (latest) => {
                source.value = latest;
            },
        });
        if (axis === "x") animX = ctrl;
        else animY = ctrl;
    };

    const handleCleanTap = (clientX: number, clientY: number) => {
        if (!toValue(options.enabled)) return;
        if (performance.now() < pinchCooldownUntil) return;

        const now = performance.now();
        const isDoubleTap =
            now - lastTapTime < DOUBLE_TAP_WINDOW_MS && Math.hypot(clientX - lastTapX, clientY - lastTapY) < DOUBLE_TAP_DISTANCE_PX;

        if (isDoubleTap) {
            clearSingleTapTimer();
            lastTapTime = 0;
            const el = toValue(target);
            if (!el) return;
            stopAnimations();
            const next = computeDoubleTapTarget({
                clientX,
                clientY,
                rect: el.getBoundingClientRect(),
                currentX: x.value,
                currentY: y.value,
                currentScale: scale.value,
                maxZoom: toValue(options.maxZoom),
                natural: toValue(options.naturalSize),
                rotationDeg: toValue(options.rotation),
            });
            springTo("scale", next.scale);
            springTo("x", next.x);
            springTo("y", next.y);
            emitZoom(next.scale);
            return;
        }

        lastTapTime = now;
        lastTapX = clientX;
        lastTapY = clientY;
        clearSingleTapTimer();
        singleTapTimer = setTimeout(() => {
            singleTapTimer = null;
            if (toValue(options.enabled)) {
                options.onClick?.();
            }
        }, SINGLE_TAP_DELAY_MS);
    };

    // Keep internal state synced when parent resets zoom (e.g. switching media) or adjusts zoom externally.
    watch(
        () => toValue(options.zoom),
        (newZoom) => {
            if (newZoom === lastEmittedZoom || isPinching.value) return;
            stopAnimations();
            if (newZoom <= MIN_SCALE) {
                scale.value = MIN_SCALE;
                x.value = 0;
                y.value = 0;
                lastEmittedZoom = MIN_SCALE;
                return;
            }
            const prevScale = scale.value || MIN_SCALE;
            const clampedScale = clampValue(newZoom, MIN_SCALE, Math.max(MIN_SCALE, toValue(options.maxZoom)));
            const bounds = getBoundsFor(clampedScale);
            const scaled = clampPan(x.value * (clampedScale / prevScale), y.value * (clampedScale / prevScale), bounds);
            scale.value = clampedScale;
            x.value = scaled.x;
            y.value = scaled.y;
            lastEmittedZoom = clampedScale;
        },
    );

    // Keep pan within bounds when container or natural dimensions update outside an active gesture.
    watch(
        [() => toValue(options.containerSize), () => toValue(options.naturalSize), () => toValue(options.rotation)],
        () => {
            if (isDragging.value || isPinching.value || animX || animY || animScale) return;
            if (scale.value <= MIN_SCALE) {
                x.value = 0;
                y.value = 0;
                return;
            }
            const clamped = clampPan(x.value, y.value, getBoundsFor(scale.value));
            x.value = clamped.x;
            y.value = clamped.y;
        },
        { deep: true },
    );

    // On touch-capable Safari (iOS/iPadOS), @use-gesture binds `touch` for pinch rather than `gesture*`.
    // Prevent default on `gesturestart`/`gesturechange` there so iOS never hijacks two-finger pinch for page zoom.
    const isTouchDevice = typeof window !== "undefined" && "ontouchstart" in window;
    useEventListener(
        target,
        "gesturestart",
        (event: Event) => {
            if (isTouchDevice && toValue(options.enabled) && event.cancelable) event.preventDefault();
        },
        { passive: false },
    );
    useEventListener(
        target,
        "gesturechange",
        (event: Event) => {
            if (isTouchDevice && toValue(options.enabled) && event.cancelable) event.preventDefault();
        },
        { passive: false },
    );

    watch(
        () => toValue(target),
        (el, _, onCleanup) => {
            stopAnimations();
            clearSingleTapTimer();
            isDragging.value = false;
            isPinching.value = false;
            scale.value = MIN_SCALE;
            x.value = 0;
            y.value = 0;
            lastEmittedZoom = MIN_SCALE;

            if (!el) return;

            const recognizer = registerZoomPanGesture(
                el,
                {
                    onPinch: ({ first, last, offset: [nextScale], origin: [ox, oy], event, memo }) => {
                        if (!toValue(options.enabled)) return memo;

                        const eventIsGesture = isSafariGestureEvent(event);
                        const eventIsWheel = event instanceof WheelEvent;
                        // Avoid double-applying if Safari emits synthetic wheel+ctrlKey alongside an active GestureEvent.
                        if (!first && activePinchKind === "gesture" && eventIsWheel) return memo;

                        if (first) {
                            stopAnimations();
                            clearSingleTapTimer();
                            isDragging.value = false;
                            isPinching.value = true;
                            activePinchKind = eventIsGesture ? "gesture" : eventIsWheel ? "wheel" : "touch";
                            lastPinchOrigin = [ox, oy];
                        }

                        if (!last) {
                            const prev = first
                                ? { prevScale: scale.value, prevOx: ox, prevOy: oy }
                                : ((memo as { prevScale: number; prevOx: number; prevOy: number } | undefined) ?? {
                                      prevScale: scale.value,
                                      prevOx: ox,
                                      prevOy: oy,
                                  });
                            const rect = el.getBoundingClientRect();
                            const touchPinch = isTouchLikePinchEvent(event);
                            const raw = computeFocalPan({
                                currentX: x.value,
                                currentY: y.value,
                                currentScale: prev.prevScale,
                                nextScale,
                                focalOffsetX: ox - (rect.left + rect.width / 2),
                                focalOffsetY: oy - (rect.top + rect.height / 2),
                                panDeltaX: touchPinch ? ox - prev.prevOx : 0,
                                panDeltaY: touchPinch ? oy - prev.prevOy : 0,
                            });
                            const bounds = getBoundsFor(Math.max(MIN_SCALE, nextScale));
                            x.value = rubberbandIfOutOfBounds(raw.x, bounds.minX, bounds.maxX, RUBBERBAND_ELASTICITY);
                            y.value = rubberbandIfOutOfBounds(raw.y, bounds.minY, bounds.maxY, RUBBERBAND_ELASTICITY);
                            scale.value = nextScale;
                            lastPinchOrigin = [ox, oy];
                            emitZoom(nextScale);
                            return { prevScale: nextScale, prevOx: ox, prevOy: oy };
                        }

                        isPinching.value = false;
                        activePinchKind = null;
                        pinchCooldownUntil = performance.now() + PINCH_TAP_COOLDOWN_MS;

                        const maxZoom = Math.max(MIN_SCALE, toValue(options.maxZoom));
                        let targetScale = clampValue(scale.value, MIN_SCALE, maxZoom);
                        if (targetScale < SNAP_TO_ONE_EPSILON) targetScale = MIN_SCALE;

                        let targetPan: { x: number; y: number };
                        if (targetScale <= MIN_SCALE) {
                            targetPan = { x: 0, y: 0 };
                        } else {
                            const rect = el.getBoundingClientRect();
                            const [anchorX, anchorY] = lastPinchOrigin ?? [rect.left + rect.width / 2, rect.top + rect.height / 2];
                            const adjusted =
                                scale.value !== targetScale
                                    ? computeFocalPan({
                                          currentX: x.value,
                                          currentY: y.value,
                                          currentScale: scale.value,
                                          nextScale: targetScale,
                                          focalOffsetX: anchorX - (rect.left + rect.width / 2),
                                          focalOffsetY: anchorY - (rect.top + rect.height / 2),
                                      })
                                    : { x: x.value, y: y.value };
                            targetPan = clampPan(adjusted.x, adjusted.y, getBoundsFor(targetScale));
                        }

                        springTo("scale", targetScale);
                        springTo("x", targetPan.x);
                        springTo("y", targetPan.y);
                        emitZoom(targetScale);
                        lastPinchOrigin = null;
                        return undefined;
                    },
                    onDrag: ({
                        first,
                        last,
                        tap,
                        pinching,
                        canceled,
                        offset: [ox, oy],
                        velocity: [vx, vy],
                        direction: [dx, dy],
                        event,
                    }) => {
                        if (!toValue(options.enabled)) return;
                        // When parent swipe navigation claims pointer capture, the child receives lostpointercapture.
                        if (canceled || event?.type === "lostpointercapture") {
                            isDragging.value = false;
                            return;
                        }
                        if (tap) {
                            isDragging.value = false;
                            const pt = event && "clientX" in event ? (event as PointerEvent) : null;
                            if (pt) handleCleanTap(pt.clientX, pt.clientY);
                            return;
                        }
                        if (pinching || scale.value <= MIN_SCALE) {
                            isDragging.value = false;
                            return;
                        }
                        if (first) {
                            stopAnimations();
                            clearSingleTapTimer();
                            isDragging.value = true;
                        }
                        if (!last) {
                            x.value = ox;
                            y.value = oy;
                            return;
                        }
                        isDragging.value = false;
                        const bounds = getBoundsFor(scale.value);
                        inertiaTo("x", bounds.minX, bounds.maxX, vx * dx * 1000);
                        inertiaTo("y", bounds.minY, bounds.maxY, vy * dy * 1000);
                    },
                    onWheel: ({ event, delta: [dx, dy], first }) => {
                        if (!toValue(options.enabled)) return;
                        // Leave ctrlKey pinch to PinchGesture and unzoomed horizontal trackpad swipes to useSwipeNavigation.
                        if (event.ctrlKey || isPinching.value || scale.value <= MIN_SCALE) return;
                        event.preventDefault();
                        if (first) stopAnimations();
                        const bounds = getBoundsFor(scale.value);
                        const clamped = clampPan(x.value - dx, y.value - dy, bounds);
                        x.value = clamped.x;
                        y.value = clamped.y;
                    },
                },
                {
                    drag: {
                        from: () => [x.value, y.value],
                        bounds: () => {
                            const b = getBoundsFor(scale.value);
                            return { left: b.minX, right: b.maxX, top: b.minY, bottom: b.maxY };
                        },
                        rubberband: RUBBERBAND_ELASTICITY,
                        filterTaps: true,
                        tapsThreshold: 8,
                        pointer: { buttons: 1 },
                    },
                    pinch: {
                        from: () => [scale.value, 0],
                        scaleBounds: () => ({ min: MIN_SCALE, max: Math.max(MIN_SCALE, toValue(options.maxZoom)) }),
                        rubberband: RUBBERBAND_ELASTICITY,
                        pinchOnWheel: true,
                        modifierKey: "ctrlKey",
                        eventOptions: { passive: false },
                    },
                    wheel: {
                        eventOptions: { passive: false },
                    },
                },
            );

            onCleanup(() => {
                recognizer.destroy();
            });
        },
        { immediate: true },
    );

    onBeforeUnmount(() => {
        stopAnimations();
        clearSingleTapTimer();
    });

    const transformStyle = computed(() => ({
        transform: `translate3d(${x.value}px, ${y.value}px, 0) scale(${scale.value}) rotate(${toValue(options.rotation)}deg)`,
        transformOrigin: "center center",
    }));

    return {
        x,
        y,
        scale,
        isDragging,
        isPinching,
        transformStyle,
    };
}
