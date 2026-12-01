import { useQuery } from "@tanstack/vue-query";
import * as v from "valibot";
import { apiResponseSchema, ensureData, useApiClient } from "@/composables/useApi";
import { userKeys } from "./keys";

export const BusinessUserSchema = v.object({
    id: v.string(),
    auth_id: v.string(),
    name: v.string(),
    image: v.nullable(v.string()),
    email: v.nullable(v.string()),
    create_time: v.optional(v.string()),
    update_time: v.optional(v.string()),
});
export type BusinessUser = v.InferOutput<typeof BusinessUserSchema>;

const UserProfileResponseSchema = apiResponseSchema(BusinessUserSchema);

/** The signed-in user's business profile (name, avatar, email). */
export function useUserProfileQuery() {
    const api = useApiClient();
    return useQuery({
        queryKey: userKeys.profile(),
        queryFn: async () => {
            const res = await api("/user", { schema: UserProfileResponseSchema });
            return ensureData(res, "Failed to load the user profile");
        },
        staleTime: 5 * 60 * 1000,
    });
}
