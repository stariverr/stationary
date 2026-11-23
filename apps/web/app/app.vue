<script setup lang="ts">
import { Toaster } from "@/components/ui/sonner";

// Applies the saved theme on every page.
useThemeMode();

// `lang` follows the UI locale, so screen readers pick the right voice and CJK text the right glyphs.
const localeHead = useLocaleHead({ seo: false });

// Every page sets its own title; the route announcer reads it on navigation.
useHead(() => ({
    htmlAttrs: localeHead.value.htmlAttrs,
    titleTemplate: (title?: string) => (title ? `${title} · Stationary` : "Stationary"),
    meta: [
        {
            name: "viewport",
            content: "width=device-width, initial-scale=1.0, viewport-fit=cover",
        },
    ],
}));
</script>

<template>
    <NuxtRouteAnnouncer />
    <NuxtLayout>
        <NuxtPage />
    </NuxtLayout>
    <ClientOnly>
        <Toaster rich-colors position="top-right" />
    </ClientOnly>
</template>
