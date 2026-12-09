import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/batch_actions_bar.dart';
import '../widgets/create_sheets.dart';
import '../widgets/list_end_footer.dart';
import '../widgets/media_card.dart';
import '../widgets/page_header.dart';
import '../widgets/selection.dart';
import '../widgets/media_inspector.dart';
import 'media_lightbox.dart';

class MediaGridPage extends StatefulWidget {
  const MediaGridPage({super.key});

  @override
  State<MediaGridPage> createState() => _MediaGridPageState();
}

class _MediaGridPageState extends State<MediaGridPage> {
  static const List<String?> _platforms = [
    null,
    'DOUYIN',
    'XHS',
    'BILIBILI',
    'X',
    'TIKTOK',
    'INSTAGRAM',
    'YOUTUBE',
  ];

  final TextEditingController _searchController = TextEditingController();
  final ScrollController _scrollController = ScrollController();

  Timer? _searchDebounce;
  String _keyword = '';
  bool _useAiSearch = true;

  String? _source;
  String? _mediaType;
  String? _syncStatus;
  int? _minRating;
  String? _aiCoverage;

  /// When scrolling, the number of pages loaded: a reload fetches all of
  /// them again so the scroll position survives. When paged, the page on
  /// screen. Resetting it to 1 starts from the top either way.
  int _page = 1;
  static const int _pageSize = 40;
  int _total = 0;
  bool _loadingMore = false;
  List<MediaListItem> _media = const [];
  List<SearchDegradation> _degraded = const [];

  bool _isLoading = false;
  String? _error;

  bool _selectionMode = false;
  final Set<String> _selectedIds = {};

  String? _lastLibraryId;
  String? _lastDisplayMode;
  String? _lastSortBy;
  String? _lastSortOrder;
  int _lastDataVersion = -1;
  ListBrowsing? _lastBrowsing;
  bool get _paged => _lastBrowsing == ListBrowsing.pages;
  int _requestToken = 0;
  bool _openingCreateSheet = false;

