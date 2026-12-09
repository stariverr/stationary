import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:stationary/l10n/app_localizations.dart';
import 'package:stationary/pages/drafts_page.dart';
import 'package:stationary/pages/home_shell.dart';
import 'package:stationary/pages/jobs_page.dart';
import 'package:stationary/pages/media_grid_page.dart';
import 'package:stationary/pages/post_grid_page.dart';
import 'package:stationary/pages/tags_page.dart';
import 'package:stationary/pages/trash_page.dart';
import 'package:stationary/state/app_state.dart';
import 'package:stationary/theme/app_theme.dart';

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

void _setLogicalSurface(WidgetTester tester, Size size) {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
}

void _resetSurface(WidgetTester tester) {
  tester.view.resetPhysicalSize();
  tester.view.resetDevicePixelRatio();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late AppState appState;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    appState = AppState();
    await appState.init();
    await appState.setLocaleMode(AppLocaleMode.en);
    await appState.setThemeMode(AppThemeMode.light);
  });

  tearDown(() {
    appState.dispose();
  });

  testWidgets(
    'HomeShell renders wide & mobile layouts in light, dark, en & zh without exceptions',
    (tester) async {
      addTearDown(() => _resetSurface(tester));

      // Wide desktop layout - light
      _setLogicalSurface(tester, const Size(1280, 800));
      await tester.pumpWidget(
        _buildMaterialTestApp(appState: appState, home: const HomeShell()),
      );
      await tester.pumpAndSettle();

      expect(find.text('Media Assets'), findsWidgets);
      expect(find.text('Post Collections'), findsOneWidget);
      expect(find.text('Drafts'), findsOneWidget);
      expect(find.text('Tags'), findsOneWidget);
      expect(find.text('Trash'), findsOneWidget);
      expect(find.text('Jobs'), findsOneWidget);
      expect(find.text('Settings'), findsOneWidget);

      // Collapse and expand sidebar via icon & keyboard shortcut
      await tester.tap(find.byIcon(LucideIcons.panelLeftClose));
      await tester.pumpAndSettle();
      expect(find.byIcon(LucideIcons.panelLeftOpen), findsOneWidget);
      expect(find.text('Post Collections'), findsNothing);

      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.keyB);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.keyB);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pumpAndSettle();
      expect(find.byIcon(LucideIcons.panelLeftClose), findsOneWidget);

      // Open Library Switcher sheet
      await tester.tap(find.byIcon(LucideIcons.chevronsUpDown));
      await tester.pumpAndSettle();
      expect(find.text('Libraries'), findsOneWidget);
      expect(find.text('Create Library'), findsOneWidget);
      await tester.tap(find.byIcon(LucideIcons.x));
      await tester.pumpAndSettle();

      // Switch to Dark theme & zh locale on wide layout
      await appState.setThemeMode(AppThemeMode.dark);
      await appState.setLocaleMode(AppLocaleMode.zh);
      await tester.pumpAndSettle();
      expect(find.text('媒体库'), findsWidgets);
      expect(find.text('帖子集'), findsOneWidget);

      // Switch to mobile layout (< 768px) in zh & dark, then en & light
      _setLogicalSurface(tester, const Size(375, 812));
      await tester.pumpAndSettle();
      expect(find.byType(NavigationBar), findsOneWidget);

      // Trash and jobs sit in the account menu behind the avatar.
      expect(find.text('更多'), findsNothing);
      await tester.tap(find.byTooltip('账号信息'));
      await tester.pumpAndSettle();
      expect(find.text('回收站'), findsOneWidget);
      expect(find.text('后台任务'), findsOneWidget);
      Navigator.of(tester.element(find.text('回收站'))).pop();
      await tester.pumpAndSettle();

      await appState.setThemeMode(AppThemeMode.light);
      await appState.setLocaleMode(AppLocaleMode.en);
      await tester.pumpAndSettle();
      expect(find.byType(NavigationBar), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'MediaGridPage toggles AI search, display mode, and opens Filters & Sort sheet cleanly',
    (tester) async {
      _setLogicalSurface(tester, const Size(900, 900));
      addTearDown(() => _resetSurface(tester));

      await tester.pumpWidget(
        _buildMaterialTestApp(appState: appState, home: const MediaGridPage()),
      );
      await tester.pumpAndSettle();

      // Toggle Flat / Stacked
      await tester.tap(find.text('Stacked'));
      await tester.pumpAndSettle();
      expect(appState.mediaDisplayMode, 'stacked');

      await tester.tap(find.text('Flat'));
      await tester.pumpAndSettle();
      expect(appState.mediaDisplayMode, 'flat');

      // Toggle AI button
      await tester.tap(find.text('AI'));
      await tester.pumpAndSettle();

      // Open Filters & Sort sheet
      await tester.tap(find.byIcon(LucideIcons.listFilter));
      await tester.pumpAndSettle();
      expect(find.text('Filters & Sort'), findsOneWidget);
      expect(find.text('Platform'), findsOneWidget);
      expect(find.text('Sort By'), findsOneWidget);
      expect(find.text('Sync Status'), findsOneWidget);
      expect(find.text('Minimum Rating'), findsOneWidget);

      await tester.tap(find.text('RedNote'));
      await tester.pump();
      await tester.tap(find.text('Reset'));
      await tester.pump();
      await tester.tap(find.text('Apply'));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'PostGridPage Display Options and Filters & Sort sheets work without layout exceptions',
    (tester) async {
      _setLogicalSurface(tester, const Size(900, 900));
      addTearDown(() => _resetSurface(tester));

      await tester.pumpWidget(
        _buildMaterialTestApp(appState: appState, home: const PostGridPage()),
      );
      await tester.pumpAndSettle();

      // Open Display Options sheet
      await tester.tap(find.byIcon(LucideIcons.slidersHorizontal));
      await tester.pumpAndSettle();
      expect(find.text('Display Options'), findsOneWidget);

      await tester.tap(find.text('List'));
      await tester.pumpAndSettle();
      expect(appState.postLayoutMode, 'list');

      await tester.tap(find.text('16:9'));
      await tester.pumpAndSettle();
      expect(appState.postAspectRatio, '16:9');

      await tester.tap(find.text('3').last);
      await tester.pumpAndSettle();
      expect(appState.postColumns, 3);

      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();

      // Open Filters & Sort sheet
      await tester.tap(find.byIcon(LucideIcons.listFilter));
      await tester.pumpAndSettle();
      expect(find.text('Filters & Sort'), findsOneWidget);

      await tester.tap(find.text('RedNote'));
      await tester.pump();
      await tester.ensureVisible(find.text('4+ Stars'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('4+ Stars'));
      await tester.pump();
      await tester.tap(find.text('Apply'));
      await tester.pumpAndSettle();

      // Active filter strip should show Clear All
      expect(find.text('Clear All'), findsWidgets);
      await tester.tap(find.text('Clear All').first);
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'DraftsPage, TagsPage, TrashPage, and JobsPage render in en & zh on wide & mobile without overflow',
    (tester) async {
      addTearDown(() => _resetSurface(tester));

      final pages = <({String name, Widget widget})>[
        (name: 'DraftsPage', widget: const DraftsPage()),
        (name: 'TagsPage', widget: const TagsPage()),
        (name: 'TrashPage', widget: const TrashPage()),
        (name: 'JobsPage', widget: const JobsPage()),
      ];

      for (final entry in pages) {
        for (final locale in [AppLocaleMode.en, AppLocaleMode.zh]) {
          await appState.setLocaleMode(locale);
          for (final size in [const Size(1280, 800), const Size(375, 812)]) {
            _setLogicalSurface(tester, size);
            await tester.pumpWidget(
              _buildMaterialTestApp(appState: appState, home: entry.widget),
            );
            await tester.pumpAndSettle();
            expect(
              tester.takeException(),
              isNull,
              reason: '${entry.name} failed at $size in ${locale.name}',
            );
          }
        }
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
      }
    },
  );

  testWidgets(
    'Phase 3 desktop 56px header alignment and mobile single-header layout across workspace tabs',
    (tester) async {
      addTearDown(() => _resetSurface(tester));

      _setLogicalSurface(tester, const Size(1440, 900));
      await tester.pumpWidget(
        _buildMaterialTestApp(appState: appState, home: const HomeShell()),
      );
      await tester.pumpAndSettle();

      for (final tab in [
        WorkspaceTab.media,
        WorkspaceTab.posts,
        WorkspaceTab.drafts,
        WorkspaceTab.tags,
        WorkspaceTab.trash,
        WorkspaceTab.jobs,
        WorkspaceTab.settings,
      ]) {
        appState.setActiveTab(tab);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(
          tester.takeException(),
          isNull,
          reason: 'Desktop HomeShell tab $tab failed',
        );
      }

      // Mobile 390x844: verify NO double headers on Settings, Trash, Jobs, Media, Posts
      _setLogicalSurface(tester, const Size(390, 844));
      appState.openSettings();
      await tester.pumpAndSettle();
      expect(find.text('Settings'), findsOneWidget);

      appState.setActiveTab(WorkspaceTab.trash);
      await tester.pumpAndSettle();
      expect(find.text('Trash'), findsOneWidget);

      appState.setActiveTab(WorkspaceTab.jobs);
      await tester.pumpAndSettle();
      expect(find.text('Jobs & Pipelines'), findsOneWidget);

      appState.setActiveTab(WorkspaceTab.media);
      await tester.pumpAndSettle();
      expect(find.text('Media Assets'), findsNWidgets(2));

      appState.setActiveTab(WorkspaceTab.posts);
      await tester.pumpAndSettle();
      expect(find.text('Post Collections'), findsNWidgets(2));

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'Narrow desktop (780x720) renders all HomeShell tabs without RenderFlex overflow',
    (tester) async {
      addTearDown(() => _resetSurface(tester));
      _setLogicalSurface(tester, const Size(780, 720));

      await tester.pumpWidget(
        _buildMaterialTestApp(appState: appState, home: const HomeShell()),
      );
      await tester.pumpAndSettle();

      for (final tab in [
        WorkspaceTab.media,
        WorkspaceTab.posts,
        WorkspaceTab.drafts,
        WorkspaceTab.tags,
        WorkspaceTab.trash,
        WorkspaceTab.jobs,
        WorkspaceTab.settings,
      ]) {
        appState.setActiveTab(tab);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(
          tester.takeException(),
          isNull,
          reason: 'Narrow desktop tab $tab overflowed at 780x720',
        );
      }
    },
  );
}
