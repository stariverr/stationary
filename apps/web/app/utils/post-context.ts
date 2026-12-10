import type { PostContext, PostContextNode, PostReplyTo } from "@/types/post";

/**
 * A row above a reply: a post the conversation names (saved or not), or the gap of replies not saved, linking to the
 * one the chain stopped at when the import named it.
 */
export type ConversationRow = { kind: "post"; node: PostContextNode } | { kind: "gap"; url: string | null };

export const contextNodeKey = (node: PostContextNode) => `${node.source}:${node.eid}`;

export const conversationRowKey = (row: ConversationRow) => (row.kind === "gap" ? "gap" : `post:${contextNodeKey(row.node)}`);

/**
 * What sits above a reply, top down: the root, the gap, then the saved parents (docs/content_model.zh-Hans.md "4.1").
 * The parent chain climbs until the first post not saved, or the first saved post that names no parent, such as a
 * quoted tweet that only knows its root. Unless the chain ends at the root, the replies between the root and the
 * saved parents are missing: the gap links to the unsaved post the chain stopped at, and has no link when it stopped
 * at a saved one. How many are missing is unknown, so the gap carries no count. Without a root nothing says the
 * conversation goes on above a saved parent, so only an unsaved one leaves a gap.
 */
export function conversationOf(context: PostContext | null | undefined): ConversationRow[] {
    if (!context) return [];
    const root = context.root;
    const rootKey = root ? contextNodeKey(root) : null;
    const top = context.parents.at(-1);
    const reachesRoot = top ? contextNodeKey(top) === rootKey : false;
    const hasGap = root ? !reachesRoot : Boolean(top && !top.post);
    const saved = context.parents.filter((node) => node.post && contextNodeKey(node) !== rootKey).reverse();
    return [
        ...(root ? [{ kind: "post" as const, node: root }] : []),
        ...(hasGap ? [{ kind: "gap" as const, url: top && !top.post ? top.url : null }] : []),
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

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The line a reply's card shows above its text (docs/content_model.zh-Hans.md "4.4 展示规则"): who it replies to and
 * the conversation's root, each only when saved. The author goes by display name, as the card's author row shows it,
 * so it takes no @. A reply that knows neither still says it is a reply. Null for a post that replies to nothing.
 */
export function replyLine(replyTo: PostReplyTo | null | undefined, t: Translate): string | null {
    if (!replyTo) return null;
    const lead = replyTo.author_name ? t("post_detail.context.reply_to", { author: replyTo.author_name }) : t("post_detail.context.reply");
    return replyTo.root_title ? `${lead} · ${replyTo.root_title}` : lead;
}
