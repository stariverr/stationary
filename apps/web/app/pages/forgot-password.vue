<script setup lang="ts">
import { ref, onMounted, computed, nextTick } from "vue";
import { Mail, Lock, Eye, EyeOff, ArrowLeft } from "@lucide/vue";
import { toast } from "vue-sonner";

definePageMeta({
    layout: false,
});

const config = useRuntimeConfig();
const route = useRoute();
const { t } = useI18n();
useHead({ title: () => t("auth.reset_password_title") });
const { $auth } = useNuxtApp();
const captchaEnabled = !!config.public.turnstileSiteKey;

type Step = "request" | "reset";
const currentStep = ref<Step>("request");

// Inputs
const email = ref("");
const otp = ref("");
const newPassword = ref("");
const showPassword = ref(false);
const loading = ref(false);

// Captcha state
const turnstileToken = ref("");
const turnstileRequestRef = ref<any>(null);
const turnstileResetRef = ref<any>(null);

// Password strength calculation
const getPasswordStrength = (pwd: string) => {
    if (!pwd) return { score: 0, textKey: "none", color: "bg-muted", textColor: "text-muted-foreground" };

    const hasValidChars = /^[\x20-\x7E]*$/.test(pwd);
    if (!hasValidChars) {
        return { score: 0, textKey: "invalid", color: "bg-destructive", textColor: "text-destructive" };
    }

    if (pwd.length < 8) {
        return { score: 1, textKey: "too_short", color: "bg-destructive", textColor: "text-destructive" };
    }
    if (pwd.length > 20) {
        return { score: 1, textKey: "too_long", color: "bg-destructive", textColor: "text-destructive" };
    }

    let score = 1;
    if (/[a-z]/.test(pwd)) score++;
    if (/[A-Z]/.test(pwd)) score++;
    if (/[0-9]/.test(pwd)) score++;
    if (/[^A-Za-z0-9]/.test(pwd)) score++;

    const finalScore = Math.min(score, 4);

    let textKey = "weak";
    let color = "bg-destructive";
    let textColor = "text-destructive";
    if (finalScore === 2) {
        textKey = "fair";
        color = "bg-warning";
        textColor = "text-warning";
    } else if (finalScore === 3) {
        textKey = "good";
        color = "bg-info";
        textColor = "text-info";
    } else if (finalScore === 4) {
        textKey = "strong";
        color = "bg-success";
        textColor = "text-success";
    }

    return { score: finalScore, textKey, color, textColor };
};

const resetPasswordStrength = computed(() => getPasswordStrength(newPassword.value));

const setStep = (step: Step) => {
    currentStep.value = step;
    turnstileToken.value = "";
};

// Request Password Reset OTP
const handleRequestReset = async () => {
    if (!email.value) {
        toast.error(t("auth.toast_enter_email"));
        return;
    }
    if (captchaEnabled && !turnstileToken.value) {
        toast.error(t("auth.toast_complete_captcha"));
        return;
    }
    loading.value = true;
    try {
        const { data, error } = await $auth.emailOtp.requestPasswordReset({
            email: email.value,
            fetchOptions: {
                headers: {
                    "x-captcha-response": turnstileToken.value,
                },
            },
        });
        if (error) {
            const translationKey = `auth.err_${error.code?.toLowerCase()}`;
            const message = t(translationKey) === translationKey ? error.message || t("auth.toast_unexpected_error") : t(translationKey);
            toast.error(message);
            turnstileRequestRef.value?.reset();
        } else {
            toast.success(t("auth.toast_code_sent"));
            setStep("reset");
        }
    } catch (err: any) {
        toast.error(err.message || t("auth.toast_unexpected_error"));
        turnstileRequestRef.value?.reset();
    } finally {
        loading.value = false;
    }
};

