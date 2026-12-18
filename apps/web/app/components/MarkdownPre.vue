<script setup lang="ts">
import { Check, Copy } from "@lucide/vue";
import { computed, onBeforeUnmount, ref } from "vue";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
    language?: string;
}>();

const { t } = useI18n();
const preRef = ref<HTMLElement | null>(null);
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

const displayLanguage = computed(() => {
    const lang = props.language?.trim().toLowerCase();
    return lang && lang !== "plain" ? lang : "text";
});

async function copyCode() {
    const text = preRef.value?.textContent ?? "";
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
        copied.value = true;
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
            copied.value = false;
        }, 2000);
    } catch {
        copied.value = false;
    }
}

onBeforeUnmount(() => clearTimeout(resetTimer));
</script>

<template>
    <div class="post-prose-codeblock">
        <div class="post-prose-codeblock-header">
            <span class="font-mono">{{ displayLanguage }}</span>
            <button
                type="button"
                class="post-prose-codeblock-copy"
                :aria-label="copied ? t('post_detail.reading.code_copied') : t('post_detail.reading.copy_code')"
                :title="copied ? t('post_detail.reading.code_copied') : t('post_detail.reading.copy_code')"
                @click="copyCode"
            >
                <Check v-if="copied" class="h-3.5 w-3.5" aria-hidden="true" />
                <Copy v-else class="h-3.5 w-3.5" aria-hidden="true" />
                <span>{{ copied ? t("post_detail.reading.code_copied") : t("post_detail.reading.copy_code") }}</span>
            </button>
        </div>
        <pre ref="preRef" v-bind="$attrs"><slot /></pre>
    </div>
</template>
