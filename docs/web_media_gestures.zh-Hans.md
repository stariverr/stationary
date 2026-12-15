# Web 端媒体查看器手势

> 本文译自英文原文 [web_media_gestures.md](./web_media_gestures.md)，内容以英文为准。

说明 Web 端媒体舞台（`PostDetail.vue`、`UniversalMediaViewer.vue`）中缩放、拖动、边界限制、惯性回弹及与翻页手势交接的规则，以及手势与物理动画层选用 `@use-gesture/vanilla` 和 `motion` 的原因。

- **管辖代码**：`apps/web/app/composables/useImageZoomPan.ts`、`apps/web/app/components/UniversalMediaViewer.vue` 中的手势与变换接入、`apps/web/app/components/PostDetail.vue` 的缩放范围，以及与 `apps/web/app/composables/useSwipeNavigation.ts` 的手势交接。
- **改前必读**：修改 `apps/web` 中任何缩放、平移、捏合、滚轮、双击放大、边缘回弹或舞台滑动翻页逻辑之前。
- **不包括**：`MediaLightbox.vue` 的 `swiper` 轮播翻页、视频播放（`MediaVideoPlayer.vue`），以及图片渐进图层加载（`UniversalMediaViewer.vue`）。

## 规则

1. **最小缩放为适应屏幕大小（`1`）。** 用户在捏合过程中可产生略微超出 `1` 或 `maxZoom` 的橡皮筋弹性形变，松手后通过弹簧动画回到 `[1, maxZoom]`。
2. **平移严格受限于图片渲染边界。** 在缩放后仍小于等于容器尺寸的坐标轴上，平移量保持居中为 `0`（仅在拖动/捏合过程允许橡皮筋阻力，松手回弹至 `0`）；在超出容器的坐标轴上，平移范围限制在 `±(scaledSize - containerSize) / 2`。
3. **禁止在媒体图层上对 `transform` 挂 CSS `transition`。** 手势与 `motion` 动画逐帧驱动 `transform`；CSS `transition` 仅用于渐进加载图层的 `opacity` 淡入。
4. **未放大（`scale <= 1`）时由翻页手势接管。** 当 `scale <= 1` 时，`useImageZoomPan` 不拦截非 `ctrl` 的滚轮事件，并在横向拖拽时让出 pointer capture 给 `useSwipeNavigation`（触发 `lostpointercapture` 且不会误判为点击）。当 `scale > 1` 时，`useImageZoomPan` 接管指针拖拽与双指触控板平移（`wheel` 使用 `passive: false`）。
5. **跨引擎统一 Safari 手势与触控板捏合。** 桌面端 Safari 触控板捏合通过 WebKit `GestureEvent`（`gesturestart`、`gesturechange`、`gestureend`）处理，Chromium/Firefox 通过带 `ctrlKey` 的 `wheel` 处理，iOS/Android 通过多指 `touch`/`pointer` 处理；支持触控的 Safari 同样对 `gesturestart`/`gesturechange` 调用 `preventDefault()`，防止页面整体缩放。

## 为什么这样设计

WebKit 与 Blink/Gecko 对触控板捏合和触摸事件的分发机制存在差异：桌面 Safari 使用专有的 `GestureEvent`，Chromium/Firefox 将触控板捏合映射为带 `ctrlKey: true` 的 `wheel` 事件，移动端则依赖多指触摸事件。手写跨浏览器归一化、橡皮筋阻尼和松手惯性回弹容易出现跟手延迟并与外层翻页冲突。

- **`@use-gesture/vanilla`**：MIT 协议的成熟跨端手势识别库（`dragAction`、`pinchAction`、`wheelAction`），原生整合了 Safari `GestureEvent`、`wheel + ctrlKey` 与触摸捏合，内置动态 `bounds`、`rubberbandIfOutOfBounds` 橡皮筋弹性及点击/拖拽区分（`filterTaps`）。
- **`motion`**：与框架无关的 MIT 协议动画引擎，其 `animate()` 内置 `inertia`（带速度衰减且在越界时无缝衔接边界弹簧）与 `spring` 动画，用于松手惯性滑行、边缘回弹和双击缩放，且运行时不依赖 React。

将手势识别（`@use-gesture/vanilla`）与物理动画（`motion`）解耦，可以自然融入 Vue 的响应式状态，完整保留 `UniversalMediaViewer.vue` 的 `HeicImage` 渐进图层与 `LivePhotoPlayer`，同时避免与 `useSwipeNavigation.ts` 抢事件。

## 否决的方案

- **`@fancyapps/ui`（Panzoom）**：支持边界、回弹、惯性与捏合，但采用商业付费协议，不符合自托管开源项目的许可要求。
- **`@zoompinch/vue` / `@zoompinch/core`**：虽然是 MIT 协议且提供 Vue 封装，但检查 `0.0.46` 源码发现其 `handleGesturechange` 仅读取 `event.rotation` 而未处理 `event.scale`，未在 `gesturestart`/`gesturechange` 中调用 `preventDefault()`，在 `window` 上绑定非 passive 监听且在 `touchstart` 无条件阻止默认行为（会破坏外层翻页），并且缺少惯性与边缘回弹。
- **`zoomist`**：支持边界和基于 CSS 过渡的平滑拖拽，但其 `pinchable` 仅支持移动端触摸，不支持 Safari `GestureEvent`，`wheel` 未区分 `ctrlKey` 与双指平移（会破坏触控板平移与翻页），且没有惯性和边缘回弹。
- **`@panzoom/panzoom` 与 `anvaka/panzoom`**：成熟的通用 DOM 平移缩放库，但均未处理 Safari `GestureEvent`，且缺少面向图片查看的橡皮筋边缘回弹与有界惯性滑行。
- **`pinch-zoom-element` 与 `@zoom-image/core`**：不支持 Safari `GestureEvent`、边缘回弹与平移惯性，且会拦截普通滚轮/指针流，影响未放大时的滑动翻页。
- **`swiper` Zoom 模块（仓库已安装）**：强绑定在 `Swiper` 轮播容器中，无法独立用于 `UniversalMediaViewer.vue`，且仅支持双指指针捏合，不支持 `wheel + ctrlKey` 和 Safari `GestureEvent`。
- **`photoswipe`**：触摸与滚轮物理手感优秀，但它是接管全屏视口和自身图片 DOM 生命周期的弹窗相册组件，无法作为嵌入式舞台控制器包裹 `LivePhotoPlayer` 与 `HeicImage` 多图层，且同样未监听 Safari `GestureEvent`。
- **`@egjs/axes`**：在抽象坐标轴上支持减速度与回弹，但缺少 Safari `GestureEvent` 支持，也不提供围绕缩放中心点的捏合计算。
