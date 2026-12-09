import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/in_app_auth_browser.dart';
import '../widgets/server_settings_dialog.dart';

class LoginPage extends StatefulWidget {
  final VoidCallback? onLoginSuccess;

  const LoginPage({super.key, this.onLoginSuccess});

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _apiService = ApiService();

  bool _isLoading = false;
  String? _errorMessage;

  String _formatServerLabel(String url) {
    final uri = Uri.tryParse(url);
    if (uri != null && uri.host.isNotEmpty) {
      if (uri.hasPort && uri.port != 80 && uri.port != 443) {
        return '${uri.host}:${uri.port}';
      }
      return uri.host;
    }
    return url;
  }

  Future<void> _completeAuth() async {
    if (!mounted) return;
    final appState = AppScope.maybeOf(context);
    if (appState != null) {
      await appState.onAuthenticated();
    }
    widget.onLoginSuccess?.call();
  }

  Future<void> _openPkceBrowserAuth(Uri uri, {String? title}) async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      // System auth session (ASWebAuthenticationSession on iOS/macOS, Custom
      // Tabs on Android) runs in-app and shares Safari/Chrome cookies when
      // preferEphemeral is false.
      try {
        final callbackUrl = await FlutterWebAuth2.authenticate(
          url: uri.toString(),
          callbackUrlScheme: 'stationary',
          options: const FlutterWebAuth2Options(
            preferEphemeral: false,
            useWebview: false,
          ),
        );
        if (!mounted) return;
        final callbackUri = Uri.tryParse(callbackUrl);
        final err = callbackUri?.queryParameters['error'];
        if (err != null && err.isNotEmpty) {
          throw Exception(err);
        }
        final code = callbackUri?.queryParameters['code'];
        if (code != null && code.isNotEmpty) {
          await _apiService.completeSocialLogin(code);
          await _completeAuth();
        }
        return;
      } on PlatformException catch (e) {
        if (e.code == 'CANCELED' ||
            e.message?.toLowerCase().contains('canceled') == true) {
          return;
        }
        if (kDebugMode) {
          debugPrint('[FlutterWebAuth2 fallback] ${e.code}: ${e.message}');
        }
      } catch (e) {
        if (kDebugMode) {
          debugPrint('[FlutterWebAuth2 fallback] $e');
        }
      }

      if (!mounted) return;
      if (InAppAuthBrowser.isSupported) {
        final result = await InAppAuthBrowser.open(
          context,
          initialUri: uri,
          title: title,
        );
        if (!mounted || result == null || result.openedExternally) return;
        if (result.error != null) {
          throw Exception(result.error);
        }
        if (result.code != null) {
          await _apiService.completeSocialLogin(result.code!);
          await _completeAuth();
        }
        return;
      }

