import { useQuery } from "@tanstack/vue-query";
import { useApiClient } from "@/composables/useApi";
import type { ApiResponse } from "@/types/api";
import { userKeys } from "./keys";

export interface BusinessUser {
    id: string;
    auth_id: string;
    name: string;
    image: string | null;
    email: string | null;
    create_time?: string;
    update_time?: string;
}

/** The signed-in user's business profile (name, avatar, email). */
export function useUserProfileQuery() {
    const api = useApiClient();
    return useQuery({
        queryKey: userKeys.profile(),
        queryFn: async () => {
            const res = await api<ApiResponse<BusinessUser>>("/user");
            if (!res?.data) throw new Error(res?.message || "Failed to load the user profile");
            return res.data;
        },
        staleTime: 5 * 60 * 1000,
    });
}
