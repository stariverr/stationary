<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { Mail, Lock, User, Eye, EyeOff } from "@lucide/vue";
import { toast } from "vue-sonner";

const props = defineProps<{
    mode: "login" | "register";
}>();

const route = useRoute();
const { t } = useI18n();
const { $auth } = useNuxtApp();

// Page to return to after signing in (set by the auth middleware)
const redirectTarget = computed(() => authRedirectTarget(route.query.redirect));

// Mode state
const currentMode = ref(props.mode);
useHead({ title: () => (currentMode.value === "login" ? t("auth.set_mode_login") : t("auth.create_account")) });

// Watch prop updates to sync mode state (e.g. when back/forward page navigation occurs)
watch(
    () => props.mode,
    (newMode) => {
        currentMode.value = newMode;
    },
);

// Inputs
const email = ref(typeof route.query.email === "string" ? route.query.email : "");
const password = ref("");
const showPassword = ref(false);
const loading = ref(false);

// Captcha state (off when the deployment sets no Turnstile site key)
const captchaEnabled = !!useRuntimeConfig().public.turnstileSiteKey;
const turnstileToken = ref("");
const turnstileRef = ref<any>(null);

// Reset captcha when toggling tabs
watch(currentMode, () => {
    turnstileToken.value = "";
    turnstileRef.value?.reset();
});

// Tab Switcher
const setMode = (newMode: "login" | "register") => {
    if (currentMode.value !== newMode) {
        currentMode.value = newMode;
        navigateTo({ path: newMode === "login" ? "/login" : "/register", query: route.query }, { replace: true });
    }
};

// Social Sign-Ins
const loginWithGithub = async () => {
    await $auth.signIn.social({
        provider: "github",
        callbackURL: redirectTarget.value,
    });
};

const loginWithGoogle = async () => {
    await $auth.signIn.social({
        provider: "google",
        callbackURL: redirectTarget.value,
    });
};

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

const signUpPasswordStrength = computed(() => getPasswordStrength(password.value));

// Handle Sign In

// Handle Sign In
const handleSignIn = async () => {
    if (!email.value || !password.value) {
        toast.error(t("auth.toast_enter_credentials"));
        return;
    }
    if (captchaEnabled && !turnstileToken.value) {
        toast.error(t("auth.toast_complete_captcha"));
        return;
    }
    loading.value = true;
    try {
        const { data, error } = await $auth.signIn.email({
            email: email.value,
            password: password.value,
            fetchOptions: {
                headers: {
                    "x-captcha-response": turnstileToken.value,
                },
            },
        });
        if (error) {
            if (error.code === "EMAIL_NOT_VERIFIED") {
                toast.info(t("auth.toast_email_not_verified"));
                const { error: resendError } = await $auth.emailOtp.sendVerificationOtp({
                    email: email.value,
                    type: "email-verification",
                });
                if (resendError) {
                    const translationKey = `auth.err_${resendError.code?.toLowerCase()}`;
                    const msg =
                        t(translationKey) === translationKey ? resendError.message || t("auth.toast_unexpected_error") : t(translationKey);
                    toast.error(msg);
                }
                navigateTo({
                    path: "/verify-email",
                    query: {
                        email: email.value,
                        ...(typeof route.query.redirect === "string" ? { redirect: route.query.redirect } : {}),
                    },
                });
            } else {
                const translationKey = `auth.err_${error.code?.toLowerCase()}`;
                const message =
                    t(translationKey) === translationKey ? error.message || t("auth.toast_invalid_credentials") : t(translationKey);
                toast.error(message);
                turnstileRef.value?.reset();
            }
        } else {
            toast.success(t("auth.toast_welcome_back"));
            navigateToAuthRedirect(redirectTarget.value);
        }
    } catch (err: any) {
        toast.error(err.message || t("auth.toast_unexpected_error"));
        turnstileRef.value?.reset();
    } finally {
        loading.value = false;
    }
};

// Handle Sign Up
const handleSignUp = async () => {
    if (!email.value || !password.value) {
        toast.error(t("auth.toast_fill_fields"));
        return;
    }
    if (password.value.length < 8 || password.value.length > 20) {
        toast.error(t("auth.strength_length_error"));
        return;
    }
    if (!/^[\x20-\x7E]*$/.test(password.value)) {
        toast.error(t("auth.strength_ascii_only"));
        return;
    }
    if (captchaEnabled && !turnstileToken.value) {
        toast.error(t("auth.toast_complete_captcha"));
        return;
    }
    loading.value = true;
    try {
        const { data, error } = await $auth.signUp.email({
            email: email.value,
            password: password.value,
            name: email.value.split("@")[0] || "User",
            fetchOptions: {
                headers: {
                    "x-captcha-response": turnstileToken.value,
                },
            },
        });
        if (error) {
            const translationKey = `auth.err_${error.code?.toLowerCase()}`;
            const message = t(translationKey) === translationKey ? error.message || t("auth.toast_registration_failed") : t(translationKey);
            toast.error(message);
            turnstileRef.value?.reset();
        } else {
            toast.success(t("auth.toast_registration_success"));
            navigateTo({
                path: "/verify-email",
                query: {
                    email: email.value,
                    ...(typeof route.query.redirect === "string" ? { redirect: route.query.redirect } : {}),
                },
            });
        }
    } catch (err: any) {
        toast.error(err.message || t("auth.toast_unexpected_error"));
        turnstileRef.value?.reset();
    } finally {
        loading.value = false;
    }
};

