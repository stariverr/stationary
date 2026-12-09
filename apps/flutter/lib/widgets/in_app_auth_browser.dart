import 'package:flutter/foundation.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../l10n/app_localizations.dart';

/// Result from presenting [InAppAuthBrowser] for a PKCE browser login flow.
class InAppAuthResult {
  final String? code;
  final bool openedExternally;
  final String? error;

  const InAppAuthResult({
    this.code,
    this.openedExternally = false,
    this.error,
  });
}

/// Embedded Material 3 browser sheet that keeps PKCE web and social auth inside
/// the app process and intercepts `stationary://auth?code=...` directly.
///
/// Running auth inside the app avoids bouncing to external Safari, which allows
/// containerized environments (such as LiveContainer) to receive the auth code
/// without relying on system URL scheme handoff.
class InAppAuthBrowser extends StatefulWidget {
  final Uri initialUri;
  final String? title;

  const InAppAuthBrowser({
    super.key,
    required this.initialUri,
    this.title,
  });

  static bool get isSupported =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS ||
          defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.macOS);

  static Future<InAppAuthResult?> open(
    BuildContext context, {
    required Uri initialUri,
    String? title,
  }) {
    return Navigator.of(context, rootNavigator: true).push<InAppAuthResult>(
      MaterialPageRoute<InAppAuthResult>(
        fullscreenDialog: true,
        builder: (_) => InAppAuthBrowser(
          initialUri: initialUri,
          title: title,
        ),
      ),
    );
  }

  @override
  State<InAppAuthBrowser> createState() => _InAppAuthBrowserState();
}

class _InAppAuthBrowserState extends State<InAppAuthBrowser> {
  late final WebViewController _controller;
  double _progress = 0;
  String? _pageTitle;
  String? _mainFrameError;
  bool _completed = false;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onProgress: (progress) {
            if (!mounted) return;
            setState(() => _progress = progress / 100.0);
          },
          onPageStarted: (url) {
            if (_tryConsumeCallbackUrl(url)) return;
            if (!mounted) return;
            setState(() => _mainFrameError = null);
          },
          onPageFinished: (url) async {
            if (_tryConsumeCallbackUrl(url)) return;
            final title = await _controller.getTitle();
            if (!mounted) return;
            if (title != null && title.trim().isNotEmpty) {
              setState(() => _pageTitle = title.trim());
            }
          },
          onWebResourceError: (error) {
            if (!(error.isForMainFrame ?? true)) return;
            if (!mounted) return;
            setState(() => _mainFrameError = error.description);
          },
          onNavigationRequest: (request) {
            if (_tryConsumeCallbackUrl(request.url)) {
              return NavigationDecision.prevent;
            }
            return NavigationDecision.navigate;
          },
        ),
      )
      ..loadRequest(widget.initialUri);
  }

  bool _tryConsumeCallbackUrl(String rawUrl) {
    final uri = Uri.tryParse(rawUrl);
    if (uri == null || uri.scheme.toLowerCase() != 'stationary') {
      return false;
    }
    if (_completed || !mounted) return true;
    _completed = true;
    final code = uri.queryParameters['code'];
    final error = uri.queryParameters['error'];
    Navigator.of(context).pop(
      InAppAuthResult(
        code: (code != null && code.isNotEmpty) ? code : null,
        error: (error != null && error.isNotEmpty) ? error : null,
      ),
    );
    return true;
  }

  Future<void> _openExternally() async {
    final launched = await launchUrl(
      widget.initialUri,
      mode: LaunchMode.externalApplication,
    );
    if (!mounted) return;
    if (launched && !_completed) {
      _completed = true;
      Navigator.of(context).pop(const InAppAuthResult(openedExternally: true));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final displayTitle =
        _pageTitle ?? widget.title ?? l10n.t('auth.browser_auth_title');

    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          tooltip: l10n.t('common.close'),
          icon: const Icon(LucideIcons.x, size: 20),
          onPressed: () => Navigator.of(context).pop(),
        ),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              displayTitle,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
            ),
            Text(
              widget.initialUri.host,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: l10n.t('common.refresh'),
            icon: const Icon(LucideIcons.rotateCcw, size: 18),
            onPressed: () {
              setState(() => _mainFrameError = null);
              _controller.reload();
            },
          ),
          IconButton(
            tooltip: l10n.t('auth.open_external_browser'),
            icon: const Icon(LucideIcons.externalLink, size: 18),
            onPressed: _openExternally,
          ),
        ],
        bottom: _progress > 0 && _progress < 1
            ? PreferredSize(
                preferredSize: const Size.fromHeight(2),
                child: LinearProgressIndicator(value: _progress, minHeight: 2),
              )
            : null,
      ),
      body: _mainFrameError != null
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 360),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(LucideIcons.wifiOff, size: 36, color: cs.error),
                      const SizedBox(height: 12),
                      Text(
                        _mainFrameError!,
                        textAlign: TextAlign.center,
                        style: TextStyle(color: cs.onSurface, fontSize: 14),
                      ),
                      const SizedBox(height: 16),
                      Wrap(
                        spacing: 10,
                        runSpacing: 10,
                        alignment: WrapAlignment.center,
                        children: [
                          FilledButton.icon(
                            onPressed: () {
                              setState(() => _mainFrameError = null);
                              _controller.loadRequest(widget.initialUri);
                            },
                            icon: const Icon(LucideIcons.rotateCcw, size: 16),
                            label: Text(l10n.t('common.retry')),
                          ),
                          OutlinedButton.icon(
                            onPressed: _openExternally,
                            icon: const Icon(LucideIcons.externalLink, size: 16),
                            label: Text(l10n.t('auth.open_external_browser')),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            )
          : WebViewWidget(controller: _controller),
    );
  }
}