  @override
  void initState() {
    super.initState();
    _searchController.addListener(_onSearchInputChanged);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    var shouldFetch = false;

    if (appState.activeLibraryId != _lastLibraryId) {
      _lastLibraryId = appState.activeLibraryId;
      _page = 1;
      _exitSelection();
      shouldFetch = true;
    }

    if (appState.mediaDisplayMode != _lastDisplayMode) {
      _lastDisplayMode = appState.mediaDisplayMode;
      _page = 1;
      _exitSelection();
      shouldFetch = true;
    }

    if (appState.mediaSortBy != _lastSortBy ||
        appState.mediaSortOrder != _lastSortOrder) {
      _lastSortBy = appState.mediaSortBy;
      _lastSortOrder = appState.mediaSortOrder;
      _page = 1;
      shouldFetch = true;
    }

    if (appState.listBrowsing != _lastBrowsing) {
      _lastBrowsing = appState.listBrowsing;
      _page = 1;
      shouldFetch = true;
    }

    if (appState.dataVersion != _lastDataVersion) {
      _lastDataVersion = appState.dataVersion;
      shouldFetch = true;
    }

    final pendingKw = appState.pendingMediaKeyword;
    final pendingCov = appState.pendingAiCoverage;
    if (pendingKw != null || pendingCov != null) {
      if (pendingKw != null) {
        _keyword = pendingKw;
        if (_searchController.text != pendingKw) {
          _searchController.text = pendingKw;
        }
      }
      if (pendingCov != null) {
        _aiCoverage = pendingCov;
      }
      _page = 1;
      _exitSelection();
      shouldFetch = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) AppScope.read(context).clearMediaIntents();
      });
    }

    if (appState.pendingCreateMedia && !_openingCreateSheet) {
      final libId = appState.activeLibraryId;
      _openingCreateSheet = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        AppScope.read(context).clearCreateIntents();
        if (libId != null) {
          await CreateMediaSheet.show(
            context,
            libraryId: libId,
            onCreated: (_) => _loadMedia(),
          );
        }
        if (mounted) _openingCreateSheet = false;
      });
    }

    if (shouldFetch) {
      _loadMedia();
    }
  }

  @override
  void dispose() {
    _searchDebounce?.cancel();
    _searchController.removeListener(_onSearchInputChanged);
    _searchController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  void _onSearchInputChanged() {
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 450), () {
      final next = _searchController.text.trim();
      if (next != _keyword && mounted) {
        setState(() {
          _keyword = next;
          _page = 1;
          _exitSelection();
        });
        _loadMedia();
      }
    });
  }

  bool get _hasActiveFilters =>
      _source != null ||
      _mediaType != null ||
      _syncStatus != null ||
      _minRating != null;

  Future<MediaListResult> _fetchPage(String libraryId, int page) {
    final appState = AppScope.read(context);
    final canUseAiSearch =
        _keyword.isNotEmpty &&
        _useAiSearch &&
        _aiCoverage == null &&
        _syncStatus == null &&
        _minRating == null;
    if (canUseAiSearch) {
      return ApiService().searchMedia(
        libraryId,
        keyword: _keyword,
        source: _source,
        mediaType: _mediaType,
        page: page,
        count: _pageSize,
      );
    }
    return ApiService().fetchMediaList(
      libraryId,
      page: page,
      count: _pageSize,
      keyword: _keyword.isNotEmpty ? _keyword : null,
      source: _source,
      sortBy: appState.mediaSortBy,
      sortOrder: appState.mediaSortOrder,
      type: _mediaType,
      displayMode: appState.mediaDisplayMode,
      aiCoverage: _aiCoverage,
      syncStatus: _syncStatus,
      minRating: _minRating,
    );
  }

  Future<void> _loadMedia() async {
    final libraryId = _lastLibraryId;
    if (libraryId == null) {
      if (mounted) {
        setState(() {
          _media = const [];
          _total = 0;
          _degraded = const [];
          _isLoading = false;
          _error = null;
        });
      }
      return;
    }

    final reqId = ++_requestToken;
    setState(() {
      _isLoading = true;
      _loadingMore = false;
      _error = null;
    });

    try {
      final results = await Future.wait([
        for (var p = _paged ? _page : 1; p <= _page; p++)
          _fetchPage(libraryId, p),
      ]);
      if (!mounted || reqId != _requestToken) return;
      final lastPage = (results.last.total / _pageSize).ceil();
      if (_paged &&
          results.last.list.isEmpty &&
          _page > 1 &&
          lastPage < _page) {
        _page = lastPage < 1 ? 1 : lastPage;
        _loadMedia();
        return;
      }
      setState(() {
        _media = _dedupe([for (final r in results) ...r.list]);
        _total = results.last.total;
        _degraded = results.first.degraded;
        _isLoading = false;
      });
      _loadMoreIfShort();
    } catch (e) {
      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _isLoading = false;
      });
    }
  }

  bool get _reachedEnd => _media.length >= _total;

  Future<void> _loadMore() async {
    final libraryId = _lastLibraryId;
    if (libraryId == null ||
        _paged ||
        _isLoading ||
        _loadingMore ||
        _error != null ||
        _reachedEnd) {
      return;
    }
    final reqId = _requestToken;
    setState(() => _loadingMore = true);
    try {
      final result = await _fetchPage(libraryId, _page + 1);
      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _page++;
        _media = _dedupe([..._media, ...result.list]);
        // An empty page means the total went stale; stop asking for more.
        _total = result.list.isEmpty ? _media.length : result.total;
        _loadingMore = false;
      });
      _loadMoreIfShort();
    } catch (_) {
      if (mounted && reqId == _requestToken) {
        setState(() => _loadingMore = false);
      }
    }
  }

  void _goToPage(int page) {
    setState(() => _page = page);
    _loadMedia();
    if (_scrollController.hasClients) _scrollController.jumpTo(0);
  }

  /// Keeps loading while the loaded items do not yet fill the viewport,
  /// since no scroll will come to ask for the next page.
  void _loadMoreIfShort() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scrollController.hasClients) return;
      if (_scrollController.position.extentAfter < loadMoreThreshold) {
        _loadMore();
      }
    });
  }

  /// Pages can shift while new items arrive, so drop repeats by id.
  List<MediaListItem> _dedupe(List<MediaListItem> items) {
    final seen = <String>{};
    return [
      for (final m in items)
        if (seen.add(m.id)) m,
    ];
  }

  void _exitSelection() {
    _selectionMode = false;
    _selectedIds.clear();
  }

  List<String> get _movableVisibleIds =>
      _media.where((m) => m.postId == null).map((m) => m.id).toList();

  bool get _allMovableVisibleSelected {
    final movable = _movableVisibleIds;
    return movable.isNotEmpty && movable.every(_selectedIds.contains);
  }

  void _toggleItemChecked(MediaListItem item, bool checked) {
    if (item.postId != null) {
      AppToast.warning(
        context,
        context.l10n.t('grid.only_unattached_selectable'),
      );
      return;
    }
    setState(() {
      if (checked) {
        _selectedIds.add(item.id);
        _selectionMode = true;
      } else {
        _selectedIds.remove(item.id);
        if (_selectedIds.isEmpty && !SelectionGestures.staysInSelectMode) {
          _selectionMode = false;
        }
      }
    });
  }

  void _selectAllVisible() {
    final movable = _movableVisibleIds;
    if (movable.isEmpty) return;
    setState(() {
      _selectedIds.addAll(movable);
      _selectionMode = true;
    });
  }

  void _toggleVisibleSelected() {
    final movable = _movableVisibleIds;
    if (movable.isEmpty) return;
    setState(() {
      if (_allMovableVisibleSelected) {
        _selectedIds.removeAll(movable);
        if (_selectedIds.isEmpty) _selectionMode = false;
      } else {
        _selectedIds.addAll(movable);
        _selectionMode = true;
      }
    });
  }

  void _openLightbox(int index) {
    final item = _media[index];
    if (_selectionMode ||
        _selectedIds.isNotEmpty ||
        SelectionGestures.isModifierClick) {
      if (item.postId != null) {
        AppToast.warning(
          context,
          context.l10n.t('grid.only_unattached_selectable'),
        );
        return;
      }
      _toggleItemChecked(item, !_selectedIds.contains(item.id));
      return;
    }

    final appState = AppScope.read(context);
    final matched = <String, MatchedDetails>{
      for (final m in _media)
        if (m.matchedDetails != null) m.id: m.matchedDetails!,
    };

    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MediaLightbox(
          mediaList: _media.map((m) => m.toMedia()).toList(),
          initialIndex: index,
          stackedMode: appState.mediaDisplayMode == 'stacked',
          postId: item.postId,
          matchedDetailsById: matched,
          onSearchTerm: (term) {
            _searchController.text = term;
            setState(() {
              _keyword = term;
              _page = 1;
            });
            _loadMedia();
          },
        ),
      ),
    );
  }

  Future<void> _showFiltersSheet() async {
    final appState = AppScope.read(context);
    String? draftSource = _source;
    String? draftMediaType = _mediaType;
    String? draftSyncStatus = _syncStatus;
    int? draftMinRating = _minRating;
    String draftSortBy = appState.mediaSortBy;
    String draftSortOrder = appState.mediaSortOrder;

    final apply = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 580),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) {
          final l10n = ctx.l10n;
          final maxH = MediaQuery.sizeOf(ctx).height * 0.82;

          return ConstrainedBox(
            constraints: BoxConstraints(maxHeight: maxH),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                  child: Row(
                    children: [
                      TextButton(
                        onPressed: () {
                          setModalState(() {
                            draftSource = null;
                            draftMediaType = null;
                            draftSyncStatus = null;
                            draftMinRating = null;
                            draftSortBy = 'create_time';
                            draftSortOrder = 'desc';
                          });
                        },
                        child: Text(l10n.t('common.reset')),
                      ),
                      Expanded(
                        child: Text(
                          l10n.t('grid.filters'),
                          textAlign: TextAlign.center,
                          style: Theme.of(ctx).textTheme.titleMedium,
                        ),
                      ),
                      FilledButton(
                        onPressed: () => Navigator.pop(ctx, true),
                        child: Text(l10n.t('common.apply')),
                      ),
                    ],
                  ),
                ),
                const Divider(height: 1),
                Flexible(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _SectionLabel(l10n.t('common.platform')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final p in _platforms)
                              ChoiceChip(
                                label: Text(
                                  p == null
                                      ? l10n.t('common.all')
                                      : l10n.platform(p),
                                ),
                                selected: draftSource == p,
                                onSelected: (_) =>
                                    setModalState(() => draftSource = p),
                              ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SectionLabel(l10n.t('grid.sort_by')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            ChoiceChip(
                              label: Text(l10n.t('grid.sort_create_desc')),
                              selected:
                                  draftSortBy == 'create_time' &&
                                  draftSortOrder == 'desc',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'create_time';
                                draftSortOrder = 'desc';
                              }),
                            ),
                            ChoiceChip(
                              label: Text(l10n.t('grid.sort_create_asc')),
                              selected:
                                  draftSortBy == 'create_time' &&
                                  draftSortOrder == 'asc',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'create_time';
                                draftSortOrder = 'asc';
                              }),
                            ),
                            ChoiceChip(
                              label: Text(l10n.t('grid.sort_published_desc')),
                              selected:
                                  draftSortBy == 'published_time' &&
                                  draftSortOrder == 'desc',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'published_time';
                                draftSortOrder = 'desc';
                              }),
                            ),
                            ChoiceChip(
                              label: Text(l10n.t('grid.sort_published_asc')),
                              selected:
                                  draftSortBy == 'published_time' &&
                                  draftSortOrder == 'asc',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'published_time';
                                draftSortOrder = 'asc';
                              }),
                            ),
                            ChoiceChip(
                              label: Text(l10n.t('grid.sort_rating_desc')),
                              selected: draftSortBy == 'rating',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'rating';
                                draftSortOrder = 'desc';
                              }),
                            ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SectionLabel(l10n.t('media.type_label')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final type in [null, 'IMAGE', 'VIDEO'])
                              ChoiceChip(
                                label: Text(
                                  type == null
                                      ? l10n.t('common.all_media_types')
                                      : l10n.mediaType(type),
                                ),
                                selected: draftMediaType == type,
                                onSelected: (_) =>
                                    setModalState(() => draftMediaType = type),
                              ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SectionLabel(l10n.t('grid.sync_status')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final st in [
                              (null, l10n.t('grid.sync_all')),
                              ('PENDING', l10n.t('grid.sync_pending')),
                              ('IN_PROGRESS', l10n.t('grid.sync_in_progress')),
                              ('COMPLETED', l10n.t('grid.sync_completed')),
                              ('FAILED', l10n.t('grid.sync_failed')),
                            ])
                              ChoiceChip(
                                label: Text(st.$2),
                                selected: draftSyncStatus == st.$1,
                                onSelected: (_) => setModalState(
                                  () => draftSyncStatus = st.$1,
                                ),
                              ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SectionLabel(l10n.t('grid.min_rating')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            ChoiceChip(
                              label: Text(l10n.t('grid.rating_any')),
                              selected: draftMinRating == null,
                              onSelected: (_) =>
                                  setModalState(() => draftMinRating = null),
                            ),
                            for (var r = 1; r <= 5; r++)
                              ChoiceChip(
                                label: Text(
                                  l10n.t('grid.rating_stars_plus', {
                                    'stars': r,
                                  }),
                                ),
                                selected: draftMinRating == r,
                                onSelected: (_) =>
                                    setModalState(() => draftMinRating = r),
                              ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );

    if (apply == true && mounted) {
      await appState.setMediaSort(draftSortBy, draftSortOrder);
      if (!mounted) return;
      setState(() {
        _source = draftSource;
        _mediaType = draftMediaType;
        _syncStatus = draftSyncStatus;
        _minRating = draftMinRating;
        _page = 1;
        _lastSortBy = draftSortBy;
        _lastSortOrder = draftSortOrder;
        _exitSelection();
      });
      _loadMedia();
    }
  }

  String _degradedSummary(AppLocalizations l10n) {
    return _degraded
        .map((d) {
          switch (d.channel) {
            case 'text_semantic':
              return l10n.isZh ? '文本向量搜索' : 'Text semantic search';
            case 'visual_semantic':
              return l10n.isZh ? '图像向量搜索' : 'Visual semantic search';
            case 'rerank':
              return l10n.isZh ? '重排模型' : 'Rerank';
            default:
              return 'AI';
          }
        })
        .join(', ');
  }

  String _sortLabel(AppLocalizations l10n, String by, String order) {
    if (by == 'rating') return l10n.t('grid.sort_rating_desc');
    if (by == 'published_time') {
      return order == 'asc'
          ? l10n.t('grid.sort_published_asc')
          : l10n.t('grid.sort_published_desc');
    }
    return order == 'asc'
        ? l10n.t('grid.sort_create_asc')
        : l10n.t('grid.sort_create_desc');
  }

  void _startSelecting() => setState(() => _selectionMode = true);

  Future<void> _openUpload() async {
    final appState = AppScope.read(context);
    final lib = appState.activeLibrary;
    if (lib == null) {
      AppToast.warning(context, context.l10n.t('common.no_library'));
      return;
    }
    await CreateMediaSheet.show(
      context,
      libraryId: lib.id,
      onCreated: (_) => appState.notifyDataChanged(),
    );
  }

  Widget _buildHeader(BuildContext context, AppState appState, bool isWide) {
    final l10n = context.l10n;
    if (!isWide && _selectionMode) {
      return SelectionHeader(
        count: _selectedIds.length,
        onDone: () => setState(_exitSelection),
      );
    }
    final modes = [
      ('flat', l10n.t('grid.mode_flat')),
      ('stacked', l10n.t('grid.mode_stacked')),
    ];
    return PageHeader(
      title: l10n.t('common.media_assets'),
      count: _total > 0 ? _total : null,
      actions: isWide
          ? [
              SegmentedButton<String>(
                showSelectedIcon: false,
                segments: [
                  for (final (value, label) in modes)
                    ButtonSegment<String>(value: value, label: Text(label)),
                ],
                selected: {appState.mediaDisplayMode},
                onSelectionChanged: (selection) {
                  if (selection.isNotEmpty) {
                    appState.setMediaDisplayMode(selection.first);
                  }
                },
              ),
            ]
          : [
              IconButton(
                tooltip: l10n.t('media.create_btn'),
                onPressed: _openUpload,
                icon: const Icon(LucideIcons.plus, size: 22),
              ),
              HeaderMenuButton(
                tooltip: l10n.t('common.more'),
                menuChildren: [
                  MenuItemButton(
                    leadingIcon: const Icon(LucideIcons.circleCheck, size: 16),
                    onPressed: _startSelecting,
                    child: Text(l10n.t('common.select')),
                  ),
                  const Divider(height: 8),
                  for (final (value, label) in modes)
                    CheckedMenuItem(
                      label: label,
                      checked: appState.mediaDisplayMode == value,
                      onPressed: () => appState.setMediaDisplayMode(value),
                    ),
                ],
              ),
            ],
    );
  }

  void _toggleAiSearch() {
    setState(() {
      _useAiSearch = !_useAiSearch;
      _page = 1;
    });
    if (_keyword.isNotEmpty) _loadMedia();
  }

  void _clearSearch() {
    _searchController.clear();
    setState(() {
      _keyword = '';
      _page = 1;
    });
    _loadMedia();
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final isWide = MediaQuery.sizeOf(context).width >= AppLayout.wideBreakpoint;
    final showBatchBar = _selectionMode || _selectedIds.isNotEmpty;

    return SelectionShortcuts(
      hasSelection: _selectedIds.isNotEmpty,
      onSelectAll: _selectAllVisible,
      onClear: () => setState(_exitSelection),
      child: Scaffold(
        backgroundColor: colorScheme.surface,
        body: Stack(
          children: [
            Column(
              children: [
                _buildHeader(context, appState, isWide),
                PageToolbar(
                  search: ToolbarSearchField(
                    controller: _searchController,
                    hintText: l10n.t('grid.search_media'),
                    onClear: _clearSearch,
                    trailing: SearchModeToggle(
                      icon: LucideIcons.sparkles,
                      label: 'AI',
                      tooltip: _useAiSearch
                          ? l10n.t('grid.ai_search_on')
                          : l10n.t('grid.ai_search_off'),
                      selected: _useAiSearch,
                      onPressed: _toggleAiSearch,
                    ),
                  ),
                  trailing: [
                    ToolbarIconButton(
                      icon: LucideIcons.listFilter,
                      tooltip: l10n.t('grid.filters'),
                      showDot: _hasActiveFilters,
                      selected: _hasActiveFilters,
                      onPressed: _showFiltersSheet,
                    ),
                    // On a phone, sorting lives in the filters sheet.
                    if (isWide)
                      MenuAnchor(
                        menuChildren: [
                          for (final opt in [
                            (
                              'create_time',
                              'desc',
                              l10n.t('grid.sort_create_desc'),
                            ),
                            (
                              'create_time',
                              'asc',
                              l10n.t('grid.sort_create_asc'),
                            ),
                            (
                              'published_time',
                              'desc',
                              l10n.t('grid.sort_published_desc'),
                            ),
                            (
                              'published_time',
                              'asc',
                              l10n.t('grid.sort_published_asc'),
                            ),
                            ('rating', 'desc', l10n.t('grid.sort_rating_desc')),
                          ])
                            CheckedMenuItem(
                              label: opt.$3,
                              checked:
                                  appState.mediaSortBy == opt.$1 &&
                                  appState.mediaSortOrder == opt.$2,
                              onPressed: () =>
                                  appState.setMediaSort(opt.$1, opt.$2),
                            ),
                        ],
                        builder: (ctx, ctrl, child) => TextButton.icon(
                          onPressed: () =>
                              ctrl.isOpen ? ctrl.close() : ctrl.open(),
                          style: TextButton.styleFrom(
                            foregroundColor: colorScheme.onSurfaceVariant,
                          ),
                          icon: const Icon(LucideIcons.arrowUpDown, size: 14),
                          label: ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 180),
                            child: Text(
                              _sortLabel(
                                l10n,
                                appState.mediaSortBy,
                                appState.mediaSortOrder,
                              ),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                if (_isLoading && _media.isNotEmpty)
                  const LinearProgressIndicator(minHeight: 2),
                Expanded(
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final width = constraints.maxWidth;
                      final padding = isWide ? 20.0 : 12.0;
                      final spacing = isWide ? 14.0 : 10.0;
                      final usable = (width - padding * 2).clamp(160.0, 3000.0);
                      final cols =
                          ((usable + spacing) / (isWide ? 225.0 : 178.0))
                              .floor()
                              .clamp(2, 6);
                      final tileWidth = (usable - (cols - 1) * spacing) / cols;
                      final thumbWidth = (tileWidth - 12.0).clamp(60.0, 2000.0);
                      final thumbHeight = thumbWidth * 0.75;

                      final hasAnyStatus = _media.any(
                        (m) =>
                            m.errorKind != null ||
                            (m.syncStatus != null &&
                                m.syncStatus != 'COMPLETED') ||
                            (m.aiStatus != null &&
                                m.aiStatus!.toUpperCase() != 'COMPLETED'),
                      );
                      final hasAnyMatch = _media.any(
                        (m) =>
                            m.matchedDetails != null &&
                            (m.matchedDetails!.hasKeyword ||
                                m.matchedDetails!.hasTextSemantic ||
                                m.matchedDetails!.hasVisualSemantic),
                      );
                      // One title line, one metadata line.
                      final metaHeight =
                          20.0 +
                          18.0 +
                          (hasAnyStatus ? 20.0 : 0.0) +
                          (hasAnyMatch ? 24.0 : 0.0);
                      final mainAxisExtent =
                          12.0 + thumbHeight + 6.0 + metaHeight;

                      return RefreshIndicator(
                        onRefresh: _loadMedia,
                        child: NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (isNearListEnd(n)) _loadMore();
                            return false;
                          },
                          child: CustomScrollView(
                            controller: _scrollController,
                            physics: const AlwaysScrollableScrollPhysics(),
                            slivers: [
                              if (_degraded.isNotEmpty)
                                SliverToBoxAdapter(
                                  child: Padding(
                                    padding: EdgeInsets.fromLTRB(
                                      padding,
                                      padding,
                                      padding,
                                      0,
                                    ),
                                    child: Card.filled(
                                      color: AppColors.warning(
                                        context,
                                      ).withValues(alpha: 0.12),
                                      child: InkWell(
                                        borderRadius: BorderRadius.circular(12),
                                        onTap: () => appState.openSettings(
                                          SettingsSection.ai,
                                        ),
                                        child: Padding(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 12,
                                            vertical: 10,
                                          ),
                                          child: Row(
                                            children: [
                                              Icon(
                                                LucideIcons.triangleAlert,
                                                size: 16,
                                                color: AppColors.warning(
                                                  context,
                                                ),
                                              ),
                                              const SizedBox(width: 8),
                                              Expanded(
                                                child: Text(
                                                  l10n.t('grid.ai_degraded', {
                                                    'channels':
                                                        _degradedSummary(l10n),
                                                  }),
                                                  style: TextStyle(
                                                    fontSize: 12.5,
                                                    color:
                                                        colorScheme.onSurface,
                                                  ),
                                                ),
                                              ),
                                              const SizedBox(width: 8),
                                              Text(
                                                l10n.t('settings.ai_services'),
                                                style: TextStyle(
                                                  fontSize: 12.5,
                                                  fontWeight: FontWeight.w600,
                                                  color: colorScheme.tertiary,
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              if (_aiCoverage != null)
                                SliverToBoxAdapter(
                                  child: Padding(
                                    padding: EdgeInsets.fromLTRB(
                                      padding,
                                      12,
                                      padding,
                                      0,
                                    ),
                                    child: Card.filled(
                                      color: colorScheme.surfaceContainerLow,
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 12,
                                          vertical: 6,
                                        ),
                                        child: Row(
                                          children: [
                                            Icon(
                                              LucideIcons.sparkles,
                                              size: 15,
                                              color: colorScheme.tertiary,
                                            ),
                                            const SizedBox(width: 8),
                                            Expanded(
                                              child: Text(
                                                l10n.t(
                                                  'grid.ai_coverage_filter',
                                                  {'mode': _aiCoverage!},
                                                ),
                                                style: TextStyle(
                                                  fontSize: 12.5,
                                                  color: colorScheme.onSurface,
                                                ),
                                              ),
                                            ),
                                            TextButton(
                                              onPressed: () {
                                                setState(() {
                                                  _aiCoverage = null;
                                                  _page = 1;
                                                });
                                                _loadMedia();
                                              },
                                              child: Text(
                                                l10n.t('common.clear_all'),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              if (_isLoading && _media.isEmpty)
                                const SliverFillRemaining(
                                  hasScrollBody: false,
                                  child: Center(
                                    child: CircularProgressIndicator.adaptive(),
                                  ),
                                )
                              else if (_error != null && _media.isEmpty)
                                SliverFillRemaining(
                                  hasScrollBody: false,
                                  child: _ErrorEmptyState(
                                    icon: LucideIcons.circleAlert,
                                    message: _error!,
                                    actionLabel: l10n.t('common.retry'),
                                    onAction: _loadMedia,
                                  ),
                                )
                              else if (_media.isEmpty)
                                SliverFillRemaining(
                                  hasScrollBody: false,
                                  child: _ErrorEmptyState(
                                    icon: LucideIcons.images,
                                    message: l10n.t('grid.empty_media'),
                                    actionLabel:
                                        (_keyword.isNotEmpty ||
                                            _hasActiveFilters ||
                                            _aiCoverage != null)
                                        ? l10n.t('common.clear_all')
                                        : null,
                                    onAction: () {
                                      _searchController.clear();
                                      setState(() {
                                        _keyword = '';
                                        _source = null;
                                        _mediaType = null;
                                        _syncStatus = null;
                                        _minRating = null;
                                        _aiCoverage = null;
                                        _page = 1;
                                      });
                                      _loadMedia();
                                    },
                                  ),
                                )
                              else ...[
                                SliverPadding(
                                  padding: EdgeInsets.fromLTRB(
                                    padding,
                                    padding,
                                    padding,
                                    12,
                                  ),
                                  sliver: SliverGrid(
                                    gridDelegate:
                                        SliverGridDelegateWithFixedCrossAxisCount(
                                          crossAxisCount: cols,
                                          crossAxisSpacing: spacing,
                                          mainAxisSpacing: spacing,
                                          mainAxisExtent: mainAxisExtent,
                                        ),
                                    delegate: SliverChildBuilderDelegate((
                                      ctx,
                                      index,
                                    ) {
                                      final item = _media[index];
                                      return MediaCard(
                                        media: item,
                                        isChecked: _selectedIds.contains(
                                          item.id,
                                        ),
                                        canMove: item.postId == null,
                                        showCheckbox:
                                            _selectionMode ||
                                            _selectedIds.isNotEmpty,
                                        onToggleChecked: (val) =>
                                            _toggleItemChecked(item, val),
                                        onTap: () => _openLightbox(index),
                                        onLongPress:
                                            SelectionGestures.longPressSelects
                                            ? () =>
                                                  _toggleItemChecked(item, true)
                                            : null,
                                        onEdit: () => MediaEditorSheet.show(
                                          context,
                                          mediaId: item.id,
                                          onChanged: _loadMedia,
                                        ),
                                        onMutated: _loadMedia,
                                      );
                                    }, childCount: _media.length),
                                  ),
                                ),
                                SliverToBoxAdapter(
                                  child: Padding(
                                    padding: EdgeInsets.only(
                                      bottom: showBatchBar ? 132 : 16,
                                    ),
                                    child: _paged
                                        ? ListPager(
                                            page: _page,
                                            pageCount: (_total / _pageSize)
                                                .ceil(),
                                            total: _total,
                                            onPageChanged: _goToPage,
                                          )
                                        : ListEndFooter(
                                            loadingMore: _loadingMore,
                                            reachedEnd: _reachedEnd,
                                            total: _total,
                                          ),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ],
            ),
            if (showBatchBar)
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: BatchActionsBar(
                  mediaIds: _selectedIds.toList(),
                  media: _media
                      .where((m) => _selectedIds.contains(m.id))
                      .toList(),
                  allVisibleSelected: _allMovableVisibleSelected,
                  canSelectVisible: _movableVisibleIds.isNotEmpty,
                  onToggleVisible: _toggleVisibleSelected,
                  onMoved: () {
                    setState(_exitSelection);
                    _loadMedia();
                  },
                  onCancel: () => setState(_exitSelection),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  final String text;
  const _SectionLabel(this.text);

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w600,
        color: Theme.of(context).colorScheme.onSurfaceVariant,
      ),
    );
  }
}

class _ErrorEmptyState extends StatelessWidget {
  final IconData icon;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;

  const _ErrorEmptyState({
    required this.icon,
    required this.message,
    this.actionLabel,
    this.onAction,
  });

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 36, color: colorScheme.onSurfaceVariant),
            const SizedBox(height: 10),
            Text(
              message,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 14,
                color: colorScheme.onSurfaceVariant,
              ),
            ),
            if (actionLabel != null && onAction != null) ...[
              const SizedBox(height: 14),
              FilledButton.tonal(
                onPressed: onAction,
                child: Text(actionLabel!),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
