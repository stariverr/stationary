/** A stored tag color as CSS: hex, oklch(), rgb() and hsl() pass through, and a bare hex code gets its "#". */
export function normalizeTagColor(color: string | null | undefined): string {
    const trimmed = color?.trim() ?? "";
    return /^[0-9a-fA-F]{3,8}$/.test(trimmed) ? `#${trimmed}` : trimmed;
}

/**
 * The tag badge from DESIGN.md: the picked color is set once as --tag, and the text keeps its hue but
 * clamps lightness into the theme's readable range, so any picked color stays legible in light and dark.
 */
export function tagBadgeStyle(color: string | null | undefined, checked = false): Record<string, string> {
    if (!color) {
        return {
            backgroundColor: checked ? "var(--muted)" : "color-mix(in oklab, var(--muted) 50%, transparent)",
            color: "var(--foreground)",
            borderColor: checked ? "color-mix(in oklab, var(--foreground) 20%, transparent)" : "var(--border)",
        };
    }
    return {
        "--tag": normalizeTagColor(color),
        color: "oklch(from var(--tag) clamp(var(--tone-l-min), l, var(--tone-l-max)) c h)",
        backgroundColor: `color-mix(in oklab, var(--tag) ${checked ? 18 : 12}%, transparent)`,
        borderColor: `color-mix(in oklab, var(--tag) ${checked ? 44 : 27}%, transparent)`,
    };
}
