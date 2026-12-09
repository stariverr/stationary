import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/batch_actions_bar.dart';
import '../widgets/create_sheets.dart';
import '../widgets/post_card.dart';
import '../widgets/shared_components.dart';
import 'post_detail_page.dart';

class PostGridPage extends StatefulWidget {
  const PostGridPage({super.key});

  @override
  State<PostGridPage> createState() => _PostGridPageState();
}

class _PostGridPageState extends State<PostGridPage> {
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

  static const List<String> _aspectRatios = [
    '4:3',
    '3:4',
    '16:9',
    '1:1',
    '3:2',
    '9:16',
    'auto',
  ];

  static const List<String?> _mediaTypes = [
    null,
    'IMAGE',
    'VIDEO',
    'LIVE_PHOTO',
    'AUDIO',
    'PDF',
  ];

  final TextEditingController _searchController = TextEditingController();
  final ScrollController _scrollController = ScrollController();

  Timer? _searchDebounce;
  String _keyword = '';

  String? _source;
  List<String> _selectedAuthorIds = [];
  List<String> _selectedTagIds = [];
  String? _mediaType;
  String? _syncStatus;
  int? _minRating;

  int _page = 1;
  int _pageSize = 20;
  int _total = 0;
  List<PostListItem> _posts = const [];
  List<Author> _availableAuthors = const [];
  List<TagItem> _availableTags = const [];

  bool _isLoading = false;
  String? _error;

  bool _selectionMode = false;
  final Set<String> _selectedIds = {};

  String? _lastLibraryId;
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
    var shouldFetchPosts = false;
    var shouldFetchMeta = false;

    if (appState.activeLibraryId != _lastLibraryId) {
      _lastLibraryId = appState.activeLibraryId;
      _page = 1;
      _selectedAuthorIds = [];
      _selectedTagIds = [];
      _availableAuthors = const [];
      _availableTags = const [];
      _exitSelection();
      shouldFetchPosts = true;
      shouldFetchMeta = true;
    }

    if (appState.postSortBy != _lastSortBy ||
        appState.postSortOrder != _lastSortOrder) {
      _lastSortBy = appState.postSortBy;
      _lastSortOrder = appState.postSortOrder;
      _page = 1;
      shouldFetchPosts = true;
    }

    if (appState.dataVersion != _lastDataVersion) {
      _lastDataVersion = appState.dataVersion;
      shouldFetchPosts = true;
      shouldFetchMeta = true;
    }

