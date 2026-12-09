import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../l10n/app_localizations.dart';
import 'page_header.dart';

/// How each platform picks several items in a grid or list:
///
/// * Desktop: ⌘-click (Ctrl-click elsewhere) or Shift-click adds an item,
///   ⌘A selects everything shown and Esc clears, as in Finder and Photos.
///   While anything is selected, a plain click toggles too.
/// * Phones: Select in the header's ⋯ menu starts selecting; on Android a
///   long-press on an item does too, as in Google Photos, while on iOS it
///   keeps opening the item's actions.
abstract final class SelectionGestures {
  static bool get _isApple =>
      defaultTargetPlatform == TargetPlatform.macOS ||
      defaultTargetPlatform == TargetPlatform.iOS;

  /// Whether the click being handled carries the add-to-selection modifier.
  static bool get isModifierClick {
    final keyboard = HardwareKeyboard.instance;
    return keyboard.isShiftPressed ||
        (_isApple ? keyboard.isMetaPressed : keyboard.isControlPressed);
  }

  /// Whether long-pressing an item selects it instead of opening its
  /// actions.
  static bool get longPressSelects =>
      defaultTargetPlatform == TargetPlatform.android;

  /// Whether selecting goes on after the last item is deselected, until
  /// Done (iOS). Elsewhere it ends with the selection.
  static bool get staysInSelectMode =>
      defaultTargetPlatform == TargetPlatform.iOS;
}

/// The round check on a selectable item: an empty ring until it is
/// selected, then a filled accent circle with a check mark.
class SelectionCheck extends StatelessWidget {
  final bool checked;
  final VoidCallback? onTap;
  final double size;

  /// On a thumbnail: a white ring with a shadow, readable on any image.
  /// Off it, in a list row: a plain outline ring.
  final bool overMedia;

  const SelectionCheck({
    super.key,
    required this.checked,
    this.onTap,
    this.size = 22,
    this.overMedia = true,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final circle = AnimatedContainer(
      duration: const Duration(milliseconds: 120),
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: checked
            ? cs.tertiary
            : (overMedia
                  ? Colors.black.withValues(alpha: 0.18)
                  : Colors.transparent),
        border: Border.all(
          color: overMedia
              ? Colors.white
              : (checked ? cs.tertiary : cs.outline),
          width: 1.5,
        ),
        boxShadow: overMedia
            ? [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.25),
                  blurRadius: 3,
                ),
              ]
            : null,
      ),
      child: checked
          ? Icon(LucideIcons.check, size: size * 0.62, color: Colors.white)
          : null,
    );
    if (onTap == null) return circle;
    return Semantics(
      checked: checked,
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        // A larger target than the circle itself.
        child: Padding(padding: const EdgeInsets.all(4), child: circle),
      ),
    );
  }
}

/// ⌘A / Ctrl+A selects everything shown and Esc clears the selection,
/// while the page is the top route and no text field has focus.
class SelectionShortcuts extends StatefulWidget {
  final VoidCallback onSelectAll;
  final VoidCallback onClear;

  /// Whether anything is selected; Esc is left to others otherwise.
  final bool hasSelection;
  final Widget child;

  const SelectionShortcuts({
    super.key,
    required this.onSelectAll,
    required this.onClear,
    required this.hasSelection,
    required this.child,
  });

  @override
  State<SelectionShortcuts> createState() => _SelectionShortcutsState();
}

class _SelectionShortcutsState extends State<SelectionShortcuts> {
  @override
  void initState() {
    super.initState();
    HardwareKeyboard.instance.addHandler(_handleKey);
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_handleKey);
    super.dispose();
  }

  bool _handleKey(KeyEvent event) {
    if (event is! KeyDownEvent) return false;
    if (!(ModalRoute.of(context)?.isCurrent ?? true)) return false;
    final focused = FocusManager.instance.primaryFocus?.context;
    if (focused != null &&
        (focused.widget is EditableText ||
            focused.findAncestorStateOfType<EditableTextState>() != null)) {
      return false;
    }
    final keyboard = HardwareKeyboard.instance;
    final command = SelectionGestures._isApple
        ? keyboard.isMetaPressed
        : keyboard.isControlPressed;
    if (command && event.logicalKey == LogicalKeyboardKey.keyA) {
      widget.onSelectAll();
      return true;
    }
    if (widget.hasSelection && event.logicalKey == LogicalKeyboardKey.escape) {
      widget.onClear();
      return true;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

/// A phone's header while selecting: the count as the title, and Done (iOS)
/// or a close button (Android) to stop.
class SelectionHeader extends StatelessWidget {
  final int count;
  final VoidCallback onDone;

  const SelectionHeader({super.key, required this.count, required this.onDone});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final isApple = Theme.of(context).platform == TargetPlatform.iOS;
    return PageHeader(
      title: count == 0
          ? l10n.t('common.select_items')
          : l10n.t('common.selected_count', {'count': count}),
      leading: isApple
          ? const SizedBox.shrink()
          : IconButton(
              tooltip: l10n.t('common.close'),
              onPressed: onDone,
              icon: const Icon(LucideIcons.x, size: 20),
            ),
      actions: [
        if (isApple)
          HeaderTextButton(
            label: l10n.t('common.done'),
            emphasized: true,
            onPressed: onDone,
          ),
      ],
    );
  }
}
