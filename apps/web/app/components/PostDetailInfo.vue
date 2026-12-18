<script setup lang="ts">
import { ref, watch } from "vue";
import { Edit3, Link as LinkIcon, Loader2, Tag as TagIcon, User } from "@lucide/vue";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import type { ApiPostDetail, Post } from "@/types/post";
import { usePostDetailQuery, useReplacePostTags, useUpdatePostInfo } from "@/queries/posts";
import { useSetRating } from "@/queries/ratings";
import RatingControl from "@/components/rating/RatingControl.vue";
import PostBody from "@/components/PostBody.vue";
import { Button } from "@/components/ui/button";
import { postKeys } from "@/queries/keys";
import { apiErrorMessage } from "@/composables/useApi";
import type { InlineImageLightboxItem } from "@/utils/markdown";

const props = withDefaults(
    defineProps<{
        post: Post;
        /** Off where the post's text already reads beside the inspector (the reading layout); editing still offers it. */
        showDescription?: boolean;
    }>(),
    { showDescription: true },
);
const emit = defineEmits<{
    "open-inline-image": [eid: string, items: InlineImageLightboxItem[]];
}>();
const queryClient = useQueryClient();
const { isLoading: isLoadingDetail } = usePostDetailQuery(() => props.post.id);
const { mutateAsync: replacePostTags } = useReplacePostTags();
const { mutateAsync: updatePostInfo } = useUpdatePostInfo();
const { mutate: setRating } = useSetRating();
const { t } = useI18n();

const rate = (value: number | null) => setRating({ type: "post", id: props.post.id, value });

const isEditing = ref(false);
const isSaving = ref(false);
const editTitle = ref("");
const editDescription = ref("");
const editPublishedTime = ref("");
const editUrl = ref("");

const toLocalDatetimeString = (instantString?: string | null) => {
    if (!instantString) return "";
    try {
        const instant = Temporal.Instant.from(instantString);
        return instant.toZonedDateTimeISO(Temporal.Now.timeZoneId()).toString().slice(0, 16);
    } catch {
        return "";
    }
};

const fromLocalDatetimeString = (datetimeString: string) => {
    if (!datetimeString) return null;
    try {
        return Temporal.ZonedDateTime.from(`${datetimeString}:00[${Temporal.Now.timeZoneId()}]`).toInstant().toString();
    } catch {
        return null;
    }
};

const startEditing = () => {
    editTitle.value = props.post.title || "";
    editDescription.value = props.post.description || "";
    editPublishedTime.value = toLocalDatetimeString(props.post.published_time || props.post.create_time);
    editUrl.value = props.post.originalUrl || "";
    isEditing.value = true;
};

const cancelEditing = () => {
    isEditing.value = false;
};

const updateCachedTags = (tags: string[]) => {
    const postKey = postKeys.detail(props.post.id);
    const cachedPost = queryClient.getQueryData<ApiPostDetail>(postKey);
    if (cachedPost) queryClient.setQueryData(postKey, { ...cachedPost, tags });
    return cachedPost;
};

