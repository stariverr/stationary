# Stationary Design System

The web app (`apps/web`) is a dense, desktop-class workspace for a media library. Panes dock edge to edge, the chrome stays neutral, and color is reserved for content (media, tag colors) and status. Stack: Nuxt, Vue 3, shadcn-vue on reka-ui, Tailwind CSS v4.

## Overview

Three rules carry the rest of this document:

- **Tokens are the palette.** Colors, radii and the focus ring come from the semantic tokens in `apps/web/app/assets/css/main.css`, which give each token a light value and a `.dark` value. A screen written in tokens works in light, dark and system mode without `dark:` classes.
- **Components own their look.** Each repeated structure lives in one component, and a new look is a new variant in that component's `cva`. A call site passes `variant` / `size` plus layout utilities (width, margin, flex, grid).
- **Every string ships in 12 locales**, including Chinese, Japanese, Korean and German. Typography and layout are judged in CJK and in long German text, not only in English.

The `better-*` skills illustrate motion with React and framer-motion; implement it with Vue `<Transition>` and tw-animate-css classes.

## Colors

Take a role's utility from this table. To change a color, change its token in `main.css`; when a role has no token, add one with both a light and a `.dark` value.

| Role                                               | Utility                                                                                                                    |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Page and pane surface                              | `bg-background`                                                                                                            |
| Raised surface: card, popover, active sidebar item | `bg-card`, `bg-popover`                                                                                                    |
| Sidebar surface and its hover                      | `bg-sidebar`, `hover:bg-sidebar-accent`                                                                                    |
| Subtle fill: table header, hover, neutral tag      | `bg-muted`, `bg-accent`                                                                                                    |
| Selected row or item                               | `bg-accent` plus an inset bar, `shadow-[inset_2px_0_0_var(--primary)]`                                                     |
| Primary text                                       | `text-foreground`                                                                                                          |
| Secondary text and icons                           | `text-muted-foreground`                                                                                                    |
| Borders and dividers                               | a bare `border` / `border-b`; the base layer colors every border with `--border`                                           |
| Primary action                                     | `<Button>` default variant                                                                                                 |
| Destructive action and failed status               | `destructive` variant, `text-destructive`                                                                                  |
| Success, warning and in-progress status            | `text-success`, `text-warning`, `text-info`; a callout adds `bg-warning/10` and `border-warning/30` (same for each status) |
| Category color: platform, media type, provider     | `tone-{color}-500`, plus `bg-tone/12` and `border-tone/27` for a badge                                                     |

Contrast is measured against the actual background: 4.5:1 for text, 3:1 for icons, control borders and focus indicators. A pair that falls short is fixed in its token, so every screen using it improves at once.

The media lightbox and viewer are dark in both modes: their root carries `class="dark"`, so the same tokens resolve to their dark values inside.

The status colors double as text, so `--destructive`, `--success`, `--warning` and `--info` each reach 4.5:1 on every surface and on their own tint.

A category color is a fixed hue that tells kinds apart. The `tone-*` utility in `main.css` keeps its hue and chroma and moves its lightness into a range that reads in the current theme: at most `--tone-l-max` (0.46) in light, at least `--tone-l-min` (0.8) in dark. It also sets `--tone`, which `bg-tone/12` and `border-tone/27` use for the fill and the border.

Tag colors are user-picked CSS colors (hex or `oklch()`). The tag badge sets the picked color once as a `--tag` variable in `style` and derives the rest in OKLCH, the same way `tone-*` does, which keeps any picked color readable:

- text: `oklch(from var(--tag) clamp(var(--tone-l-min), l, var(--tone-l-max)) c h)`
- fill: `color-mix(in oklab, var(--tag) 12%, transparent)`, 18% when selected
- border: `color-mix(in oklab, var(--tag) 27%, transparent)`, 44% when selected
- no color: `bg-muted text-foreground border`

## Typography

The font stack is set once on `html, body` in `main.css` (Inter for Latin, MiSans for CJK) so embedded content such as KaTeX and monospace blocks inherit their own fonts. `text-autospace: normal` is also set there so CJK and Latin/numeric runs get automatic spacing in supporting browsers.

