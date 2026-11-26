/** Signs out, goes to the sign-in page and drops the cached server data, so the next account starts clean. */
export const useSignOut = () => {
    const { $auth, $queryClient } = useNuxtApp();
    return async () => {
        await $auth.signOut();
        await navigateTo("/login");
        $queryClient.clear();
    };
};
