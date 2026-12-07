import { describe, expect, test } from "bun:test";
import { effectScope, ref } from "vue";
import { useDelayedLoading } from "./useDelayedLoading";

describe("useDelayedLoading", () => {
    test("stays false when loading completes before the delay", async () => {
        const loading = ref(true);
        const scope = effectScope();
        const visible = scope.run(() => useDelayedLoading(loading, 40))!;

        expect(visible.value).toBe(false);
        await Bun.sleep(15);
        loading.value = false;
        await Bun.sleep(40);
        expect(visible.value).toBe(false);

        scope.stop();
    });

    test("turns true after the delay and resets immediately when loading finishes", async () => {
        const loading = ref(true);
        const scope = effectScope();
        const visible = scope.run(() => useDelayedLoading(loading, 25))!;

        expect(visible.value).toBe(false);
        await Bun.sleep(40);
        expect(visible.value).toBe(true);

        loading.value = false;
        await Promise.resolve();
        expect(visible.value).toBe(false);

        scope.stop();
    });
});
