<script setup lang="ts">
import type { NuxtError } from "#app";
import { AlertCircle, RotateCcw } from "@lucide/vue";
import { Button } from "@/components/ui/button";

const props = defineProps<{ error: NuxtError }>();

useAppShell();
const { t } = useI18n();

const kind = computed(() => (props.error.status === 503 ? "unreachable" : props.error.status === 404 ? "not_found" : "generic"));
const title = computed(() => t(`common.error_page.${kind.value}_title`));
useHead({ title });

const url = useRequestURL();
// Retrying reloads the page that failed, which runs its checks again.
const retry = () => clearError({ redirect: url.pathname + url.search });
const goHome = () => clearError({ redirect: "/" });
</script>

<template>
    <main class="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <div role="alert" class="flex max-w-sm flex-col items-center gap-3 text-center">
            <AlertCircle class="size-8 text-destructive" aria-hidden="true" />
            <h1 class="text-lg font-semibold tracking-tight">{{ title }}</h1>
            <p class="text-sm text-muted-foreground">{{ t(`common.error_page.${kind}_desc`) }}</p>
            <Button v-if="kind === 'not_found'" class="mt-2" @click="goHome">{{ t("common.error_page.home") }}</Button>
            <Button v-else class="mt-2" @click="retry">
                <RotateCcw aria-hidden="true" />
                {{ t("common.load_error.try_again") }}
            </Button>
        </div>
    </main>
</template>
