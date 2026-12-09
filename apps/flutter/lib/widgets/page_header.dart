import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../platform/window_chrome.dart';
import '../theme/app_theme.dart';

/// What the shell gives a compact [PageHeader] that sets no leading control
/// of its own: the account button on a tab of the bottom bar, a back button
/// on a page opened from the account menu, and the line under the title.
class PageHeaderScope extends InheritedWidget {
  final Widget? leading;
  final String? caption;

  const PageHeaderScope({
    super.key,
    this.leading,
    this.caption,
    required super.child,
  });

  static PageHeaderScope? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<PageHeaderScope>();

  @override
  bool updateShouldNotify(PageHeaderScope oldWidget) =>
      leading != oldWidget.leading || caption != oldWidget.caption;
}

/// The bar at the top of every workspace page and full-window route.
///
/// On a desktop-width window: title (with an optional count) on the left,
/// the page's actions on the right. It is [AppLayout.topBarHeight] tall so
/// its bottom border lines up with the sidebar header, and on macOS it
/// doubles as the window's title bar: its empty space drags the window, and
/// it leaves room for the traffic lights when it starts at the window's
/// leading edge.
///
/// On a phone it is the navigation bar under the status bar: the leading
/// control from [PageHeaderScope], the title (centered on iOS), and the
/// actions.
class PageHeader extends StatelessWidget {
  final String title;
  final int? count;

  /// Secondary text after the title, such as a size total. Desktop only.
  final String? subtitle;

  /// A control before the title, usually a back button.
  final Widget? leading;

  final List<Widget> actions;

  /// Replaces the title block, for headers that show more than a title.
  final Widget? titleWidget;

  final Color? backgroundColor;
  final bool showDivider;

  const PageHeader({
    super.key,
    this.title = '',
    this.count,
    this.subtitle,
    this.leading,
    this.actions = const [],
    this.titleWidget,
    this.backgroundColor,
    this.showDivider = true,
  });

  @override
  Widget build(BuildContext context) {
    if (AppLayout.isCompact(context)) return _buildCompact(context);

    final cs = Theme.of(context).colorScheme;
    final leadingInset = WindowEdge.leadingInsetOf(context);

    final titleBlock =
        titleWidget ??
        IgnorePointer(
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Flexible(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.pageTitle(context),
                ),
              ),
              if (count != null) ...[
                const SizedBox(width: 8),
                CountPill(count: count!),
              ],
              if (subtitle != null && subtitle!.isNotEmpty) ...[
                const SizedBox(width: 8),
                Flexible(
                  child: Text(
                    subtitle!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.meta(context),
                  ),
                ),
              ],
            ],
          ),
        );

    return Container(
      height: AppLayout.topBarHeight,
      decoration: _decoration(cs),
      child: WindowDragArea(
        child: Padding(
          padding: EdgeInsetsDirectional.only(
            start: (leading != null ? 8.0 : 16.0) + leadingInset,
            end: 12,
          ),
          child: Row(
            children: [
              if (leading != null) ...[leading!, const SizedBox(width: 4)],
              Expanded(
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: titleBlock,
                ),
              ),
              for (var i = 0; i < actions.length; i++) ...[
                if (i > 0) const SizedBox(width: 4),
                actions[i],
              ],
            ],
          ),
        ),
      ),
    );
  }

  BoxDecoration _decoration(ColorScheme cs) => BoxDecoration(
    color: backgroundColor ?? cs.surface,
    border: showDivider
        ? Border(bottom: BorderSide(color: cs.outlineVariant))
        : null,
  );

  Widget _buildCompact(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final centered = Theme.of(context).platform == TargetPlatform.iOS;
    final scope = PageHeaderScope.maybeOf(context);
    final lead = leading ?? scope?.leading;
    // The caption goes with the shell's leading control; a page that sets
    // its own (selection, a pushed route) is in a mode of its own.
    final caption = leading == null ? scope?.caption : null;

    final middle =
        titleWidget ??
        Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: centered
              ? CrossAxisAlignment.center
              : CrossAxisAlignment.start,
          children: [
            Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppText.pageTitle(context).copyWith(fontSize: 16),
            ),
            if (caption != null && caption.isNotEmpty)
              Text(
                caption,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppText.meta(context).copyWith(fontSize: 11),
              ),
          ],
        );

    return Container(
      padding: EdgeInsets.only(top: MediaQuery.paddingOf(context).top),
      decoration: _decoration(cs),
      child: SizedBox(
        height: AppLayout.compactTopBarHeight,
        child: NavigationToolbar(
          centerMiddle: centered,
          middleSpacing: lead == null ? 16 : 6,
          leading: lead == null
              ? null
              : Padding(
                  padding: const EdgeInsetsDirectional.only(start: 6),
                  child: lead,
                ),
          middle: middle,
          trailing: actions.isEmpty
              ? null
              : Padding(
                  padding: const EdgeInsetsDirectional.only(end: 6),
                  child: Row(mainAxisSize: MainAxisSize.min, children: actions),
                ),
        ),
      ),
    );
  }
}

