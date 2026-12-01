import { beforeEach, describe, expect, mock, test } from "bun:test";
import { nextTick as flushWatchers, ref, watch } from "vue";

// What leaving an account touches, recorded in order: the session, the library cookie and the reload.
const steps: string[] = [];
const library = { selectedLibraryId: null as string | null };

mock.module("@/stores/library", () => ({ useLibraryStore: () => library }));
Object.assign(globalThis, {
    watch,
    nextTick: async () => {
        steps.push(`cookie flushed: ${library.selectedLibraryId}`);
    },
    reloadNuxtApp: (options: { path: string; force?: boolean }) => {
        steps.push(`reload ${options.path}${options.force ? " (forced)" : ""}`);
    },
});

type Account = typeof import("./account");
type Session = { data: { user: { id: string; email: string } } | null; isPending: boolean };

// A page leaves its account once, so every case starts from a fresh copy of the module.
let copies = 0;
const loadAccount = (): Promise<Account> => import(`./account.ts?copy=${++copies}`);

const createNuxtApp = (signOut: () => Promise<unknown> = async () => ({ data: { success: true } })) => {
    const session = ref<Session>({ data: null, isPending: true });
    let atomValue: Session = session.value;
    const nuxtApp = {
        $auth: {
            signOut: async () => {
                steps.push("sign out");
                return signOut();
            },
            useSession: () => session,
            $store: {
                atoms: {
                    session: {
                        get: () => atomValue,
                        set: (next: Session) => {
                            atomValue = next;
                            session.value = next;
                        },
                    },
                },
            },
        },
        runWithContext: <T>(fn: () => T) => fn(),
    } as unknown as Parameters<Account["signOutAndReset"]>[0];
    return { nuxtApp, session, getAtom: () => atomValue };
};

const signedIn = (id: string, email = `${id}@example.test`): Session => ({ data: { user: { id, email } }, isPending: false });
const signedOut: Session = { data: null, isPending: false };

/** Lets the session watcher and the account change it starts run. */
const settle = async () => {
    await flushWatchers();
    await new Promise((resolve) => setTimeout(resolve, 0));
};

const leftFor = (path: string) => ["cookie flushed: null", `reload ${path} (forced)`];

beforeEach(() => {
    steps.length = 0;
    library.selectedLibraryId = "library-a";
});

describe("signOutAndReset", () => {
    test("signs out, clears the library cookie, then reloads into the sign-in page", async () => {
        const { signOutAndReset } = await loadAccount();
        await signOutAndReset(createNuxtApp().nuxtApp);

        expect(steps).toEqual(["sign out", ...leftFor("/login")]);
    });

    test("leaves the account when ending the session fails", async () => {
        const { signOutAndReset } = await loadAccount();
        const consoleError = console.error;
        console.error = () => {};
        try {
            await signOutAndReset(
                createNuxtApp(async () => {
                    throw new Error("network down");
                }).nuxtApp,
            );
        } finally {
            console.error = consoleError;
        }

        expect(steps).toEqual(["sign out", ...leftFor("/login")]);
    });

    test("signs out once for calls made while it runs", async () => {
        const { signOutAndReset } = await loadAccount();
        let finishSignOut = () => {};
        const { nuxtApp } = createNuxtApp(() => new Promise<void>((resolve) => (finishSignOut = resolve)));

        const first = signOutAndReset(nuxtApp);
        const second = signOutAndReset(nuxtApp);
        expect(second).toBe(first);
        finishSignOut();
        await first;

        expect(steps).toEqual(["sign out", ...leftFor("/login")]);
    });
});

describe("keepTabOnAccount", () => {
    test("leaves for the sign-in page when another tab signs out", async () => {
        const { keepTabOnAccount } = await loadAccount();
        const { nuxtApp, session } = createNuxtApp();
        keepTabOnAccount(nuxtApp);
        session.value = signedIn("a");
        await settle();

        session.value = signedOut;
        await settle();

        expect(steps).toEqual(leftFor("/login"));
    });

    test("leaves for the home page when another tab signs in as someone else", async () => {
        const { keepTabOnAccount } = await loadAccount();
        const { nuxtApp, session } = createNuxtApp();
        keepTabOnAccount(nuxtApp);
        session.value = signedIn("a");
        await settle();

        session.value = signedIn("b");
        await settle();

        expect(steps).toEqual(leftFor("/"));
    });

    test("stays after signing in here and while the same user's details change", async () => {
        const { keepTabOnAccount } = await loadAccount();
        const { nuxtApp, session } = createNuxtApp();
        keepTabOnAccount(nuxtApp);
        session.value = signedOut;
        await settle();

        session.value = signedIn("a");
        await settle();
        session.value = signedIn("a", "a-new@example.test");
        await settle();

        expect(steps).toEqual([]);
    });

    test("leaves once when this tab's own sign-out also empties the session", async () => {
        const { keepTabOnAccount, signOutAndReset } = await loadAccount();
        const { nuxtApp, session, getAtom } = createNuxtApp();
        keepTabOnAccount(nuxtApp);
        session.value = signedIn("a");
        await settle();

        await signOutAndReset(nuxtApp);
        expect(getAtom().data).toBeNull();
        session.value = signedOut;
        await settle();

        expect(steps).toEqual(["sign out", ...leftFor("/login")]);
    });

    test("tracks hydrated initial user when session starts populated", async () => {
        const { keepTabOnAccount } = await loadAccount();
        const { nuxtApp, session } = createNuxtApp();
        session.value = signedIn("a");
        keepTabOnAccount(nuxtApp);

        session.value = signedOut;
        await settle();

        expect(steps).toEqual(leftFor("/login"));
    });
});
