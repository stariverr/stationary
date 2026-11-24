/** Escapes LIKE wildcards so a query matches literally; backslash is the default LIKE escape character. */
export function escapeLikePattern(text: string): string {
    return text.replace(/[\\%_]/g, "\\$&");
}

/** ILIKE pattern matching `keyword` anywhere in the column, literally. */
export function containsPattern(keyword: string): string {
    return `%${escapeLikePattern(keyword)}%`;
}
