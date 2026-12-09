import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/server_settings_dialog.dart';

enum _AuthView { main, verifyEmail, forgotRequest, forgotReset }

class LoginPage extends StatefulWidget {
  final VoidCallback? onLoginSuccess;

  const LoginPage({super.key, this.onLoginSuccess});

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _apiService = ApiService();

  _AuthView _view = _AuthView.main;
  bool _isLogin = true;
  bool _isLoading = false;
  bool _showPassword = false;
  bool _showResetPassword = false;
  String? _errorMessage;

  final _nameController = TextEditingController();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _otpController = TextEditingController();
  final _resetPasswordController = TextEditingController();

  int _resendCooldown = 0;
  Timer? _cooldownTimer;

  @override
  void dispose() {
    _cooldownTimer?.cancel();
    _nameController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    _otpController.dispose();
    _resetPasswordController.dispose();
    super.dispose();
  }

  void _startCooldown() {
    _cooldownTimer?.cancel();
    setState(() => _resendCooldown = 60);
    _cooldownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (_resendCooldown <= 1) {
        timer.cancel();
        setState(() => _resendCooldown = 0);
      } else {
        setState(() => _resendCooldown--);
      }
    });
  }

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

  _PasswordStrength _evaluatePasswordStrength(String password) {
    if (password.isEmpty) {
      return const _PasswordStrength(0, 'none');
    }
    final isAscii = RegExp(r'^[\x20-\x7E]*$').hasMatch(password);
    if (!isAscii) {
      return const _PasswordStrength(0, 'invalid');
    }
    if (password.length < 8) {
      return const _PasswordStrength(1, 'too_short');
    }
    if (password.length > 20) {
      return const _PasswordStrength(1, 'too_long');
    }
    var variety = 0;
    if (RegExp(r'[a-z]').hasMatch(password)) variety++;
    if (RegExp(r'[A-Z]').hasMatch(password)) variety++;
    if (RegExp(r'[0-9]').hasMatch(password)) variety++;
    if (RegExp(r'[^a-zA-Z0-9]').hasMatch(password)) variety++;

    if (password.length >= 12 && variety >= 3) {
      return const _PasswordStrength(4, 'strong');
    }
    if (variety >= 3 || (password.length >= 10 && variety >= 2)) {
      return const _PasswordStrength(3, 'good');
    }
    if (variety >= 2) {
      return const _PasswordStrength(2, 'fair');
    }
    return const _PasswordStrength(1, 'weak');
  }

  Future<void> _completeAuth() async {
    final appState = AppScope.maybeOf(context);
    if (appState != null) {
      await appState.onAuthenticated();
    }
    widget.onLoginSuccess?.call();
  }

  Future<void> _submitAuth() async {
    final l10n = context.l10n;
    final email = _emailController.text.trim();
    final password = _passwordController.text;
    final name = _nameController.text.trim();

    if (email.isEmpty || password.isEmpty || (!_isLogin && name.isEmpty)) {
      setState(() => _errorMessage = l10n.t('auth.fill_all_fields'));
      return;
    }

    if (!_isLogin) {
      final strength = _evaluatePasswordStrength(password);
      if (strength.key == 'invalid') {
        setState(() => _errorMessage = l10n.t('auth.strength_invalid'));
        return;
      }
      if (strength.key == 'too_short') {
        setState(() => _errorMessage = l10n.t('auth.strength_too_short'));
        return;
      }
      if (strength.key == 'too_long') {
        setState(() => _errorMessage = l10n.t('auth.strength_too_long'));
        return;
      }
    }

    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      if (_isLogin) {
        await _apiService.login(email, password);
        await _completeAuth();
      } else {
        final signedIn = await _apiService.signUp(email, password, name);
        if (signedIn) {
          await _completeAuth();
        } else {
          if (!mounted) return;
          _otpController.clear();
          setState(() {
            _view = _AuthView.verifyEmail;
          });
          _startCooldown();
        }
      }
    } catch (e) {
      final msg = e.toString().replaceFirst('Exception: ', '');
      final lower = msg.toLowerCase();
      if (_isLogin &&
          (lower.contains('email_not_verified') ||
              lower.contains('not verified') ||
              lower.contains('verify your email'))) {
        try {
          await _apiService.sendVerificationOtp(email);
        } catch (_) {}
        if (!mounted) return;
        _otpController.clear();
        setState(() {
          _errorMessage = null;
          _view = _AuthView.verifyEmail;
        });
        _startCooldown();
      } else {
        if (!mounted) return;
        setState(() => _errorMessage = msg);
      }
    } finally {
      if (mounted) {
        setState(() => _isLoading = false);
      }
    }
  }

  Future<void> _submitVerifyEmail() async {
    final email = _emailController.text.trim();
    final otp = _otpController.text.trim();
    if (otp.isEmpty) {
      setState(() => _errorMessage = context.l10n.t('auth.fill_all_fields'));
      return;
    }
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      final signedIn = await _apiService.verifyEmail(email, otp);
      if (signedIn) {
        await _completeAuth();
      } else {
        if (!mounted) return;
        AppToast.success(context, context.l10n.t('auth.verify_email_title'));
        setState(() {
          _isLogin = true;
          _view = _AuthView.main;
        });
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

  Future<void> _resendVerificationOtp() async {
    if (_resendCooldown > 0 || _isLoading) return;
    final email = _emailController.text.trim();
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      await _apiService.sendVerificationOtp(email);
      if (!mounted) return;
      _startCooldown();
    } catch (e) {
      if (!mounted) return;
      setState(
        () => _errorMessage = e.toString().replaceFirst('Exception: ', ''),
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _submitForgotRequest() async {
    final email = _emailController.text.trim();
    if (email.isEmpty) {
      setState(() => _errorMessage = context.l10n.t('auth.fill_all_fields'));
      return;
    }
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      await _apiService.requestPasswordReset(email);
      if (!mounted) return;
      _otpController.clear();
      _resetPasswordController.clear();
      setState(() => _view = _AuthView.forgotReset);
    } catch (e) {
      if (!mounted) return;
      setState(
        () => _errorMessage = e.toString().replaceFirst('Exception: ', ''),
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _submitResetPassword() async {
    final l10n = context.l10n;
    final email = _emailController.text.trim();
    final otp = _otpController.text.trim();
    final newPassword = _resetPasswordController.text;

    if (otp.isEmpty || newPassword.isEmpty) {
      setState(() => _errorMessage = l10n.t('auth.fill_all_fields'));
      return;
    }
    final strength = _evaluatePasswordStrength(newPassword);
    if (strength.key == 'invalid') {
      setState(() => _errorMessage = l10n.t('auth.strength_invalid'));
      return;
    }
    if (strength.key == 'too_short') {
      setState(() => _errorMessage = l10n.t('auth.strength_too_short'));
      return;
    }
    if (strength.key == 'too_long') {
      setState(() => _errorMessage = l10n.t('auth.strength_too_long'));
      return;
    }

    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      await _apiService.resetPassword(email, otp, newPassword);
      if (!mounted) return;
      AppToast.success(context, l10n.t('auth.reset_success'));
      setState(() {
        _isLogin = true;
        _view = _AuthView.main;
      });
    } catch (e) {
      if (!mounted) return;
      setState(
        () => _errorMessage = e.toString().replaceFirst('Exception: ', ''),
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _loginSocial(String provider) async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      final uri = _apiService.socialLoginUrl(provider);
      if (await canLaunchUrl(uri)) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      } else {
        throw Exception('Could not launch browser for social sign in.');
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
            constraints: const BoxConstraints(maxWidth: 140),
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
      backgroundColor: cs.surfaceContainerLow,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Card.outlined(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(26, 20, 26, 26),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      utilityRow,
                      const SizedBox(height: 18),
                      Center(
                        child: Container(
                          width: 52,
                          height: 52,
                          decoration: BoxDecoration(
                            color: cs.primary,
                            borderRadius: BorderRadius.circular(14),
                          ),
                          child: Center(
                            child: Container(
                              width: 20,
                              height: 20,
                              decoration: BoxDecoration(
                                color: cs.onPrimary,
                                shape: BoxShape.circle,
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      if (_view == _AuthView.main)
                        _buildMainAuth(context, l10n)
                      else if (_view == _AuthView.verifyEmail)
                        _buildVerifyEmail(context, l10n)
                      else if (_view == _AuthView.forgotRequest)
                        _buildForgotRequest(context, l10n)
                      else
                        _buildForgotReset(context, l10n),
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

  Widget _buildMainAuth(BuildContext context, AppLocalizations l10n) {
    final cs = Theme.of(context).colorScheme;
    final strength = _evaluatePasswordStrength(_passwordController.text);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          _isLogin ? l10n.t('auth.welcome_back') : l10n.t('auth.create_account'),
          style: TextStyle(
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.4,
            color: cs.onSurface,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 5),
        Text(
          _isLogin ? l10n.t('auth.sign_in_desc') : l10n.t('auth.sign_up_desc'),
          style: TextStyle(fontSize: 13.5, color: cs.onSurfaceVariant),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 20),
        SegmentedButton<bool>(
          showSelectedIcon: false,
          segments: [
            ButtonSegment<bool>(
              value: true,
              label: Text(l10n.t('auth.sign_in')),
            ),
            ButtonSegment<bool>(
              value: false,
              label: Text(l10n.t('auth.sign_up')),
            ),
          ],
          selected: {_isLogin},
          onSelectionChanged: (selected) {
            if (selected.isEmpty) return;
            setState(() {
              _isLogin = selected.first;
              _errorMessage = null;
            });
          },
        ),
        const SizedBox(height: 20),
        if (_errorMessage != null) ...[
          _AuthErrorBanner(message: _errorMessage!),
          const SizedBox(height: 14),
        ],
        if (!_isLogin) ...[
          TextField(
            controller: _nameController,
            textInputAction: TextInputAction.next,
            decoration: InputDecoration(
              labelText: l10n.t('auth.name_label'),
              hintText: l10n.t('auth.name_placeholder'),
              prefixIcon: const Icon(LucideIcons.user, size: 16),
            ),
          ),
          const SizedBox(height: 14),
        ],
        TextField(
          controller: _emailController,
          keyboardType: TextInputType.emailAddress,
          textInputAction: TextInputAction.next,
          autocorrect: false,
          decoration: InputDecoration(
            labelText: l10n.t('auth.email_label'),
            hintText: l10n.t('auth.email_placeholder'),
            prefixIcon: const Icon(LucideIcons.mail, size: 16),
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _passwordController,
          obscureText: !_showPassword,
          textInputAction: TextInputAction.done,
          autocorrect: false,
          onSubmitted: (_) => _submitAuth(),
          onChanged: _isLogin ? null : (_) => setState(() {}),
          decoration: InputDecoration(
            labelText: l10n.t('auth.password_label'),
            hintText: l10n.t('auth.password_placeholder'),
            prefixIcon: const Icon(LucideIcons.lock, size: 16),
            suffixIcon: IconButton(
              onPressed: () => setState(() => _showPassword = !_showPassword),
              icon: Icon(
                _showPassword ? LucideIcons.eyeOff : LucideIcons.eye,
                size: 16,
              ),
            ),
          ),
        ),
        if (_isLogin) ...[
          const SizedBox(height: 6),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: () {
                setState(() {
                  _errorMessage = null;
                  _view = _AuthView.forgotRequest;
                });
              },
              style: TextButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: Text(
                l10n.t('auth.forgot_password'),
                style: TextStyle(
                  fontSize: 12.5,
                  color: AppColors.info(context),
                ),
              ),
            ),
          ),
        ],
        if (!_isLogin && _passwordController.text.isNotEmpty) ...[
          const SizedBox(height: 8),
          _PasswordStrengthMeter(strength: strength),
        ],
        const SizedBox(height: 18),
        FilledButton(
          onPressed: _isLoading ? null : _submitAuth,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(44)),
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
                  _isLogin ? l10n.t('auth.sign_in') : l10n.t('auth.sign_up'),
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
        ),
        const SizedBox(height: 18),
        Row(
          children: [
            const Expanded(child: Divider()),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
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
        const SizedBox(height: 16),
        OutlinedButton.icon(
          onPressed: _isLoading ? null : () => _loginSocial('github'),
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(42),
          ),
          icon: const Icon(LucideIcons.code, size: 16),
          label: Text(l10n.t('auth.continue_github')),
        ),
        const SizedBox(height: 10),
        OutlinedButton.icon(
          onPressed: _isLoading ? null : () => _loginSocial('google'),
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(42),
          ),
          icon: Icon(
            LucideIcons.globe,
            size: 16,
            color: AppColors.destructive(context),
          ),
          label: Text(l10n.t('auth.continue_google')),
        ),
        const SizedBox(height: 16),
        Wrap(
          alignment: WrapAlignment.center,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 4,
          runSpacing: 4,
          children: [
            Text(
              _isLogin
                  ? l10n.t('auth.no_account')
                  : l10n.t('auth.have_account'),
              style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
            ),
            TextButton(
              onPressed: () {
                setState(() {
                  _isLogin = !_isLogin;
                  _errorMessage = null;
                });
              },
              style: TextButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: Text(
                _isLogin ? l10n.t('auth.sign_up') : l10n.t('auth.sign_in'),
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
    );
  }

  Widget _buildVerifyEmail(BuildContext context, AppLocalizations l10n) {
    final cs = Theme.of(context).colorScheme;
    final email = _emailController.text.trim();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          l10n.t('auth.verify_email_title'),
          style: TextStyle(
            fontSize: 21,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.3,
            color: cs.onSurface,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 6),
        Text(
          l10n.t('auth.verify_email_desc', {'email': email}),
          style: TextStyle(fontSize: 13.5, color: cs.onSurfaceVariant),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 20),
        if (_errorMessage != null) ...[
          _AuthErrorBanner(message: _errorMessage!),
          const SizedBox(height: 14),
        ],
        TextField(
          controller: _otpController,
          maxLength: 6,
          keyboardType: TextInputType.number,
          textAlign: TextAlign.center,
          style: const TextStyle(
            fontSize: 22,
            letterSpacing: 8,
            fontWeight: FontWeight.w600,
            fontFeatures: [FontFeature.tabularFigures()],
          ),
          decoration: InputDecoration(
            labelText: l10n.t('auth.verification_code'),
            hintText: '123456',
            counterText: '',
          ),
          onSubmitted: (_) => _submitVerifyEmail(),
        ),
        const SizedBox(height: 18),
        FilledButton(
          onPressed: _isLoading ? null : _submitVerifyEmail,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(44)),
          child: _isLoading
              ? SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: cs.onPrimary,
                  ),
                )
              : Text(l10n.t('auth.confirm_code')),
        ),
        const SizedBox(height: 10),
        TextButton(
          onPressed: (_resendCooldown > 0 || _isLoading)
              ? null
              : _resendVerificationOtp,
          child: Text(
            _resendCooldown > 0
                ? l10n.t('auth.resend_cooldown', {'seconds': _resendCooldown})
                : l10n.t('auth.resend_code'),
            style: const TextStyle(
              fontFeatures: [FontFeature.tabularFigures()],
            ),
          ),
        ),
        TextButton(
          onPressed: () {
            setState(() {
              _errorMessage = null;
              _view = _AuthView.main;
            });
          },
          child: Text(l10n.t('auth.back_to_login')),
        ),
      ],
    );
  }

  Widget _buildForgotRequest(BuildContext context, AppLocalizations l10n) {
    final cs = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          l10n.t('auth.reset_password_title'),
          style: TextStyle(
            fontSize: 21,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.3,
            color: cs.onSurface,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 6),
        Text(
          l10n.t('auth.reset_password_desc'),
          style: TextStyle(fontSize: 13.5, color: cs.onSurfaceVariant),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 20),
        if (_errorMessage != null) ...[
          _AuthErrorBanner(message: _errorMessage!),
          const SizedBox(height: 14),
        ],
        TextField(
          controller: _emailController,
          keyboardType: TextInputType.emailAddress,
          autocorrect: false,
          decoration: InputDecoration(
            labelText: l10n.t('auth.email_label'),
            hintText: l10n.t('auth.email_placeholder'),
            prefixIcon: const Icon(LucideIcons.mail, size: 16),
          ),
          onSubmitted: (_) => _submitForgotRequest(),
        ),
        const SizedBox(height: 18),
        FilledButton(
          onPressed: _isLoading ? null : _submitForgotRequest,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(44)),
          child: _isLoading
              ? SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: cs.onPrimary,
                  ),
                )
              : Text(l10n.t('auth.send_reset_code')),
        ),
        const SizedBox(height: 10),
        TextButton(
          onPressed: () {
            setState(() {
              _errorMessage = null;
              _view = _AuthView.main;
            });
          },
          child: Text(l10n.t('auth.back_to_login')),
        ),
      ],
    );
  }

  Widget _buildForgotReset(BuildContext context, AppLocalizations l10n) {
    final cs = Theme.of(context).colorScheme;
    final strength = _evaluatePasswordStrength(_resetPasswordController.text);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          l10n.t('auth.set_new_password'),
          style: TextStyle(
            fontSize: 21,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.3,
            color: cs.onSurface,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 6),
        Text(
          _emailController.text.trim(),
          style: TextStyle(fontSize: 13.5, color: cs.onSurfaceVariant),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 20),
        if (_errorMessage != null) ...[
          _AuthErrorBanner(message: _errorMessage!),
          const SizedBox(height: 14),
        ],
        TextField(
          controller: _otpController,
          maxLength: 6,
          keyboardType: TextInputType.number,
          textAlign: TextAlign.center,
          style: const TextStyle(
            fontSize: 20,
            letterSpacing: 6,
            fontWeight: FontWeight.w600,
            fontFeatures: [FontFeature.tabularFigures()],
          ),
          decoration: InputDecoration(
            labelText: l10n.t('auth.verification_code'),
            hintText: '123456',
            counterText: '',
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _resetPasswordController,
          obscureText: !_showResetPassword,
          autocorrect: false,
          onChanged: (_) => setState(() {}),
          onSubmitted: (_) => _submitResetPassword(),
          decoration: InputDecoration(
            labelText: l10n.t('auth.new_password'),
            hintText: l10n.t('auth.password_placeholder'),
            prefixIcon: const Icon(LucideIcons.lock, size: 16),
            suffixIcon: IconButton(
              onPressed: () =>
                  setState(() => _showResetPassword = !_showResetPassword),
              icon: Icon(
                _showResetPassword ? LucideIcons.eyeOff : LucideIcons.eye,
                size: 16,
              ),
            ),
          ),
        ),
        if (_resetPasswordController.text.isNotEmpty) ...[
          const SizedBox(height: 8),
          _PasswordStrengthMeter(strength: strength),
        ],
        const SizedBox(height: 18),
        FilledButton(
          onPressed: _isLoading ? null : _submitResetPassword,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(44)),
          child: _isLoading
              ? SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: cs.onPrimary,
                  ),
                )
              : Text(l10n.t('auth.update_password')),
        ),
        const SizedBox(height: 10),
        TextButton(
          onPressed: () {
            setState(() {
              _errorMessage = null;
              _view = _AuthView.forgotRequest;
            });
          },
          child: Text(l10n.t('auth.back_to_login')),
        ),
      ],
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

class _PasswordStrength {
  final int score; // 0..4
  final String key;
  const _PasswordStrength(this.score, this.key);
}

class _PasswordStrengthMeter extends StatelessWidget {
  final _PasswordStrength strength;
  const _PasswordStrengthMeter({required this.strength});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final Color activeColor;
    switch (strength.score) {
      case 4:
        activeColor = AppColors.success(context);
      case 3:
        activeColor = AppColors.info(context);
      case 2:
        activeColor = AppColors.warning(context);
      default:
        activeColor = AppColors.destructive(context);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(99),
          child: LinearProgressIndicator(
            value: (strength.score / 4.0).clamp(0.05, 1.0),
            minHeight: 4,
            backgroundColor: Theme.of(context).colorScheme.surfaceContainerHigh,
            valueColor: AlwaysStoppedAnimation<Color>(activeColor),
          ),
        ),
        const SizedBox(height: 4),
        Text(
          l10n.t('auth.strength_${strength.key}'),
          style: TextStyle(
            fontSize: 11.5,
            color: activeColor,
            fontWeight: FontWeight.w500,
          ),
        ),
      ],
    );
  }
}