// Reset Password using OTP
const handleResetPassword = async () => {
    if (!otp.value || !newPassword.value) {
        toast.error(t("auth.toast_fill_code_password"));
        return;
    }
    if (newPassword.value.length < 8 || newPassword.value.length > 20) {
        toast.error(t("auth.strength_length_error"));
        return;
    }
    if (!/^[\x20-\x7E]*$/.test(newPassword.value)) {
        toast.error(t("auth.strength_ascii_only"));
        return;
    }
    if (captchaEnabled && !turnstileToken.value) {
        toast.error(t("auth.toast_complete_captcha"));
        return;
    }
    loading.value = true;
    try {
        const { data, error } = await $auth.emailOtp.resetPassword({
            email: email.value,
            otp: otp.value,
            password: newPassword.value,
            fetchOptions: {
                headers: {
                    "x-captcha-response": turnstileToken.value,
                },
            },
        });
        if (error) {
            const translationKey = `auth.err_${error.code?.toLowerCase()}`;
            const message = t(translationKey) === translationKey ? error.message || t("auth.toast_unexpected_error") : t(translationKey);
            toast.error(message);
            turnstileResetRef.value?.reset();
        } else {
            toast.success(t("auth.toast_reset_success"));
            navigateTo(
                typeof route.query.redirect === "string"
                    ? { path: "/login", query: { redirect: route.query.redirect } }
                    : "/login",
            );
        }
    } catch (err: any) {
        toast.error(err.message || t("auth.toast_unexpected_error"));
        turnstileResetRef.value?.reset();
    } finally {
        loading.value = false;
    }
};
</script>

