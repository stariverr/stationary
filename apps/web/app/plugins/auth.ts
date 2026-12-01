import { toRaw } from "vue";
import { createAuthClient } from "better-auth/vue";
import { emailOTPClient } from "better-auth/client/plugins";

const createClient = (baseURL: string) =>
    createAuthClient({
        baseURL,
        plugins: [emailOTPClient()],
    });

export type AuthClient = ReturnType<typeof createClient>;
export type AuthSession = AuthClient["$Infer"]["Session"];

export default defineNuxtPlugin({
    name: "auth",
    setup() {
        const config = useRuntimeConfig();
        const apiBaseUrl = import.meta.server
            ? (config.apiBaseUrl as string).replace(/\/+$/, "")
            : (config.public.apiBaseUrl as string).replace(/\/+$/, "");

        const baseURL = import.meta.server ? `${apiBaseUrl}/auth` : new URL(`${apiBaseUrl}/auth`, window.location.origin).href;
        const auth = createClient(baseURL);

        // One-shot SSR -> client handoff so client navigation reads better-auth's session cache immediately.
        if (import.meta.client) {
            const ssrSession = useState<AuthSession | null>("auth:ssr-session", () => null);
            if (ssrSession.value) {
                auth.hydrateSession(toRaw(ssrSession.value));
                ssrSession.value = null;
            }
        }

        return {
            provide: {
                auth,
            },
        };
    },
});