- `text-sm` (14px) is the UI default: navigation, buttons, table cells, inputs. `text-xs` (12px) is the floor, used for metadata, labels and table headers.
- `font-medium` for controls and labels, `font-semibold` for titles and the active navigation item.
- Translated text renders in its natural case at default letter spacing. Table headers, tab labels and field labels are `text-xs font-medium text-muted-foreground`. `uppercase` and `tracking-*` belong to text that is never translated, such as file extensions and keyboard shortcuts; titles from `text-lg` up may use `tracking-tight`.
- Numbers that change in place (counts, sizes, durations, progress) use `tabular-nums`.

## Layout

```text
+------------------+--------------------------------------------------+
| LeftSidebar      | Page header        h-14 px-4 md:px-6 border-b    |
| w-64 border-r    +--------------------------------------------------+
|                  | Filter / view bar  h-12 border-b    (optional)   |
| header h-14      +-------------------------------+------------------+
| border-b         | Content                       | Inspector        |
|                  | flex-1 min-h-0 overflow-y-auto| border-l         |
|                  +-------------------------------+------------------+
|                  | Footer / status    h-12 border-t    (optional)   |
+------------------+--------------------------------------------------+
```

- Panes dock edge to edge on `bg-background`, separated by one border each. The workspace has no outer padding and no card around it; scrolling happens inside the content pane.
- The sidebar header and every page header are `h-14`, so their bottom borders form one line across the viewport.
- From `md` up, the sidebar docks at `w-64` and collapses with ⌘B / Ctrl+B (ignored while focus is in an input, textarea or contenteditable), and inspectors dock with `border-l` at a fixed width between `w-96` and `w-[480px]`.
- Below `md`, the sidebar opens as an overlay drawer and the main content is `inert` while it is open; inspectors open as a panel fixed to the right edge, full width on phones.
- Interactive targets are at least `size-8` (32px), and `size-10` (40px) below `md`, where the app is used by touch. Bars fixed to the bottom edge pad with `env(safe-area-inset-bottom)`.
- Text-bearing controls size to their content. German runs about a third longer than English, so labels wrap or `truncate` with the full text in `title`.

## Elevation & Depth

Panes separate with borders. `shadow-xs` marks a raised item inside a pane (the active sidebar item, outline buttons). Overlays (dialog, popover, dropdown, the mobile drawer and inspector) use the shadow their component provides.

## Shapes

Radii derive from `--radius` (10px). Controls keep their component's radius (`rounded-md` on Button and Input), navigation items and cards use `rounded-lg`, and tag badges, count pills and avatars use `rounded-full`.

## Components

UI primitives are shadcn-vue components in `apps/web/app/components/ui/`: Vue SFCs on reka-ui that take `class`, `v-model` and slots, not the React shadcn API. Add a missing primitive with `bunx shadcn-vue@latest add <name>`, which reads `apps/web/components.json`.

