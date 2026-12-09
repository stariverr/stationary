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
import '../widgets/media_card.dart';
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

  int _page = 1;
  int _pageSize = 20;
  int _total = 0;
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

  int get _totalPages => (_total / _pageSize).ceil().clamp(1, 999999);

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

    final appState = AppScope.read(context);
    final reqId = ++_requestToken;
    setState(() {
      _isLoading = true;
      _error = null;
    });

    try {
      final canUseAiSearch =
          _keyword.isNotEmpty &&
          _useAiSearch &&
          _aiCoverage == null &&
          _syncStatus == null &&
          _minRating == null;

      final result = canUseAiSearch
          ? await ApiService().searchMedia(
              libraryId,
              keyword: _keyword,
              source: _source,
              mediaType: _mediaType,
              page: _page,
              count: _pageSize,
            )
          : await ApiService().fetchMediaList(
              libraryId,
              page: _page,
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

      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _media = result.list;
        _total = result.total;
        _degraded = result.degraded;
        _isLoading = false;
      });
    } catch (e) {
      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _isLoading = false;
      });
    }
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
        if (_selectedIds.isEmpty) {
          _selectionMode = false;
        }
      }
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
    if (_selectionMode) {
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

  void _changePage(int nextPage) {
    if (nextPage < 1 || nextPage > _totalPages || nextPage == _page) return;
    setState(() => _page = nextPage);
    if (_scrollController.hasClients) {
      _scrollController.jumpTo(0);
    }
    _loadMedia();
  }

  Future<void> _showPageJumpDialog() async {
    final ctrl = TextEditingController(text: '$_page');
    final target = await showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.isZh ? '跳转到页码' : 'Jump to Page'),
        content: TextField(
          controller: ctrl,
          keyboardType: TextInputType.number,
          textAlign: TextAlign.center,
          autofocus: true,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            onPressed: () {
              final parsed = int.tryParse(ctrl.text.trim());
              Navigator.pop(ctx, parsed);
            },
            child: Text(context.l10n.t('common.confirm')),
          ),
        ],
      ),
    );
    ctrl.dispose();
    if (target != null) {
      _changePage(target.clamp(1, _totalPages));
    }
  }

  Future<void> _showFiltersSheet() async {
    final appState = AppScope.read(context);
    String? draftSource = _source;
    String? draftMediaType = _mediaType;
    String? draftSyncStatus = _syncStatus;
    int? draftMinRating = _minRating;
    int draftPageSize = _pageSize;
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
                            draftPageSize = 20;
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
                                  l10n.t('grid.rating_stars_plus', {'stars': r}),
                                ),
                                selected: draftMinRating == r,
                                onSelected: (_) =>
                                    setModalState(() => draftMinRating = r),
                              ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SectionLabel(l10n.t('grid.page_size')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final sz in [20, 50, 100])
                              ChoiceChip(
                                label: Text('$sz'),
                                selected: draftPageSize == sz,
                                onSelected: (_) =>
                                    setModalState(() => draftPageSize = sz),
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
        _pageSize = draftPageSize;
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

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final isWide = MediaQuery.sizeOf(context).width >= AppLayout.wideBreakpoint;
    final showBatchBar = _selectionMode || _selectedIds.isNotEmpty;

    return Scaffold(
      backgroundColor: colorScheme.surface,
      body: Stack(
        children: [
          Column(
            children: [
              if (isWide) ...[
                Container(
                  height: AppLayout.topBarHeight,
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  color: colorScheme.surface,
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          l10n.t('common.media_assets'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: colorScheme.onSurface,
                          ),
                        ),
                      ),
                      if (_total > 0) ...[
                        const SizedBox(width: 8),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: colorScheme.surfaceContainer,
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            '$_total',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w500,
                              fontFeatures: const [
                                FontFeature.tabularFigures(),
                              ],
                              color: colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ),
                      ],
                      const Spacer(),
                      SegmentedButton<String>(
                        showSelectedIcon: false,
                        style: SegmentedButton.styleFrom(
                          visualDensity: VisualDensity.compact,
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                          textStyle: const TextStyle(fontSize: 12.5),
                        ),
                        segments: [
                          ButtonSegment<String>(
                            value: 'flat',
                            label: Text(l10n.t('grid.mode_flat')),
                          ),
                          ButtonSegment<String>(
                            value: 'stacked',
                            label: Text(l10n.t('grid.mode_stacked')),
                          ),
                        ],
                        selected: {appState.mediaDisplayMode},
                        onSelectionChanged: (selection) {
                          if (selection.isNotEmpty) {
                            appState.setMediaDisplayMode(selection.first);
                          }
                        },
                      ),
                      const SizedBox(width: 8),
                      IconButton(
                        onPressed: _showFiltersSheet,
                        tooltip: l10n.t('grid.filters'),
                        icon: Badge(
                          isLabelVisible: _hasActiveFilters,
                          smallSize: 7,
                          child: const Icon(LucideIcons.filter, size: 17),
                        ),
                      ),
                      const SizedBox(width: 4),
                      FilterChip(
                        avatar: const Icon(LucideIcons.squareCheck, size: 15),
                        label: Text(
                          _selectionMode
                              ? l10n.t('common.done')
                              : l10n.t('common.select'),
                          style: const TextStyle(fontSize: 12.5),
                        ),
                        selected: _selectionMode,
                        showCheckmark: false,
                        visualDensity: VisualDensity.compact,
                        onSelected: (_) {
                          setState(() {
                            if (_selectionMode) {
                              _exitSelection();
                            } else {
                              _selectionMode = true;
                            }
                          });
                        },
                      ),
                    ],
                  ),
                ),
                const Divider(height: 1),
                Container(
                  height: AppLayout.subBarHeight,
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  color: colorScheme.surface,
                  child: Row(
                    children: [
                      Expanded(
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 360),
                            child: _MediaSearchField(
                              controller: _searchController,
                              placeholder: l10n.t('grid.search_media'),
                              useAiSearch: _useAiSearch,
                              onToggleAi: () {
                                setState(() {
                                  _useAiSearch = !_useAiSearch;
                                  _page = 1;
                                });
                                if (_keyword.isNotEmpty) _loadMedia();
                              },
                              onClear: () {
                                _searchController.clear();
                                setState(() {
                                  _keyword = '';
                                  _page = 1;
                                });
                                _loadMedia();
                              },
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      MenuAnchor(
                        menuChildren: [
                          for (final opt in [
                            ('create_time', 'desc', l10n.t('grid.sort_create_desc')),
                            ('create_time', 'asc', l10n.t('grid.sort_create_asc')),
                            ('published_time', 'desc', l10n.t('grid.sort_published_desc')),
                            ('published_time', 'asc', l10n.t('grid.sort_published_asc')),
                            ('rating', 'desc', l10n.t('grid.sort_rating_desc')),
                          ])
                            MenuItemButton(
                              leadingIcon: Icon(
                                (appState.mediaSortBy == opt.$1 &&
                                        appState.mediaSortOrder == opt.$2)
                                    ? LucideIcons.check
                                    : LucideIcons.arrowUpDown,
                                size: 15,
                              ),
                              onPressed: () {
                                appState.setMediaSort(opt.$1, opt.$2);
                              },
                              child: Text(opt.$3),
                            ),
                        ],
                        builder: (ctx, ctrl, child) => TextButton.icon(
                          onPressed: () =>
                              ctrl.isOpen ? ctrl.close() : ctrl.open(),
                          icon: const Icon(LucideIcons.arrowUpDown, size: 14),
                          label: Text(
                            _sortLabel(
                              l10n,
                              appState.mediaSortBy,
                              appState.mediaSortOrder,
                            ),
                            style: const TextStyle(fontSize: 12.5),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                const Divider(height: 1),
              ] else ...[
                Container(
                  height: 52,
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  color: colorScheme.surface,
                  child: Row(
                    children: [
                      Expanded(
                        child: _MediaSearchField(
                          controller: _searchController,
                          placeholder: l10n.t('grid.search_media'),
                          useAiSearch: _useAiSearch,
                          onToggleAi: () {
                            setState(() {
                              _useAiSearch = !_useAiSearch;
                              _page = 1;
                            });
                            if (_keyword.isNotEmpty) _loadMedia();
                          },
                          onClear: () {
                            _searchController.clear();
                            setState(() {
                              _keyword = '';
                              _page = 1;
                            });
                            _loadMedia();
                          },
                        ),
                      ),
                      const SizedBox(width: 4),
                      IconButton(
                        onPressed: () {
                          final next = appState.mediaDisplayMode == 'stacked'
                              ? 'flat'
                              : 'stacked';
                          appState.setMediaDisplayMode(next);
                        },
                        tooltip: appState.mediaDisplayMode == 'stacked'
                            ? l10n.t('grid.mode_stacked')
                            : l10n.t('grid.mode_flat'),
                        visualDensity: VisualDensity.compact,
                        icon: Icon(
                          appState.mediaDisplayMode == 'stacked'
                              ? LucideIcons.layers
                              : LucideIcons.layoutGrid,
                          size: 18,
                          color: appState.mediaDisplayMode == 'stacked'
                              ? colorScheme.primary
                              : colorScheme.onSurfaceVariant,
                        ),
                      ),
                      IconButton(
                        onPressed: _showFiltersSheet,
                        tooltip: l10n.t('grid.filters'),
                        visualDensity: VisualDensity.compact,
                        icon: Badge(
                          isLabelVisible: _hasActiveFilters,
                          smallSize: 7,
                          child: const Icon(LucideIcons.filter, size: 18),
                        ),
                      ),
                      IconButton(
                        onPressed: () {
                          setState(() {
                            if (_selectionMode) {
                              _exitSelection();
                            } else {
                              _selectionMode = true;
                            }
                          });
                        },
                        tooltip: l10n.t('common.select'),
                        visualDensity: VisualDensity.compact,
                        icon: Icon(
                          LucideIcons.squareCheck,
                          size: 18,
                          color: _selectionMode
                              ? colorScheme.primary
                              : colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                ),
                const Divider(height: 1),
              ],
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
                          m.aiStatus != null,
                    );
                    final hasAnyMatch = _media.any(
                      (m) =>
                          m.matchedDetails != null &&
                          (m.matchedDetails!.hasKeyword ||
                              m.matchedDetails!.hasTextSemantic ||
                              m.matchedDetails!.hasVisualSemantic),
                    );
                    final metaHeight =
                        36.0 +
                        18.0 +
                        (hasAnyStatus ? 20.0 : 0.0) +
                        (hasAnyMatch ? 24.0 : 0.0);
                    final mainAxisExtent =
                        12.0 + thumbHeight + 6.0 + metaHeight;

                    return RefreshIndicator(
                      onRefresh: _loadMedia,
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
                                            color: AppColors.warning(context),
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
                                                color: colorScheme.onSurface,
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
                                            l10n.t('grid.ai_coverage_filter', {
                                              'mode': _aiCoverage!,
                                            }),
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
                                delegate: SliverChildBuilderDelegate(
                                  (ctx, index) {
                                    final item = _media[index];
                                    return MediaCard(
                                      media: item,
                                      isChecked: _selectedIds.contains(item.id),
                                      canMove: item.postId == null,
                                      showCheckbox: _selectionMode,
                                      onToggleChecked: (val) =>
                                          _toggleItemChecked(item, val),
                                      onTap: () => _openLightbox(index),
                                      onEdit: () => MediaEditorSheet.show(
                                        context,
                                        mediaId: item.id,
                                        onChanged: _loadMedia,
                                      ),
                                      onMutated: _loadMedia,
                                    );
                                  },
                                  childCount: _media.length,
                                ),
                              ),
                            ),
                            SliverToBoxAdapter(
                              child: Padding(
                                padding: EdgeInsets.only(
                                  bottom: showBatchBar ? 132 : 16,
                                ),
                                child: _PaginationFooter(
                                  page: _page,
                                  totalPages: _totalPages,
                                  total: _total,
                                  isLoading: _isLoading,
                                  onPrev: () => _changePage(_page - 1),
                                  onNext: () => _changePage(_page + 1),
                                  onJumpTap: _showPageJumpDialog,
                                ),
                              ),
                            ),
                          ],
                        ],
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
    );
  }
}

class _MediaSearchField extends StatelessWidget {
  final TextEditingController controller;
  final String placeholder;
  final bool useAiSearch;
  final VoidCallback onToggleAi;
  final VoidCallback onClear;

  const _MediaSearchField({
    required this.controller,
    required this.placeholder,
    required this.useAiSearch,
    required this.onToggleAi,
    required this.onClear,
  });

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    return SizedBox(
      height: 36,
      child: TextField(
        controller: controller,
        style: TextStyle(fontSize: 13.5, color: colorScheme.onSurface),
        decoration: InputDecoration(
          hintText: placeholder,
          hintStyle: TextStyle(
            fontSize: 13,
            color: colorScheme.onSurfaceVariant,
          ),
          filled: true,
          fillColor: colorScheme.surfaceContainerLow,
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 10,
            vertical: 8,
          ),
          prefixIcon: Icon(
            LucideIcons.search,
            size: 15,
            color: colorScheme.onSurfaceVariant,
          ),
          prefixIconConstraints: const BoxConstraints(
            minWidth: 34,
            minHeight: 34,
          ),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: BorderSide(color: colorScheme.outlineVariant, width: 0.7),
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: BorderSide(color: colorScheme.outlineVariant, width: 0.7),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: BorderSide(color: colorScheme.primary, width: 1.2),
          ),
          suffixIconConstraints: const BoxConstraints(minHeight: 32),
          suffixIcon: Padding(
            padding: const EdgeInsets.only(right: 4),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: controller,
                  builder: (ctx, val, _) {
                    if (val.text.isEmpty) return const SizedBox.shrink();
                    return IconButton(
                      onPressed: onClear,
                      visualDensity: VisualDensity.compact,
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(
                        minWidth: 26,
                        minHeight: 26,
                      ),
                      icon: Icon(
                        LucideIcons.x,
                        size: 14,
                        color: colorScheme.onSurfaceVariant,
                      ),
                    );
                  },
                ),
                FilterChip(
                  avatar: Icon(
                    LucideIcons.sparkles,
                    size: 13,
                    color: useAiSearch
                        ? colorScheme.onSecondaryContainer
                        : colorScheme.onSurfaceVariant,
                  ),
                  label: const Text(
                    'AI',
                    style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600),
                  ),
                  selected: useAiSearch,
                  showCheckmark: false,
                  visualDensity: VisualDensity.compact,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  side: BorderSide.none,
                  onSelected: (_) => onToggleAi(),
                ),
              ],
            ),
          ),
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

class _PaginationFooter extends StatelessWidget {
  final int page;
  final int totalPages;
  final int total;
  final bool isLoading;
  final VoidCallback onPrev;
  final VoidCallback onNext;
  final VoidCallback onJumpTap;

  const _PaginationFooter({
    required this.page,
    required this.totalPages,
    required this.total,
    required this.isLoading,
    required this.onPrev,
    required this.onNext,
    required this.onJumpTap,
  });

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            l10n.t('common.total_items', {'count': total}),
            style: TextStyle(
              fontSize: 12,
              fontFeatures: const [FontFeature.tabularFigures()],
              color: colorScheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(width: 12),
          IconButton.outlined(
            onPressed: (page > 1 && !isLoading) ? onPrev : null,
            visualDensity: VisualDensity.compact,
            icon: const Icon(LucideIcons.chevronLeft, size: 15),
          ),
          const SizedBox(width: 6),
          OutlinedButton(
            onPressed: onJumpTap,
            style: OutlinedButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            ),
            child: Text(
              l10n.t('common.page_of', {'page': page, 'total': totalPages}),
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                fontFeatures: [FontFeature.tabularFigures()],
              ),
            ),
          ),
          const SizedBox(width: 6),
          IconButton.outlined(
            onPressed: (page < totalPages && !isLoading) ? onNext : null,
            visualDensity: VisualDensity.compact,
            icon: const Icon(LucideIcons.chevronRight, size: 15),
          ),
        ],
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
