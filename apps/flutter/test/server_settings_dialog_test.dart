import 'package:flutter_test/flutter_test.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:stationary/l10n/app_localizations.dart';
import 'package:stationary/pages/login_page.dart';
import 'package:stationary/pages/settings_page.dart';
import 'package:stationary/services/api_service.dart';
import 'package:stationary/state/app_state.dart';
import 'package:stationary/theme/app_theme.dart';
import 'package:stationary/widgets/server_settings_dialog.dart';

Widget _buildMaterialTestApp({
  required AppState appState,
  required Widget home,
}) {
  return AppScope(
    state: appState,
    child: AnimatedBuilder(
      animation: appState,
      builder: (context, _) {
        final platformBrightness = MediaQuery.platformBrightnessOf(context);
        final themeMode = switch (appState.themeMode) {
          AppThemeMode.light => ThemeMode.light,
          AppThemeMode.dark => ThemeMode.dark,
          AppThemeMode.system => ThemeMode.system,
        };
        return MaterialApp(
          theme: buildMaterialTheme(AppThemeMode.light, platformBrightness),
          darkTheme: buildMaterialTheme(AppThemeMode.dark, platformBrightness),
          themeMode: themeMode,
          locale: appState.resolvedLocale,
          localizationsDelegates: const [
            ...GlobalMaterialLocalizations.delegates,
            AppLocalizations.delegate,
          ],
          supportedLocales: const [Locale('en'), Locale('zh')],
          home: home,
        );
      },
    ),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late AppState appState;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    final api = ApiService();
    await api.init();
    await api.resetBaseUrl();
    appState = AppState();
    await appState.init();
    await appState.setLocaleMode(AppLocaleMode.en);
    await appState.setThemeMode(AppThemeMode.light);
  });

  tearDown(() {
    appState.dispose();
  });

  testWidgets('ServerSettingsDialog renders and updates baseUrl', (
    tester,
  ) async {
    final api = ApiService();

    await tester.pumpWidget(
      _buildMaterialTestApp(
        appState: appState,
        home: Scaffold(
          body: Center(
            child: Builder(
              builder: (context) => FilledButton(
                onPressed: () => ServerSettingsDialog.show(context),
                child: const Text('Open Dialog'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Open Dialog'));
    await tester.pumpAndSettle();

    expect(find.text('Server Settings'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);

    await tester.enterText(
      find.byType(TextField),
      'https://stationary.my-nas.lan:9400/',
    );
    await tester.pump();

    await tester.tap(find.text('Save & Apply'));
    await tester.pumpAndSettle();

    expect(api.baseUrl, 'https://stationary.my-nas.lan:9400');
    expect(api.isCustomBaseUrl, isTrue);

    // Reopen and reset to default
    await tester.tap(find.text('Open Dialog'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Use Default'));
    await tester.pump();
    await tester.tap(find.text('Save & Apply'));
    await tester.pumpAndSettle();

    expect(api.baseUrl, api.defaultBaseUrl);

    // Let SnackBar/AppToast auto-dismiss timer finish cleanly
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
  });

  testWidgets(
    'ServerSettingsDialog warns when switching server while logged in',
    (tester) async {
      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: Scaffold(
            body: Center(
              child: Builder(
                builder: (context) => FilledButton(
                  onPressed: () =>
                      ServerSettingsDialog.show(context, isLoggedIn: true),
                  child: const Text('Open Logged-in Dialog'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Open Logged-in Dialog'));
      await tester.pumpAndSettle();

      expect(
        find.text(
          'Changing server while signed in will sign you out of the current session.',
        ),
        findsOneWidget,
      );

      await tester.enterText(
        find.byType(TextField),
        'https://other.stationary.test',
      );
      await tester.pump();
      await tester.tap(find.text('Save & Apply'));
      await tester.pumpAndSettle();

      expect(find.text('Switch Server?'), findsOneWidget);
      await tester.tap(find.text('Confirm'));
      await tester.pumpAndSettle();

      expect(ApiService().baseUrl, 'https://other.stationary.test');

      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    },
  );

  testWidgets(
    'LoginPage supports Sign In / Sign Up / Forgot Password / Server & Language',
    (tester) async {
      tester.view.physicalSize = const Size(900, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: LoginPage(onLoginSuccess: () {}),
        ),
      );
      await tester.pumpAndSettle();

      // Server indicator opens ServerSettingsDialog
      expect(find.byIcon(LucideIcons.server), findsOneWidget);
      await tester.tap(find.byType(ActionChip).last);
      await tester.pumpAndSettle();
      expect(find.text('Server Settings'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      // Switch to Sign Up via SegmentedButton
      await tester.tap(find.text('Sign Up').first);
      await tester.pumpAndSettle();
      expect(find.text('Create Account'), findsOneWidget);
      expect(find.text('Name'), findsOneWidget);

      // Enter password to verify strength meter renders
      final textFields = find.byType(TextField);
      expect(textFields, findsNWidgets(3));
      await tester.enterText(textFields.at(2), 'Str0ng!Pass123');
      await tester.pump();
      expect(find.text('Strong'), findsOneWidget);

      // Switch back to Sign In and test Forgot Password view
      await tester.tap(find.text('Sign In').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Forgot password?'));
      await tester.pumpAndSettle();
      expect(find.text('Reset Password'), findsOneWidget);
      expect(find.text('Send Reset Code'), findsOneWidget);

      await tester.tap(find.text('Back to Sign In'));
      await tester.pumpAndSettle();
      expect(find.text('Welcome Back'), findsOneWidget);

      // Language pill cycles EN -> 中文 -> Auto
      expect(find.text('EN'), findsOneWidget);
      await tester.tap(find.byType(ActionChip).first);
      await tester.pumpAndSettle();
      expect(find.text('中文'), findsOneWidget);
      expect(find.text('欢迎回来'), findsOneWidget);

      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'SettingsPage switches Language, Theme, and opens ServerSettingsDialog (wide & mobile)',
    (tester) async {
      tester.view.physicalSize = const Size(1100, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: const SettingsPage(),
        ),
      );
      await tester.pumpAndSettle();

      // Switch to Server Instance section
      await tester.tap(find.text('Server Instance'));
      await tester.pumpAndSettle();
      expect(find.text(ApiService().baseUrl), findsOneWidget);

      await tester.tap(find.text('Change'));
      await tester.pumpAndSettle();
      expect(find.text('Server Settings'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      // Switch to Appearance & toggle Dark mode
      await tester.tap(find.text('Appearance'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Dark'));
      await tester.pumpAndSettle();
      expect(appState.themeMode, AppThemeMode.dark);

      // Switch to General & switch to Chinese
      await tester.tap(find.text('General'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('简体中文'));
      await tester.pumpAndSettle();
      expect(appState.localeMode, AppLocaleMode.zh);
      expect(find.text('设置'), findsOneWidget);

      // Mobile layout
      tester.view.physicalSize = const Size(375, 812);
      await tester.pumpAndSettle();
      expect(find.text('服务器实例'), findsOneWidget);
      await tester.tap(find.text('服务器实例'));
      await tester.pumpAndSettle();
      expect(find.text(ApiService().baseUrl), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}
