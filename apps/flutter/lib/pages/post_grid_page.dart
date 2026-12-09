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
import '../widgets/page_header.dart';
import '../widgets/post_card.dart';
import '../widgets/selection.dart';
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

  /// When scrolling, the number of pages loaded: a reload fetches all of
  /// them again so the scroll position survives. When paged, the page on
  /// screen. Resetting it to 1 starts from the top either way.
  int _page = 1;
  static const int _pageSize = 40;
  int _total = 0;
  bool _loadingMore = false;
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

    if (appState.listBrowsing != _lastBrowsing) {
      _lastBrowsing = appState.listBrowsing;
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

  Future<PostListResult> _fetchPage(String libraryId, int page) {
    final appState = AppScope.read(context);
    return ApiService().fetchPosts(
      libraryId,
      keyword: _keyword.isNotEmpty ? _keyword : null,
      source: _source,
      sortBy: appState.postSortBy,
      sortOrder: appState.postSortOrder,
      page: page,
      count: _pageSize,
      authorIds: _selectedAuthorIds,
      tagIds: _selectedTagIds,
      mediaType: _mediaType,
      syncStatus: _syncStatus,
      minRating: _minRating,
    );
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
          results.last.posts.isEmpty &&
          _page > 1 &&
          lastPage < _page) {
        _page = lastPage < 1 ? 1 : lastPage;
        _loadPosts();
        return;
      }
      setState(() {
        _posts = _dedupe([for (final r in results) ...r.posts]);
        _total = results.last.total;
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

  bool get _reachedEnd => _posts.length >= _total;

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
        _posts = _dedupe([..._posts, ...result.posts]);
        // An empty page means the total went stale; stop asking for more.
        _total = result.posts.isEmpty ? _posts.length : result.total;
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
    _loadPosts();
    if (_scrollController.hasClients) _scrollController.jumpTo(0);
  }

  /// Keeps loading while the loaded posts do not yet fill the viewport,
  /// since no scroll will come to ask for the next page.
  void _loadMoreIfShort() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scrollController.hasClients) return;
      if (_scrollController.position.extentAfter < loadMoreThreshold) {
        _loadMore();
      }
    });
  }

  /// Pages can shift while new posts arrive, so drop repeats by id.
  List<PostListItem> _dedupe(List<PostListItem> items) {
    final seen = <String>{};
    return [
      for (final p in items)
        if (seen.add(p.id)) p,
    ];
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
        if (_selectedIds.isEmpty && !SelectionGestures.staysInSelectMode) {
          _selectionMode = false;
        }
      }
    });
  }

  void _selectAllVisible() {
    if (_posts.isEmpty) return;
    setState(() {
      _selectedIds.addAll(_visibleIds);
      _selectionMode = true;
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
    if (_selectionMode ||
        _selectedIds.isNotEmpty ||
        SelectionGestures.isModifierClick) {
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
      await appState.setPostSort(draftSortBy, draftSortOrder);
      if (!mounted) return;
      setState(() {
        _source = draftSource;
        _selectedAuthorIds = draftAuthorIds;
        _selectedTagIds = draftTagIds;
        _mediaType = draftMediaType;
        _syncStatus = draftSyncStatus;
        _minRating = draftMinRating;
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
      return ((width + 14) / (width < 600 ? 185 : 235)).floor().clamp(
        minCols,
        maxCols,
      );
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

  Future<void> _openCreatePost() async {
    final appState = AppScope.read(context);
    if (appState.activeLibrary == null) {
      AppToast.warning(context, context.l10n.t('common.no_library'));
      return;
    }
    await CreatePostSheet.show(
      context,
      onCreated: () => appState.notifyDataChanged(),
    );
  }

  Widget _buildHeader(BuildContext context, bool isWide, double width) {
    final l10n = context.l10n;
    if (!isWide && _selectionMode) {
      return SelectionHeader(
        count: _selectedIds.length,
        onDone: () => setState(_exitSelection),
      );
    }
    return PageHeader(
      title: l10n.t('common.post_collections'),
      count: _total > 0 ? _total : null,
      actions: isWide
          ? [
              ToolbarIconButton(
                icon: LucideIcons.slidersHorizontal,
                tooltip: l10n.t('grid.view_options'),
                onPressed: () => _showDisplayOptionsSheet(width),
              ),
            ]
          : [
              IconButton(
                tooltip: l10n.t('post.create_btn'),
                onPressed: _openCreatePost,
                icon: const Icon(LucideIcons.plus, size: 22),
              ),
              HeaderMenuButton(
                tooltip: l10n.t('common.more'),
                menuChildren: [
                  MenuItemButton(
                    leadingIcon: const Icon(LucideIcons.circleCheck, size: 16),
                    onPressed: () => setState(() => _selectionMode = true),
                    child: Text(l10n.t('common.select')),
                  ),
                  MenuItemButton(
                    leadingIcon: const Icon(
                      LucideIcons.slidersHorizontal,
                      size: 16,
                    ),
                    onPressed: () => _showDisplayOptionsSheet(width),
                    child: Text(l10n.t('grid.view_options')),
                  ),
                ],
              ),
            ],
    );
  }

  void _clearSearch() {
    _searchController.clear();
    setState(() {
      _keyword = '';
      _page = 1;
    });
    _loadPosts();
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
                _buildHeader(context, isWide, screenWidth),
                PageToolbar(
                  search: ToolbarSearchField(
                    controller: _searchController,
                    hintText: l10n.t('grid.search_posts'),
                    onClear: _clearSearch,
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
                              'import_time',
                              'desc',
                              l10n.t('grid.sort_import_desc'),
                            ),
                            (
                              'import_time',
                              'asc',
                              l10n.t('grid.sort_import_asc'),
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
                                  appState.postSortBy == opt.$1 &&
                                  appState.postSortOrder == opt.$2,
                              onPressed: () =>
                                  appState.setPostSort(opt.$1, opt.$2),
                            ),
                        ],
                        builder: (ctx, ctrl, child) {
                          final label = _sortLabel(
                            l10n,
                            appState.postSortBy,
                            appState.postSortOrder,
                          );
                          void toggle() =>
                              ctrl.isOpen ? ctrl.close() : ctrl.open();
                          return TextButton.icon(
                            onPressed: toggle,
                            style: TextButton.styleFrom(
                              foregroundColor: colorScheme.onSurfaceVariant,
                            ),
                            icon: const Icon(LucideIcons.arrowUpDown, size: 14),
                            label: ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 180),
                              child: Text(
                                label,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          );
                        },
                      ),
                  ],
                ),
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
                            (p.syncStatus != null &&
                                p.syncStatus != 'COMPLETED'),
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
                        child: NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (isNearListEnd(n)) _loadMore();
                            return false;
                          },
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
                                        (_keyword.isNotEmpty ||
                                            _hasActiveFilters)
                                        ? l10n.t('common.clear_all')
                                        : l10n.t('post.create_btn'),
                                    onAction:
                                        (_keyword.isNotEmpty ||
                                            _hasActiveFilters)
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
                                          delegate: SliverChildBuilderDelegate((
                                            ctx,
                                            index,
                                          ) {
                                            final post = _posts[index];
                                            return Padding(
                                              padding: EdgeInsets.only(
                                                bottom:
                                                    index == _posts.length - 1
                                                    ? 0
                                                    : 10,
                                              ),
                                              child: PostCard(
                                                post: post,
                                                layoutMode: 'list',
                                                aspectRatioKey:
                                                    effectiveAspectRatio,
                                                isChecked: _selectedIds
                                                    .contains(post.id),
                                                showCheckbox:
                                                    _selectionMode ||
                                                    _selectedIds.isNotEmpty,
                                                onToggleChecked: (val) =>
                                                    _togglePostChecked(
                                                      post,
                                                      val,
                                                    ),
                                                onTap: () => _openPost(post),
                                                onLongPress:
                                                    SelectionGestures
                                                        .longPressSelects
                                                    ? () => _togglePostChecked(
                                                        post,
                                                        true,
                                                      )
                                                    : null,
                                                onMutated: _loadPosts,
                                              ),
                                            );
                                          }, childCount: _posts.length),
                                        )
                                      : SliverGrid(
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
                                            final post = _posts[index];
                                            return PostCard(
                                              post: post,
                                              layoutMode: 'grid',
                                              aspectRatioKey:
                                                  effectiveAspectRatio,
                                              isChecked: _selectedIds.contains(
                                                post.id,
                                              ),
                                              showCheckbox:
                                                  _selectionMode ||
                                                  _selectedIds.isNotEmpty,
                                              onToggleChecked: (val) =>
                                                  _togglePostChecked(post, val),
                                              onTap: () => _openPost(post),
                                              onLongPress:
                                                  SelectionGestures
                                                      .longPressSelects
                                                  ? () => _togglePostChecked(
                                                      post,
                                                      true,
                                                    )
                                                  : null,
                                              onMutated: _loadPosts,
                                            );
                                          }, childCount: _posts.length),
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
