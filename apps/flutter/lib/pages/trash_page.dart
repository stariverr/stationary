import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/list_end_footer.dart';
import '../widgets/page_header.dart';
import '../widgets/selection.dart';
import '../widgets/premium_image.dart';

enum _TrashTab { all, post, media }

enum _TrashViewMode { grid, list }

class TrashPage extends StatefulWidget {
  const TrashPage({super.key});

  @override
  State<TrashPage> createState() => _TrashPageState();
}

class _TrashPageState extends State<TrashPage> {
  final _api = ApiService();
  final _searchController = TextEditingController();
  Timer? _debounce;

  List<TrashItem> _items = const [];
  int _total = 0;

  /// When scrolling, the number of pages loaded: a reload fetches all of
  /// them again so the scroll position survives. When paged, the page on
  /// screen. Resetting it to 1 starts from the top either way.
  int _page = 1;
  static const int _pageSize = 40;
  bool _loadingMore = false;
  int _requestToken = 0;
  final ScrollController _scrollController = ScrollController();

  bool _isLoading = true;
  bool _isActing = false;
  String? _error;

  _TrashTab _tab = _TrashTab.all;
  _TrashViewMode _viewMode = _TrashViewMode.grid;
  String _keyword = '';
  final Set<String> _selectedIds = {};
  String? _hoveredId;

