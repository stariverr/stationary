import type { InjectionKey } from "vue";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

export { default as Tabs } from "./Tabs.vue";
export { default as TabsContent } from "./TabsContent.vue";
export { default as TabsList } from "./TabsList.vue";
export { default as TabsTrigger } from "./TabsTrigger.vue";

export const tabsListVariants = cva("inline-flex items-center text-muted-foreground", {
    variants: {
        variant: {
            default: "bg-muted h-9 w-fit justify-center rounded-lg p-0.75",
            // The workspace strip: text triggers over a 2px indicator, scrolling sideways when it runs out of room.
            line: "h-full min-w-0 justify-start gap-4 overflow-x-auto [scrollbar-width:none] md:gap-6",
        },
    },
    defaultVariants: { variant: "default" },
});

export const tabsTriggerVariants = cva(
    "inline-flex items-center justify-center gap-1.5 text-sm font-medium whitespace-nowrap disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    {
        variants: {
            variant: {
                default:
                    "data-[state=active]:bg-background dark:data-[state=active]:text-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:outline-ring dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 text-foreground dark:text-muted-foreground h-[calc(100%-1px)] flex-1 rounded-md border border-transparent px-2 py-1 transition-[color,box-shadow] focus-visible:ring-3 focus-visible:outline-1 data-[state=active]:shadow-sm",
                // The scrolling list clips an outer ring, so the focus ring is drawn inside the trigger.
                line: "relative h-full shrink-0 rounded-md px-1 font-semibold text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:inset-ring-3 focus-visible:inset-ring-ring/50 data-[state=active]:text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full data-[state=active]:after:bg-foreground",
            },
        },
        defaultVariants: { variant: "default" },
    },
);

export type TabsVariant = NonNullable<VariantProps<typeof tabsListVariants>["variant"]>;

/** TabsList hands its variant to its triggers. */
export const tabsVariantKey: InjectionKey<TabsVariant> = Symbol("tabs-variant");
