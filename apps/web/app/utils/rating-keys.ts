import type { Rating } from "@/types/post";

/**
 * The rating a key press asks for: `1`–`5` rate the item in focus and `0` clears it (DESIGN.md, Interactions).
 * Undefined for any other key, and for digits pressed with a modifier, which belong to the browser and the OS.
 */
export function ratingForKey(event: KeyboardEvent): Rating | undefined {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return undefined;
    if (!/^[0-5]$/.test(event.key)) return undefined;
    const value = Number(event.key);
    return value === 0 ? null : value;
}