const handleRemoveTag = async (tagToRemove: string) => {
    const previousTags = props.post.tags || [];
    const nextTags = previousTags.filter((tag) => tag !== tagToRemove);
    props.post.tags = nextTags;
    const cachedPost = updateCachedTags(nextTags);

    try {
        await replacePostTags({ id: props.post.id, tags: nextTags });
    } catch (error: unknown) {
        props.post.tags = previousTags;
        if (cachedPost) queryClient.setQueryData(postKeys.detail(props.post.id), cachedPost);
        toast.error(t("post_detail.toasts.remove_tag_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
};

const handleAddTag = async (tagToAdd: string) => {
    const previousTags = props.post.tags || [];
    if (previousTags.includes(tagToAdd)) return;
    const nextTags = [...previousTags, tagToAdd];
    props.post.tags = nextTags;
    const cachedPost = updateCachedTags(nextTags);

    try {
        await replacePostTags({ id: props.post.id, tags: nextTags });
    } catch (error: unknown) {
        props.post.tags = previousTags;
        if (cachedPost) queryClient.setQueryData(postKeys.detail(props.post.id), cachedPost);
        toast.error(t("post_detail.toasts.add_tag_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
};

const saveEditing = async () => {
    isSaving.value = true;
    try {
        await updatePostInfo({
            id: props.post.id,
            title: editTitle.value.trim(),
            description: editDescription.value.trim(),
            published_time: fromLocalDatetimeString(editPublishedTime.value),
            url: editUrl.value.trim() || null,
        });
        toast.success(t("post_detail.toasts.update_success"));
        isEditing.value = false;
    } catch (error: unknown) {
        toast.error(t("post_detail.toasts.update_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    } finally {
        isSaving.value = false;
    }
};

watch(
    () => props.post.id,
    () => {
        isEditing.value = false;
    },
);
</script>

<template>
    <div class="space-y-7">
        <section class="space-y-3">
            <div class="flex items-start justify-between gap-3">
                <div class="min-w-0 flex-1">
                    <h1 v-if="!isEditing" class="break-words text-lg md:text-xl font-bold leading-tight tracking-tight text-foreground">
                        {{ post.title || $t("post_detail.untitled_post") }}
                    </h1>
                    <div v-else class="space-y-1.5">
                        <label class="text-xs font-medium text-muted-foreground" for="post-detail-title">{{
                            $t("post_detail.title_label")
                        }}</label>
                        <input
                            id="post-detail-title"
                            v-model="editTitle"
                            type="text"
                            :placeholder="$t('post_detail.title_placeholder')"
                            class="w-full rounded-md border border-border bg-background px-3 py-2 text-base md:text-sm text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/10"
                        />
                    </div>
                </div>
                <Button
                    v-if="!isEditing"
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
                    :title="$t('common.edit')"
                    :aria-label="$t('common.edit')"
                    @click="startEditing"
                >
                    <Edit3 />
                </Button>
            </div>

            <template v-if="!showDescription && !isEditing" />
            <div v-else-if="isLoadingDetail" class="space-y-2 py-1" aria-busy="true">
                <div class="h-3 w-full animate-pulse rounded bg-muted"></div>
                <div class="h-3 w-4/5 animate-pulse rounded bg-muted"></div>
            </div>
            <PostBody
                v-else-if="!isEditing && post.description"
                :description="post.description"
                :format="post.format"
                :inline-images="post.inline_images"
                muted
                @open-inline-image="(eid, items) => emit('open-inline-image', eid, items)"
            />
            <p v-else-if="!isEditing" class="whitespace-pre-line text-xs md:text-sm leading-relaxed text-muted-foreground">
                {{ $t("common.no_description") }}
            </p>
            <div v-else class="space-y-1.5">
                <label class="text-xs font-medium text-muted-foreground" for="post-detail-description">{{
                    $t("common.description")
                }}</label>
                <textarea
                    id="post-detail-description"
                    v-model="editDescription"
                    rows="4"
                    :placeholder="$t('post_detail.description_placeholder')"
                    class="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-base md:text-sm text-foreground leading-6 outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/10"
                ></textarea>
            </div>

            <div v-if="isEditing" class="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" :disabled="isSaving" class="cursor-pointer" @click="cancelEditing">
                    {{ $t("common.cancel") }}
                </Button>
                <Button type="button" variant="default" size="sm" :disabled="isSaving" class="cursor-pointer" @click="saveEditing">
                    <Loader2 v-if="isSaving" class="size-3.5 animate-spin" />
                    {{ $t("common.save") }}
                </Button>
            </div>
        </section>

        <section class="border-t border-border pt-5">
            <h2 class="mb-3 text-xs font-medium text-muted-foreground">
                {{ $t("post_detail.properties") }}
            </h2>
            <dl class="divide-y divide-border border-y border-border">
                <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-1 text-xs">
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("rating.label") }}
                    </dt>
                    <dd>
                        <RatingControl
                            :model-value="post.rating ?? null"
                            :label="$t('rating.rate_post')"
                            class="-ml-3 md:-ml-2"
                            @update:model-value="rate"
                        />
                    </dd>
                </div>
                <div
                    v-if="post.author || post.author_avatar_url"
                    class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs"
                >
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("common.author") }}
                    </dt>
                    <dd class="flex min-w-0 items-center gap-2 font-semibold text-foreground">
                        <img
                            v-if="post.author_avatar_url"
                            :src="post.author_avatar_url"
                            :alt="post.author || $t('post_detail.reading.unknown_author')"
                            class="h-6 w-6 shrink-0 rounded-full border border-border object-cover animate-fade-in"
                            loading="lazy"
                        />
                        <span
                            v-else
                            class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground"
                            ><User class="h-3.5 w-3.5"
                        /></span>
                        <span v-if="post.author" class="truncate">{{ post.author }}</span>
                    </dd>
                </div>
                <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("common.platform") }}
                    </dt>
                    <dd class="font-semibold text-foreground">
                        {{ $t(`platforms.${post.platform}`) }}
                    </dd>
                </div>
                <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("common.created") }}
                    </dt>
                    <dd class="min-w-0 text-foreground">
                        <input
                            v-if="isEditing"
                            v-model="editPublishedTime"
                            type="datetime-local"
                            class="max-w-full rounded-md border border-border bg-background px-2 py-1 text-base md:text-xs text-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring/10"
                        />
                        <LocalTime v-else class="font-medium" :value="post.published_time ?? post.create_time" />
                    </dd>
                </div>
                <div
                    v-if="post.type !== 'TEXT' && post.width && post.height"
                    class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs"
                >
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("common.dimensions") }}
                    </dt>
                    <dd class="font-mono text-xs font-medium text-foreground">{{ post.width }} × {{ post.height }}</dd>
                </div>
                <div v-if="post.eid" class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("common.eid") }}
                    </dt>
                    <dd class="truncate font-mono text-xs font-medium text-foreground">
                        {{ post.eid }}
                    </dd>
                </div>
                <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                    <dt class="text-muted-foreground font-medium">
                        {{ $t("post_detail.source") }}
                    </dt>
                    <dd class="min-w-0">
                        <input
                            v-if="isEditing"
                            v-model="editUrl"
                            type="url"
                            :placeholder="$t('post_detail.original_url_placeholder')"
                            class="w-full rounded-md border border-border bg-background px-2 py-1 text-base md:text-xs text-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring/10"
                        />
                        <a
                            v-else-if="post.originalUrl"
                            :href="post.originalUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex max-w-full items-center gap-1 truncate font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-2 transition hover:decoration-foreground"
                        >
                            <span class="truncate">{{ $t("post_detail.source_link") }}</span>
                            <LinkIcon class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        </a>
                        <span v-else class="text-muted-foreground">{{ $t("post_detail.none") }}</span>
                    </dd>
                </div>
            </dl>
        </section>

        <section class="border-t border-border pt-5">
            <h2 class="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <TagIcon class="h-3.5 w-3.5 text-muted-foreground" />
                {{ $t("common.tags") }}
            </h2>
            <TagEditor :tags="post.tags || []" @add-tag="handleAddTag" @remove-tag="handleRemoveTag" />
        </section>
    </div>
</template>
