import { describe, expect, test } from "bun:test";
import { ratingForKey } from "./rating-keys";

const press = (key: string, init: KeyboardEventInit = {}) =>
    ({ key, altKey: false, ctrlKey: false, metaKey: false, repeat: false, ...init }) as KeyboardEvent;

describe("ratingForKey", () => {
    test("1–5 rate and 0 clears", () => {
        expect([1, 2, 3, 4, 5].map((n) => ratingForKey(press(String(n))))).toEqual([1, 2, 3, 4, 5]);
        expect(ratingForKey(press("0"))).toBeNull();
    });

    test("other keys, modified digits and repeats do nothing", () => {
        for (const event of [
            press("6"),
            press("a"),
            press("ArrowLeft"),
            press("1", { metaKey: true }),
            press("2", { ctrlKey: true }),
            press("3", { altKey: true }),
            press("4", { repeat: true }),
        ]) {
            expect(ratingForKey(event)).toBeUndefined();
        }
    });
});
