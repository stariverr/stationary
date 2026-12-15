import { describe, expect, test } from "bun:test";
import { clampPan, computeDoubleTapTarget, computeFittedSize, computeFocalPan, computePanBounds } from "./useImageZoomPan";

describe("useImageZoomPan math", () => {
    test("computeFittedSize fits natural dimensions inside container and accounts for rotation", () => {
        expect(computeFittedSize({ width: 1000, height: 800 }, { width: 2000, height: 1000 }, 0)).toEqual({
            width: 1000,
            height: 500,
        });

        expect(computeFittedSize({ width: 1000, height: 800 }, { width: 1000, height: 2000 }, 0)).toEqual({
            width: 400,
            height: 800,
        });

        const rotated = computeFittedSize({ width: 1000, height: 800 }, { width: 2000, height: 1000 }, 90);
        expect(Math.round(rotated.width)).toBe(500);
        expect(Math.round(rotated.height)).toBe(1000);

        expect(computeFittedSize({ width: 1000, height: 800 }, null, 0)).toEqual({
            width: 1000,
            height: 800,
        });
    });

    test("computePanBounds keeps fitted axes centered and bounds overflowing axes symmetrically", () => {
        // At zoom = 1, panning is always locked to center.
        expect(computePanBounds({ width: 1200, height: 800 }, { width: 1000, height: 3000 }, 1)).toEqual({
            minX: 0,
            maxX: 0,
            minY: 0,
            maxY: 0,
        });

        // Portrait image fitted to 266.67x800 in a 1200x800 stage: at 2x zoom, width is 533.33 < 1200 so X stays 0,
        // while height is 1600 > 800 so Y pans within [-400, 400].
        const bounds2x = computePanBounds({ width: 1200, height: 800 }, { width: 1000, height: 3000 }, 2);
        expect(bounds2x.minX).toBe(0);
        expect(bounds2x.maxX).toBe(0);
        expect(bounds2x.minY).toBe(-400);
        expect(bounds2x.maxY).toBe(400);

        // At 6x zoom, width is 1600 > 1200 so X pans within [-200, 200].
        const bounds6x = computePanBounds({ width: 1200, height: 800 }, { width: 1000, height: 3000 }, 6);
        expect(Math.round(bounds6x.minX)).toBe(-200);
        expect(Math.round(bounds6x.maxX)).toBe(200);
        expect(Math.round(bounds6x.minY)).toBe(-2000);
        expect(Math.round(bounds6x.maxY)).toBe(2000);
    });

    test("clampPan keeps coordinates inside bounds", () => {
        const bounds = { minX: -150, maxX: 150, minY: -300, maxY: 300 };
        expect(clampPan(240, -500, bounds)).toEqual({ x: 150, y: -300 });
        expect(clampPan(-40, 120, bounds)).toEqual({ x: -40, y: 120 });
    });

    test("computeFocalPan keeps the focal point anchored during zoom and applies touch pan delta", () => {
        const anchored = computeFocalPan({
            currentX: 0,
            currentY: 0,
            currentScale: 1,
            nextScale: 2,
            focalOffsetX: 100,
            focalOffsetY: -50,
        });
        expect(anchored).toEqual({ x: -100, y: 50 });

        const withTouchPan = computeFocalPan({
            currentX: -100,
            currentY: 50,
            currentScale: 2,
            nextScale: 2,
            focalOffsetX: 100,
            focalOffsetY: -50,
            panDeltaX: 24,
            panDeltaY: -12,
        });
        expect(withTouchPan).toEqual({ x: -76, y: 38 });
    });

    test("computeDoubleTapTarget zooms to 2x clamped at bounds and resets back to 1x", () => {
        const rect = { left: 0, top: 0, width: 1000, height: 800 };
        const natural = { width: 1000, height: 800 };

        // Tapping near the bottom-right corner clamps pan so the image stays flush with the stage edge.
        const zoomedIn = computeDoubleTapTarget({
            clientX: 950,
            clientY: 750,
            rect,
            currentX: 0,
            currentY: 0,
            currentScale: 1,
            maxZoom: 5,
            natural,
            rotationDeg: 0,
        });
        expect(zoomedIn).toEqual({ scale: 2, x: -450, y: -350 });

        // Double-tapping while zoomed resets to fit.
        const reset = computeDoubleTapTarget({
            clientX: 500,
            clientY: 400,
            rect,
            currentX: zoomedIn.x,
            currentY: zoomedIn.y,
            currentScale: zoomedIn.scale,
            maxZoom: 5,
            natural,
            rotationDeg: 0,
        });
        expect(reset).toEqual({ scale: 1, x: 0, y: 0 });
    });

    test("UniversalMediaViewer and PostDetail wire the library-backed gesture layer with min zoom 1", async () => {
        const viewer = await Bun.file("app/components/UniversalMediaViewer.vue").text();
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();

        expect(viewer).toContain("useImageZoomPan");
        expect(viewer).not.toContain("handlePointerDown");
        expect(viewer).not.toContain("handleWheel");
        expect(viewer).not.toContain("transform 0.15s ease-out");
        expect(postDetail).toContain("const MIN_ZOOM = 1;");
    });
});
