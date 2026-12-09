import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';
import 'app_toast.dart';

class ServerSettingsDialog extends StatefulWidget {
  final bool isLoggedIn;
  final ValueChanged<String>? onServerChanged;

  const ServerSettingsDialog({
    super.key,
    this.isLoggedIn = false,
    this.onServerChanged,
  });

  static Future<bool?> show(
    BuildContext context, {
    bool isLoggedIn = false,
    ValueChanged<String>? onServerChanged,
  }) {
    return showDialog<bool>(
      context: context,
      barrierDismissible: true,
      builder: (context) => ServerSettingsDialog(
        isLoggedIn: isLoggedIn,
        onServerChanged: onServerChanged,
      ),
    );
  }

  @override
  State<ServerSettingsDialog> createState() => _ServerSettingsDialogState();
}

class _ServerSettingsDialogState extends State<ServerSettingsDialog> {
  final _apiService = ApiService();
  late final TextEditingController _urlController;

  bool _isTesting = false;
  bool _isSaving = false;
  String? _testResultSuccess;
  String? _testResultError;

  @override
  void initState() {
    super.initState();
    _urlController = TextEditingController(text: _apiService.baseUrl);
  }

  @override
  void dispose() {
    _urlController.dispose();
    super.dispose();
  }

  Future<void> _runConnectionTest() async {
    final rawUrl = _urlController.text.trim();
    if (rawUrl.isEmpty) {
      setState(() {
        _testResultSuccess = null;
        _testResultError = 'Please enter a server address first.';
      });
      return;
    }

    setState(() {
      _isTesting = true;
      _testResultSuccess = null;
      _testResultError = null;
    });

    try {
      final resolved = await _apiService.resolveServerUrl(rawUrl);
      if (!mounted) return;
      setState(() {
        _urlController.text = resolved.url;
        _testResultSuccess =
            'Connected to ${resolved.url} (${resolved.latency.inMilliseconds}ms)';
        _testResultError = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _testResultSuccess = null;
        _testResultError = e.toString().replaceAll('Exception: ', '');
      });
    } finally {
      if (mounted) {
        setState(() {
          _isTesting = false;
        });
      }
    }
  }

