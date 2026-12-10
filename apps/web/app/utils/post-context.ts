import type { PostContext, PostContextNode } from "@/types/post";

/** A row above a reply: a post the conversation names (saved or not), or the gap of replies not saved. */
export type ConversationRow = { kind: "post"; node: PostContextNode } | { kind: "gap"; node: PostContextNode };

export const contextNodeKey = (node: PostContextNode) => `${node.source}:${node.eid}`;

/**
 * What sits above a reply, top down: the root, the gap, then the saved parents (docs/content_model.zh-Hans.md "4.1").
 * The parent chain climbs until the first post not saved. Unless that post is the root, the replies between the root
 * and the saved parents are missing; how many is unknown, so the gap carries no count.
 */
export function conversationOf(context: PostContext | null | undefined): ConversationRow[] {
    if (!context) return [];
    const root = context.root;
    const rootKey = root ? contextNodeKey(root) : null;
    const top = context.parents.at(-1);
    const gap = top && !top.post && contextNodeKey(top) !== rootKey ? top : null;
    const saved = context.parents.filter((node) => node.post && contextNodeKey(node) !== rootKey).reverse();
    return [
        ...(root ? [{ kind: "post" as const, node: root }] : []),
        ...(gap ? [{ kind: "gap" as const, node: gap }] : []),
        ...saved.map((node) => ({ kind: "post" as const, node })),
    ];
}

export type PostLayout = "reading" | "stage";

/**
 * The layout of the post detail (DESIGN.md "Post detail"). The post's own content decides it, never the context saved
 * around it: a post without media, or one its author continues as a thread, reads as text; every other post shows its
 * media on the stage. `threadLength` is null until the context has loaded, and the answer is null while it decides.
 * Zhihu answers, questions and articles join the reading layout once a post records what kind it is.
 */
export function postLayout(input: { mediaCount: number; threadLength: number | null }): PostLayout | null {
    if (input.mediaCount === 0) return "reading";
    if (input.threadLength === null) return null;
    return input.threadLength > 0 ? "reading" : "stage";
}
