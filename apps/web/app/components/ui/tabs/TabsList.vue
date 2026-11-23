<script setup lang="ts">
import type { TabsListProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { reactiveOmit } from "@vueuse/core";
import { TabsList } from "reka-ui";
import { cn } from "@/lib/utils";
import { tabsListVariants, tabsVariantKey, type TabsVariant } from ".";

const props = withDefaults(defineProps<TabsListProps & { class?: HTMLAttributes["class"]; variant?: TabsVariant }>(), {
    variant: "default",
});

const delegatedProps = reactiveOmit(props, "class", "variant");

provide(tabsVariantKey, props.variant);
</script>

<template>
    <TabsList
        data-slot="tabs-list"
        :data-variant="props.variant"
        v-bind="delegatedProps"
        :class="cn(tabsListVariants({ variant: props.variant }), props.class)"
    >
        <slot />
    </TabsList>
</template>
