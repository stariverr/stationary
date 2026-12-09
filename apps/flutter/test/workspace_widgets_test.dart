import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:stationary/l10n/app_localizations.dart';
import 'package:stationary/models.dart';
import 'package:stationary/pages/jobs_page.dart';
import 'package:stationary/pages/media_lightbox.dart';
import 'package:stationary/pages/post_detail_page.dart';
import 'package:stationary/pages/settings_page.dart';
import 'package:stationary/pages/trash_page.dart';
import 'package:stationary/state/app_state.dart';
import 'package:stationary/theme/app_theme.dart';
import 'package:stationary/widgets/batch_actions_bar.dart';
import 'package:stationary/widgets/create_sheets.dart';
import 'package:stationary/widgets/list_end_footer.dart';
import 'package:stationary/widgets/media_card.dart';
import 'package:stationary/widgets/media_inspector.dart';
import 'package:stationary/widgets/post_card.dart';
import 'package:stationary/widgets/premium_video_player.dart';
import 'package:stationary/widgets/shared_components.dart';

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
    PostDetailPage.detailCache.clear();
  });

  tearDown(() {
    appState.dispose();
  });

  testWidgets('TrashPage and JobsPage render in en & zh on wide & mobile', (
    tester,
  ) async {
    addTearDown(() => _resetSurface(tester));

    for (final entry in <({String name, Widget widget})>[
      (name: 'TrashPage', widget: const TrashPage()),
      (name: 'JobsPage', widget: const JobsPage()),
    ]) {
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
  });

  testWidgets(
    'RatingControl, NotesPanel, TagEditor, and SourceErrorNote render cleanly',
    (tester) async {
      _setLogicalSurface(tester, const Size(480, 900));
      addTearDown(() => _resetSurface(tester));

      int? rating = 2;
      final tags = <String>['nature'];
      final availableTags = [
        TagItem(id: 't1', name: 'nature', postCount: 4, status: 'ACTIVE'),
        TagItem(
          id: 't2',
          name: 'cityscape',
          color: '#3b82f6',
          postCount: 2,
          status: 'ACTIVE',
        ),
      ];

      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: Scaffold(
            body: SafeArea(
              child: StatefulBuilder(
                builder: (context, setState) {
                  return SingleChildScrollView(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        RatingControl(
                          value: rating,
                          onChanged: (next) => setState(() => rating = next),
                        ),
                        const SizedBox(height: 12),
                        TagEditor(
                          tags: tags,
                          availableTags: availableTags,
                          onAddTag: (t) => setState(() => tags.add(t)),
                          onRemoveTag: (t) => setState(() => tags.remove(t)),
                        ),
                        const SizedBox(height: 12),
                        const SourceErrorNote(
                          status: 'FAILED',
                          errorKind: 'NETWORK',
                        ),
                        const SizedBox(height: 8),
                        const SourceErrorNote(
                          status: 'FAILED',
                          errorKind: 'KIND_MISMATCH',
                          declaredKind: 'VIDEO',
                          compact: true,
                        ),
                        const SizedBox(height: 8),
                        const SourceErrorNote(
                          status: 'COMPLETED',
                          errorKind: null,
                        ),
                        const SizedBox(height: 12),
                        const NotesPanel(targetType: 'post', targetId: 'p1'),
                      ],
                    ),
                  );
                },
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Tap 4th star -> rating becomes 4
      final stars = find.byIcon(Icons.star_outline_rounded);
      expect(stars, findsNWidgets(3));
      await tester.tap(stars.at(1));
      await tester.pump();
      expect(rating, 4);

      expect(find.textContaining('Failed'), findsWidgets);

      // Open TagEditor sheet and add 'cityscape'
      await tester.tap(find.text('Add Tag'));
      await tester.pumpAndSettle();
      expect(find.text('#cityscape'), findsOneWidget);
      await tester.tap(find.text('#cityscape'));
      await tester.pumpAndSettle();
      expect(tags, contains('cityscape'));

      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'Cross-file sheets CreatePostSheet, CreateMediaSheet, MediaEditorSheet open cleanly',
    (tester) async {
      _setLogicalSurface(tester, const Size(900, 900));
      addTearDown(() => _resetSurface(tester));

      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: Scaffold(
            body: Center(
              child: Builder(
                builder: (context) => Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    FilledButton(
                      onPressed: () => CreatePostSheet.show(context),
                      child: const Text('Open CreatePost'),
                    ),
                    FilledButton(
                      onPressed: () =>
                          CreateMediaSheet.show(context, libraryId: 'lib-1'),
                      child: const Text('Open CreateMedia'),
                    ),
                    FilledButton(
                      onPressed: () =>
                          MediaEditorSheet.show(context, mediaId: 'm-1'),
                      child: const Text('Open MediaEditor'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Open CreatePost'));
      await tester.pumpAndSettle();
      expect(find.text('Create Post'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Open CreateMedia'));
      await tester.pumpAndSettle();
      expect(find.text('Upload Media'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Open MediaEditor'));
      await tester.pumpAndSettle();
      expect(find.text('Files & Tracks'), findsOneWidget);
      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'PostDetailPage and MediaLightbox render desktop and mobile layouts cleanly',
    (tester) async {
      addTearDown(() => _resetSurface(tester));

      final samplePost = Post(
        id: 'p-1',
        libraryId: 'lib-1',
        eid: 'eid-1',
        source: 'INTERNAL',
        type: 'TEXT',
        title: 'Sample Text Post',
        description: 'A long enough body for reading layout verification.',
        tags: const ['design', 'flutter'],
        rating: 4,
        mediaCount: 0,
        media: const [],
      );

      _setLogicalSurface(tester, const Size(1200, 800));
      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: PostDetailPage(postId: 'p-1', initialPost: samplePost),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Sample Text Post'), findsWidgets);

      _setLogicalSurface(tester, const Size(375, 812));
      await tester.pumpAndSettle();
      expect(find.text('Sample Text Post'), findsWidgets);

      final sampleMedia = Media(
        id: 'm-1',
        source: 'INTERNAL',
        title: 'Sample Audio',
        type: 'AUDIO',
        sortOrder: 0,
        previews: const MediaPreviews(),
        rating: 5,
      );
      _setLogicalSurface(tester, const Size(1200, 800));
      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: MediaLightbox(mediaList: [sampleMedia], initialIndex: 0),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'MediaCard, PostCard, BatchActionsBar, and SettingsPage sections render without layout exceptions',
    (tester) async {
      addTearDown(() => _resetSurface(tester));

      final mediaItem = MediaListItem(
        id: 'ml-1',
        source: 'BILIBILI',
        title: 'Clip Title',
        type: 'VIDEO',
        duration: 18.0,
        syncStatus: 'FAILED',
        errorKind: 'NETWORK',
        rating: 4,
        mediaCount: 2,
        matchedDetails: MatchedDetails(
          keyword: const {'title': 'Clip'},
          textSemanticDistance: 0.2,
          visualSemanticScene: 'city',
        ),
      );

      final postGridItem = PostListItem(
        id: 'pl-1',
        eid: 'eid-1',
        source: 'XHS',
        type: 'MULTI_MEDIA',
        title: 'Sample Post Card',
        description: 'Some description text',
        authorName: 'Author',
        tags: const ['design', 'ui'],
        rating: 5,
        media: const [],
        syncStatus: 'FAILED',
        errorKind: 'NETWORK',
      );

      final postTextItem = PostListItem(
        id: 'pl-2',
        eid: 'eid-2',
        source: 'X',
        type: 'TEXT',
        title: 'Thought Quote',
        description: 'A text-only post card rendered cleanly in Material 3.',
        tags: const ['notes'],
        media: const [],
      );

      for (final size in [const Size(1280, 800), const Size(375, 812)]) {
        _setLogicalSurface(tester, size);
        await tester.pumpWidget(
          _buildMaterialTestApp(
            appState: appState,
            home: Scaffold(
              body: SafeArea(
                child: Column(
                  children: [
                    Expanded(
                      child: SingleChildScrollView(
                        padding: const EdgeInsets.all(12),
                        child: Column(
                          children: [
                            SizedBox(
                              width: 220,
                              height: 280,
                              child: MediaCard(
                                media: mediaItem,
                                isChecked: true,
                                canMove: true,
                                showCheckbox: true,
                                onToggleChecked: (_) {},
                                onTap: () {},
                                onEdit: () {},
                                onMutated: () {},
                              ),
                            ),
                            const SizedBox(height: 12),
                            SizedBox(
                              width: 240,
                              height: 320,
                              child: PostCard(
                                post: postGridItem,
                                layoutMode: 'grid',
                                aspectRatioKey: '3:4',
                                isChecked: false,
                                showCheckbox: true,
                                onToggleChecked: (_) {},
                                onTap: () {},
                                onMutated: () {},
                              ),
                            ),
                            const SizedBox(height: 12),
                            PostCard(
                              post: postTextItem,
                              layoutMode: 'list',
                              aspectRatioKey: '3:4',
                              isChecked: false,
                              showCheckbox: false,
                              onToggleChecked: (_) {},
                              onTap: () {},
                              onMutated: () {},
                            ),
                          ],
                        ),
                      ),
                    ),
                    BatchActionsBar(
                      mediaIds: const ['ml-1'],
                      media: [mediaItem],
                      allVisibleSelected: true,
                      canSelectVisible: true,
                      onToggleVisible: () {},
                      onMoved: () {},
                      onCancel: () {},
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(
          tester.takeException(),
          isNull,
          reason: 'Cards / BatchActionsBar failed at $size',
        );
      }

      _setLogicalSurface(tester, const Size(1100, 800));
      await tester.pumpWidget(
        _buildMaterialTestApp(appState: appState, home: const SettingsPage()),
      );
      await tester.pumpAndSettle();
      for (final label in [
        'Account',
        'API Keys',
        'Library Configuration',
        'AI Services',
      ]) {
        await tester.tap(find.text(label).last);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(
          tester.takeException(),
          isNull,
          reason: 'SettingsPage section $label threw exception',
        );
      }

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );

  testWidgets(
    'MediaLightbox video without playback does not mount image viewer, hides duplicate info button, and ListPager switches pages',
    (tester) async {
      addTearDown(() => _resetSurface(tester));
      _setLogicalSurface(tester, const Size(1280, 820));

      final videoWithoutPlayback = Media(
        id: 'vid-no-playback',
        title: 'Swiped Video',
        type: 'VIDEO',
        sortOrder: 0,
        url: '/api/internal/media/raw.mp4',
        previews: const MediaPreviews(),
      );
      final videoWithPlayback = Media(
        id: 'vid-with-playback',
        title: 'Played Video',
        type: 'VIDEO',
        sortOrder: 1,
        previews: const MediaPreviews(),
        playback: MediaPlayback(
          directUrl: 'http://127.0.0.1:9/video.mp4',
          directMimeType: 'video/mp4',
          audioTracks: const [],
          captions: const [],
          lyrics: const [],
        ),
      );
      final imageSibling = Media(
        id: 'img-sib',
        title: 'Sibling Image',
        type: 'IMAGE',
        sortOrder: 2,
        previews: const MediaPreviews(),
      );

      // 1. Video lacking playback uses poster/retry placeholder instead of LightboxImage.
      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: MediaLightbox(
            key: const ValueKey('lightbox-no-playback'),
            mediaList: [videoWithoutPlayback, imageSibling],
            initialIndex: 0,
            stackedMode: true,
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      expect(find.byType(LightboxImage), findsNothing);
      expect(tester.takeException(), isNull);

      // 2. Stacked video with playback renders filmstrip and omits duplicate info button in controls.
      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: MediaLightbox(
            key: const ValueKey('lightbox-with-playback'),
            mediaList: [videoWithPlayback, imageSibling],
            initialIndex: 0,
            stackedMode: true,
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.byType(PremiumVideoPlayer), findsOneWidget);
      expect(find.bySemanticsLabel('Video information'), findsNothing);
      expect(tester.takeException(), isNull);

      // 3. ListPager renders count, current page, and calls onPageChanged cleanly.
      var tappedPage = -1;
      await tester.pumpWidget(
        _buildMaterialTestApp(
          appState: appState,
          home: Scaffold(
            body: Center(
              child: ListPager(
                page: 1,
                pageCount: 5,
                total: 176,
                onPageChanged: (p) => tappedPage = p,
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('1 / 5'), findsOneWidget);
      await tester.tap(find.byTooltip('Next page'));
      await tester.pump();
      expect(tappedPage, 2);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(tester.takeException(), isNull);
    },
  );
}