      if (await canLaunchUrl(uri)) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      } else {
        throw Exception('Could not launch browser for sign in.');
      }
    } catch (e) {
      if (!mounted) return;
      setState(
        () => _errorMessage = e.toString().replaceFirst('Exception: ', ''),
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _loginWithWeb({bool register = false}) async {
    final uri = _apiService.webLoginUrl(register: register);
    await _openPkceBrowserAuth(
      uri,
      title: context.l10n.t('auth.browser_auth_title'),
    );
  }

  Future<void> _loginSocial(String provider) async {
    final uri = _apiService.socialLoginUrl(provider);
    await _openPkceBrowserAuth(uri);
  }

  Future<void> _cycleLocale() async {
    final appState = AppScope.maybeOf(context);
    if (appState == null) return;
    final next = switch (appState.localeMode) {
      AppLocaleMode.system => AppLocaleMode.en,
      AppLocaleMode.en => AppLocaleMode.zh,
      AppLocaleMode.zh => AppLocaleMode.system,
    };
    await appState.setLocaleMode(next);
  }

  String _localeLabel(AppLocaleMode mode) {
    switch (mode) {
      case AppLocaleMode.system:
        return 'Auto';
      case AppLocaleMode.en:
        return 'EN';
      case AppLocaleMode.zh:
        return '中文';
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final appState = AppScope.maybeOf(context);
    final compact = AppLayout.isCompact(context);

    final utilityRow = Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        ActionChip(
          avatar: Icon(
            LucideIcons.languages,
            size: 14,
            color: cs.onSurfaceVariant,
          ),
          label: Text(
            _localeLabel(appState?.localeMode ?? AppLocaleMode.system),
            style: TextStyle(fontSize: 12, color: cs.onSurface),
          ),
          onPressed: _cycleLocale,
        ),
        ActionChip(
          avatar: Icon(
            LucideIcons.server,
            size: 14,
            color: _apiService.isCustomBaseUrl
                ? AppColors.info(context)
                : cs.onSurfaceVariant,
          ),
          label: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 160),
            child: Text(
              _formatServerLabel(_apiService.baseUrl),
              style: TextStyle(
                fontSize: 12,
                color: _apiService.isCustomBaseUrl
                    ? AppColors.info(context)
                    : cs.onSurfaceVariant,
              ),
              overflow: TextOverflow.ellipsis,
              maxLines: 1,
            ),
          ),
          onPressed: () {
            ServerSettingsDialog.show(
              context,
              onServerChanged: (_) => setState(() {}),
            );
          },
        ),
      ],
    );

    return Scaffold(
      backgroundColor: compact ? cs.surface : cs.surfaceContainerLow,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: _LoginSurface(
                framed: !compact,
                child: Padding(
                  padding: EdgeInsets.fromLTRB(
                    compact ? 4 : 28,
                    20,
                    compact ? 4 : 28,
                    28,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      utilityRow,
                      const SizedBox(height: 36),
                      Center(
                        child: Container(
                          width: 56,
                          height: 56,
                          decoration: BoxDecoration(
                            color: cs.primary,
                            borderRadius: BorderRadius.circular(15),
                          ),
                          child: Center(
                            child: Container(
                              width: 22,
                              height: 22,
                              decoration: BoxDecoration(
                                color: cs.onPrimary,
                                shape: BoxShape.circle,
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 20),
                      Text(
                        l10n.t('common.app_name'),
                        style: TextStyle(
                          fontSize: 22,
                          fontWeight: FontWeight.w700,
                          letterSpacing: -0.4,
                          color: cs.onSurface,
                        ),
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 6),
                      Text(
                        l10n.t('auth.sign_in_desc'),
                        style: TextStyle(
                          fontSize: 14,
                          color: cs.onSurfaceVariant,
                        ),
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 28),
                      if (_errorMessage != null) ...[
                        _AuthErrorBanner(message: _errorMessage!),
                        const SizedBox(height: 16),
                      ],
                      FilledButton(
                        onPressed: _isLoading
                            ? null
                            : () => _loginWithWeb(register: false),
                        style: FilledButton.styleFrom(
                          minimumSize: const Size.fromHeight(46),
                        ),
                        child: _isLoading
                            ? SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: cs.onPrimary,
                                ),
                              )
                            : Text(
                                l10n.t('auth.sign_in'),
                                style: const TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                      ),
                      const SizedBox(height: 20),
                      Row(
                        children: [
                          const Expanded(child: Divider()),
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            child: Text(
                              l10n.t('auth.or'),
                              style: TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                                color: cs.onSurfaceVariant,
                              ),
                            ),
                          ),
                          const Expanded(child: Divider()),
                        ],
                      ),
                      const SizedBox(height: 20),
                      OutlinedButton.icon(
                        onPressed: _isLoading
                            ? null
                            : () => _loginSocial('github'),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size.fromHeight(44),
                        ),
                        icon: const Icon(LucideIcons.code, size: 16),
                        label: Text(l10n.t('auth.continue_github')),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: _isLoading
                            ? null
                            : () => _loginSocial('google'),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size.fromHeight(44),
                        ),
                        icon: Icon(
                          LucideIcons.globe,
                          size: 16,
                          color: AppColors.destructive(context),
                        ),
                        label: Text(l10n.t('auth.continue_google')),
                      ),
                      const SizedBox(height: 24),
                      Wrap(
                        alignment: WrapAlignment.center,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        spacing: 4,
                        runSpacing: 4,
                        children: [
                          Text(
                            l10n.t('auth.no_account'),
                            style: TextStyle(
                              fontSize: 13,
                              color: cs.onSurfaceVariant,
                            ),
                          ),
                          TextButton(
                            onPressed: _isLoading
                                ? null
                                : () => _loginWithWeb(register: true),
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 4,
                                vertical: 2,
                              ),
                              minimumSize: Size.zero,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            child: Text(
                              l10n.t('auth.sign_up'),
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: AppColors.info(context),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _AuthErrorBanner extends StatelessWidget {
  final String message;
  const _AuthErrorBanner({required this.message});

  @override
  Widget build(BuildContext context) {
    final errColor = AppColors.destructive(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: errColor.withValues(alpha: 0.09),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: errColor.withValues(alpha: 0.28)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(LucideIcons.triangleAlert, size: 15, color: errColor),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: 13,
                color: errColor,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _LoginSurface extends StatelessWidget {
  final bool framed;
  final Widget child;

  const _LoginSurface({required this.framed, required this.child});

  @override
  Widget build(BuildContext context) =>
      framed ? Card.outlined(child: child) : child;
}
