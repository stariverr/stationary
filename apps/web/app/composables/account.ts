import type { NuxtApp } from "#app";
import { useLibraryStore } from "@/stores/library";

let leaving: Promise<void> | null = null;
let signingOut: Promise<void> | null = null;

/**
 * Ends this tab's life as one account and loads `path` as a new app. The reload drops everything held in memory
 * (stores, `useState`, the query cache, uploads in flight), so no store has to be listed here to stay out of the next
 * account. Only the active library cookie outlives a reload, so it is cleared first. Runs once: the page is going
 * away, so later calls, such as this tab's own sign-out seen again through the session, join the first.
 */
const leaveAccount = (nuxtApp: NuxtApp, path: string): Promise<void> => {
    leaving ??= nuxtApp.runWithContext(async () => {
        useLibraryStore().selectedLibraryId = null;
        // useCookie writes the cookie from a watcher; let it run before the page goes away.
        await nextTick();
        // Forced: an earlier reload to the same path within the loop guard's window must not swallow this one.
        reloadNuxtApp({ path, force: true });
    });
    return leaving;
};

/**
 * The one way out of an account, for signing out and for a session the API no longer accepts (401). Ends the
 * session, then leaves the account even when ending the session failed. Calls made while one runs, such as several
 * requests failing at once, share it.
 */
export const signOutAndReset = (nuxtApp: NuxtApp): Promise<void> => {
    signingOut ??= signOut(nuxtApp).finally(() => {
        signingOut = null;
    });
    return signingOut;
};

const signOut = async (nuxtApp: NuxtApp) => {
    try {
        await nuxtApp.$auth.signOut();
    } catch (cause) {
        console.error("Sign-out failed:", cause);
    } finally {
        const sessionAtom = nuxtApp.$auth.$store?.atoms?.session;
        const current = sessionAtom?.get();
        if (sessionAtom && current?.data !== null) {
            sessionAtom.set({ ...current, data: null, error: null, isPending: false, isRefetching: false });
        }
        await leaveAccount(nuxtApp, "/login");
    }
};

/** Signing out from a component: call it during setup and call the result on click. */
export const useSignOut = () => {
    const nuxtApp = useNuxtApp();
    return () => signOutAndReset(nuxtApp);
};

/**
 * Keeps this tab on the account it shows. Tabs share the session cookie, so another tab signing out, or signing in
 * as someone else, changes whose session this tab's requests carry. better-auth refetches the session when another
 * tab signs out and when this one is focused again; once the user it returns differs from the one shown here, this
 * tab leaves the account rather than show one user's data under another user's session.
 */
export const keepTabOnAccount = (nuxtApp: NuxtApp) => {
    const session = nuxtApp.$auth.useSession();
    let shownUserId: string | null = session.value.data?.user.id ?? null;
    // Until a user shows up here, this tab has no account to leave. Once one has, a missing session is a sign-out:
    // better-auth only reports a session as pending while it has none.
    watch(
        () => session.value.data?.user.id ?? null,
        (userId) => {
            if (shownUserId === null) {
                shownUserId = userId;
            } else if (userId !== shownUserId) {
                void leaveAccount(nuxtApp, userId === null ? "/login" : "/");
            }
        },
    );
};
