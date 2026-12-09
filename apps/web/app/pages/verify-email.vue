<script setup lang="ts">
import { ref, onMounted } from "vue";
import { ShieldCheck, ArrowLeft, RotateCcw } from "@lucide/vue";
import { toast } from "vue-sonner";

definePageMeta({
    layout: false,
});

const route = useRoute();
const { t } = useI18n();
useHead({ title: () => t("auth.verify_email_title") });
const { $auth } = useNuxtApp();
const verificationEmail = ref((route.query.email as string) || "");

// Inputs
const otpCode = ref("");
const loading = ref(false);
const resendCooldown = ref(0);

// Resend cooldown timer
const startCooldown = () => {
    resendCooldown.value = 60;
    const interval = setInterval(() => {
        if (resendCooldown.value > 0) {
            resendCooldown.value--;
        } else {
            clearInterval(interval);
        }
    }, 1000);
};

onMounted(() => {
    if (verificationEmail.value) {
        startCooldown();
    }
});

// Handlers
const handleVerifyEmail = async () => {
    if (!verificationEmail.value) {
        toast.error(t("auth.toast_no_email"));
        return;
    }
    if (!otpCode.value) {
        toast.error(t("auth.toast_enter_code"));
        return;
    }
    loading.value = true;
    try {
        const { data, error } = await $auth.emailOtp.verifyEmail({
            email: verificationEmail.value,
            otp: otpCode.value,
        });
        if (error) {
            toast.error(error.message || t("auth.toast_unexpected_error"));
        } else {
            toast.success(t("auth.toast_verify_success"));
            navigateToAuthRedirect(authRedirectTarget(route.query.redirect));
        }
    } catch (err: any) {
        toast.error(err.message || t("auth.toast_unexpected_error"));
    } finally {
        loading.value = false;
    }
};

const handleResendOTP = async () => {
    if (!verificationEmail.value) {
        toast.error(t("auth.toast_no_email"));
        return;
    }
    if (resendCooldown.value > 0) return;
    loading.value = true;
    try {
        const { data, error } = await $auth.emailOtp.sendVerificationOtp({
            email: verificationEmail.value,
            type: "email-verification",
        });
        if (error) {
            const translationKey = `auth.err_${error.code?.toLowerCase()}`;
            const message = t(translationKey) === translationKey ? error.message || t("auth.toast_unexpected_error") : t(translationKey);
            toast.error(message);
        } else {
            toast.success(t("auth.toast_code_resent"));
            startCooldown();
        }
    } catch (err: any) {
        toast.error(err.message || t("auth.toast_unexpected_error"));
    } finally {
        loading.value = false;
    }
};
</script>

<template>
    <main
        class="min-h-dvh flex items-center justify-center bg-radial from-emerald-500/10 via-background to-muted p-4 font-sans antialiased"
    >
        <div class="relative w-full max-w-md bg-card/80 backdrop-blur-xl rounded-2xl shadow-2xl border overflow-hidden flex flex-col">
            <div class="absolute top-4 right-4 z-50">
                <LanguageSwitcher />
            </div>
            <div class="p-8 flex flex-col items-center">
                <!-- Branding -->
                <div class="relative group mb-6">
                    <div
                        class="absolute -inset-0.5 bg-linear-to-r from-blue-500 to-teal-500 rounded-full blur opacity-30 group-hover:opacity-50 transition duration-1000"
                    ></div>
                    <img
                        src="/logo.svg"
                        alt="Stationary Logo"
                        class="relative w-16 h-16 transform group-hover:scale-105 transition-transform duration-300"
                    />
                </div>

                <div class="w-full">
                    <div class="flex flex-col items-center text-center">
                        <div class="w-12 h-12 bg-muted rounded-full flex items-center justify-center text-foreground mb-4">
                            <ShieldCheck class="w-6 h-6" />
                        </div>
                        <h1 class="text-2xl font-bold text-foreground mb-1">{{ $t("auth.verify_email_title") }}</h1>
                        <p class="text-sm text-muted-foreground mb-6">
                            {{ $t("auth.verify_email_desc", { email: verificationEmail }) }}
                        </p>
                    </div>

                    <form @submit.prevent="handleVerifyEmail" class="space-y-5">
                        <div class="space-y-1">
                            <label class="text-xs font-medium text-muted-foreground block text-center mb-2">{{
                                $t("auth.verification_code_label")
                            }}</label>
                            <input
                                v-model="otpCode"
                                type="text"
                                maxLength="6"
                                placeholder="123456"
                                required
                                class="w-full text-center tracking-[0.5em] text-xl font-mono py-3 bg-muted/50 border rounded-xl focus:outline-none focus:ring-[3px] focus:ring-ring/50 focus:border-ring transition-[color,background-color,border-color,box-shadow] duration-200"
                            />
                        </div>

                        <button
                            type="submit"
                            :disabled="loading"
                            class="w-full py-3 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl font-medium shadow-lg transition-[background-color,box-shadow,transform] duration-200 active:scale-[0.99] disabled:opacity-50"
                        >
                            <span v-if="loading">{{ $t("auth.verifying_btn") }}</span>
                            <span v-else>{{ $t("auth.confirm_code_btn") }}</span>
                        </button>
                    </form>

                    <div class="mt-6 flex flex-col items-center gap-3">
                        <button
                            @click="handleResendOTP"
                            :disabled="resendCooldown > 0 || loading"
                            class="text-sm text-foreground font-semibold underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline flex items-center gap-2 cursor-pointer"
                        >
                            <RotateCcw class="w-4 h-4" />
                            <span v-if="resendCooldown > 0">{{ $t("auth.resend_code_cooldown", { cooldown: resendCooldown }) }}</span>
                            <span v-else>{{ $t("auth.resend_code_btn") }}</span>
                        </button>

                        <NuxtLink
                            :to="
                                typeof route.query.redirect === 'string'
                                    ? { path: '/register', query: { redirect: route.query.redirect } }
                                    : '/register'
                            "
                            class="text-xs text-muted-foreground hover:text-foreground hover:underline flex items-center gap-1 mt-2"
                        >
                            <ArrowLeft class="w-3.5 h-3.5" />
                            {{ $t("auth.back_to_sign_up") }}
                        </NuxtLink>
                    </div>
                </div>
            </div>

            <!-- Policy Footer -->
            <div class="p-6 bg-muted/25 border-t text-center">
                <p class="text-xs text-muted-foreground leading-relaxed">
                    {{ $t("auth.policy_prefix") }}
                    <NuxtLink to="/terms" class="text-foreground font-semibold hover:underline">{{ $t("auth.terms_of_service") }}</NuxtLink>
                    {{ $t("auth.policy_and") }}
                    <NuxtLink to="/privacy" class="text-foreground font-semibold hover:underline">{{ $t("auth.privacy_policy") }}</NuxtLink>
                    {{ $t("auth.policy_suffix") }}
                </p>
            </div>
        </div>
    </main>
</template>

<style scoped>
.bg-radial {
    background-image: radial-gradient(var(--tw-gradient-stops));
}
</style>
