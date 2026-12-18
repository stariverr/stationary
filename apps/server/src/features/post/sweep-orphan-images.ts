/**
 * The daily sweep of post images left without a post (docs/delete_engine.zh-Hans.md "2.2 全库实体依赖拓扑"): rows
 * whose post is gone or deleted for good, and previews whose image row is gone.
 * Every lifecycle deletes them with their post; this finds what a path that missed them left behind, such as the inline
 * images of posts deleted before hard delete reached them. Their files are soft deleted, as any delete of these rows
 * does, for the purge to remove later.
 */
import { POST_IMAGES } from "./post-images";

const BATCH_SIZE = 500;

export async function sweepOrphanPostImages(): Promise<{ images: number; previews: number }> {
    let images = 0;
    let previews = 0;
    for (const table of POST_IMAGES) {
        // One short transaction per batch; a batch that is not full was the last.
        for (;;) {
            const swept = await table.sweepOrphans(BATCH_SIZE);
            images += swept.images;
            previews += swept.previews;
            if (swept.images < BATCH_SIZE && swept.previews < BATCH_SIZE) break;
        }
    }
    return { images, previews };
}