- **Button**: `default` for the primary action, `outline` for secondary, `ghost` for toolbar and icon buttons, plus `destructive` and `link`. Icon-only buttons use the `icon-*` sizes. Press feedback (`active:scale-[0.96]`) belongs in the base of `buttonVariants`, which already transitions `transform`, so a call site leaves the base's transition and focus classes in place.
- **Focus**: every control is a `ui/` primitive and shows the shadcn focus style (`focus-visible:ring-ring/50 focus-visible:ring-3`), driven by `--ring`. A different ring is a change to `--ring`.
- **Tabs**: build on `ui/tabs`, which supplies arrow-key navigation and tab semantics. The workspace style (text triggers, inactive `text-muted-foreground`, active `text-foreground` with a 2px bottom indicator) is a variant of `TabsList` / `TabsTrigger`. Pages that hand-write `role="tab"` buttons move to it when touched.
- **Repeated structures**: `PageHeader`, `SidebarNavItem` and `TagBadge` are one component each in `apps/web/app/components/`. A page that hand-writes one of them gets it extracted, or switched to the existing component, when touched.
- **PageHeader**: title (`text-sm font-semibold`) on the left; search and the primary action on the right. The sidebar toggle shows only while the sidebar is collapsed or on mobile.
- **SidebarNavItem**: `h-9 px-3 rounded-lg text-sm font-medium`, icon `size-4.5 text-muted-foreground`. Active: `bg-card text-foreground font-semibold shadow-xs border`. Inactive: `border-transparent hover:bg-sidebar-accent`. Its count pill is `rounded-full tabular-nums`, `bg-muted text-foreground` when inactive and `bg-primary text-primary-foreground` when active.
- **TagBadge**: `rounded-full`, colored per Colors.
- **Tables**: header row `bg-muted/40 border-b` with header text per Typography; rows `py-3 border-b`; row icons `size-4 text-muted-foreground`, turning `text-foreground` on row hover; selection per Colors.
- **Icons**: `@lucide/vue` at `size-4`. Icon-only controls carry a translated `aria-label`; a control with visible text keeps that text as its accessible name.
- **Strings**: user-facing text goes through `t()` / `$t()`. Add each new key to `en-US.json` and `zh-Hans.json` in `apps/web/i18n/locales/`, the two complete locales.
- **States**: every view that loads data renders a loading, an empty and an error state. A sync failure of a source, media or post renders `SourceErrorNote` (see `docs/ingest.md` "Repairs and views").
- **Media lightbox**: navigation in flat and stacked mode is specified in `apps/web/docs/media_lightbox.md`. Its inspector has one focus, the media it shows. Its tabs are details, notes and files. The "Part of Post" card only navigates to the post; the post's own actions are not shown there. Its top toolbar provides close, download original (visible on both desktop and mobile), and the desktop inspector toggle, while a bottom-right "View Original" pill (rising clear of the bottom filmstrip when multiple siblings are shown) lets the user fetch the original on demand, shows a spinner while loading, and fades out once the original image renders; images and live photos open at the `LARGE` preview by default (unless the device setting selects "Original"), zoom by gesture, upgrade automatically once intentionally zoomed (at least `1.1×`) past the preview's pixel dimensions, and fade the original in over the preview without flashing. On desktop, right-clicking an image or live photo opens a context menu with "Download original", "Open original in new tab", and "Copy link", while mobile relies on the toolbar button without long-press.
- **Interactions** are a 1–5 rating, notes and annotations (see `docs/content_model.zh-Hans.md` "5. 站内互动、合集与标签"). Comments are deferred ("5.1 ⏸️ 站内评论"); their rules are written here when they are built.
    - Notes and annotations are written by members who can edit the library. Everyone else sees them without add, edit or delete controls.
    - A notes tab lists its item's notes oldest first, each with its author and time, and its label shows the count. Posts and every media item have one, media outside a post included.
    - Annotations are listed in the details tab of an image or live photo, numbered in their order.
    - The stage and the lightbox show the media and carry no interactions, with one exception: annotation markers. A toggle in the top bar shows or hides them, and they start hidden. Shown, each annotation is a numbered dot positioned on the image's rendered rect, not its container, and it follows zoom and pan. Hovering or focusing a dot highlights its row in the list, and the reverse. A dot's accessible name is its number and label; the list is the keyboard path.
    - An editor adds an annotation from the list: the image enters placing mode, a click places the dot, and the label is typed in the inspector. In placing mode a dot can be dragged to move it, and Escape leaves the mode.
    - Cards never show annotations or note text.
    - The inspector holds the interactions for its focus, and a single panel never holds the interactions of both the post and a media item.
    - The rating is the first row of the item's properties list, labeled "Rating", in the post inspector, the media inspector and the lightbox alike. The stars never sit on the media.
    - The number keys `1`–`5` rate the item in focus, and `0` clears its rating.
    - Cards show a rating badge only once it is set. A card never shows a five-star control.