/// A text action in a compact header, such as iOS's Select and Done.
class HeaderTextButton extends StatelessWidget {
  final String label;
  final VoidCallback? onPressed;

  /// Bold, for the action that ends a mode (Done).
  final bool emphasized;

  const HeaderTextButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.emphasized = false,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return TextButton(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        foregroundColor: cs.tertiary,
        minimumSize: const Size(44, 40),
        padding: const EdgeInsets.symmetric(horizontal: 10),
        textStyle: TextStyle(
          fontSize: 15.5,
          fontWeight: emphasized ? FontWeight.w600 : FontWeight.w400,
        ),
      ),
      child: Text(label),
    );
  }
}

/// The page's overflow menu in a compact header: ⋯ on iOS, ⋮ elsewhere.
class HeaderMenuButton extends StatelessWidget {
  final List<Widget> menuChildren;
  final String tooltip;

  const HeaderMenuButton({
    super.key,
    required this.menuChildren,
    required this.tooltip,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final isApple = Theme.of(context).platform == TargetPlatform.iOS;
    return MenuAnchor(
      menuChildren: menuChildren,
      builder: (context, controller, _) => IconButton(
        tooltip: tooltip,
        onPressed: () =>
            controller.isOpen ? controller.close() : controller.open(),
        icon: Icon(
          isApple ? LucideIcons.ellipsis : LucideIcons.ellipsisVertical,
          size: 21,
          color: isApple ? cs.tertiary : cs.onSurface,
        ),
      ),
    );
  }
}

/// A menu entry with a check mark when it is the current choice, for view
/// and sort options.
class CheckedMenuItem extends StatelessWidget {
  final String label;
  final bool checked;
  final VoidCallback onPressed;

  const CheckedMenuItem({
    super.key,
    required this.label,
    required this.checked,
    required this.onPressed,
  });

  @override
  Widget build(BuildContext context) {
    return MenuItemButton(
      leadingIcon: SizedBox(
        width: 16,
        child: checked ? const Icon(LucideIcons.check, size: 15) : null,
      ),
      onPressed: onPressed,
      child: Text(label),
    );
  }
}

/// The optional second bar under a [PageHeader]: search on the left,
/// filters and sorting on the right.
class PageToolbar extends StatelessWidget {
  final Widget? search;
  final List<Widget> leading;
  final List<Widget> trailing;

  const PageToolbar({
    super.key,
    this.search,
    this.leading = const [],
    this.trailing = const [],
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final compact = AppLayout.isCompact(context);
    return Container(
      constraints: const BoxConstraints(minHeight: AppLayout.subBarHeight),
      padding: EdgeInsets.symmetric(horizontal: compact ? 12 : 16, vertical: 6),
      decoration: BoxDecoration(
        color: cs.surface,
        border: Border(bottom: BorderSide(color: cs.outlineVariant)),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final searchWidth = compact
              ? null
              : (constraints.maxWidth * 0.4).clamp(200.0, 340.0);
          return Row(
            children: [
              if (search != null)
                if (searchWidth == null)
                  Expanded(child: search!)
                else
                  SizedBox(width: searchWidth, child: search),
              if (leading.isNotEmpty) ...[
                if (search != null) const SizedBox(width: 10),
                Flexible(
                  child: SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: _spaced(leading),
                    ),
                  ),
                ),
              ],
              if (searchWidth != null || search == null) const Spacer(),
              if (trailing.isNotEmpty) ...[
                const SizedBox(width: 6),
                ..._spaced(trailing),
              ],
            ],
          );
        },
      ),
    );
  }

  static List<Widget> _spaced(List<Widget> children) => [
    for (var i = 0; i < children.length; i++) ...[
      if (i > 0) const SizedBox(width: 6),
      children[i],
    ],
  ];
}

/// A number in a rounded pill, next to a title or a navigation label.
class CountPill extends StatelessWidget {
  final int count;
  final bool emphasized;

