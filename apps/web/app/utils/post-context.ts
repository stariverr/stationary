import type { ConversationPost, PostContext, PostContextNode, PostConversationPage, PostKind, PostReplyTo } from "@/types/post";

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

/** A post of the conversation below a root, or the gap of replies not saved, with what hangs below it. */
export type ConversationNode =
    | { kind: "post"; post: ConversationPost; children: ConversationNode[] }
    | { kind: "gap"; url: string | null; children: ConversationNode[] };

/**
 * The whole conversation below a root, from the pages loaded so far (docs/content_model.zh-Hans.md "4.1"): one node
 * per branch, oldest first, a branch behind a gap hanging below its gap. Empty for a post that is not a root, and
 * null until the first page has loaded.
 */
export function conversationTree(pages: PostConversationPage[] | undefined): ConversationNode[] | null {
    if (!pages?.length) return null;
    return pages
        .flatMap((page) => page.list)
        .map((branch): ConversationNode => {
            const nodes = new Map<string, ConversationNode>();
            const heads: ConversationNode[] = [];
            // Posts come each followed by its replies, so a parent is always met before its replies.
            for (const post of branch.posts) {
                const node: ConversationNode = { kind: "post", post, children: [] };
                nodes.set(post.id, node);
                const parent = post.parent_id ? nodes.get(post.parent_id) : undefined;
                (parent ? parent.children : heads).push(node);
            }
            return branch.gap ? { kind: "gap", url: branch.gap.url, children: heads } : heads[0]!;
        });
}

/** How far replies indent; deeper ones stay at this depth (DESIGN.md "Post detail"). */
export const MAX_CONVERSATION_INDENT = 4;

/** A row of the conversation below a root as a flat list, for the narrow inspector. */
export type ConversationTreeRow =
    | { kind: "post"; key: string; indent: number; post: ConversationPost }
    | { kind: "gap"; key: string; indent: number; url: string | null };

/**
 * Flattens the branches below a root into rows, as X lays out a conversation: the root's replies start at no indent,
 * a post with one reply continues at its depth, and only a post with several replies indents them, up to
 * `MAX_CONVERSATION_INDENT`.
 */
export function conversationTreeRows(branches: ConversationNode[] | null): ConversationTreeRow[] {
    const rows: ConversationTreeRow[] = [];
    const visit = (node: ConversationNode, indent: number, key: string) => {
        rows.push(
            node.kind === "post"
                ? { kind: "post", key: node.post.id, indent, post: node.post }
                : { kind: "gap", key, indent, url: node.url },
        );
        const next = node.children.length > 1 ? Math.min(indent + 1, MAX_CONVERSATION_INDENT) : indent;
        node.children.forEach((child, index) => visit(child, next, `${key}.${index}`));
    };
    (branches ?? []).forEach((branch, index) => visit(branch, 0, `branch.${index}`));
    return rows;
}

export type PostLayout = "reading" | "stage";

/**
 * The layout of the post detail (DESIGN.md "Post detail"). The post's own content decides it, never the context saved
 * around it: Zhihu questions, answers and articles, posts without media, and posts whose author continues them as a
 * thread read as text; every other post shows its media on the stage. `threadLength` is null until the context has
 * loaded, and the answer is null while it decides.
 */
export function postLayout(input: { kind?: PostKind | null; mediaCount?: number; threadLength: number | null }): PostLayout | null {
    if (input.kind === "QUESTION" || input.kind === "ANSWER" || input.kind === "ARTICLE") return "reading";
    if (input.mediaCount === undefined) return null;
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
