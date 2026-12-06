<script setup lang="ts">
import { computed } from "vue";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RATING_VALUES } from "@/types/post";

/** Picks the lowest rating a list shows; "any" shows rated and unrated items alike. */
const props = defineProps<{ id: string }>();
const model = defineModel<number | undefined>();
const { t } = useI18n();

const value = computed({
    get: () => (model.value ? String(model.value) : "ANY"),
    set: (val: string) => {
        model.value = val === "ANY" ? undefined : Number(val);
    },
});
</script>

<template>
    <div class="flex items-center gap-2">
        <label :for="props.id" class="text-muted-foreground font-semibold select-none cursor-pointer"
            >{{ t("rating.filter.label") }}:</label
        >
        <Select v-model="value">
            <SelectTrigger
                :id="props.id"
                size="sm"
                :aria-label="t('rating.filter.label')"
                class="bg-background text-xs font-medium cursor-pointer"
            >
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="ANY">{{ t("rating.filter.any") }}</SelectItem>
                <SelectItem v-for="stars in RATING_VALUES" :key="stars" :value="String(stars)">
                    {{ stars === 5 ? t("rating.filter.five") : t("rating.filter.at_least", stars) }}
                </SelectItem>
            </SelectContent>
        </Select>
    </div>
</template>
