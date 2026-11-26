import { describe, expect, test } from "bun:test";

const gridComponents = ["app/components/PostGrid.vue", "app/components/MediaGrid.vue"];

const readComponent = (componentPath: string) => Bun.file(componentPath).text();

describe("responsive toolbar controls", () => {
    test("uses a polished compact mobile top bar on grid screens", async () => {
        const pageHeader = await readComponent("app/components/PageHeader.vue");
        expect(pageHeader).toContain("min-h-14");
        expect(pageHeader).toContain("md:h-14");
        expect(pageHeader).toContain("border-b bg-background");
        expect(pageHeader).toContain("size-10 shrink-0 text-muted-foreground md:-ml-1 md:size-8");

        for (const componentPath of gridComponents) {
            const component = await readComponent(componentPath);

            expect(component).toContain("<PageHeader");
            expect(component).toContain('class="z-30"');
            expect(component).toContain("h-9 rounded-full");
        }
    });

    test("hides layout switcher shells on narrow screens", async () => {
        const mediaComponent = await readComponent("app/components/MediaGrid.vue");
        const matchMedia = mediaComponent.match(/<!-- Layout Switchers[\s\S]*?<div class="([^"]+)"/);
        expect(matchMedia).not.toBeNull();
        expect(matchMedia?.[1] ?? "").toContain("hidden sm:flex");

        const postComponent = await readComponent("app/components/PostGrid.vue");
        expect(postComponent).toContain("<!-- View Options Dropdown -->");
    });
});
