import { keepTabOnAccount } from "@/composables/account";

export default defineNuxtPlugin({
    name: "account",
    dependsOn: ["auth"],
    setup(nuxtApp) {
        keepTabOnAccount(nuxtApp);
    },
});