- **Post cards** on the board show one post each. The card's picture is the post's own cover, else its first media, else its first quoted post's first media; a post with none of them shows its text. A cover still without a preview shows the image placeholder rather than the next picture in that order. A reply's card names what it replies to in one `text-xs text-muted-foreground` line between the author row and the title, truncated to one line: "Replying to author · root title". The author is the display name the author row shows, without "@", which belongs to handles; a part that is not saved is left out, and a reply that knows neither says "Reply". The rule and the data behind it are in `docs/content_model.zh-Hans.md` "4.4 展示规则".
- **Post detail** has two layouts. The post's own content decides which one it uses, never the context saved around it, so a post keeps its layout when its parent or root arrives later. Zhihu answers, questions and articles, same-author threads and posts without media use the reading layout; every other post uses the stage layout.
    - **Stage layout** is for posts whose media is the content. The dark media stage sits on the left and the inspector on the right.
        - The inspector shows one focus at a time, and one row of tabs. The post is its home page, with the tabs details, notes and media.
        - The media on the stage is a page under the post. The stage's info button and a "Current media" row in the post's details open it; its header names the media and its position in the post, and its back button or Escape returns to the post. The page has the same tabs as the media lightbox and follows the stage as the user moves between items.
        - The stage's top bar is shared by every media type on desktop and mobile. In split view it shows the "n / total" counter when the post has more than one media (plus the annotation toggle on images and live photos), while a bottom-right "View Original" pill (showing a spinner while fetching and fading out once the full file renders) lets the user switch to the full file in preview mode; images and live photos open at the `LARGE` preview by default (unless the device setting selects "Original"), zoom by gesture, upgrade automatically to the original once intentionally zoomed (at least `1.1×`) past the preview's pixel dimensions, and fade the original in over the preview without flashing. "Download original" sits in the post header's ⋯ menu, and on desktop right-clicking an image or live photo opens a context menu with "Download original", "Open original in new tab", and "Copy link" (no long-press on mobile). Clicking or tapping an image or live photo, or activating the expand button in the post header, enters full-screen immersive mode, hiding the inspector and showing a top bar with exit fullscreen, media title and type, counter, and a download button usable on both desktop and mobile (alongside the bottom-right "View Original" pill while on a preview); Escape returns to split view.
        - The thumbnail strip marks rated media with a small badge.
        - A post in a conversation or with a quote shows them at the top of the details tab as one-line cards, each opening that post. A reply lists its path (root, gap, parent), then the quoted post, then the other saved replies in its conversation, oldest first, ten at a time with "Show n more" below them. A root with saved replies lists its whole conversation instead, as the reading layout's tree laid out in rows: a post with one reply continues at the same depth, only a post with several replies indents them (0.75rem a level, at most four levels), gaps are dashed rows and context posts are muted. Its first ten branches show, with "Show n more branches" below them.
    - **Reading layout** is for posts whose text is the content. The post reads in a centered column (`max-w-3xl mx-auto`), with the inspector docked to the right.
        - The inspector and the `1`–`5` keys act on the opened post only, however many posts the column shows.
        - The column carries the body, the context and the notes; the inspector carries the properties, tags and media management, and repeats none of the column.
        - Every post in the column can be opened on its own, context posts included. Its media opens in the lightbox, which moves through that post's media only; all media interactions live there.
        - **Conversations**: a reply stays focused on itself, as on X, and the whole conversation is read from its root.
            - **A reply**: the root and parent chain sit above the opened post in a muted style, joined by a rail. A gap is a dashed stretch of the rail with "Earlier replies not saved", linking to the platform when the missing reply is known. The opened post is a card (`bg-card border rounded-lg shadow-xs`); its same-author thread continues on the rail below it. The root's card is the way into the whole conversation. "Other saved replies in this conversation" follow at the end, after the notes, as cards without a rail, oldest first: their text is clamped to four lines, since they are listed to be opened, not read in place, and they come ten at a time with "Show n more".
            - **A root with saved replies**: the root is the card, and every branch of the conversation follows it, read in place, joined by a rail through the avatars. A post with one reply continues on the same rail; a post with several indents them by 2rem, each joined to a guide that comes down from its avatar, siblings oldest first. Indentation stops after four levels: deeper replies to one post follow each other at that depth, each starting its own rail. Gaps are dashed stretches of the rail, as above. Saved posts read normally and context posts in a muted style. The first ten branches show, with "Show n more branches" after them. The root's same-author thread is a chain of this tree.
        - **Questions and answers**: an answer opens under its question's title, with the question's description clamped to three lines. A question shows in full, followed by its saved answers as cards; long answers are clamped with "Show more".
        - The opened post's notes follow its body and thread, or the whole conversation below a root, before anything else in the column. Its rating sits in the inspector's properties.