  Future<void> _handleSave() async {
    final rawUrl = _urlController.text.trim();
    if (rawUrl.isEmpty) {
      setState(() {
        _testResultError = 'Server address cannot be empty.';
      });
      return;
    }

    setState(() {
      _isSaving = true;
      _testResultSuccess = null;
      _testResultError = null;
    });
    // Saving an unreachable address is allowed (the server may be offline
    // for now); it then keeps the scheme normalizeUrl picks.
    String normalized;
    try {
      normalized = (await _apiService.resolveServerUrl(rawUrl)).url;
    } catch (_) {
      normalized = ApiService.normalizeUrl(rawUrl);
    }
    if (!mounted) return;
    setState(() {
      _urlController.text = normalized;
      _isSaving = false;
    });
    final isDifferent = normalized != _apiService.baseUrl;

    if (widget.isLoggedIn && isDifferent) {
      final confirm = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Switch Server?'),
          content: Text(ctx.l10n.t('auth.switch_server_warn')),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: Text(ctx.l10n.t('common.cancel')),
            ),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: AppColors.destructive(ctx),
                foregroundColor: Colors.white,
              ),
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(ctx.l10n.t('common.confirm')),
            ),
          ],
        ),
      );

      if (confirm != true) return;
    }

    setState(() {
      _isSaving = true;
    });

    try {
      await _apiService.setBaseUrl(normalized);
      if (widget.isLoggedIn && isDifferent) {
        await _apiService.clearAuth();
      }
      widget.onServerChanged?.call(normalized);

      if (!mounted) return;
      Navigator.pop(context, true);
      AppToast.success(context, 'Server address updated to $normalized');
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _testResultError = 'Failed to save server: $e';
        _isSaving = false;
      });
    }
  }

  void _handleReset() {
    setState(() {
      _urlController.text = _apiService.defaultBaseUrl;
      _testResultSuccess = null;
      _testResultError = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;

    return AlertDialog(
      titlePadding: const EdgeInsets.fromLTRB(22, 20, 14, 0),
      contentPadding: const EdgeInsets.fromLTRB(22, 16, 22, 8),
      actionsPadding: const EdgeInsets.fromLTRB(22, 8, 22, 18),
      title: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: cs.surfaceContainer,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(LucideIcons.server, size: 18, color: cs.onSurface),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l10n.t('auth.server_settings'),
                  style: TextStyle(
                    fontSize: 17,
                    fontWeight: FontWeight.w600,
                    color: cs.onSurface,
                  ),
                ),
                Text(
                  l10n.t('auth.server_address'),
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w400,
                    color: cs.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            onPressed: () => Navigator.pop(context, false),
            icon: Icon(LucideIcons.x, size: 18, color: cs.onSurfaceVariant),
            tooltip: l10n.t('common.close'),
          ),
        ],
      ),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 380),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                controller: _urlController,
                keyboardType: TextInputType.url,
                autocorrect: false,
                decoration: InputDecoration(
                  hintText: 'https://stationary.example.com',
                  prefixIcon: Icon(
                    LucideIcons.globe,
                    size: 16,
                    color: cs.onSurfaceVariant,
                  ),
                  suffixIcon: _urlController.text.isNotEmpty
                      ? IconButton(
                          icon: const Icon(LucideIcons.x, size: 15),
                          onPressed: () {
                            setState(() {
                              _urlController.clear();
                              _testResultSuccess = null;
                              _testResultError = null;
                            });
                          },
                        )
                      : null,
                ),
                onChanged: (_) => setState(() {
                  _testResultSuccess = null;
                  _testResultError = null;
                }),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'Default: ${_apiService.defaultBaseUrl}',
                      style: TextStyle(
                        fontSize: 11.5,
                        color: cs.onSurfaceVariant,
                      ),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  TextButton(
                    onPressed: _handleReset,
                    style: TextButton.styleFrom(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 4,
                      ),
                      minimumSize: Size.zero,
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    child: Text(
                      l10n.t('auth.use_default'),
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: AppColors.info(context),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Align(
                alignment: Alignment.centerLeft,
                child: OutlinedButton.icon(
                  onPressed: _isTesting ? null : _runConnectionTest,
                  icon: _isTesting
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(LucideIcons.activity, size: 15),
                  label: Text(
                    _isTesting
                        ? l10n.t('auth.testing')
                        : l10n.t('auth.test_connection'),
                    style: const TextStyle(fontSize: 13),
                  ),
                ),
              ),
              if (_testResultSuccess != null) ...[
                const SizedBox(height: 10),
                _FeedbackBanner(
                  color: AppColors.success(context),
                  icon: LucideIcons.circleCheck,
                  message: _testResultSuccess!,
                ),
              ],
              if (_testResultError != null) ...[
                const SizedBox(height: 10),
                _FeedbackBanner(
                  color: AppColors.destructive(context),
                  icon: LucideIcons.triangleAlert,
                  message: _testResultError!,
                ),
              ],
              if (widget.isLoggedIn) ...[
                const SizedBox(height: 12),
                _FeedbackBanner(
                  color: AppColors.warning(context),
                  icon: LucideIcons.info,
                  message: l10n.t('auth.switch_server_warn'),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _isSaving ? null : () => Navigator.pop(context, false),
          child: Text(l10n.t('common.cancel')),
        ),
        FilledButton(
          onPressed: _isSaving ? null : _handleSave,
          child: _isSaving
              ? SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: cs.onPrimary,
                  ),
                )
              : Text(l10n.t('auth.save_apply')),
        ),
      ],
    );
  }
}

class _FeedbackBanner extends StatelessWidget {
  final Color color;
  final IconData icon;
  final String message;

  const _FeedbackBanner({
    required this.color,
    required this.icon,
    required this.message,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: color.withValues(alpha: 0.28)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(icon, color: color, size: 15),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                color: color,
                fontSize: 12.5,
                fontWeight: FontWeight.w500,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