<template>
    <main
        class="min-h-dvh flex items-center justify-center bg-radial from-emerald-500/10 via-background to-muted p-4 font-sans antialiased"
    >
        <div class="relative w-full max-w-md bg-card rounded-2xl shadow-2xl border flex flex-col">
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

                <!-- Step 1: Request OTP -->
                <div v-if="currentStep === 'request'" class="w-full">
                    <h1 class="text-2xl font-bold text-foreground text-center mb-1">{{ $t("auth.reset_password_title") }}</h1>
                    <p class="text-sm text-muted-foreground text-center mb-6">{{ $t("auth.reset_password_desc") }}</p>

                    <form @submit.prevent="handleRequestReset" class="space-y-4">
                        <div class="space-y-1">
                            <label for="reset-email" class="text-xs font-medium text-muted-foreground">{{ $t("auth.email_label") }}</label>
                            <div class="relative">
                                <span class="absolute inset-y-0 left-0 pl-3 flex items-center text-muted-foreground">
                                    <Mail class="w-5 h-5" />
                                </span>
                                <input
                                    id="reset-email"
                                    v-model="email"
                                    type="email"
                                    autocomplete="email"
                                    :placeholder="$t('auth.email_placeholder')"
                                    required
                                    class="w-full pl-10 pr-4 py-3 bg-muted/50 border rounded-xl text-base md:text-sm focus:outline-none focus:ring-[3px] focus:ring-ring/50 focus:border-ring transition-[color,background-color,border-color,box-shadow] duration-200"
                                />
                            </div>
                        </div>

                        <!-- Turnstile -->
                        <Turnstile v-if="captchaEnabled" ref="turnstileRequestRef" v-model="turnstileToken" />

                        <button
                            type="submit"
                            :disabled="loading"
                            class="w-full py-3 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl font-medium shadow-lg transition-[background-color,box-shadow,transform] duration-200 active:scale-[0.99] disabled:opacity-50"
                        >
                            <span v-if="loading">{{ $t("auth.sending_btn") }}</span>
                            <span v-else>{{ $t("auth.send_reset_code_btn") }}</span>
                        </button>
                    </form>

                    <NuxtLink
                        :to="
                            typeof route.query.redirect === 'string'
                                ? { path: '/login', query: { redirect: route.query.redirect } }
                                : '/login'
                        "
                        class="w-full text-center text-xs text-muted-foreground hover:text-foreground hover:underline mt-6 flex items-center justify-center gap-1"
                    >
                        <ArrowLeft class="w-3.5 h-3.5" />
                        {{ $t("auth.back_to_login") }}
                    </NuxtLink>
                </div>

                <!-- Step 2: Reset Password with OTP -->
                <div v-else class="w-full">
                    <h1 class="text-2xl font-bold text-foreground text-center mb-1">{{ $t("auth.set_new_password_title") }}</h1>
                    <p class="text-sm text-muted-foreground text-center mb-6">{{ $t("auth.set_new_password_desc") }}</p>

                    <form @submit.prevent="handleResetPassword" class="space-y-4">
                        <div class="space-y-1">
                            <label for="reset-code" class="text-xs font-medium text-muted-foreground block text-center mb-1">{{
                                $t("auth.verification_code_label")
                            }}</label>
                            <input
                                id="reset-code"
                                v-model="otp"
                                type="text"
                                inputmode="numeric"
                                autocomplete="one-time-code"
                                maxLength="6"
                                placeholder="123456"
                                required
                                class="w-full text-center tracking-[0.5em] text-xl font-mono py-3 bg-muted/50 border rounded-xl focus:outline-none focus:ring-[3px] focus:ring-ring/50 focus:border-ring transition-[color,background-color,border-color,box-shadow] duration-200"
                            />
                        </div>

                        <div class="space-y-1">
                            <label for="reset-password" class="text-xs font-medium text-muted-foreground">{{
                                $t("auth.new_password_label")
                            }}</label>
                            <div class="relative">
                                <span class="absolute inset-y-0 left-0 pl-3 flex items-center text-muted-foreground">
                                    <Lock class="w-5 h-5" />
                                </span>
                                <input
                                    id="reset-password"
                                    v-model="newPassword"
                                    :type="showPassword ? 'text' : 'password'"
                                    autocomplete="new-password"
                                    :placeholder="$t('auth.password_placeholder')"
                                    required
                                    class="w-full pl-10 pr-10 py-3 bg-muted/50 border rounded-xl text-base md:text-sm focus:outline-none focus:ring-[3px] focus:ring-ring/50 focus:border-ring transition-[color,background-color,border-color,box-shadow] duration-200"
                                />
                                <button
                                    type="button"
                                    :aria-label="$t('auth.show_password')"
                                    :aria-pressed="showPassword"
                                    @click="showPassword = !showPassword"
                                    class="absolute inset-y-0 right-0 pr-3 flex items-center text-muted-foreground hover:text-foreground"
                                >
                                    <Eye v-if="!showPassword" class="w-5 h-5" />
                                    <EyeOff v-else class="w-5 h-5" />
                                </button>
                            </div>
                        </div>

                        <!-- Password Strength Meter -->
                        <div v-if="newPassword" class="space-y-1.5 mt-1">
                            <div class="flex justify-between items-center text-xs">
                                <span class="text-muted-foreground">{{
                                    $t("auth.password_strength", { strength: $t(`auth.strength_${resetPasswordStrength.textKey}`) })
                                }}</span>
                            </div>
                            <div class="grid grid-cols-4 gap-1">
                                <div
                                    v-for="i in 4"
                                    :key="i"
                                    class="h-1.5 rounded-full transition-colors duration-300"
                                    :class="i <= resetPasswordStrength.score ? resetPasswordStrength.color : 'bg-muted'"
                                ></div>
                            </div>
                            <p v-if="!/^[\x20-\x7E]*$/.test(newPassword)" class="text-xs text-destructive">
                                {{ $t("auth.strength_ascii_only") }}
                            </p>
                            <p v-else-if="newPassword.length < 8 || newPassword.length > 20" class="text-xs text-destructive">
                                {{ $t("auth.strength_length_error") }}
                            </p>
                        </div>

                        <!-- Turnstile -->
                        <Turnstile v-if="captchaEnabled" ref="turnstileResetRef" v-model="turnstileToken" />

                        <button
                            type="submit"
                            :disabled="loading"
                            class="w-full py-3 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl font-medium shadow-lg transition-[background-color,box-shadow,transform] duration-200 active:scale-[0.99] disabled:opacity-50"
                        >
                            <span v-if="loading">{{ $t("auth.resetting_btn") }}</span>
                            <span v-else>{{ $t("auth.update_password_btn") }}</span>
                        </button>
                    </form>

                    <button
                        @click="setStep('request')"
                        class="w-full text-center text-xs text-muted-foreground hover:text-foreground hover:underline mt-6 flex items-center justify-center gap-1 cursor-pointer"
                    >
                        <ArrowLeft class="w-3.5 h-3.5" />
                        {{ $t("auth.back_to_step_1") }}
                    </button>
                </div>
            </div>

            <!-- Policy Footer -->
            <div class="p-6 bg-muted/25 border-t text-center rounded-b-2xl">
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
