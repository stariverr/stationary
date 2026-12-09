import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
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
  int _page = 1;
  static const int _pageSize = 20;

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

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    if (appState.activeLibraryId != _lastLibraryId ||
        appState.dataVersion != _lastDataVersion) {
      _lastLibraryId = appState.activeLibraryId;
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
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  String get _tabQuery => switch (_tab) {
        _TrashTab.all => 'all',
        _TrashTab.post => 'post',
        _TrashTab.media => 'media',
      };

  int get _totalPages => (_total / _pageSize).ceil().clamp(1, 999999);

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

    if (!silent && mounted) {
      setState(() {
        _isLoading = _items.isEmpty;
        _error = null;
      });
    }

    try {
      final result = await _api.fetchTrash(
        libId,
        type: _tabQuery,
        keyword: _keyword.trim().isEmpty ? null : _keyword.trim(),
        page: _page,
        count: _pageSize,
      );
      if (!mounted) return;
      final existing = result.list.map((e) => e.id).toSet();
      setState(() {
        _items = result.list;
        _total = result.total;
        _selectedIds.removeWhere((id) => !existing.contains(id));
        _isLoading = false;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isLoading = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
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

  void _toggleSelect(String id) {
    setState(() {
      if (_selectedIds.contains(id)) {
        _selectedIds.remove(id);
      } else {
        _selectedIds.add(id);
      }
    });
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
      await _api.restoreTrashItems(
        libId,
        postIds: postIds,
        mediaIds: mediaIds,
      );
      if (!mounted) return;
      for (final item in targets) {
        _selectedIds.remove(item.id);
      }
      AppToast.success(
        context,
        _tr('Restored ${targets.length} item(s).', '已还原 ${targets.length} 个项目。'),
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
      await _api.deleteTrashItems(
        libId,
        postIds: postIds,
        mediaIds: mediaIds,
      );
      if (!mounted) return;
      for (final item in targets) {
        _selectedIds.remove(item.id);
      }
      AppToast.success(
        context,
        _tr('Permanently deleted.', '已彻底删除。'),
      );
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

    return Scaffold(
      backgroundColor: AppColors.background(context),
      body: SafeArea(
        top: isWide,
        bottom: false,
        child: Column(
          children: [
            _buildHeader(context, appState, isWide),
            _buildToolbar(context, isWide),
            if (!_isLoading && _error == null && _items.isNotEmpty)
              Container(
                width: double.infinity,
                padding: EdgeInsets.symmetric(
                  horizontal: isWide ? 24 : 12,
                  vertical: 7,
                ),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surfaceContainer,
                  border: Border(
                    bottom: BorderSide(
                      color: AppColors.warning(context).withValues(alpha: 0.35),
                      width: 0.5,
                    ),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      LucideIcons.triangleAlert,
                      size: 14,
                      color: AppColors.warning(context),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _tr(
                          'Items in Trash can be restored or permanently purged.',
                          '回收站中的项目可以还原或彻底清除。',
                        ),
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.secondaryLabel(context),
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            Expanded(child: _buildBody(context, appState, isWide)),
            if (!_isLoading && _error == null && _totalPages > 1)
              _buildPagination(context),
          ],
        ),
      ),
    );
  }

  Widget _buildSearchField(BuildContext context) {
    return SizedBox(
      height: 36,
      child: TextField(
        controller: _searchController,
        onChanged: _onSearchChanged,
        style: TextStyle(fontSize: 13.5, color: AppColors.label(context)),
        decoration: InputDecoration(
          hintText: context.l10n.t('common.search'),
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 10,
            vertical: 8,
          ),
          prefixIcon: Icon(
            LucideIcons.search,
            size: 15,
            color: AppColors.secondaryLabel(context),
          ),
          prefixIconConstraints: const BoxConstraints(
            minWidth: 34,
            minHeight: 34,
          ),
          suffixIcon: _searchController.text.isNotEmpty
              ? IconButton(
                  onPressed: () {
                    _searchController.clear();
                    _onSearchChanged('');
                  },
                  icon: Icon(
                    LucideIcons.x,
                    size: 14,
                    color: AppColors.secondaryLabel(context),
                  ),
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints.tightFor(
                    width: 28,
                    height: 28,
                  ),
                )
              : null,
        ),
      ),
    );
  }

  Widget _buildHeader(BuildContext context, AppState appState, bool isWide) {
    final cs = Theme.of(context).colorScheme;
    if (!isWide) {
      return Container(
        height: 48,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: AppColors.background(context),
          border: Border(
            bottom: BorderSide(
              color: AppColors.separator(context).withValues(alpha: 0.4),
              width: 0.5,
            ),
          ),
        ),
        child: Row(
          children: [
            Expanded(child: _buildSearchField(context)),
            const SizedBox(width: 4),
            IconButton(
              tooltip: context.l10n.t('trash.empty_trash'),
              onPressed:
                  (_total == 0 || _isActing) ? null : _confirmEmptyTrash,
              visualDensity: VisualDensity.compact,
              icon: Icon(
                LucideIcons.trash2,
                size: 17,
                color: (_total == 0 || _isActing)
                    ? AppColors.tertiaryLabel(context)
                    : cs.error,
              ),
            ),
          ],
        ),
      );
    }

    return Container(
      height: 56,
      padding: const EdgeInsets.symmetric(horizontal: 24),
      decoration: BoxDecoration(
        color: AppColors.background(context),
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.4),
            width: 0.5,
          ),
        ),
      ),
      child: Row(
        children: [
          Flexible(
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Flexible(
                  child: Text(
                    context.l10n.t('trash.title'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                      letterSpacing: -0.2,
                    ),
                  ),
                ),
                if (appState.activeLibrary != null) ...[
                  const SizedBox(width: 10),
                  Flexible(
                    child: Text(
                      '${appState.activeLibrary!.name} · $_total',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12,
                        color: AppColors.secondaryLabel(context),
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Align(
              alignment: Alignment.centerRight,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 240),
                child: _buildSearchField(context),
              ),
            ),
          ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            onPressed: (_total == 0 || _isActing) ? null : _confirmEmptyTrash,
            style: OutlinedButton.styleFrom(
              foregroundColor: cs.error,
              side: BorderSide(
                color: (_total == 0 || _isActing)
                    ? cs.outlineVariant
                    : cs.error.withValues(alpha: 0.45),
              ),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              minimumSize: const Size(0, 34),
              textStyle: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
            icon: const Icon(LucideIcons.trash2, size: 14),
            label: Text(context.l10n.t('trash.empty_trash')),
          ),
        ],
      ),
    );
  }

  Widget _buildToolbar(BuildContext context, bool isWide) {
    final selected = _selectedItems;
    final cs = Theme.of(context).colorScheme;

    return Container(
      constraints: const BoxConstraints(minHeight: 46),
      padding: EdgeInsets.symmetric(
        horizontal: isWide ? 24 : 12,
        vertical: 6,
      ),
      decoration: BoxDecoration(
        color: AppColors.background(context),
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.4),
            width: 0.5,
          ),
        ),
      ),
      child: Wrap(
        spacing: 12,
        runSpacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        alignment: WrapAlignment.spaceBetween,
        children: [
          SegmentedButton<_TrashTab>(
            showSelectedIcon: false,
            style: const ButtonStyle(
              visualDensity: VisualDensity.compact,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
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
                label: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    _tab == _TrashTab.all
                        ? '${context.l10n.t('trash.tab_all')} ($_total)'
                        : context.l10n.t('trash.tab_all'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
              ),
              ButtonSegment(
                value: _TrashTab.post,
                label: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    _tab == _TrashTab.post
                        ? '${context.l10n.t('trash.tab_posts')} ($_total)'
                        : context.l10n.t('trash.tab_posts'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
              ),
              ButtonSegment(
                value: _TrashTab.media,
                label: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    _tab == _TrashTab.media
                        ? '${context.l10n.t('trash.tab_media')} ($_total)'
                        : context.l10n.t('trash.tab_media'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
              ),
            ],
          ),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (_items.isNotEmpty)
                InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: _toggleSelectAll,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 4,
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Checkbox(
                          value: _areAllVisibleSelected,
                          onChanged: (_) => _toggleSelectAll(),
                          visualDensity: VisualDensity.compact,
                          materialTapTargetSize:
                              MaterialTapTargetSize.shrinkWrap,
                        ),
                        const SizedBox(width: 4),
                        Text(
                          _areAllVisibleSelected
                              ? context.l10n.t('common.deselect_all')
                              : context.l10n.t('common.select_all'),
                          style: TextStyle(
                            fontSize: 13,
                            color: AppColors.label(context),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              if (selected.isNotEmpty) ...[
                FilledButton.tonalIcon(
                  onPressed: _isActing ? null : () => _restoreItems(selected),
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  icon: const Icon(LucideIcons.rotateCcw, size: 14),
                  label: Text(
                    '${context.l10n.t('trash.restore')} (${selected.length})',
                  ),
                ),
                OutlinedButton.icon(
                  onPressed:
                      _isActing ? null : () => _confirmPermanentDelete(selected),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: cs.error,
                    side: BorderSide(color: cs.error.withValues(alpha: 0.45)),
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  icon: const Icon(LucideIcons.trash2, size: 14),
                  label: Text(context.l10n.t('trash.delete_forever')),
                ),
              ],
              SegmentedButton<_TrashViewMode>(
                showSelectedIcon: false,
                style: const ButtonStyle(
                  visualDensity: VisualDensity.compact,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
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
          ),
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
        final avail = (constraints.maxWidth - horizPad * 2).clamp(200.0, 4000.0);
        final cols = isWide
            ? (avail / 210).floor().clamp(2, 6)
            : (avail / 165).floor().clamp(2, 3);
        const spacing = 14.0;
        final cellWidth = (avail - spacing * (cols - 1)) / cols;
        final thumbHeight = (cellWidth - 8) * 0.75;
        final tileHeight = thumbHeight + 52;

        return RefreshIndicator.adaptive(
          onRefresh: () => _loadTrash(silent: true),
          child: CustomScrollView(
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
                      (context, index) => _buildGridCard(context, _items[index]),
                      childCount: _items.length,
                    ),
                  ),
                )
              else
                SliverPadding(
                  padding: EdgeInsets.fromLTRB(horizPad, 8, horizPad, 24),
                  sliver: SliverList(
                    delegate: SliverChildBuilderDelegate(
                      (context, index) => _buildListRow(context, _items[index]),
                      childCount: _items.length,
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildGridCard(BuildContext context, TrashItem item) {
    final selected = _selectedIds.contains(item.id);
    final hovered = _hoveredId == item.id;
    final showCheck = selected || _selectedIds.isNotEmpty || hovered;
    final coverUrl = item.previews.thumbnail?.url ?? item.url;

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hoveredId = item.id),
      onExit: (_) {
        if (_hoveredId == item.id) setState(() => _hoveredId = null);
      },
      child: Material(
        color: selected
            ? AppColors.primary(context).withValues(alpha: 0.08)
            : (hovered
                  ? AppColors.fill(context).withValues(alpha: 0.45)
                  : Colors.transparent),
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => _openPreview(item),
          onLongPress: () => _showTrashActionSheet(item),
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
                                ? AppColors.primary(context)
                                : AppColors.separator(context).withValues(
                                    alpha: 0.35,
                                  ),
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
                          top: 6,
                          left: 6,
                          child: Container(
                            width: 24,
                            height: 24,
                            decoration: BoxDecoration(
                              color: AppColors.background(context).withValues(
                                alpha: 0.92,
                              ),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Checkbox(
                              value: selected,
                              onChanged: (_) => _toggleSelect(item.id),
                              visualDensity: VisualDensity.compact,
                              materialTapTargetSize:
                                  MaterialTapTargetSize.shrinkWrap,
                            ),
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
                                color: AppColors.background(context).withValues(
                                  alpha: 0.88,
                                ),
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
                            color: AppColors.platformColor(item.source, context),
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
          ? AppColors.primary(context).withValues(alpha: 0.08)
          : Colors.transparent,
      child: InkWell(
        onTap: () => _openPreview(item),
        onLongPress: () => _showTrashActionSheet(item),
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
              Checkbox(
                value: selected,
                onChanged: (_) => _toggleSelect(item.id),
                visualDensity: VisualDensity.compact,
              ),
              const SizedBox(width: 8),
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
                onPressed:
                    _isActing ? null : () => _confirmPermanentDelete([item]),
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

  Widget _buildPagination(BuildContext context) {
    final pages = _visiblePages(_page, _totalPages);
    final cs = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      decoration: BoxDecoration(
        color: cs.surfaceContainerLow,
        border: Border(
          top: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.4),
            width: 0.5,
          ),
        ),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(
            context.l10n.t('common.total_items', {'count': _total}),
            style: TextStyle(
              fontSize: 12.5,
              color: AppColors.secondaryLabel(context),
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                onPressed: _page > 1
                    ? () {
                        setState(() => _page--);
                        unawaited(_loadTrash());
                      }
                    : null,
                visualDensity: VisualDensity.compact,
                icon: const Icon(LucideIcons.chevronLeft, size: 16),
              ),
              for (final p in pages)
                if (p == -1)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Text(
                      '…',
                      style: TextStyle(color: AppColors.secondaryLabel(context)),
                    ),
                  )
                else
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(8),
                      onTap: p == _page
                          ? null
                          : () {
                              setState(() => _page = p);
                              unawaited(_loadTrash());
                            },
                      child: Container(
                        constraints: const BoxConstraints(
                          minWidth: 30,
                          minHeight: 30,
                        ),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: p == _page ? cs.primary : Colors.transparent,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          '$p',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                            color: p == _page
                                ? cs.onPrimary
                                : AppColors.label(context),
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ),
                    ),
                  ),
              IconButton(
                onPressed: _page < _totalPages
                    ? () {
                        setState(() => _page++);
                        unawaited(_loadTrash());
                      }
                    : null,
                visualDensity: VisualDensity.compact,
                icon: const Icon(LucideIcons.chevronRight, size: 16),
              ),
            ],
          ),
        ],
      ),
    );
  }

  List<int> _visiblePages(int current, int total) {
    if (total <= 7) return [for (var i = 1; i <= total; i++) i];
    final set = <int>{1, total, current - 1, current, current + 1}
      ..removeWhere((p) => p < 1 || p > total);
    final sorted = set.toList()..sort();
    final out = <int>[];
    for (var i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
        out.add(-1);
      }
      out.add(sorted[i]);
    }
    return out;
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
        : (item.previews.poster?.url ?? item.previews.thumbnail?.url ?? item.url);

    return Scaffold(
      backgroundColor: AppColors.background(context),
      appBar: AppBar(
        title: Text(
          title,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          FilledButton.tonal(
            onPressed: widget.onRestore,
            style: FilledButton.styleFrom(
              visualDensity: VisualDensity.compact,
            ),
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
                                    onPressed: () =>
                                        setState(() => _index--),
                                    style: IconButton.styleFrom(
                                      backgroundColor:
                                          Colors.black.withValues(alpha: 0.55),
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
                                    onPressed: () =>
                                        setState(() => _index++),
                                    style: IconButton.styleFrom(
                                      backgroundColor:
                                          Colors.black.withValues(alpha: 0.55),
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
