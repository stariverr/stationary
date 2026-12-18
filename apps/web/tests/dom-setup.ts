import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Register DOM globals once before any test imports `vue` so `@vue/runtime-dom` binds `document` regardless of file order.
if (typeof globalThis.document === "undefined") {
    GlobalRegistrator.register({ url: "http://localhost:4000/posts/1" });
}

if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}
