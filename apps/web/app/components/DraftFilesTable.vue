<script setup lang="ts">
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DraftFileRole, getDraftFileRole, type DraftFileConfig, type MediaType } from "@/utils/draft-media-rules";

/**
 * The files of one media draft and the role each takes in it: original, cover or caption, decided by its file type.
 * Captions also get a label, a language and at most one default. A table where the container is wide, cards otherwise.
 */
const props = defineProps<{ mediaType: MediaType; files: DraftFileConfig[] }>();

const roleOf = (file: DraftFileConfig) => getDraftFileRole(props.mediaType, file);

const roleLabelKey = (file: DraftFileConfig) => {
    const role = roleOf(file);
    return role ? `media.roles.${role.toLowerCase()}` : "media.roles.not_allowed";
};

const setDefaultCaption = (file: DraftFileConfig, checked: unknown) => {
    const isDefault = checked === true;
    for (const other of props.files) {
        if (isDefault && other !== file && roleOf(other) === DraftFileRole.CAPTION) other.is_default = false;
    }
    file.is_default = isDefault;
};
</script>

<template>
    <div class="@container">
        <!-- Wide containers: table -->
        <div class="hidden overflow-x-auto rounded-lg border bg-muted/10 text-xs @2xl:block">
            <table class="w-full table-fixed border-collapse text-left">
                <thead>
                    <tr class="bg-muted/50 text-muted-foreground font-semibold border-b text-xs uppercase tracking-wider">
                        <th class="w-[34%] p-3">{{ $t("media.headers.file") }}</th>
                        <th class="w-[16%] p-3">{{ $t("media.headers.role") }}</th>
                        <th class="w-[22%] p-3">{{ $t("media.headers.label") }}</th>
                        <th class="w-[16%] p-3">{{ $t("media.headers.language") }}</th>
                        <th class="w-[12%] p-3 text-center">{{ $t("media.headers.default") }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="file in files" :key="file.draft_file_id" class="border-b last:border-0 hover:bg-accent/40">
                        <td class="p-3 text-foreground" :title="file.name">
                            <div class="truncate font-medium">{{ file.name }}</div>
                            <div class="truncate text-muted-foreground">{{ file.mime_type }}</div>
                        </td>
                        <td class="p-3" :class="roleOf(file) ? '' : 'text-destructive'">{{ $t(roleLabelKey(file)) }}</td>
                        <template v-if="roleOf(file) === DraftFileRole.CAPTION">
                            <td class="p-1.5">
                                <Input
                                    v-model="file.label"
                                    :aria-label="`${$t('media.headers.label')}: ${file.name}`"
                                    class="h-8 text-base md:text-xs"
                                />
                            </td>
                            <td class="p-1.5">
                                <Input
                                    v-model="file.language"
                                    placeholder="en"
                                    :aria-label="`${$t('media.headers.language')}: ${file.name}`"
                                    class="h-8 text-base md:text-xs"
                                />
                            </td>
                            <td class="p-3 text-center">
                                <Checkbox
                                    :model-value="file.is_default"
                                    :aria-label="`${$t('media.headers.default')}: ${file.name}`"
                                    @update:model-value="(value: unknown) => setDefaultCaption(file, value)"
                                />
                            </td>
                        </template>
                        <td v-else colspan="3" class="p-3 text-muted-foreground">—</td>
                    </tr>
                </tbody>
            </table>
        </div>

        <!-- Narrow containers: one card per file -->
        <div class="space-y-3 @2xl:hidden">
            <div v-for="file in files" :key="`card-${file.draft_file_id}`" class="space-y-3 rounded-lg border bg-card p-3.5">
                <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0">
                        <div class="truncate text-sm font-medium">{{ file.name }}</div>
                        <div class="mt-0.5 truncate text-xs text-muted-foreground">{{ file.mime_type }}</div>
                    </div>
                    <span class="shrink-0 text-xs font-semibold" :class="roleOf(file) ? 'text-muted-foreground' : 'text-destructive'">
                        {{ $t(roleLabelKey(file)) }}
                    </span>
                </div>
                <div v-if="roleOf(file) === DraftFileRole.CAPTION" class="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-center gap-2">
                    <Input
                        v-model="file.label"
                        :placeholder="$t('media.headers.label')"
                        :aria-label="`${$t('media.headers.label')}: ${file.name}`"
                        class="h-9 text-base md:text-xs"
                    />
                    <Input
                        v-model="file.language"
                        placeholder="en"
                        :aria-label="`${$t('media.headers.language')}: ${file.name}`"
                        class="h-9 text-base md:text-xs"
                    />
                    <label class="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Checkbox :model-value="file.is_default" @update:model-value="(value: unknown) => setDefaultCaption(file, value)" />
                        {{ $t("media.headers.default") }}
                    </label>
                </div>
            </div>
        </div>
    </div>
</template>
