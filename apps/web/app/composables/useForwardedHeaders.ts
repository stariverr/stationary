/**
 * The headers an SSR request to the API passes on from the visitor's request: the session cookie, and the
 * client IP header the edge proxy set. Without that IP every SSR request reaches the API from this server, so
 * they all share one rate-limit bucket. Call it in the request's Nuxt context, before any await.
 */
export const useForwardedHeaders = (): Record<string, string> => {
    const clientIpHeader = (useRuntimeConfig().clientIpHeader as string).toLowerCase();
    const headers = useRequestHeaders(clientIpHeader ? ["cookie", clientIpHeader] : ["cookie"]);
    return Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined));
};
