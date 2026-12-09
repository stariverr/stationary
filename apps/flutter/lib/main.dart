import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'l10n/app_localizations.dart';
import 'pages/home_shell.dart';
import 'pages/login_page.dart';
import 'platform/window_chrome.dart';
import 'services/api_service.dart';
import 'state/app_state.dart';
import 'theme/app_theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  final appState = AppState();
  await Future.wait([appState.init(), WindowChrome.instance.init()]);

  runApp(MainApp(appState: appState));
}

class MainApp extends StatefulWidget {
  final AppState appState;

  const MainApp({super.key, required this.appState});

  @override
  State<MainApp> createState() => _MainAppState();
}

class _MainAppState extends State<MainApp> {
  final _apiService = ApiService();
  final _appLinks = AppLinks();
  StreamSubscription<Uri>? _linkSubscription;

  @override
  void initState() {
    super.initState();
    _initDeepLinkListener();
  }

  @override
  void dispose() {
    _linkSubscription?.cancel();
    super.dispose();
  }

  void _initDeepLinkListener() {
    _linkSubscription = _appLinks.uriLinkStream.listen(
      (uri) async {
        debugPrint('[Deep Link Received] ${uri.scheme}://${uri.host}');
        if (uri.scheme == 'stationary' && uri.host == 'auth') {
          final code = uri.queryParameters['code'];
          if (code == null || code.isEmpty) return;
          try {
            await _apiService.completeSocialLogin(code);
          } catch (e) {
            debugPrint('[Social Sign-In Error] $e');
            return;
          }
          if (!mounted) return;
          await widget.appState.onAuthenticated();
        }
      },
      onError: (err) {
        debugPrint('[Deep Link Error] $err');
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    return AppScope(
      state: widget.appState,
      child: AnimatedBuilder(
        animation: widget.appState,
        builder: (context, _) {
          final platformBrightness = MediaQuery.platformBrightnessOf(context);
          final themeMode = switch (widget.appState.themeMode) {
            AppThemeMode.light => ThemeMode.light,
            AppThemeMode.dark => ThemeMode.dark,
            AppThemeMode.system => ThemeMode.system,
          };

          return MaterialApp(
            debugShowCheckedModeBanner: false,
            title: 'Stationary',
            theme: buildMaterialTheme(AppThemeMode.light, platformBrightness),
            darkTheme: buildMaterialTheme(
              AppThemeMode.dark,
              platformBrightness,
            ),
            themeMode: themeMode,
            locale: widget.appState.resolvedLocale,
            localizationsDelegates: const [
              ...GlobalMaterialLocalizations.delegates,
              AppLocalizations.delegate,
            ],
            supportedLocales: const [Locale('en'), Locale('zh')],
            // Status bar icons follow the theme; full-screen media sets its
            // own over this.
            builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
              value: Theme.of(context).brightness == Brightness.dark
                  ? SystemUiOverlayStyle.light
                  : SystemUiOverlayStyle.dark,
              child: WindowChromeScope(child: child ?? const SizedBox.shrink()),
            ),
            home: widget.appState.isInitializing
                ? const Scaffold(
                    body: Center(child: CircularProgressIndicator()),
                  )
                : widget.appState.isAuthenticated
                ? const HomeShell()
                : const LoginPage(),
          );
        },
      ),
    );
  }
}