    final pendingTagId = appState.pendingPostTagId;
    if (pendingTagId != null) {
      _selectedTagIds = [pendingTagId];
      _page = 1;
      _exitSelection();
      shouldFetchPosts = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) AppScope.read(context).clearPostIntents();
      });
    }

    if (appState.pendingCreatePost && !_openingCreateSheet) {
      _openingCreateSheet = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        AppScope.read(context).clearCreateIntents();
        await CreatePostSheet.show(context, onCreated: _loadPosts);
        if (mounted) _openingCreateSheet = false;
      });
    }

    if (shouldFetchPosts) {
      _loadPosts();
    }
    if (shouldFetchMeta) {
      _loadAuthorsAndTags();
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
    _searchDebounce = Timer(const Duration(milliseconds: 400), () {
      final next = _searchController.text.trim();
      if (next != _keyword && mounted) {
        setState(() {
          _keyword = next;
          _page = 1;
          _exitSelection();
        });
        _loadPosts();
      }
    });
  }

  bool get _hasActiveFilters =>
      _source != null ||
      _selectedAuthorIds.isNotEmpty ||
      _selectedTagIds.isNotEmpty ||
      _mediaType != null ||
      _syncStatus != null ||
      _minRating != null;

  int get _totalPages => (_total / _pageSize).ceil().clamp(1, 999999);

  Future<void> _loadAuthorsAndTags() async {
    final libraryId = _lastLibraryId;
    if (libraryId == null) return;
    try {
      final results = await Future.wait([
        ApiService().fetchAuthors(libraryId),
        ApiService().fetchTags(libraryId),
      ]);
      if (!mounted || libraryId != _lastLibraryId) return;
      setState(() {
        _availableAuthors = results[0] as List<Author>;
        _availableTags = results[1] as List<TagItem>;
      });
    } catch (_) {}
  }

  Future<void> _loadPosts() async {
    final libraryId = _lastLibraryId;
    if (libraryId == null) {
      if (mounted) {
        setState(() {
          _posts = const [];
          _total = 0;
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
      final result = await ApiService().fetchPosts(
        libraryId,
        keyword: _keyword.isNotEmpty ? _keyword : null,
        source: _source,
        sortBy: appState.postSortBy,
        sortOrder: appState.postSortOrder,
        page: _page,
        count: _pageSize,
        authorIds: _selectedAuthorIds,
        tagIds: _selectedTagIds,
        mediaType: _mediaType,
        syncStatus: _syncStatus,
        minRating: _minRating,
      );
      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _posts = result.posts;
        _total = result.total;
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

  List<String> get _visibleIds => _posts.map((p) => p.id).toList();

  bool get _allVisibleSelected =>
      _visibleIds.isNotEmpty && _visibleIds.every(_selectedIds.contains);

  void _togglePostChecked(PostListItem post, bool checked) {
    setState(() {
      if (checked) {
        _selectedIds.add(post.id);
        _selectionMode = true;
      } else {
        _selectedIds.remove(post.id);
        if (_selectedIds.isEmpty) _selectionMode = false;
      }
    });
  }

  void _toggleVisibleSelected() {
    final visible = _visibleIds;
    if (visible.isEmpty) return;
    setState(() {
      if (_allVisibleSelected) {
        _selectedIds.removeAll(visible);
        if (_selectedIds.isEmpty) _selectionMode = false;
      } else {
        _selectedIds.addAll(visible);
        _selectionMode = true;
      }
    });
  }

  void _openPost(PostListItem post) {
    if (_selectionMode) {
      _togglePostChecked(post, !_selectedIds.contains(post.id));
      return;
    }

    final first = post.media.firstOrNull;
    final previewUrl = first == null
        ? null
        : (first.type.toUpperCase() == 'VIDEO'
              ? (first.previews.poster?.url ?? first.previews.thumbnail?.url)
              : (first.previews.thumbnail?.url ?? first.previews.poster?.url));

    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => PostDetailPage(
          postId: post.id,
          initialPost: post.toPost(),
          initialPreviewUrl: previewUrl != null
              ? ApiService().resolveUrl(previewUrl)
              : null,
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
    _loadPosts();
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

  Future<void> _showDisplayOptionsSheet(double contentWidth) async {
    final appState = AppScope.read(context);
    final minCols = contentWidth < 600 ? 1 : (contentWidth < 900 ? 2 : 3);
    final maxCols = contentWidth < 600 ? 3 : (contentWidth < 900 ? 4 : 6);

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 480),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) {
          final l10n = ctx.l10n;
          final currentRatio = appState.postAspectRatio;
          final currentCols = appState.postColumns;
          final currentLayout = appState.postLayoutMode;

          return SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          l10n.t('grid.view_options'),
                          style: Theme.of(ctx).textTheme.titleMedium,
                        ),
                      ),
                      FilledButton.tonal(
                        onPressed: () => Navigator.pop(ctx),
                        child: Text(l10n.t('common.done')),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  _SectionLabel(l10n.t('grid.layout_mode')),
                  const SizedBox(height: 8),
                  SegmentedButton<String>(
                    showSelectedIcon: false,
                    segments: [
                      ButtonSegment<String>(
                        value: 'grid',
                        icon: const Icon(LucideIcons.layoutGrid, size: 15),
                        label: Text(l10n.t('grid.layout_grid')),
                      ),
                      ButtonSegment<String>(
                        value: 'list',
                        icon: const Icon(LucideIcons.list, size: 15),
                        label: Text(l10n.t('grid.layout_list')),
                      ),
                    ],
                    selected: {currentLayout},
                    onSelectionChanged: (selection) async {
                      if (selection.isEmpty) return;
                      await appState.setPostLayoutMode(selection.first);
                      setModalState(() {});
                    },
                  ),
                  const SizedBox(height: 16),
                  _SectionLabel(l10n.t('grid.aspect_ratio')),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final ratio in _aspectRatios)
                        ChoiceChip(
                          label: Text(
                            ratio == 'auto'
                                ? (l10n.isZh ? '自动' : 'Auto')
                                : ratio,
                          ),
                          selected: currentRatio == ratio,
                          onSelected: (_) async {
                            await appState.setPostAspectRatio(ratio);
                            setModalState(() {});
                          },
                        ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  _SectionLabel(l10n.t('grid.columns')),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ChoiceChip(
                        label: Text(l10n.isZh ? '自动' : 'Auto'),
                        selected: currentCols == 0,
                        onSelected: (_) async {
                          await appState.setPostColumns(0);
                          setModalState(() {});
                        },
                      ),
                      for (var c = minCols; c <= maxCols; c++)
                        ChoiceChip(
                          label: Text('$c'),
                          selected: currentCols == c,
                          onSelected: (_) async {
                            await appState.setPostColumns(c);
                            setModalState(() {});
                          },
                        ),
                    ],
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _showFiltersSheet() async {
    final appState = AppScope.read(context);
    String? draftSource = _source;
    var draftAuthorIds = List<String>.from(_selectedAuthorIds);
    var draftTagIds = List<String>.from(_selectedTagIds);
    String? draftMediaType = _mediaType;
    String? draftSyncStatus = _syncStatus;
    int? draftMinRating = _minRating;
    int draftPageSize = _pageSize;
    String draftSortBy = appState.postSortBy;
    String draftSortOrder = appState.postSortOrder;
    var authorQuery = '';
    var tagQuery = '';

    final apply = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 620),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) {
          final l10n = ctx.l10n;
          final maxH = MediaQuery.sizeOf(ctx).height * 0.85;

          final visibleAuthors = _availableAuthors.where((a) {
            if (draftSource != null && a.platform != draftSource) return false;
            if (authorQuery.isNotEmpty) {
              return a.nickname.toLowerCase().contains(
                authorQuery.toLowerCase(),
              );
            }
            return true;
          }).toList();

          final activeTags = _availableTags
              .where((t) => t.status == 'ACTIVE')
              .where((t) {
                if (tagQuery.isNotEmpty) {
                  return t.name.toLowerCase().contains(tagQuery.toLowerCase());
                }
                return true;
              })
              .toList();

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
                            draftAuthorIds = [];
                            draftTagIds = [];
                            draftMediaType = null;
                            draftSyncStatus = null;
                            draftMinRating = null;
                            draftPageSize = 20;
                            draftSortBy = 'import_time';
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
                                onSelected: (_) {
                                  setModalState(() {
                                    draftSource = p;
                                    if (p != null) {
                                      draftAuthorIds.removeWhere((id) {
                                        final auth = _availableAuthors
                                            .where((a) => a.id == id)
                                            .firstOrNull;
                                        return auth != null &&
                                            auth.platform != p;
                                      });
                                    }
                                  });
                                },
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
                              label: Text(l10n.t('grid.sort_import_desc')),
                              selected:
                                  draftSortBy == 'import_time' &&
                                  draftSortOrder == 'desc',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'import_time';
                                draftSortOrder = 'desc';
                              }),
                            ),
                            ChoiceChip(
                              label: Text(l10n.t('grid.sort_import_asc')),
                              selected:
                                  draftSortBy == 'import_time' &&
                                  draftSortOrder == 'asc',
                              onSelected: (_) => setModalState(() {
                                draftSortBy = 'import_time';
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
                        if (_availableAuthors.isNotEmpty) ...[
                          const SizedBox(height: 16),
                          _SectionLabel(l10n.t('grid.authors')),
                          const SizedBox(height: 6),
                          TextField(
                            decoration: InputDecoration(
                              hintText: l10n.t('common.search'),
                              prefixIcon: const Icon(
                                LucideIcons.search,
                                size: 15,
                              ),
                              isDense: true,
                            ),
                            onChanged: (val) =>
                                setModalState(() => authorQuery = val),
                          ),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              for (final author in visibleAuthors.take(24))
                                FilterChip(
                                  label: Text(author.nickname),
                                  selected: draftAuthorIds.contains(author.id),
                                  onSelected: (_) {
                                    setModalState(() {
                                      if (draftAuthorIds.contains(author.id)) {
                                        draftAuthorIds.remove(author.id);
                                      } else {
                                        draftAuthorIds.add(author.id);
                                      }
                                    });
                                  },
                                ),
                            ],
                          ),
                        ],
                        if (_availableTags.isNotEmpty) ...[
                          const SizedBox(height: 16),
                          _SectionLabel(l10n.t('grid.tags')),
                          const SizedBox(height: 6),
                          TextField(
                            decoration: InputDecoration(
                              hintText: l10n.t('common.search'),
                              prefixIcon: const Icon(
                                LucideIcons.search,
                                size: 15,
                              ),
                              isDense: true,
                            ),
                            onChanged: (val) =>
                                setModalState(() => tagQuery = val),
                          ),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              for (final tag in activeTags.take(30))
                                TagBadge(
                                  name: tag.name,
                                  color: tag.color,
                                  selected: draftTagIds.contains(tag.id),
                                  onTap: () {
                                    setModalState(() {
                                      if (draftTagIds.contains(tag.id)) {
                                        draftTagIds.remove(tag.id);
                                      } else {
                                        draftTagIds.add(tag.id);
                                      }
                                    });
                                  },
                                ),
                            ],
                          ),
                        ],
                        const SizedBox(height: 16),
                        _SectionLabel(l10n.t('media.type_label')),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final type in _mediaTypes)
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
      await appState.setPostSort(draftSortBy, draftSortOrder);
      if (!mounted) return;
      setState(() {
        _source = draftSource;
        _selectedAuthorIds = draftAuthorIds;
        _selectedTagIds = draftTagIds;
        _mediaType = draftMediaType;
        _syncStatus = draftSyncStatus;
        _minRating = draftMinRating;
        _pageSize = draftPageSize;
        _page = 1;
        _lastSortBy = draftSortBy;
        _lastSortOrder = draftSortOrder;
        _exitSelection();
      });
      _loadPosts();
    }
  }

  void _clearAllFilters() {
    _searchController.clear();
    setState(() {
      _keyword = '';
      _source = null;
      _selectedAuthorIds = [];
      _selectedTagIds = [];
      _mediaType = null;
      _syncStatus = null;
      _minRating = null;
      _page = 1;
      _exitSelection();
    });
    _loadPosts();
  }

  int _resolveGridColumns(double width, int pref) {
    final minCols = width < 600 ? 1 : (width < 900 ? 2 : 3);
    final maxCols = width < 600 ? 3 : (width < 900 ? 4 : 6);
    if (pref <= 0) {
      return ((width + 14) / (width < 600 ? 185 : 235))
          .floor()
          .clamp(minCols, maxCols);
    }
    return pref.clamp(minCols, maxCols);
  }

  String _sortLabel(AppLocalizations l10n, String by, String order) {
    if (by == 'rating') return l10n.t('grid.sort_rating_desc');
    if (by == 'published_time') {
      return order == 'asc'
          ? l10n.t('grid.sort_published_asc')
          : l10n.t('grid.sort_published_desc');
    }
    return order == 'asc'
        ? l10n.t('grid.sort_import_asc')
        : l10n.t('grid.sort_import_desc');
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final screenWidth = MediaQuery.sizeOf(context).width;
    final isWide = screenWidth >= AppLayout.wideBreakpoint;
    final showBatchBar = _selectionMode || _selectedIds.isNotEmpty;
    final effectiveAspectRatio = appState.postAspectRatio;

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
                          l10n.t('common.post_collections'),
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
                      IconButton(
                        onPressed: () => _showDisplayOptionsSheet(screenWidth),
                        tooltip: l10n.t('grid.view_options'),
                        icon: const Icon(
                          LucideIcons.slidersHorizontal,
                          size: 17,
                        ),
                      ),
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
                            constraints: const BoxConstraints(maxWidth: 340),
                            child: _PostSearchField(
                              controller: _searchController,
                              placeholder: l10n.t('grid.search_posts'),
                              onClear: () {
                                _searchController.clear();
                                setState(() {
                                  _keyword = '';
                                  _page = 1;
                                });
                                _loadPosts();
                              },
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      MenuAnchor(
                        menuChildren: [
                          for (final opt in [
                            ('import_time', 'desc', l10n.t('grid.sort_import_desc')),
                            ('import_time', 'asc', l10n.t('grid.sort_import_asc')),
                            ('published_time', 'desc', l10n.t('grid.sort_published_desc')),
                            ('published_time', 'asc', l10n.t('grid.sort_published_asc')),
                            ('rating', 'desc', l10n.t('grid.sort_rating_desc')),
                          ])
                            MenuItemButton(
                              leadingIcon: Icon(
                                (appState.postSortBy == opt.$1 &&
                                        appState.postSortOrder == opt.$2)
                                    ? LucideIcons.check
                                    : LucideIcons.arrowUpDown,
                                size: 15,
                              ),
                              onPressed: () {
                                appState.setPostSort(opt.$1, opt.$2);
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
                              appState.postSortBy,
                              appState.postSortOrder,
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
                        child: _PostSearchField(
                          controller: _searchController,
                          placeholder: l10n.t('grid.search_posts'),
                          onClear: () {
                            _searchController.clear();
                            setState(() {
                              _keyword = '';
                              _page = 1;
                            });
                            _loadPosts();
                          },
                        ),
                      ),
                      const SizedBox(width: 4),
                      IconButton(
                        onPressed: () => _showDisplayOptionsSheet(screenWidth),
                        tooltip: l10n.t('grid.view_options'),
                        visualDensity: VisualDensity.compact,
                        icon: const Icon(
                          LucideIcons.slidersHorizontal,
                          size: 18,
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
              if (_hasActiveFilters)
                _ActiveFiltersStrip(
                  source: _source,
                  authorIds: _selectedAuthorIds,
                  tagIds: _selectedTagIds,
                  mediaType: _mediaType,
                  syncStatus: _syncStatus,
                  minRating: _minRating,
                  availableAuthors: _availableAuthors,
                  availableTags: _availableTags,
                  onRemoveSource: () {
                    setState(() {
                      _source = null;
                      _page = 1;
                    });
                    _loadPosts();
                  },
                  onRemoveAuthor: (id) {
                    setState(() {
                      _selectedAuthorIds.remove(id);
                      _page = 1;
                    });
                    _loadPosts();
                  },
                  onRemoveTag: (id) {
                    setState(() {
                      _selectedTagIds.remove(id);
                      _page = 1;
                    });
                    _loadPosts();
                  },
                  onRemoveMediaType: () {
                    setState(() {
                      _mediaType = null;
                      _page = 1;
                    });
                    _loadPosts();
                  },
                  onRemoveSyncStatus: () {
                    setState(() {
                      _syncStatus = null;
                      _page = 1;
                    });
                    _loadPosts();
                  },
                  onRemoveMinRating: () {
                    setState(() {
                      _minRating = null;
                      _page = 1;
                    });
                    _loadPosts();
                  },
                  onClearAll: _clearAllFilters,
                ),
              if (_isLoading && _posts.isNotEmpty)
                const LinearProgressIndicator(minHeight: 2),
              Expanded(
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    final width = constraints.maxWidth;
                    final padding = isWide ? 20.0 : 12.0;
                    final spacing = isWide ? 14.0 : 10.0;
                    final usable = (width - padding * 2).clamp(160.0, 3000.0);
                    final cols = _resolveGridColumns(
                      usable,
                      appState.postColumns,
                    );
                    final isList = appState.postLayoutMode == 'list';

                    final tileWidth = (usable - (cols - 1) * spacing) / cols;
                    final thumbWidth = (tileWidth - 12.0).clamp(60.0, 2000.0);
                    final thumbHeight =
                        thumbWidth /
                        PostCard.aspectRatioForKey(effectiveAspectRatio);
                    final hasAnySync = _posts.any(
                      (p) =>
                          p.errorKind != null ||
                          (p.syncStatus != null && p.syncStatus != 'COMPLETED'),
                    );
                    final hasAnyTags = _posts.any((p) => p.tags.isNotEmpty);
                    final metaHeight =
                        36.0 +
                        22.0 +
                        (hasAnySync ? 20.0 : 0.0) +
                        (hasAnyTags ? 26.0 : 0.0);
                    final mainAxisExtent =
                        12.0 + thumbHeight + 6.0 + metaHeight;

                    return RefreshIndicator(
                      onRefresh: _loadPosts,
                      child: CustomScrollView(
                        controller: _scrollController,
                        physics: const AlwaysScrollableScrollPhysics(),
                        slivers: [
                          if (_isLoading && _posts.isEmpty)
                            const SliverFillRemaining(
                              hasScrollBody: false,
                              child: Center(
                                child: CircularProgressIndicator.adaptive(),
                              ),
                            )
                          else if (_error != null && _posts.isEmpty)
                            SliverFillRemaining(
                              hasScrollBody: false,
                              child: _ErrorEmptyState(
                                icon: LucideIcons.circleAlert,
                                message: _error!,
                                actionLabel: l10n.t('common.retry'),
                                onAction: _loadPosts,
                              ),
                            )
                          else if (_posts.isEmpty)
                            SliverFillRemaining(
                              hasScrollBody: false,
                              child: _ErrorEmptyState(
                                icon: LucideIcons.fileText,
                                message: l10n.t('grid.empty_posts'),
                                actionLabel:
                                    (_keyword.isNotEmpty || _hasActiveFilters)
                                    ? l10n.t('common.clear_all')
                                    : l10n.t('post.create_btn'),
                                onAction:
                                    (_keyword.isNotEmpty || _hasActiveFilters)
                                    ? _clearAllFilters
                                    : () => CreatePostSheet.show(
                                        context,
                                        onCreated: _loadPosts,
                                      ),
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
                              sliver: isList
                                  ? SliverList(
                                      delegate: SliverChildBuilderDelegate(
                                        (ctx, index) {
                                          final post = _posts[index];
                                          return Padding(
                                            padding: EdgeInsets.only(
                                              bottom: index == _posts.length - 1
                                                  ? 0
                                                  : 10,
                                            ),
                                            child: PostCard(
                                              post: post,
                                              layoutMode: 'list',
                                              aspectRatioKey:
                                                  effectiveAspectRatio,
                                              isChecked: _selectedIds.contains(
                                                post.id,
                                              ),
                                              showCheckbox: _selectionMode,
                                              onToggleChecked: (val) =>
                                                  _togglePostChecked(post, val),
                                              onTap: () => _openPost(post),
                                              onMutated: _loadPosts,
                                            ),
                                          );
                                        },
                                        childCount: _posts.length,
                                      ),
                                    )
                                  : SliverGrid(
                                      gridDelegate:
                                          SliverGridDelegateWithFixedCrossAxisCount(
                                            crossAxisCount: cols,
                                            crossAxisSpacing: spacing,
                                            mainAxisSpacing: spacing,
                                            mainAxisExtent: mainAxisExtent,
                                          ),
                                      delegate: SliverChildBuilderDelegate(
                                        (ctx, index) {
                                          final post = _posts[index];
                                          return PostCard(
                                            post: post,
                                            layoutMode: 'grid',
                                            aspectRatioKey:
                                                effectiveAspectRatio,
                                            isChecked: _selectedIds.contains(
                                              post.id,
                                            ),
                                            showCheckbox: _selectionMode,
                                            onToggleChecked: (val) =>
                                                _togglePostChecked(post, val),
                                            onTap: () => _openPost(post),
                                            onMutated: _loadPosts,
                                          );
                                        },
                                        childCount: _posts.length,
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
                postIds: _selectedIds.toList(),
                posts: _posts
                    .where((p) => _selectedIds.contains(p.id))
                    .toList(),
                allVisibleSelected: _allVisibleSelected,
                canSelectVisible: _visibleIds.isNotEmpty,
                onToggleVisible: _toggleVisibleSelected,
                onMoved: () {
                  setState(_exitSelection);
                  _loadPosts();
                },
                onCancel: () => setState(_exitSelection),
              ),
            ),
        ],
      ),
    );
  }
}

class _PostSearchField extends StatelessWidget {
  final TextEditingController controller;
  final String placeholder;
  final VoidCallback onClear;

  const _PostSearchField({
    required this.controller,
    required this.placeholder,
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
          suffixIcon: ValueListenableBuilder<TextEditingValue>(
            valueListenable: controller,
            builder: (ctx, val, _) {
              if (val.text.isEmpty) return const SizedBox.shrink();
              return IconButton(
                onPressed: onClear,
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.x,
                  size: 14,
                  color: colorScheme.onSurfaceVariant,
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}

class _ActiveFiltersStrip extends StatelessWidget {
  final String? source;
  final List<String> authorIds;
  final List<String> tagIds;
  final String? mediaType;
  final String? syncStatus;
  final int? minRating;
  final List<Author> availableAuthors;
  final List<TagItem> availableTags;
  final VoidCallback onRemoveSource;
  final ValueChanged<String> onRemoveAuthor;
  final ValueChanged<String> onRemoveTag;
  final VoidCallback onRemoveMediaType;
  final VoidCallback onRemoveSyncStatus;
  final VoidCallback onRemoveMinRating;
  final VoidCallback onClearAll;

  const _ActiveFiltersStrip({
    required this.source,
    required this.authorIds,
    required this.tagIds,
    required this.mediaType,
    required this.syncStatus,
    required this.minRating,
    required this.availableAuthors,
    required this.availableTags,
    required this.onRemoveSource,
    required this.onRemoveAuthor,
    required this.onRemoveTag,
    required this.onRemoveMediaType,
    required this.onRemoveSyncStatus,
    required this.onRemoveMinRating,
    required this.onClearAll,
  });

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
      decoration: BoxDecoration(
        color: colorScheme.surface,
        border: Border(
          bottom: BorderSide(color: colorScheme.outlineVariant, width: 0.7),
        ),
      ),
      child: Wrap(
        spacing: 6,
        runSpacing: 6,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (source != null)
            InputChip(
              label: Text(l10n.platform(source)),
              visualDensity: VisualDensity.compact,
              onDeleted: onRemoveSource,
            ),
          for (final id in authorIds)
            InputChip(
              label: Text(
                availableAuthors
                        .where((a) => a.id == id)
                        .firstOrNull
                        ?.nickname ??
                    id,
              ),
              visualDensity: VisualDensity.compact,
              onDeleted: () => onRemoveAuthor(id),
            ),
          for (final id in tagIds)
            TagBadge(
              name:
                  availableTags.where((t) => t.id == id).firstOrNull?.name ??
                  id,
              color: availableTags.where((t) => t.id == id).firstOrNull?.color,
              onRemove: () => onRemoveTag(id),
            ),
          if (mediaType != null)
            InputChip(
              label: Text(l10n.mediaType(mediaType)),
              visualDensity: VisualDensity.compact,
              onDeleted: onRemoveMediaType,
            ),
          if (syncStatus != null)
            InputChip(
              label: Text(syncStatus!),
              visualDensity: VisualDensity.compact,
              onDeleted: onRemoveSyncStatus,
            ),
          if (minRating != null)
            InputChip(
              label: Text(
                l10n.t('grid.rating_stars_plus', {'stars': minRating}),
              ),
              visualDensity: VisualDensity.compact,
              onDeleted: onRemoveMinRating,
            ),
          TextButton(
            onPressed: onClearAll,
            child: Text(l10n.t('common.clear_all')),
          ),
        ],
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
