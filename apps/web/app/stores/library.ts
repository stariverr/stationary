import { defineStore } from "pinia";

/** The library the user works in. A cookie, so server rendering loads the same library as the browser. */
export const useLibraryStore = defineStore("library", () => {
    const selectedLibraryId = useCookie<string | null>("stationary-active-library", {
        default: () => null,
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
    });

    const setActiveLibrary = (id: string) => {
        selectedLibraryId.value = id;
    };

    return { selectedLibraryId, setActiveLibrary };
});
