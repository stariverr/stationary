import { describe, expect, test } from "bun:test";
import type { DbClient } from "@/global/db";
import { insideRun, markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";

// markChanged checks the run scope before it touches the client, so none is needed here.
const noClient = {} as DbClient;

describe("markChanged and runs", () => {
    test("throws inside a run, which reports through its fence instead", async () => {
        await expect(insideRun(() => markChanged(noClient, Aspect.MEDIA_CONTENT, ["media"], 1))).rejects.toThrow("inside a run");
    });

    test("the run scope holds across awaits", async () => {
        const run = insideRun(async () => {
            await Bun.sleep(1);
            await markChanged(noClient, Aspect.MEDIA_CONTENT, ["media"], 1);
        });
        await expect(run).rejects.toThrow("inside a run");
    });

    test("works outside a run", async () => {
        await expect(markChanged(noClient, Aspect.MEDIA_CONTENT, [], 1)).resolves.toBeUndefined();
    });
});
