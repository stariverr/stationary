<script setup lang="ts">
defineProps<{
    href: string;
    target?: string;
    rel?: string;
}>();
</script>

<template>
    <a
        :href="href"
        :target="target || '_blank'"
        :rel="rel || 'noopener noreferrer'"
        class="relative z-10 underline decoration-muted-foreground/50 underline-offset-3 transition-colors hover:decoration-foreground"
        @click.stop
    >
        <slot />
    </a>
</template>
