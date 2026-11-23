<script setup lang="ts">
import type { TabsTriggerProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { reactiveOmit } from "@vueuse/core";
import { TabsTrigger, useForwardProps } from "reka-ui";
import { cn } from "@/lib/utils";
import { tabsTriggerVariants, tabsVariantKey } from ".";

const props = defineProps<TabsTriggerProps & { class?: HTMLAttributes["class"] }>();

const delegatedProps = reactiveOmit(props, "class");

const forwardedProps = useForwardProps(delegatedProps);

const variant = inject(tabsVariantKey, "default");
</script>

<template>
    <TabsTrigger data-slot="tabs-trigger" :class="cn(tabsTriggerVariants({ variant }), props.class)" v-bind="forwardedProps">
        <slot />
    </TabsTrigger>
</template>
