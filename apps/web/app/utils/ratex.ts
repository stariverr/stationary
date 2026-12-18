import { initRatex, renderLatexToDisplayList, renderToCanvas, type RenderColorRgba } from "ratex-wasm";

let readyPromise: Promise<void> | null = null;
let colorSampleCtx: CanvasRenderingContext2D | null | undefined;

/** Initializes the RaTeX WASM module once and waits for bundled KaTeX math fonts to finish loading. */
export async function ensureRatexReady(): Promise<void> {
    if (typeof window === "undefined") return;
    if (!readyPromise) {
        readyPromise = (async () => {
            await initRatex();
            if (typeof document !== "undefined" && document.fonts?.ready) {
                await document.fonts.ready;
            }
        })().catch((err) => {
            readyPromise = null;
            throw err;
        });
    }
    await readyPromise;
}

/**
 * Converts any resolved CSS color string (including Tailwind v4 `oklch(...)` tokens) into normalized RGBA
 * components for RaTeX's Rust layout engine.
 */
export function cssColorToRgba(cssColor: string): RenderColorRgba {
    if (typeof document === "undefined") return { r: 0, g: 0, b: 0, a: 1 };
    if (colorSampleCtx === undefined) {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        colorSampleCtx = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (!colorSampleCtx) return { r: 0, g: 0, b: 0, a: 1 };
    colorSampleCtx.clearRect(0, 0, 1, 1);
    colorSampleCtx.fillStyle = cssColor;
    colorSampleCtx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 255] = colorSampleCtx.getImageData(0, 0, 1, 1).data;
    return { r: r / 255, g: g / 255, b: b / 255, a: a / 255 };
}

export interface MathRenderMetrics {
    widthPx: number;
    heightPx: number;
    depthPx: number;
}

/** Renders a TeX formula onto a Canvas 2D surface at device-pixel resolution with a transparent background. */
export async function renderMathToCanvas(
    canvas: HTMLCanvasElement,
    latex: string,
    options: { displayMode: boolean; fontSizePx: number; paddingPx?: number; color: string },
): Promise<MathRenderMetrics> {
    await ensureRatexReady();

    const paddingPx = options.paddingPx ?? (options.displayMode ? 4 : 1);
    const dpr = typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const displayList = renderLatexToDisplayList(latex, {
        displayMode: options.displayMode,
        color: cssColorToRgba(options.color),
    });

    const widthPx = Math.max(1, Math.ceil(displayList.width * options.fontSizePx + 2 * paddingPx));
    const heightPx = Math.max(1, Math.ceil((displayList.height + displayList.depth) * options.fontSizePx + 2 * paddingPx));
    const depthPx = displayList.depth * options.fontSizePx + paddingPx;

    renderToCanvas(displayList, canvas, {
        fontSize: options.fontSizePx * dpr,
        padding: paddingPx * dpr,
        backgroundColor: "transparent",
    });

    canvas.style.width = `${widthPx}px`;
    canvas.style.height = `${heightPx}px`;

    return { widthPx, heightPx, depthPx };
}