  String? _lastLibraryId;
  int _lastDataVersion = -1;
  ListBrowsing? _lastBrowsing;
  bool get _paged => _lastBrowsing == ListBrowsing.pages;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    if (appState.activeLibraryId != _lastLibraryId ||
        appState.dataVersion != _lastDataVersion ||
        appState.listBrowsing != _lastBrowsing) {
      _lastLibraryId = appState.activeLibraryId;
      _lastBrowsing = appState.listBrowsing;
      _lastDataVersion = appState.dataVersion;
      _page = 1;
      _selectedIds.clear();
      unawaited(_loadTrash());
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  String get _tabQuery => switch (_tab) {
    _TrashTab.all => 'all',
    _TrashTab.post => 'post',
    _TrashTab.media => 'media',
  };

  Future<TrashListResult> _fetchPage(String libraryId, int page) {
    return _api.fetchTrash(
      libraryId,
      type: _tabQuery,
      keyword: _keyword.trim().isEmpty ? null : _keyword.trim(),
      page: page,
      count: _pageSize,
    );
  }

  Future<void> _loadTrash({bool silent = false}) async {
    final libId = AppScope.read(context).activeLibraryId;
    if (libId == null) {
      if (mounted) {
        setState(() {
          _items = const [];
          _total = 0;
          _isLoading = false;
          _error = null;
        });
      }
      return;
    }

    final reqId = ++_requestToken;
    if (mounted) {
      setState(() {
        if (!silent) {
          _isLoading = _items.isEmpty;
          _error = null;
        }
        _loadingMore = false;
      });
    }

    try {
      final results = await Future.wait([
        for (var p = _paged ? _page : 1; p <= _page; p++) _fetchPage(libId, p),
      ]);
      if (!mounted || reqId != _requestToken) return;
      final lastPage = (results.last.total / _pageSize).ceil();
      if (_paged &&
          results.last.list.isEmpty &&
          _page > 1 &&
          lastPage < _page) {
        _page = lastPage < 1 ? 1 : lastPage;
        _loadTrash();
        return;
      }
      final items = _dedupe([for (final r in results) ...r.list]);
      final existing = items.map((e) => e.id).toSet();
      setState(() {
        _items = items;
        _total = results.last.total;
        _selectedIds.removeWhere((id) => !existing.contains(id));
        _isLoading = false;
        _error = null;
      });
      _loadMoreIfShort();
    } catch (e) {
      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _isLoading = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  bool get _reachedEnd => _items.length >= _total;

  Future<void> _loadMore() async {
    final libId = AppScope.read(context).activeLibraryId;
    if (libId == null ||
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
      final result = await _fetchPage(libId, _page + 1);
      if (!mounted || reqId != _requestToken) return;
      setState(() {
        _page++;
        _items = _dedupe([..._items, ...result.list]);
        // An empty page means the total went stale; stop asking for more.
        _total = result.list.isEmpty ? _items.length : result.total;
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
    _loadTrash();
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
  List<TrashItem> _dedupe(List<TrashItem> items) {
    final seen = <String>{};
    return [
      for (final i in items)
        if (seen.add(i.id)) i,
    ];
  }

  void _onSearchChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 400), () {
      if (!mounted) return;
      setState(() {
        _keyword = value;
        _page = 1;
        _selectedIds.clear();
      });
      unawaited(_loadTrash());
    });
  }

  bool get _areAllVisibleSelected =>
      _items.isNotEmpty && _items.every((e) => _selectedIds.contains(e.id));

  List<TrashItem> get _selectedItems =>
      _items.where((e) => _selectedIds.contains(e.id)).toList();

  /// Selecting on a phone, started from the header's menu or, on Android,
  /// a long-press. On desktop the checks show whenever something is checked.
  bool _selecting = false;

  bool get _showsChecks => _selecting || _selectedIds.isNotEmpty;

  void _stopSelecting() => setState(() {
    _selecting = false;
    _selectedIds.clear();
  });

  void _toggleSelect(String id) {
    setState(() {
      if (_selectedIds.contains(id)) {
        _selectedIds.remove(id);
        if (_selectedIds.isEmpty && !SelectionGestures.staysInSelectMode) {
          _selecting = false;
        }
      } else {
        _selectedIds.add(id);
      }
    });
  }

  void _onItemTap(TrashItem item) {
    if (_showsChecks || SelectionGestures.isModifierClick) {
      _toggleSelect(item.id);
    } else {
      _openPreview(item);
    }
  }

  void _onItemLongPress(TrashItem item) {
    if (SelectionGestures.longPressSelects) {
      setState(() => _selecting = true);
      if (!_selectedIds.contains(item.id)) _toggleSelect(item.id);
    } else {
      _showTrashActionSheet(item);
    }
  }

  void _toggleSelectAll() {
    setState(() {
      if (_areAllVisibleSelected) {
        for (final item in _items) {
          _selectedIds.remove(item.id);
        }
      } else {
        for (final item in _items) {
          _selectedIds.add(item.id);
        }
      }
    });
  }

  Future<void> _restoreItems(List<TrashItem> targets) async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    if (libId == null || targets.isEmpty || _isActing) return;

    final postIds = targets.where((e) => e.isPost).map((e) => e.id).toList();
    final mediaIds = targets.where((e) => e.isMedia).map((e) => e.id).toList();

    setState(() => _isActing = true);
    try {
      await _api.restoreTrashItems(libId, postIds: postIds, mediaIds: mediaIds);
      if (!mounted) return;
      for (final item in targets) {
        _selectedIds.remove(item.id);
      }
      AppToast.success(
        context,
        _tr(
          'Restored ${targets.length} item(s).',
          '已还原 ${targets.length} 个项目。',
        ),
      );
      appState.notifyDataChanged();
      await _loadTrash(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isActing = false);
    }
  }

  Future<void> _confirmPermanentDelete(List<TrashItem> targets) async {
    final libId = AppScope.read(context).activeLibraryId;
    if (libId == null || targets.isEmpty || _isActing) return;

    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('trash.delete_forever')),
        content: Text(context.l10n.t('trash.delete_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(ctx).colorScheme.error,
              foregroundColor: Theme.of(ctx).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(context.l10n.t('trash.delete_forever')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;

    final postIds = targets.where((e) => e.isPost).map((e) => e.id).toList();
    final mediaIds = targets.where((e) => e.isMedia).map((e) => e.id).toList();

    setState(() => _isActing = true);
    try {
      await _api.deleteTrashItems(libId, postIds: postIds, mediaIds: mediaIds);
      if (!mounted) return;
      for (final item in targets) {
        _selectedIds.remove(item.id);
      }
      AppToast.success(context, _tr('Permanently deleted.', '已彻底删除。'));
      await _loadTrash(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isActing = false);
    }
  }

  Future<void> _confirmEmptyTrash() async {
    final libId = AppScope.read(context).activeLibraryId;
    if (libId == null || _total == 0 || _isActing) return;

    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('trash.empty_trash')),
        content: Text(context.l10n.t('trash.empty_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(ctx).colorScheme.error,
              foregroundColor: Theme.of(ctx).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(context.l10n.t('trash.empty_trash')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;

    setState(() => _isActing = true);
    try {
      await _api.emptyTrash(libId);
      if (!mounted) return;
      _selectedIds.clear();
      _page = 1;
      AppToast.success(context, _tr('Trash emptied.', '回收站已清空。'));
      await _loadTrash(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isActing = false);
    }
  }

  Future<void> _openPreview(TrashItem item) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.88,
        child: _TrashPreviewSheet(
          item: item,
          onRestore: () {
            Navigator.of(ctx).pop();
            unawaited(_restoreItems([item]));
          },
          onDelete: () {
            Navigator.of(ctx).pop();
            unawaited(_confirmPermanentDelete([item]));
          },
        ),
      ),
    );
  }

  String _itemTitle(TrashItem item) {
    final t = item.title?.trim();
    if (t != null && t.isNotEmpty && t.toLowerCase() != 'untitled') return t;
    final d = item.description?.trim();
    if (d != null && d.isNotEmpty) return d;
    return item.isPost
        ? context.l10n.t('post.untitled')
        : context.l10n.t('media.untitled');
  }

  String _itemTypeLabel(TrashItem item) {
    if (item.isPost) return context.l10n.t('post_detail.focus_post');
    return context.l10n.mediaType(item.mediaType ?? 'IMAGE');
  }

  String _formatDate(String? raw) {
    if (raw == null || raw.isEmpty) return '';
    final dt = DateTime.tryParse(raw)?.toLocal();
    if (dt == null) return raw;
    String two(int n) => n.toString().padLeft(2, '0');
    return '${dt.year}-${two(dt.month)}-${two(dt.day)} ${two(dt.hour)}:${two(dt.minute)}';
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final isWide = MediaQuery.sizeOf(context).width >= 768;

    return SelectionShortcuts(
      hasSelection: _selectedIds.isNotEmpty,
      onSelectAll: () {
        if (!_areAllVisibleSelected) _toggleSelectAll();
      },
      onClear: _stopSelecting,
      child: Scaffold(
        backgroundColor: AppColors.background(context),
        body: SafeArea(
          top: false,
          bottom: false,
          child: Column(
            children: [
              _buildHeader(context, isWide),
              _buildToolbar(context, isWide),
              Expanded(child: _buildBody(context, appState, isWide)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildSearchField(BuildContext context) {
    return ToolbarSearchField(
      controller: _searchController,
      hintText: context.l10n.t('common.search'),
      onChanged: _onSearchChanged,
      onClear: () {
        _searchController.clear();
        _onSearchChanged('');
      },
    );
  }

  Widget _buildHeader(BuildContext context, bool isWide) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    if (!isWide && _selecting) {
      return SelectionHeader(
        count: _selectedIds.length,
        onDone: _stopSelecting,
      );
    }
    final canEmpty = _total > 0 && !_isActing;
    return PageHeader(
      title: l10n.t('trash.title'),
      count: _total > 0 ? _total : null,
      actions: isWide
          ? [
              OutlinedButton.icon(
                onPressed: canEmpty ? _confirmEmptyTrash : null,
                style: OutlinedButton.styleFrom(
                  foregroundColor: cs.error,
                  side: BorderSide(
                    color: canEmpty
                        ? cs.error.withValues(alpha: 0.45)
                        : cs.outlineVariant,
                  ),
                ),
                icon: const Icon(LucideIcons.trash2, size: 15),
                label: Text(l10n.t('trash.empty_trash')),
              ),
            ]
          : [
              HeaderMenuButton(
                tooltip: l10n.t('common.more'),
                menuChildren: [
                  MenuItemButton(
                    leadingIcon: const Icon(LucideIcons.circleCheck, size: 16),
                    onPressed: () => setState(() => _selecting = true),
                    child: Text(l10n.t('common.select')),
                  ),
                  const Divider(height: 8),
                  for (final (mode, label) in [
                    (_TrashViewMode.grid, l10n.isZh ? '网格' : 'Grid'),
                    (_TrashViewMode.list, l10n.isZh ? '列表' : 'List'),
                  ])
                    CheckedMenuItem(
                      label: label,
                      checked: _viewMode == mode,
                      onPressed: () => setState(() => _viewMode = mode),
                    ),
                  const Divider(height: 8),
                  MenuItemButton(
                    leadingIcon: Icon(
                      LucideIcons.trash2,
                      size: 16,
                      color: cs.error,
                    ),
                    onPressed: canEmpty ? _confirmEmptyTrash : null,
                    child: Text(
                      l10n.t('trash.empty_trash'),
                      style: TextStyle(color: canEmpty ? cs.error : null),
                    ),
                  ),
                ],
              ),
            ],
    );
  }

  Widget _buildToolbar(BuildContext context, bool isWide) {
    final selected = _selectedItems;
    final cs = Theme.of(context).colorScheme;
    final tabs = SegmentedButton<_TrashTab>(
      showSelectedIcon: false,
      selected: {_tab},
      onSelectionChanged: (sel) {
        if (sel.isEmpty) return;
        final tab = sel.first;
        if (tab == _tab) return;
        setState(() {
          _tab = tab;
          _page = 1;
          _selectedIds.clear();
        });
        unawaited(_loadTrash());
      },
      segments: [
        ButtonSegment(
          value: _TrashTab.all,
          label: Text(context.l10n.t('trash.tab_all')),
        ),
        ButtonSegment(
          value: _TrashTab.post,
          label: Text(context.l10n.t('trash.tab_posts')),
        ),
        ButtonSegment(
          value: _TrashTab.media,
          label: Text(context.l10n.t('trash.tab_media')),
        ),
      ],
    );
    final selectionActions = <Widget>[
      FilledButton.tonalIcon(
        onPressed: _isActing ? null : () => _restoreItems(selected),
        icon: const Icon(LucideIcons.rotateCcw, size: 14),
        label: Text('${context.l10n.t('trash.restore')} (${selected.length})'),
      ),
      OutlinedButton.icon(
        onPressed: _isActing ? null : () => _confirmPermanentDelete(selected),
        style: OutlinedButton.styleFrom(
          foregroundColor: cs.error,
          side: BorderSide(color: cs.error.withValues(alpha: 0.45)),
        ),
        icon: const Icon(LucideIcons.trash2, size: 14),
        label: Text(context.l10n.t('trash.delete_forever')),
      ),
    ];

    if (isWide) {
      return PageToolbar(
        search: _buildSearchField(context),
        leading: [tabs],
        trailing: [
          if (selected.isNotEmpty) ...selectionActions,
          SegmentedButton<_TrashViewMode>(
            showSelectedIcon: false,
            selected: {_viewMode},
            onSelectionChanged: (sel) {
              if (sel.isNotEmpty) setState(() => _viewMode = sel.first);
            },
            segments: const [
              ButtonSegment(
                value: _TrashViewMode.grid,
                icon: Icon(LucideIcons.layoutGrid, size: 15),
              ),
              ButtonSegment(
                value: _TrashViewMode.list,
                icon: Icon(LucideIcons.list, size: 15),
              ),
            ],
          ),
        ],
      );
    }
    // On a phone the tabs get the full width under the search, and the
    // actions on the selection a row of their own.
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
      decoration: BoxDecoration(
        color: cs.surface,
        border: Border(bottom: BorderSide(color: cs.outlineVariant)),
      ),
      child: Column(
        children: [
          _buildSearchField(context),
          const SizedBox(height: 8),
          SegmentedButton<_TrashTab>(
            showSelectedIcon: false,
            expandedInsets: EdgeInsets.zero,
            selected: tabs.selected,
            onSelectionChanged: tabs.onSelectionChanged,
            segments: tabs.segments,
          ),
          if (selected.isNotEmpty) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                for (final action in selectionActions) ...[
                  if (action != selectionActions.first)
                    const SizedBox(width: 8),
                  Expanded(child: action),
                ],
              ],
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _showTrashActionSheet(TrashItem item) async {
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(
                _itemTitle(item),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(ctx),
                ),
              ),
            ),
            const Divider(height: 1),
            ListTile(
              leading: const Icon(LucideIcons.eye, size: 18),
              title: Text(_tr('Preview', '预览')),
              onTap: () {
                Navigator.of(ctx).pop();
                _openPreview(item);
              },
            ),
            ListTile(
              leading: const Icon(LucideIcons.rotateCcw, size: 18),
              title: Text(context.l10n.t('trash.restore')),
              onTap: () {
                Navigator.of(ctx).pop();
                _restoreItems([item]);
              },
            ),
            ListTile(
              leading: Icon(
                LucideIcons.trash2,
                size: 18,
                color: Theme.of(ctx).colorScheme.error,
              ),
              title: Text(
                context.l10n.t('trash.delete_forever'),
                style: TextStyle(color: Theme.of(ctx).colorScheme.error),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                _confirmPermanentDelete([item]);
              },
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  Widget _buildBody(BuildContext context, AppState appState, bool isWide) {
    if (appState.activeLibraryId == null) {
      return Center(
        child: Text(
          context.l10n.t('common.no_library'),
          style: TextStyle(color: AppColors.secondaryLabel(context)),
        ),
      );
    }

    if (_isLoading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                _error!,
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.secondaryLabel(context)),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _loadTrash,
                child: Text(context.l10n.t('common.retry')),
              ),
            ],
          ),
        ),
      );
    }

    if (_items.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 52,
              height: 52,
              decoration: BoxDecoration(
                color: AppColors.secondaryBackground(context),
                borderRadius: BorderRadius.circular(14),
              ),
              child: Icon(
                LucideIcons.inbox,
                size: 24,
                color: AppColors.secondaryLabel(context),
              ),
            ),
            const SizedBox(height: 12),
            Text(
              context.l10n.t('trash.empty_state'),
              style: TextStyle(
                fontSize: 13.5,
                color: AppColors.secondaryLabel(context),
              ),
            ),
          ],
        ),
      );
    }

    final horizPad = isWide ? 24.0 : 12.0;

    return LayoutBuilder(
      builder: (context, constraints) {
        final avail = (constraints.maxWidth - horizPad * 2).clamp(
          200.0,
          4000.0,
        );
        final cols = isWide
            ? (avail / 210).floor().clamp(2, 6)
            : (avail / 165).floor().clamp(2, 3);
        const spacing = 14.0;
        final cellWidth = (avail - spacing * (cols - 1)) / cols;
        final thumbHeight = (cellWidth - 8) * 0.75;
        final tileHeight = thumbHeight + 52;

        return RefreshIndicator.adaptive(
          onRefresh: () => _loadTrash(silent: true),
          child: NotificationListener<ScrollNotification>(
            onNotification: (n) {
              if (isNearListEnd(n)) _loadMore();
              return false;
            },
            child: CustomScrollView(
              controller: _scrollController,
              slivers: [
                if (_viewMode == _TrashViewMode.grid)
                  SliverPadding(
                    padding: EdgeInsets.fromLTRB(horizPad, 16, horizPad, 24),
                    sliver: SliverGrid(
                      gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                        crossAxisCount: cols,
                        mainAxisSpacing: 16,
                        crossAxisSpacing: spacing,
                        mainAxisExtent: tileHeight,
                      ),
                      delegate: SliverChildBuilderDelegate(
                        (context, index) =>
                            _buildGridCard(context, _items[index]),
                        childCount: _items.length,
                      ),
                    ),
                  )
                else
                  SliverPadding(
                    padding: EdgeInsets.fromLTRB(horizPad, 8, horizPad, 24),
                    sliver: SliverList(
                      delegate: SliverChildBuilderDelegate(
                        (context, index) =>
                            _buildListRow(context, _items[index]),
                        childCount: _items.length,
                      ),
                    ),
                  ),
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: _paged
                        ? ListPager(
                            page: _page,
                            pageCount: (_total / _pageSize).ceil(),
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
            ),
          ),
        );
      },
    );
  }

  Widget _buildGridCard(BuildContext context, TrashItem item) {
    final selected = _selectedIds.contains(item.id);
    final hovered = _hoveredId == item.id;
    final showCheck = selected || _showsChecks || hovered;
    final coverUrl = item.previews.thumbnail?.url ?? item.url;

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hoveredId = item.id),
      onExit: (_) {
        if (_hoveredId == item.id) setState(() => _hoveredId = null);
      },
      child: Material(
        color: selected
            ? Theme.of(context).colorScheme.tertiary.withValues(alpha: 0.08)
            : (hovered
                  ? AppColors.fill(context).withValues(alpha: 0.45)
                  : Colors.transparent),
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => _onItemTap(item),
          onLongPress: () => _onItemLongPress(item),
          onSecondaryTapUp: (_) => _showTrashActionSheet(item),
          child: Padding(
            padding: const EdgeInsets.all(4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: selected
                                ? Theme.of(context).colorScheme.tertiary
                                : AppColors.separator(
                                    context,
                                  ).withValues(alpha: 0.35),
                            width: selected ? 2 : 0.6,
                          ),
                        ),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(9.5),
                          child: coverUrl != null && coverUrl.isNotEmpty
                              ? PremiumImage(
                                  imageUrl: _api.resolveUrl(coverUrl),
                                  fit: BoxFit.cover,
                                )
                              : Container(
                                  color: AppColors.secondaryBackground(context),
                                  child: Center(
                                    child: Icon(
                                      item.isPost
                                          ? LucideIcons.fileText
                                          : (item.mediaType == 'VIDEO'
                                                ? LucideIcons.video
                                                : LucideIcons.image),
                                      size: 28,
                                      color: AppColors.secondaryLabel(context),
                                    ),
                                  ),
                                ),
                        ),
                      ),
                      if (showCheck)
                        Positioned(
                          top: 2,
                          left: 2,
                          child: SelectionCheck(
                            checked: selected,
                            onTap: () => _toggleSelect(item.id),
                          ),
                        ),
                      Positioned(
                        top: 6,
                        right: 6,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (item.isPost && (item.mediaCount ?? 0) > 1) ...[
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 5,
                                  vertical: 2,
                                ),
                                decoration: BoxDecoration(
                                  color: Colors.black.withValues(alpha: 0.6),
                                  borderRadius: BorderRadius.circular(5),
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    const Icon(
                                      LucideIcons.layers,
                                      size: 10,
                                      color: Colors.white,
                                    ),
                                    const SizedBox(width: 3),
                                    Text(
                                      '${item.mediaCount}',
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 10,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 4),
                            ],
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 6,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.background(
                                  context,
                                ).withValues(alpha: 0.88),
                                borderRadius: BorderRadius.circular(5),
                              ),
                              child: Text(
                                _itemTypeLabel(item),
                                style: TextStyle(
                                  fontSize: 9.5,
                                  fontWeight: FontWeight.w600,
                                  color: AppColors.label(context),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 6),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Text(
                    _itemTitle(item),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                      color: AppColors.label(context),
                    ),
                  ),
                ),
                const SizedBox(height: 2),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Row(
                    children: [
                      if (item.source != 'UNKNOWN') ...[
                        Text(
                          context.l10n.platform(item.source),
                          style: TextStyle(
                            fontSize: 11,
                            color: AppColors.platformColor(
                              item.source,
                              context,
                            ),
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                        const SizedBox(width: 6),
                      ],
                      Expanded(
                        child: Text(
                          _formatDate(item.recycleTime),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11,
                            color: AppColors.secondaryLabel(context),
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildListRow(BuildContext context, TrashItem item) {
    final selected = _selectedIds.contains(item.id);
    final coverUrl = item.previews.thumbnail?.url ?? item.url;

    return Material(
      color: selected
          ? Theme.of(context).colorScheme.tertiary.withValues(alpha: 0.08)
          : Colors.transparent,
      child: InkWell(
        onTap: () => _onItemTap(item),
        onLongPress: () => _onItemLongPress(item),
        onSecondaryTapUp: (_) => _showTrashActionSheet(item),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
          decoration: BoxDecoration(
            border: Border(
              bottom: BorderSide(
                color: AppColors.separator(context).withValues(alpha: 0.35),
                width: 0.5,
              ),
            ),
          ),
          child: Row(
            children: [
              if (_showsChecks) ...[
                SelectionCheck(
                  checked: selected,
                  overMedia: false,
                  size: 20,
                  onTap: () => _toggleSelect(item.id),
                ),
                const SizedBox(width: 6),
              ],
              SizedBox(
                width: 36,
                height: 36,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: coverUrl != null && coverUrl.isNotEmpty
                      ? PremiumImage(
                          imageUrl: _api.resolveUrl(coverUrl),
                          fit: BoxFit.cover,
                        )
                      : Container(
                          color: AppColors.secondaryBackground(context),
                          child: Icon(
                            item.isPost
                                ? LucideIcons.fileText
                                : LucideIcons.image,
                            size: 16,
                            color: AppColors.secondaryLabel(context),
                          ),
                        ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _itemTitle(item),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w500,
                        color: AppColors.label(context),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      [
                        _itemTypeLabel(item),
                        if (item.authorName != null &&
                            item.authorName!.isNotEmpty)
                          item.authorName!,
                        if (item.source != 'UNKNOWN')
                          context.l10n.platform(item.source),
                        _formatDate(item.recycleTime),
                      ].where((s) => s.isNotEmpty).join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 11.5,
                        color: AppColors.secondaryLabel(context),
                      ),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: context.l10n.t('trash.restore'),
                onPressed: _isActing ? null : () => _restoreItems([item]),
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.rotateCcw,
                  size: 16,
                  color: Theme.of(context).colorScheme.primary,
                ),
              ),
              IconButton(
                tooltip: context.l10n.t('trash.delete_forever'),
                onPressed: _isActing
                    ? null
                    : () => _confirmPermanentDelete([item]),
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.trash2,
                  size: 16,
                  color: AppColors.destructive(context),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TrashPreviewSheet extends StatefulWidget {
  final TrashItem item;
  final VoidCallback onRestore;
  final VoidCallback onDelete;

  const _TrashPreviewSheet({
    required this.item,
    required this.onRestore,
    required this.onDelete,
  });

  @override
  State<_TrashPreviewSheet> createState() => _TrashPreviewSheetState();
}

class _TrashPreviewSheetState extends State<_TrashPreviewSheet> {
  final _api = ApiService();
  List<Media> _mediaList = const [];
  bool _loading = false;
  int _index = 0;

  @override
  void initState() {
    super.initState();
    if (widget.item.isPost) {
      unawaited(_loadPostMedia());
    }
  }

  Future<void> _loadPostMedia() async {
    setState(() => _loading = true);
    try {
      final list = await _api.fetchPostMedia(widget.item.id, limit: 100);
      if (mounted) {
        setState(() {
          _mediaList = list;
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final title = (item.title?.trim().isNotEmpty ?? false)
        ? item.title!
        : (item.description?.trim().isNotEmpty ?? false)
        ? item.description!
        : (item.isPost
              ? context.l10n.t('post.untitled')
              : context.l10n.t('media.untitled'));

    final activeMedia = _mediaList.isNotEmpty
        ? _mediaList[_index.clamp(0, _mediaList.length - 1)]
        : null;
    final displayUrl = activeMedia != null
        ? (activeMedia.previews.poster?.url ??
              activeMedia.previews.thumbnail?.url ??
              activeMedia.url)
        : (item.previews.poster?.url ??
              item.previews.thumbnail?.url ??
              item.url);

    return Scaffold(
      backgroundColor: AppColors.background(context),
      appBar: AppBar(
        title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          FilledButton.tonal(
            onPressed: widget.onRestore,
            style: FilledButton.styleFrom(visualDensity: VisualDensity.compact),
            child: Text(context.l10n.t('trash.restore')),
          ),
          IconButton(
            tooltip: context.l10n.t('trash.delete_forever'),
            onPressed: widget.onDelete,
            icon: Icon(
              LucideIcons.trash2,
              size: 18,
              color: AppColors.destructive(context),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  if (item.authorName != null && item.authorName!.isNotEmpty)
                    Text(
                      '${item.authorName!} · ',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: AppColors.label(context),
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  if (item.source != 'UNKNOWN')
                    Text(
                      '${context.l10n.platform(item.source)} · ',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: AppColors.platformColor(item.source, context),
                      ),
                    ),
                  if (_mediaList.length > 1)
                    Text(
                      '${_index + 1} / ${_mediaList.length}',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: AppColors.secondaryLabel(context),
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 12),
              Expanded(
                child: _loading && displayUrl == null
                    ? const Center(child: CircularProgressIndicator())
                    : (displayUrl != null && displayUrl.isNotEmpty)
                    ? Stack(
                        alignment: Alignment.center,
                        children: [
                          ClipRRect(
                            borderRadius: BorderRadius.circular(12),
                            child: PremiumImage(
                              imageUrl: _api.resolveUrl(displayUrl),
                              fit: BoxFit.contain,
                            ),
                          ),
                          if (_mediaList.length > 1 && _index > 0)
                            Positioned(
                              left: 8,
                              child: IconButton.filledTonal(
                                onPressed: () => setState(() => _index--),
                                style: IconButton.styleFrom(
                                  backgroundColor: Colors.black.withValues(
                                    alpha: 0.55,
                                  ),
                                  foregroundColor: Colors.white,
                                ),
                                icon: const Icon(
                                  LucideIcons.chevronLeft,
                                  size: 18,
                                ),
                              ),
                            ),
                          if (_mediaList.length > 1 &&
                              _index < _mediaList.length - 1)
                            Positioned(
                              right: 8,
                              child: IconButton.filledTonal(
                                onPressed: () => setState(() => _index++),
                                style: IconButton.styleFrom(
                                  backgroundColor: Colors.black.withValues(
                                    alpha: 0.55,
                                  ),
                                  foregroundColor: Colors.white,
                                ),
                                icon: const Icon(
                                  LucideIcons.chevronRight,
                                  size: 18,
                                ),
                              ),
                            ),
                        ],
                      )
                    : Center(
                        child: Text(
                          item.description?.trim().isNotEmpty == true
                              ? item.description!
                              : title,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 14,
                            color: AppColors.secondaryLabel(context),
                          ),
                        ),
                      ),
              ),
              if (_mediaList.length > 1) ...[
                const SizedBox(height: 12),
                SizedBox(
                  height: 58,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: _mediaList.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 8),
                    itemBuilder: (context, i) {
                      final m = _mediaList[i];
                      final thumb = m.previews.thumbnail?.url ?? m.url;
                      final active = i == _index;
                      return GestureDetector(
                        onTap: () => setState(() => _index = i),
                        child: Container(
                          width: 58,
                          height: 58,
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(
                              color: active
                                  ? AppColors.primary(context)
                                  : AppColors.separator(context),
                              width: active ? 2 : 0.7,
                            ),
                          ),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(7),
                            child: thumb != null && thumb.isNotEmpty
                                ? PremiumImage(
                                    imageUrl: _api.resolveUrl(thumb),
                                    fit: BoxFit.cover,
                                  )
                                : Icon(
                                    LucideIcons.image,
                                    size: 18,
                                    color: AppColors.secondaryLabel(context),
                                  ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
