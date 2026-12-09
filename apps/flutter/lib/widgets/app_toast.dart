import 'dart:async';
import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import '../theme/app_theme.dart';

enum AppToastTone { info, success, warning, error }

class AppToast {
  static OverlayEntry? _currentEntry;
  static Timer? _timer;
  static ScaffoldMessengerState? _lastMessenger;

  static void show(
    BuildContext context,
    String message, {
    AppToastTone tone = AppToastTone.info,
    Duration duration = const Duration(seconds: 3),
  }) {
    if (!context.mounted) return;
    final cleanMessage = message.replaceFirst('Exception: ', '');
    final messenger = ScaffoldMessenger.maybeOf(context);

    if (messenger != null) {
      dismiss();
      _lastMessenger = messenger;
      final accent = _accentForTone(context, tone);
      final icon = _iconForTone(tone);
      final cs = Theme.of(context).colorScheme;

      messenger.showSnackBar(
        SnackBar(
          duration: duration,
          behavior: SnackBarBehavior.floating,
          backgroundColor: cs.surfaceContainerHigh,
          elevation: 2,
          showCloseIcon: true,
          closeIconColor: cs.onSurfaceVariant,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
            side: BorderSide(color: cs.outlineVariant),
          ),
          content: Row(
            children: [
              Icon(icon, color: accent, size: 18),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  cleanMessage,
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w500,
                    color: cs.onSurface,
                  ),
                ),
              ),
            ],
          ),
        ),
      );
      return;
    }

    final overlay = Overlay.maybeOf(context, rootOverlay: true);
    if (overlay == null) return;

    _timer?.cancel();
    _currentEntry?.remove();
    _currentEntry = null;

    final entry = OverlayEntry(
      builder: (ctx) => _ToastBanner(
        message: cleanMessage,
        tone: tone,
        onDismiss: dismiss,
      ),
    );

    _currentEntry = entry;
    overlay.insert(entry);
    _timer = Timer(duration, dismiss);
  }

  static void success(BuildContext context, String message) =>
      show(context, message, tone: AppToastTone.success);

  static void error(BuildContext context, String message) =>
      show(context, message, tone: AppToastTone.error);

  static void warning(BuildContext context, String message) =>
      show(context, message, tone: AppToastTone.warning);

  static void dismiss() {
    _timer?.cancel();
    _timer = null;
    _currentEntry?.remove();
    _currentEntry = null;
    try {
      if (_lastMessenger?.mounted == true) {
        _lastMessenger?.hideCurrentSnackBar();
      }
    } catch (_) {}
    _lastMessenger = null;
  }

  static Color _accentForTone(BuildContext context, AppToastTone tone) {
    switch (tone) {
      case AppToastTone.success:
        return AppColors.success(context);
      case AppToastTone.warning:
        return AppColors.warning(context);
      case AppToastTone.error:
        return AppColors.destructive(context);
      case AppToastTone.info:
        return AppColors.info(context);
    }
  }

  static IconData _iconForTone(AppToastTone tone) {
    switch (tone) {
      case AppToastTone.success:
        return LucideIcons.circleCheck;
      case AppToastTone.warning:
        return LucideIcons.triangleAlert;
      case AppToastTone.error:
        return LucideIcons.circleX;
      case AppToastTone.info:
        return LucideIcons.info;
    }
  }
}

class _ToastBanner extends StatelessWidget {
  final String message;
  final AppToastTone tone;
  final VoidCallback onDismiss;

  const _ToastBanner({
    required this.message,
    required this.tone,
    required this.onDismiss,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final accent = AppToast._accentForTone(context, tone);
    final icon = AppToast._iconForTone(tone);

    return Positioned(
      top: MediaQuery.paddingOf(context).top + 12,
      left: 16,
      right: 16,
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Material(
            color: cs.surfaceContainerHigh,
            elevation: 3,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: BorderSide(color: cs.outlineVariant),
            ),
            child: InkWell(
              borderRadius: BorderRadius.circular(12),
              onTap: onDismiss,
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 11,
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(icon, color: accent, size: 18),
                    const SizedBox(width: 10),
                    Flexible(
                      child: Text(
                        message,
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w500,
                          color: cs.onSurface,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Icon(LucideIcons.x, size: 14, color: cs.onSurfaceVariant),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