  const CountPill({super.key, required this.count, this.emphasized = false});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      constraints: const BoxConstraints(minWidth: 20),
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: BoxDecoration(
        color: emphasized ? cs.primary : cs.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        '$count',
        textAlign: TextAlign.center,
        style: TextStyle(
          fontSize: 11,
          height: 1.3,
          fontWeight: FontWeight.w600,
          fontFeatures: const [FontFeature.tabularFigures()],
          color: emphasized ? cs.onPrimary : cs.onSurfaceVariant,
        ),
      ),
    );
  }
}

/// The search box of a [PageToolbar] or a compact header.
class ToolbarSearchField extends StatelessWidget {
  final TextEditingController controller;
  final String hintText;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final VoidCallback? onClear;

  /// Controls inside the field's end, such as the AI search toggle.
  final Widget? trailing;

  const ToolbarSearchField({
    super.key,
    required this.controller,
    required this.hintText,
    this.onChanged,
    this.onSubmitted,
    this.onClear,
    this.trailing,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final height = AppLayout.isTouch(context) ? 38.0 : 32.0;
    return SizedBox(
      height: height,
      child: ValueListenableBuilder<TextEditingValue>(
        valueListenable: controller,
        builder: (context, value, _) {
          final hasText = value.text.isNotEmpty;
          return TextField(
            controller: controller,
            onChanged: onChanged,
            onSubmitted: onSubmitted,
            // Fill the box, so the field's background is as tall as the
            // buttons beside it.
            expands: true,
            maxLines: null,
            textInputAction: TextInputAction.search,
            style: TextStyle(fontSize: 13.5, color: cs.onSurface),
            textAlignVertical: TextAlignVertical.center,
            decoration: InputDecoration(
              hintText: hintText,
              filled: true,
              fillColor: cs.surfaceContainer,
              isDense: true,
              contentPadding: const EdgeInsets.symmetric(horizontal: 8),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide.none,
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide.none,
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: cs.tertiary, width: 1.5),
              ),
              prefixIcon: Icon(
                LucideIcons.search,
                size: 15,
                color: cs.onSurfaceVariant,
              ),
              prefixIconConstraints: const BoxConstraints(
                minWidth: 32,
                minHeight: 28,
              ),
              suffixIconConstraints: const BoxConstraints(minHeight: 28),
              suffixIcon: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (hasText && onClear != null)
                    IconButton(
                      onPressed: onClear,
                      icon: Icon(
                        LucideIcons.circleX,
                        size: 15,
                        color: cs.onSurfaceVariant,
                      ),
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints.tightFor(
                        width: 28,
                        height: 28,
                      ),
                    ),
                  ?trailing,
                  const SizedBox(width: 2),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

/// An icon-only header or toolbar control with a tooltip, optionally showing
/// that it is on (selection mode, an active filter).
class ToolbarIconButton extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback? onPressed;
  final bool selected;
  final bool showDot;

  const ToolbarIconButton({
    super.key,
    required this.icon,
    required this.tooltip,
    required this.onPressed,
    this.selected = false,
    this.showDot = false,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return IconButton(
      onPressed: onPressed,
      tooltip: tooltip,
      isSelected: selected,
      style: IconButton.styleFrom(
        // As tall as the search field beside it, without the extra tap
        // padding that would make the toolbar taller.
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        backgroundColor: selected ? cs.secondaryContainer : null,
        foregroundColor: selected ? cs.onSurface : cs.onSurfaceVariant,
      ),
      icon: Badge(
        isLabelVisible: showDot,
        smallSize: 7,
        backgroundColor: cs.tertiary,
        child: Icon(icon, size: 17),
      ),
    );
  }
}

/// A small on/off switch inside a search field, such as AI search: grey
/// when off, tinted with the accent when on.
class SearchModeToggle extends StatelessWidget {
  final IconData icon;
  final String label;
  final String tooltip;
  final bool selected;
  final VoidCallback onPressed;

  const SearchModeToggle({
    super.key,
    required this.icon,
    required this.label,
    required this.tooltip,
    required this.selected,
    required this.onPressed,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final fg = selected ? cs.tertiary : cs.onSurfaceVariant;
    return Tooltip(
      message: tooltip,
      child: Semantics(
        toggled: selected,
        button: true,
        child: Material(
          color: selected
              ? cs.tertiary.withValues(alpha: 0.14)
              : Colors.transparent,
          borderRadius: BorderRadius.circular(6),
          child: InkWell(
            borderRadius: BorderRadius.circular(6),
            onTap: onPressed,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(icon, size: 13, color: fg),
                  const SizedBox(width: 3),
                  Text(
                    label,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w600,
                      color: fg,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