const handleSubmit = async () => {
    if (currentMode.value === "login") {
        await handleSignIn();
    } else {
        await handleSignUp();
    }
};
</script>

<template>
    <main
        class="min-h-dvh flex items-center justify-center bg-radial from-emerald-500/10 via-background to-muted p-4 font-sans antialiased"
    >
        <div class="relative w-full max-w-md bg-card rounded-2xl shadow-2xl border flex flex-col">
            <!-- On phones the switcher takes its own row, clear of the logo. -->
            <div class="flex justify-end px-4 pt-4 sm:absolute sm:top-4 sm:right-4 sm:z-50 sm:p-0">
                <LanguageSwitcher />
            </div>
            <div class="p-6 pt-2 sm:pt-6 flex flex-col items-center">
                <!-- Branding -->
                <div class="relative group mb-3">
                    <div
                        class="absolute -inset-0.5 bg-linear-to-r from-blue-500 to-teal-500 rounded-full blur opacity-30 group-hover:opacity-50 transition duration-1000"
                    ></div>
                    <img
                        src="/logo.svg"
                        alt="Stationary Logo"
                        class="relative w-12 h-12 transform group-hover:scale-105 transition-transform duration-300"
                    />
                </div>

                <div class="w-full">
                    <h1 class="text-xl font-bold text-foreground text-center mb-3 tracking-tight">
                        {{ currentMode === "login" ? $t("auth.welcome_back") : $t("auth.create_account") }}
                    </h1>

                    <p class="text-xs text-muted-foreground text-center mb-2 font-medium">
                        {{ currentMode === "login" ? $t("auth.social_sign_in") : $t("auth.social_sign_up") }}
                    </p>

                    <!-- Social Buttons (Primary/Top OAuth Flow) -->
                    <div class="flex justify-center gap-3 mb-4">
                        <button
                            type="button"
                            @click="loginWithGithub"
                            class="flex items-center justify-center gap-2 px-5 py-2 bg-background text-foreground border rounded-xl text-xs font-semibold hover:bg-accent hover:border-foreground/20 hover:shadow-xs transition-[background-color,border-color,box-shadow,transform] duration-200 active:scale-[0.98] cursor-pointer"
                        >
                            <span
                                aria-hidden="true"
                                class="size-4 bg-current [mask:url(/auth-providers/github.svg)_center/contain_no-repeat]"
                            />
                            <span>{{ $t("auth.github") }}</span>
                        </button>
                        <button
                            type="button"
                            @click="loginWithGoogle"
                            class="flex items-center justify-center gap-2 px-5 py-2 bg-background text-foreground border rounded-xl text-xs font-semibold hover:bg-accent hover:border-foreground/20 hover:shadow-xs transition-[background-color,border-color,box-shadow,transform] duration-200 active:scale-[0.98] cursor-pointer"
                        >
                            <img src="/auth-providers/google.svg" class="w-4 h-4" alt="Google" />
                            <span>{{ $t("auth.google") }}</span>
                        </button>
                    </div>

                    <!-- Divider -->
                    <div class="relative mb-4">
                        <div class="absolute inset-0 flex items-center">
                            <div class="w-full border-t"></div>
                        </div>
                        <div class="relative flex justify-center text-xs">
                            <span class="bg-card px-3 text-muted-foreground font-medium">{{ $t("auth.or_divider") }}</span>
                        </div>
                    </div>

                    <!-- Tab Switcher (Segmented Control) -->
                    <div class="relative bg-muted/80 p-0.5 rounded-xl flex mb-4">
                        <button
                            type="button"
                            @click="setMode('login')"
                            class="flex-1 py-1.5 text-xs font-bold rounded-lg transition-[color,background-color,box-shadow] duration-200 cursor-pointer"
                            :class="
                                currentMode === 'login'
                                    ? 'bg-background text-foreground shadow-sm'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                        >
                            {{ $t("auth.set_mode_login") }}
                        </button>
                        <button
                            type="button"
                            @click="setMode('register')"
                            class="flex-1 py-1.5 text-xs font-bold rounded-lg transition-[color,background-color,box-shadow] duration-200 cursor-pointer"
                            :class="
                                currentMode === 'register'
                                    ? 'bg-background text-foreground shadow-sm'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                        >
                            {{ $t("auth.set_mode_register") }}
                        </button>
                    </div>

                    <!-- Form -->
                    <form @submit.prevent="handleSubmit" class="space-y-3.5">
                        <!-- Email Address -->
                        <div class="space-y-1">
                            <label for="auth-email" class="text-xs font-medium text-muted-foreground">{{ $t("auth.email_label") }}</label>
                            <div class="relative">
                                <span class="absolute inset-y-0 left-0 pl-3 flex items-center text-muted-foreground">
                                    <Mail class="w-4 h-4" />
                                </span>
                                <input
                                    id="auth-email"
                                    v-model="email"
                                    type="email"
                                    autocomplete="email"
                                    :placeholder="$t('auth.email_placeholder')"
                                    required
                                    class="w-full pl-9 pr-3 py-2.5 bg-muted/50 border rounded-xl text-base md:text-sm focus:outline-none focus:ring-[3px] focus:ring-ring/50 focus:border-ring transition-[color,background-color,border-color,box-shadow] duration-200"
                                />
                            </div>
                        </div>

                        <!-- Password -->
                        <div class="grid grid-cols-2 gap-y-1">
                            <label for="auth-password" class="text-xs font-medium text-muted-foreground col-start-1 row-start-1">{{
                                $t("auth.password_label")
                            }}</label>
                            <div class="relative col-span-2 col-start-1 row-start-2">
                                <span class="absolute inset-y-0 left-0 pl-3 flex items-center text-muted-foreground">
                                    <Lock class="w-4 h-4" />
                                </span>
                                <input
                                    id="auth-password"
                                    v-model="password"
                                    :type="showPassword ? 'text' : 'password'"
                                    :autocomplete="currentMode === 'register' ? 'new-password' : 'current-password'"
                                    :placeholder="$t('auth.password_placeholder')"
                                    required
                                    class="w-full pl-9 pr-9 py-2.5 bg-muted/50 border rounded-xl text-base md:text-sm focus:outline-none focus:ring-[3px] focus:ring-ring/50 focus:border-ring transition-[color,background-color,border-color,box-shadow] duration-200"
                                />
                                <button
                                    type="button"
                                    :aria-label="$t('auth.show_password')"
                                    :aria-pressed="showPassword"
                                    @click="showPassword = !showPassword"
                                    class="absolute inset-y-0 right-0 pr-3 flex items-center text-muted-foreground hover:text-foreground cursor-pointer"
                                >
                                    <Eye v-if="!showPassword" class="w-4 h-4" />
                                    <EyeOff v-else class="w-4 h-4" />
                                </button>
                                <!-- Inline 2px color indicator for password strength on registration -->
                                <div
                                    v-if="currentMode === 'register' && password"
                                    class="absolute bottom-0 left-0 right-0 h-0.5 rounded-b-xl transition-colors duration-300"
                                    :class="signUpPasswordStrength.color"
                                ></div>
                            </div>
                            <NuxtLink
                                v-if="currentMode === 'login'"
                                :to="{ path: '/forgot-password', query: route.query }"
                                class="text-xs font-bold text-foreground underline-offset-2 hover:underline col-start-2 row-start-1 justify-self-end"
                            >
                                {{ $t("auth.forgot_password") }}
                            </NuxtLink>
                            <span
                                v-else-if="currentMode === 'register' && password"
                                :class="signUpPasswordStrength.textColor"
                                class="text-xs font-bold col-start-2 row-start-1 justify-self-end"
                            >
                                {{ $t("auth.password_strength", { strength: $t(`auth.strength_${signUpPasswordStrength.textKey}`) }) }}
                            </span>
                            <!-- Validation warning text (only visible when validation fails) -->
                            <p
                                v-if="currentMode === 'register' && password && !/^[\x20-\x7E]*$/.test(password)"
                                class="text-xs text-destructive mt-1 col-span-2"
                            >
                                {{ $t("auth.strength_ascii_only") }}
                            </p>
                            <p
                                v-else-if="currentMode === 'register' && password && (password.length < 8 || password.length > 20)"
                                class="text-xs text-destructive mt-1 col-span-2"
                            >
                                {{ $t("auth.strength_length_error") }}
                            </p>
                        </div>

                        <!-- Turnstile -->
                        <div v-if="captchaEnabled" class="flex justify-center pt-1">
                            <Turnstile ref="turnstileRef" v-model="turnstileToken" />
                        </div>

                        <!-- Action Button -->
                        <button
                            type="submit"
                            :disabled="loading"
                            class="w-full py-2.5 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-sm font-semibold shadow-md transition-[background-color,box-shadow,transform] duration-200 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                        >
                            <span v-if="loading">
                                {{ currentMode === "login" ? $t("auth.sign_in_loading") : $t("auth.sign_up_loading") }}
                            </span>
                            <span v-else>
                                {{ currentMode === "login" ? $t("auth.sign_in_btn") : $t("auth.sign_up_btn") }}
                            </span>
                        </button>
                    </form>
                </div>
            </div>

            <!-- Policy Footer -->
            <div class="p-4 bg-muted/25 border-t text-center rounded-b-2xl">
                <p class="text-xs text-muted-foreground leading-relaxed">
                    {{ $t("auth.policy_prefix") }}
                    <NuxtLink to="/terms" class="text-foreground font-semibold hover:underline">
                        {{ $t("auth.terms_of_service") }}
                    </NuxtLink>
                    {{ $t("auth.policy_and") }}
                    <NuxtLink to="/privacy" class="text-foreground font-semibold hover:underline">
                        {{ $t("auth.privacy_policy") }}
                    </NuxtLink>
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
