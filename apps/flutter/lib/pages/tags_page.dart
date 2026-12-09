import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/shared_components.dart';

enum _TagStatusTab { active, candidate, ignored }

enum _TagSortBy { name, postCount, mediaCount }

class _ColorPreset {
  final String name;
  final String? value;
  const _ColorPreset(this.name, this.value);
}

const List<_ColorPreset> _tagColorPresets = [
  _ColorPreset('None', null),
  _ColorPreset('Rose', '#f43f5e'),
  _ColorPreset('Orange', '#f97316'),
  _ColorPreset('Amber', '#eab308'),
  _ColorPreset('Emerald', '#10b981'),
  _ColorPreset('Blue', '#3b82f6'),
  _ColorPreset('Indigo', '#6366f1'),
  _ColorPreset('Violet', '#8b5cf6'),
  _ColorPreset('Pink', '#ec4899'),
  _ColorPreset('OKLCH Emerald', 'oklch(0.68 0.19 148)'),
  _ColorPreset('OKLCH Indigo', 'oklch(0.55 0.22 274)'),
  _ColorPreset('OKLCH Amber', 'oklch(0.77 0.17 76)'),
];

String? normalizeTagColorInput(String raw) {
  final val = raw.trim();
  if (val.isEmpty) return null;
  if (RegExp(r'^(oklch|rgb|hsl|#)', caseSensitive: false).hasMatch(val)) {
    return val;
  }
  if (RegExp(r'^[0-9a-fA-F]{3,8}$').hasMatch(val)) {
    return '#$val';
  }
  return val;
}

class TagsPage extends StatefulWidget {
  const TagsPage({super.key});

  @override
  State<TagsPage> createState() => _TagsPageState();
}

class _TagsPageState extends State<TagsPage> {
  final _api = ApiService();
  final _searchController = TextEditingController();

  List<TagItem> _tags = const [];
  bool _isLoading = true;
  bool _isBusy = false;
  String? _error;

  _TagStatusTab _activeTab = _TagStatusTab.active;
  _TagSortBy _sortBy = _TagSortBy.name;
  String _searchQuery = '';

  TagItem? _inspectedTag;
  final Set<String> _checkedIds = {};
  bool _showBatchInspector = false;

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
      _inspectedTag = null;
      _checkedIds.clear();
      _showBatchInspector = false;
      unawaited(_loadTags());
    }
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _loadTags({bool silent = false}) async {
    final libId = AppScope.read(context).activeLibraryId;
    if (libId == null) {
      if (mounted) {
        setState(() {
          _tags = const [];
          _isLoading = false;
          _error = null;
        });
      }
      return;
    }

    if (!silent && mounted) {
      setState(() {
        _isLoading = _tags.isEmpty;
        _error = null;
      });
    }

    try {
      final list = await _api.fetchTags(libId);
      if (!mounted) return;
      final byId = {for (final t in list) t.id: t};
      setState(() {
        _tags = list;
        _checkedIds.removeWhere((id) => !byId.containsKey(id));
        if (_inspectedTag != null) {
          _inspectedTag = byId[_inspectedTag!.id];
        }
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

  List<TagItem> _tagsByStatus(String status) =>
      _tags.where((t) => t.status.toUpperCase() == status).toList();

  List<TagItem> get _activeTags => _tagsByStatus('ACTIVE');
  List<TagItem> get _candidateTags => _tagsByStatus('CANDIDATE');
  List<TagItem> get _ignoredTags => _tagsByStatus('IGNORED');

  List<TagItem> get _currentFilteredTags {
    final base = switch (_activeTab) {
      _TagStatusTab.active => _activeTags,
      _TagStatusTab.candidate => _candidateTags,
      _TagStatusTab.ignored => _ignoredTags,
    };
    final q = _searchQuery.trim().toLowerCase();
    if (q.isEmpty) return base;
    return base.where((t) {
      return t.name.toLowerCase().contains(q) ||
          t.aliases.any((a) => a.toLowerCase().contains(q));
    }).toList();
  }

  bool get _isAllSelected {
    final list = _currentFilteredTags;
    return list.isNotEmpty && list.every((t) => _checkedIds.contains(t.id));
  }

  void _toggleSelectAll() {
    final list = _currentFilteredTags;
    setState(() {
      if (_isAllSelected) {
        for (final t in list) {
          _checkedIds.remove(t.id);
        }
      } else {
        for (final t in list) {
          _checkedIds.add(t.id);
        }
      }
      if (_checkedIds.isEmpty) {
        _showBatchInspector = false;
      }
    });
  }

  void _toggleCheck(String id) {
    setState(() {
      if (_checkedIds.contains(id)) {
        _checkedIds.remove(id);
      } else {
        _checkedIds.add(id);
      }
      if (_checkedIds.length > 1) {
        _inspectedTag = null;
      } else if (_checkedIds.isEmpty) {
        _showBatchInspector = false;
      }
    });
  }

  String _initialLetter(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return '#';
    final first = trimmed[0];
    if (RegExp(r'^[A-Za-z]').hasMatch(first)) {
      return first.toUpperCase();
    }
    return '#';
  }

  List<({String initial, List<TagItem> tags})> _groupedByName(
    List<TagItem> list,
  ) {
    final groups = <String, List<TagItem>>{};
    for (final tag in list) {
      final letter = _initialLetter(tag.name);
      groups.putIfAbsent(letter, () => []).add(tag);
    }
    for (final group in groups.values) {
      group.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
    }
    final keys = groups.keys.toList()
      ..sort((a, b) {
        if (a == '#') return -1;
        if (b == '#') return 1;
        return a.compareTo(b);
      });
    return [for (final k in keys) (initial: k, tags: groups[k]!)];
  }

  List<TagItem> _sortedByCount(List<TagItem> list) {
    final copy = [...list];
    if (_sortBy == _TagSortBy.postCount) {
      copy.sort((a, b) => b.postCount.compareTo(a.postCount));
    } else if (_sortBy == _TagSortBy.mediaCount) {
      copy.sort((a, b) => b.mediaCount.compareTo(a.mediaCount));
    }
    return copy;
  }

  Future<void> _openCreateModal() async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    if (libId == null) return;

    final created = await showModalBottomSheet<TagItem>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.88,
        child: _CreateTagSheet(libraryId: libId),
      ),
    );
    if (created != null && mounted) {
      appState.notifyDataChanged();
      await _loadTags(silent: true);
      if (mounted) {
        _openTagInspector(created);
      }
    }
  }

  void _openTagInspector(TagItem tag) {
    final isWide = MediaQuery.sizeOf(context).width >= 960;
    if (isWide) {
      setState(() {
        _inspectedTag = tag;
        _checkedIds.clear();
        _showBatchInspector = false;
      });
    } else {
      unawaited(_openInspectorSheet(tag: tag));
    }
  }

  void _openBatchPanel() {
    final isWide = MediaQuery.sizeOf(context).width >= 960;
    if (isWide) {
      setState(() {
        _inspectedTag = null;
        _showBatchInspector = true;
      });
    } else {
      unawaited(_openInspectorSheet(isBatch: true));
    }
  }

  Future<void> _openInspectorSheet({TagItem? tag, bool isBatch = false}) async {
    final appState = AppScope.read(context);
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.9,
        child: Scaffold(
          backgroundColor: AppColors.background(ctx),
          appBar: AppBar(
            title: Text(
              isBatch
                  ? _tr(
                      'Batch Edit (${_checkedIds.length})',
                      '批量编辑 (${_checkedIds.length})',
                    )
                  : '#${tag?.name ?? ''}',
            ),
            leading: IconButton(
              onPressed: () => Navigator.of(ctx).pop(),
              icon: const Icon(LucideIcons.x, size: 18),
            ),
          ),
          body: SafeArea(
            child: isBatch
                ? _BatchTagInspector(
                    selectedTags: _tags
                        .where((t) => _checkedIds.contains(t.id))
                        .toList(),
                    activeTab: _activeTab,
                    isBusy: _isBusy,
                    onApplyColor: (color) async {
                      await _batchApplyColor(color);
                    },
                    onApprove: () async {
                      Navigator.of(ctx).pop();
                    await _batchSetStatus('ACTIVE');
                  },
                  onIgnore: () async {
                    Navigator.of(ctx).pop();
                    await _confirmBatchIgnore();
                  },
                  onRestore: () async {
                    Navigator.of(ctx).pop();
                    await _batchSetStatus('ACTIVE');
                  },
                  onDelete: () async {
                    Navigator.of(ctx).pop();
                    await _confirmBatchDelete();
                  },
                )
              : _SingleTagInspector(
                  tag: tag!,
                  activeTags: _activeTags,
                  onSaved: (updated) async {
                    appState.notifyDataChanged();
                    await _loadTags(silent: true);
                    if (ctx.mounted) Navigator.of(ctx).pop();
                  },
                  onStatusChanged: () async {
                    appState.notifyDataChanged();
                    await _loadTags(silent: true);
                    if (ctx.mounted) Navigator.of(ctx).pop();
                  },
                  onDeleted: () async {
                    appState.notifyDataChanged();
                    await _loadTags(silent: true);
                    if (ctx.mounted) Navigator.of(ctx).pop();
                  },
                  onOpenPosts: (tagId) {
                    Navigator.of(ctx).pop();
                    appState.openPostsWithTag(tagId);
                  },
                ),
        ),
      ),
    ),
  );
  }

  Future<void> _batchApplyColor(String? color) async {
    final ids = _checkedIds.toList();
    if (ids.isEmpty || _isBusy) return;
    setState(() => _isBusy = true);
    try {
      await Future.wait(
        ids.map(
          (id) => _api.updateTag(
            id,
            color: color,
            clearColor: color == null,
          ),
        ),
      );
      if (!mounted) return;
      AppToast.success(
        context,
        _tr('Updated color for ${ids.length} tag(s).', '已更新 ${ids.length} 个标签颜色。'),
      );
      AppScope.read(context).notifyDataChanged();
      await _loadTags(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _batchSetStatus(String status) async {
    final ids = _checkedIds.toList();
    if (ids.isEmpty || _isBusy) return;
    setState(() => _isBusy = true);
    try {
      await Future.wait(ids.map((id) => _api.updateTag(id, status: status)));
      if (!mounted) return;
      _checkedIds.clear();
      _showBatchInspector = false;
      AppToast.success(
        context,
        _tr('Updated ${ids.length} tag(s).', '已更新 ${ids.length} 个标签。'),
      );
      AppScope.read(context).notifyDataChanged();
      await _loadTags(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _confirmBatchIgnore() async {
    final count = _checkedIds.length;
    if (count == 0) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('tags.ignore')),
        content: Text(
          _tr(
            'Ignore $count selected tag(s)? Existing associations will be cleared.',
            '确定忽略选中的 $count 个标签吗？已关联的内容将被清除且后续导入会自动跳过。',
          ),
        ),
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
            child: Text(context.l10n.t('tags.ignore')),
          ),
        ],
      ),
    );
    if (ok == true) {
      await _batchSetStatus('IGNORED');
    }
  }

  Future<void> _confirmBatchDelete() async {
    final ids = _checkedIds.toList();
    if (ids.isEmpty || _isBusy) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('common.delete')),
        content: Text(
          _tr(
            'Permanently delete ${ids.length} selected tag(s)? This cannot be undone.',
            '确定永久删除选中的 ${ids.length} 个标签吗？此操作不可撤销。',
          ),
        ),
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
            child: Text(context.l10n.t('common.delete')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _isBusy = true);
    try {
      await Future.wait(ids.map((id) => _api.deleteTag(id)));
      if (!mounted) return;
      _checkedIds.clear();
      _showBatchInspector = false;
      AppToast.success(
        context,
        _tr('Deleted ${ids.length} tag(s).', '已删除 ${ids.length} 个标签。'),
      );
      AppScope.read(context).notifyDataChanged();
      await _loadTags(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  String _sortLabel() {
    switch (_sortBy) {
      case _TagSortBy.name:
        return context.l10n.t('tags.sort_name');
      case _TagSortBy.postCount:
        return context.l10n.t('tags.sort_posts');
      case _TagSortBy.mediaCount:
        return context.l10n.t('tags.sort_media');
    }
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final width = MediaQuery.sizeOf(context).width;
    final isWide = width >= 960;
    final hasRightPane =
        isWide && (_inspectedTag != null || (_showBatchInspector && _checkedIds.isNotEmpty));

    return Scaffold(
      backgroundColor: AppColors.background(context),
      body: SafeArea(
        top: width >= 768,
        bottom: false,
        child: Column(
          children: [
            _buildHeader(context, appState, width >= 768),
            Expanded(
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      children: [
                        _buildToolbar(context, width >= 768),
                        if (_checkedIds.isNotEmpty)
                          _buildInlineBatchBar(context, isWide),
                        Expanded(
                          child: _buildTagContent(context, appState),
                        ),
                      ],
                    ),
                  ),
                  if (hasRightPane)
                    Container(
                      width: 360,
                      decoration: BoxDecoration(
                        color: AppColors.background(context),
                        border: Border(
                          left: BorderSide(
                            color: AppColors.separator(context).withValues(
                              alpha: 0.4,
                            ),
                            width: 0.5,
                          ),
                        ),
                      ),
                      child: _showBatchInspector && _checkedIds.isNotEmpty
                          ? Column(
                              children: [
                                _buildInspectorPaneHeader(
                                  context,
                                  title: _tr(
                                    'Batch Edit (${_checkedIds.length})',
                                    '批量编辑 (${_checkedIds.length})',
                                  ),
                                  onClose: () => setState(() {
                                    _checkedIds.clear();
                                    _showBatchInspector = false;
                                  }),
                                ),
                                Expanded(
                                  child: _BatchTagInspector(
                                    selectedTags: _tags
                                        .where((t) => _checkedIds.contains(t.id))
                                        .toList(),
                                    activeTab: _activeTab,
                                    isBusy: _isBusy,
                                    onApplyColor: _batchApplyColor,
                                    onApprove: () => _batchSetStatus('ACTIVE'),
                                    onIgnore: _confirmBatchIgnore,
                                    onRestore: () => _batchSetStatus('ACTIVE'),
                                    onDelete: _confirmBatchDelete,
                                  ),
                                ),
                              ],
                            )
                          : Column(
                              children: [
                                _buildInspectorPaneHeader(
                                  context,
                                  title: _inspectedTag!.status,
                                  onClose: () =>
                                      setState(() => _inspectedTag = null),
                                ),
                                Expanded(
                                  child: _SingleTagInspector(
                                    key: ValueKey(_inspectedTag!.id),
                                    tag: _inspectedTag!,
                                    activeTags: _activeTags,
                                    onSaved: (updated) async {
                                      appState.notifyDataChanged();
                                      await _loadTags(silent: true);
                                    },
                                    onStatusChanged: () async {
                                      setState(() => _inspectedTag = null);
                                      appState.notifyDataChanged();
                                      await _loadTags(silent: true);
                                    },
                                    onDeleted: () async {
                                      setState(() => _inspectedTag = null);
                                      appState.notifyDataChanged();
                                      await _loadTags(silent: true);
                                    },
                                    onOpenPosts: appState.openPostsWithTag,
                                  ),
                                ),
                              ],
                            ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildInspectorPaneHeader(
    BuildContext context, {
    required String title,
    required VoidCallback onClose,
  }) {
    return Container(
      height: 46,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      decoration: BoxDecoration(
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.4),
            width: 0.5,
          ),
        ),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(
            title,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: AppColors.secondaryLabel(context),
            ),
          ),
          IconButton(
            tooltip: context.l10n.t('common.close'),
            onPressed: onClose,
            visualDensity: VisualDensity.compact,
            icon: Icon(
              LucideIcons.x,
              size: 16,
              color: AppColors.secondaryLabel(context),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSearchField(BuildContext context) {
    return SizedBox(
      height: 36,
      child: TextField(
        controller: _searchController,
        onChanged: (v) => setState(() => _searchQuery = v),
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
          suffixIcon: _searchQuery.isNotEmpty
              ? IconButton(
                  onPressed: () {
                    _searchController.clear();
                    setState(() => _searchQuery = '');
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
              tooltip: context.l10n.t('tags.create_tag'),
              onPressed: _openCreateModal,
              visualDensity: VisualDensity.compact,
              icon: Icon(
                LucideIcons.plus,
                size: 18,
                color: Theme.of(context).colorScheme.primary,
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
                    context.l10n.t('common.tags'),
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
                      '${appState.activeLibrary!.name} · ${_tags.length}',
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
          FilledButton.icon(
            onPressed: _openCreateModal,
            style: FilledButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              minimumSize: const Size(0, 34),
              textStyle: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
            icon: const Icon(LucideIcons.plus, size: 14),
            label: Text(context.l10n.t('tags.create_tag')),
          ),
        ],
      ),
    );
  }

  Widget _buildToolbar(BuildContext context, bool isWide) {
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
          SegmentedButton<_TagStatusTab>(
            showSelectedIcon: false,
            style: const ButtonStyle(
              visualDensity: VisualDensity.compact,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            selected: {_activeTab},
            onSelectionChanged: (sel) {
              if (sel.isEmpty) return;
              setState(() {
                _activeTab = sel.first;
                _inspectedTag = null;
                _checkedIds.clear();
                _showBatchInspector = false;
              });
            },
            segments: [
              ButtonSegment(
                value: _TagStatusTab.active,
                label: _TabLabel(
                  label: context.l10n.t('tags.tab_active'),
                  count: _activeTags.length,
                ),
              ),
              ButtonSegment(
                value: _TagStatusTab.candidate,
                label: _TabLabel(
                  label: context.l10n.t('tags.tab_candidate'),
                  count: _candidateTags.length,
                ),
              ),
              ButtonSegment(
                value: _TagStatusTab.ignored,
                label: _TabLabel(
                  label: context.l10n.t('tags.tab_ignored'),
                  count: _ignoredTags.length,
                ),
              ),
            ],
          ),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: _currentFilteredTags.isEmpty ? null : _toggleSelectAll,
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 6,
                    vertical: 4,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Checkbox(
                        value: _isAllSelected,
                        onChanged: _currentFilteredTags.isEmpty
                            ? null
                            : (_) => _toggleSelectAll(),
                        visualDensity: VisualDensity.compact,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                      const SizedBox(width: 4),
                      Text(
                        context.l10n.t('common.select_all'),
                        style: TextStyle(
                          fontSize: 13,
                          color: AppColors.label(context),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              MenuAnchor(
                builder: (ctx, controller, _) => FilledButton.tonalIcon(
                  onPressed: () {
                    if (controller.isOpen) {
                      controller.close();
                    } else {
                      controller.open();
                    }
                  },
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(fontSize: 12.5),
                  ),
                  icon: const Icon(LucideIcons.arrowUpDown, size: 14),
                  label: Text(_sortLabel()),
                ),
                menuChildren: [
                  MenuItemButton(
                    leadingIcon: _sortBy == _TagSortBy.name
                        ? const Icon(LucideIcons.check, size: 15)
                        : const SizedBox(width: 15),
                    onPressed: () => setState(() => _sortBy = _TagSortBy.name),
                    child: Text(context.l10n.t('tags.sort_name')),
                  ),
                  MenuItemButton(
                    leadingIcon: _sortBy == _TagSortBy.postCount
                        ? const Icon(LucideIcons.check, size: 15)
                        : const SizedBox(width: 15),
                    onPressed: () =>
                        setState(() => _sortBy = _TagSortBy.postCount),
                    child: Text(context.l10n.t('tags.sort_posts')),
                  ),
                  MenuItemButton(
                    leadingIcon: _sortBy == _TagSortBy.mediaCount
                        ? const Icon(LucideIcons.check, size: 15)
                        : const SizedBox(width: 15),
                    onPressed: () =>
                        setState(() => _sortBy = _TagSortBy.mediaCount),
                    child: Text(context.l10n.t('tags.sort_media')),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildInlineBatchBar(BuildContext context, bool isWide) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(
        color: cs.surfaceContainerLow,
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.4),
            width: 0.5,
          ),
        ),
      ),
      child: Wrap(
        spacing: 8,
        runSpacing: 6,
        crossAxisAlignment: WrapCrossAlignment.center,
        alignment: WrapAlignment.spaceBetween,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                context.l10n.t('common.selected_count', {
                  'count': _checkedIds.length,
                }),
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
              const SizedBox(width: 4),
              TextButton(
                onPressed: () => setState(() {
                  _checkedIds.clear();
                  _showBatchInspector = false;
                }),
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                ),
                child: Text(context.l10n.t('common.clear_all')),
              ),
            ],
          ),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              FilledButton.tonalIcon(
                onPressed: _openBatchPanel,
                style: FilledButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  textStyle: const TextStyle(fontSize: 12.5),
                ),
                icon: const Icon(LucideIcons.palette, size: 14),
                label: Text(_tr('Batch Edit', '批量颜色与操作')),
              ),
              if (_activeTab == _TagStatusTab.candidate)
                FilledButton(
                  onPressed: _isBusy ? null : () => _batchSetStatus('ACTIVE'),
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  child: Text(context.l10n.t('tags.approve')),
                ),
              if (_activeTab != _TagStatusTab.ignored)
                OutlinedButton(
                  onPressed: _isBusy ? null : _confirmBatchIgnore,
                  style: OutlinedButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(fontSize: 12.5),
                  ),
                  child: Text(context.l10n.t('tags.ignore')),
                ),
              if (_activeTab == _TagStatusTab.ignored)
                FilledButton(
                  onPressed: _isBusy ? null : () => _batchSetStatus('ACTIVE'),
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  child: Text(context.l10n.t('tags.restore_active')),
                ),
              OutlinedButton(
                onPressed: _isBusy ? null : _confirmBatchDelete,
                style: OutlinedButton.styleFrom(
                  foregroundColor: cs.error,
                  side: BorderSide(color: cs.error.withValues(alpha: 0.4)),
                  visualDensity: VisualDensity.compact,
                  textStyle: const TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                child: Text(context.l10n.t('common.delete')),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildTagContent(BuildContext context, AppState appState) {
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
                onPressed: _loadTags,
                child: Text(context.l10n.t('common.retry')),
              ),
            ],
          ),
        ),
      );
    }

    final filtered = _currentFilteredTags;
    if (filtered.isEmpty) {
      return Center(
        child: Text(
          context.l10n.t('tags.empty'),
          style: TextStyle(
            fontSize: 14,
            color: AppColors.secondaryLabel(context),
          ),
        ),
      );
    }

    final isWide = MediaQuery.sizeOf(context).width >= 768;
    final horizPad = isWide ? 24.0 : 12.0;

    if (_sortBy == _TagSortBy.name) {
      final groups = _groupedByName(filtered);
      return ListView.builder(
        padding: EdgeInsets.symmetric(horizontal: horizPad, vertical: 12),
        itemCount: groups.length,
        itemBuilder: (context, index) {
          final group = groups[index];
          return Padding(
            padding: const EdgeInsets.only(bottom: 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(bottom: 4, left: 6),
                  child: Text(
                    group.initial,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w700,
                      color: AppColors.secondaryLabel(context),
                    ),
                  ),
                ),
                for (final tag in group.tags) _buildTagRow(context, tag),
              ],
            ),
          );
        },
      );
    }

    final sorted = _sortedByCount(filtered);
    return ListView.builder(
      padding: EdgeInsets.symmetric(horizontal: horizPad, vertical: 8),
      itemCount: sorted.length,
      itemBuilder: (context, index) => _buildTagRow(context, sorted[index]),
    );
  }

  Widget _buildTagRow(BuildContext context, TagItem tag) {
    final isDark = AppColors.isDark(context);
    final checked = _checkedIds.contains(tag.id);
    final selected = _inspectedTag?.id == tag.id || checked;
    final parsed = TagColorUtils.parseCssColor(tag.color);
    final dotColor = parsed != null
        ? TagColorUtils.readableTextColor(parsed, isDark)
        : AppColors.tertiaryLabel(context);

    return Material(
      color: selected
          ? AppColors.fill(context).withValues(alpha: 0.6)
          : Colors.transparent,
      child: InkWell(
        onTap: () => _openTagInspector(tag),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
          decoration: BoxDecoration(
            border: Border(
              bottom: BorderSide(
                color: AppColors.separator(context).withValues(alpha: 0.3),
                width: 0.5,
              ),
            ),
          ),
          child: Row(
            children: [
              Checkbox(
                value: checked,
                onChanged: (_) => _toggleCheck(tag.id),
                visualDensity: VisualDensity.compact,
              ),
              const SizedBox(width: 4),
              Container(
                width: 9,
                height: 9,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: parsed != null ? dotColor : Colors.transparent,
                  border: parsed == null
                      ? Border.all(
                          color: AppColors.tertiaryLabel(context),
                          width: 1.2,
                        )
                      : null,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '# ${tag.name}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                        color: AppColors.label(context),
                      ),
                    ),
                    if (tag.aliases.isNotEmpty)
                      Text(
                        tag.aliases.join(', '),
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
              const SizedBox(width: 12),
              Text(
                '${tag.postCount}P · ${tag.mediaCount}M',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: AppColors.secondaryLabel(context),
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
              const SizedBox(width: 6),
              Icon(
                LucideIcons.chevronRight,
                size: 14,
                color: AppColors.tertiaryLabel(context),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TabLabel extends StatelessWidget {
  final String label;
  final int count;

  const _TabLabel({required this.label, required this.count});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: FittedBox(
        fit: BoxFit.scaleDown,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              label,
              style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500),
            ),
            const SizedBox(width: 4),
            Text(
              '$count',
              style: TextStyle(
                fontSize: 11,
                color: AppColors.secondaryLabel(context),
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ColorPalettePicker extends StatelessWidget {
  final String? color;
  final TextEditingController hexController;
  final ValueChanged<String?> onSelectColor;

  const _ColorPalettePicker({
    required this.color,
    required this.hexController,
    required this.onSelectColor,
  });

  @override
  Widget build(BuildContext context) {
    final parsed = TagColorUtils.parseCssColor(color);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final preset in _tagColorPresets)
              GestureDetector(
                onTap: () {
                  hexController.text = preset.value ?? '';
                  onSelectColor(preset.value);
                },
                child: Container(
                  width: 30,
                  height: 30,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: TagColorUtils.parseCssColor(preset.value) ??
                        AppColors.secondaryBackground(context),
                    border: Border.all(
                      color: color == preset.value
                          ? AppColors.primary(context)
                          : AppColors.separator(context),
                      width: color == preset.value ? 2.2 : 0.8,
                    ),
                  ),
                  child: preset.value == null
                      ? Center(
                          child: Text(
                            '∅',
                            style: TextStyle(
                              fontSize: 13,
                              color: AppColors.secondaryLabel(context),
                            ),
                          ),
                        )
                      : (color == preset.value
                          ? const Center(
                              child: Icon(
                                LucideIcons.check,
                                size: 14,
                                color: Colors.white,
                              ),
                            )
                          : null),
                ),
              ),
          ],
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: hexController,
                style: const TextStyle(fontSize: 13, fontFamily: 'monospace'),
                onChanged: (v) => onSelectColor(normalizeTagColorInput(v)),
                decoration: const InputDecoration(
                  isDense: true,
                  hintText: '#3b82f6 or oklch(0.68 0.19 148)',
                ),
              ),
            ),
            if (parsed != null) ...[
              const SizedBox(width: 8),
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: parsed,
                  border: Border.all(color: AppColors.separator(context)),
                ),
              ),
            ],
          ],
        ),
      ],
    );
  }
}

class _CreateTagSheet extends StatefulWidget {
  final String libraryId;

  const _CreateTagSheet({required this.libraryId});

  @override
  State<_CreateTagSheet> createState() => _CreateTagSheetState();
}

class _CreateTagSheetState extends State<_CreateTagSheet> {
  final _api = ApiService();
  final _nameController = TextEditingController();
  final _colorController = TextEditingController();
  final _aliasesController = TextEditingController();
  String? _selectedColor;
  bool _isSaving = false;

  @override
  void dispose() {
    _nameController.dispose();
    _colorController.dispose();
    _aliasesController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final name = _nameController.text.trim();
    if (name.isEmpty || _isSaving) return;

    final aliases = _aliasesController.text
        .split(',')
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList();

    setState(() => _isSaving = true);
    try {
      final created = await _api.createTag(
        widget.libraryId,
        name: name,
        color: _selectedColor,
        aliases: aliases.isEmpty ? null : aliases,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        context.l10n.isZh ? '标签“${created.name}”已创建。' : 'Tag "${created.name}" created.',
      );
      Navigator.of(context).pop(created);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(context.l10n.t('tags.create_tag')),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: FilledButton(
              onPressed: (_isSaving || _nameController.text.trim().isEmpty)
                  ? null
                  : _submit,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
              ),
              child: _isSaving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(context.l10n.t('common.create')),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Card.outlined(
              color: AppColors.card(context),
              margin: EdgeInsets.zero,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: BorderSide(color: AppColors.separator(context), width: 0.5),
              ),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    TextField(
                      controller: _nameController,
                      autofocus: true,
                      onChanged: (_) => setState(() {}),
                      decoration: InputDecoration(
                        labelText: context.l10n.t('tags.tag_name'),
                        hintText: context.l10n.t('tags.tag_name'),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _aliasesController,
                      decoration: InputDecoration(
                        labelText: context.l10n.isZh ? '别名' : 'Aliases',
                        hintText: context.l10n.t('tags.aliases'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 8),
              child: Text(
                context.l10n.t('tags.tag_color'),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
            ),
            Card.outlined(
              color: AppColors.card(context),
              margin: EdgeInsets.zero,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: BorderSide(color: AppColors.separator(context), width: 0.5),
              ),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: _ColorPalettePicker(
                  color: _selectedColor,
                  hexController: _colorController,
                  onSelectColor: (c) => setState(() => _selectedColor = c),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _BatchTagInspector extends StatefulWidget {
  final List<TagItem> selectedTags;
  final _TagStatusTab activeTab;
  final bool isBusy;
  final Future<void> Function(String? color) onApplyColor;
  final VoidCallback onApprove;
  final VoidCallback onIgnore;
  final VoidCallback onRestore;
  final VoidCallback onDelete;

  const _BatchTagInspector({
    required this.selectedTags,
    required this.activeTab,
    required this.isBusy,
    required this.onApplyColor,
    required this.onApprove,
    required this.onIgnore,
    required this.onRestore,
    required this.onDelete,
  });

  @override
  State<_BatchTagInspector> createState() => _BatchTagInspectorState();
}

class _BatchTagInspectorState extends State<_BatchTagInspector> {
  final _colorController = TextEditingController();
  String? _batchColor;
  bool _hasPickedColor = false;

  @override
  void dispose() {
    _colorController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          context.l10n.t('common.selected_count', {
            'count': widget.selectedTags.length,
          }),
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w600,
            color: AppColors.secondaryLabel(context),
          ),
        ),
        const SizedBox(height: 8),
        Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: AppColors.secondaryBackground(context),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final tag in widget.selectedTags)
                TagBadge(name: tag.name, color: tag.color),
            ],
          ),
        ),
        const SizedBox(height: 20),
        Text(
          context.l10n.t('tags.tag_color'),
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w600,
            color: AppColors.label(context),
          ),
        ),
        const SizedBox(height: 10),
        _ColorPalettePicker(
          color: _batchColor,
          hexController: _colorController,
          onSelectColor: (c) => setState(() {
            _batchColor = c;
            _hasPickedColor = true;
          }),
        ),
        const SizedBox(height: 12),
        SizedBox(
          width: double.infinity,
          child: FilledButton(
            onPressed:
                (!_hasPickedColor || widget.isBusy)
                    ? null
                    : () => widget.onApplyColor(_batchColor),
            child: Text(_tr('Apply Color', '应用颜色')),
          ),
        ),
        const SizedBox(height: 22),
        if (widget.activeTab == _TagStatusTab.candidate) ...[
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: widget.isBusy ? null : widget.onApprove,
              child: Text(context.l10n.t('tags.approve')),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (widget.activeTab != _TagStatusTab.ignored) ...[
          SizedBox(
            width: double.infinity,
            child: FilledButton.tonal(
              onPressed: widget.isBusy ? null : widget.onIgnore,
              child: Text(context.l10n.t('tags.ignore')),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (widget.activeTab == _TagStatusTab.ignored) ...[
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: widget.isBusy ? null : widget.onRestore,
              child: Text(context.l10n.t('tags.restore_active')),
            ),
          ),
          const SizedBox(height: 8),
        ],
        SizedBox(
          width: double.infinity,
          child: OutlinedButton(
            style: OutlinedButton.styleFrom(
              foregroundColor: Theme.of(context).colorScheme.error,
              side: BorderSide(
                color: Theme.of(context).colorScheme.error.withValues(
                  alpha: 0.45,
                ),
              ),
            ),
            onPressed: widget.isBusy ? null : widget.onDelete,
            child: Text(context.l10n.t('common.delete')),
          ),
        ),
      ],
    );
  }
}

class _SingleTagInspector extends StatefulWidget {
  final TagItem tag;
  final List<TagItem> activeTags;
  final Future<void> Function(TagItem updated) onSaved;
  final Future<void> Function() onStatusChanged;
  final Future<void> Function() onDeleted;
  final ValueChanged<String> onOpenPosts;

  const _SingleTagInspector({
    super.key,
    required this.tag,
    required this.activeTags,
    required this.onSaved,
    required this.onStatusChanged,
    required this.onDeleted,
    required this.onOpenPosts,
  });

  @override
  State<_SingleTagInspector> createState() => _SingleTagInspectorState();
}

class _SingleTagInspectorState extends State<_SingleTagInspector> {
  final _api = ApiService();
  late final TextEditingController _nameController;
  late final TextEditingController _colorController;
  late final TextEditingController _aliasesController;
  String? _editColor;
  TagItem? _mergeTarget;
  bool _retainAsAlias = false;
  bool _isSaving = false;

  @override
  void initState() {
    super.initState();
    _nameController = TextEditingController(text: widget.tag.name);
    _editColor = widget.tag.color;
    _colorController = TextEditingController(text: widget.tag.color ?? '');
    _aliasesController = TextEditingController(
      text: widget.tag.aliases.join(', '),
    );
  }

  @override
  void didUpdateWidget(_SingleTagInspector oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.tag.id != widget.tag.id) {
      _nameController.text = widget.tag.name;
      _editColor = widget.tag.color;
      _colorController.text = widget.tag.color ?? '';
      _aliasesController.text = widget.tag.aliases.join(', ');
      _mergeTarget = null;
      _retainAsAlias = false;
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    _colorController.dispose();
    _aliasesController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _saveChanges() async {
    final name = _nameController.text.trim();
    if (name.isEmpty || _isSaving) return;

    final aliases = _aliasesController.text
        .split(',')
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList();

    setState(() => _isSaving = true);
    try {
      final updated = await _api.updateTag(
        widget.tag.id,
        name: name,
        color: _editColor,
        clearColor: _editColor == null,
        aliases: aliases,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        _tr('Tag updated.', '标签已更新。'),
      );
      await widget.onSaved(updated);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _setStatus(String status) async {
    if (_isSaving) return;
    if (status == 'IGNORED') {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(context.l10n.t('tags.ignore')),
          content: Text(
            _tr(
              'Ignore "${widget.tag.name}"? Existing associations will be cleared and future imports will skip it.',
              '确定忽略“${widget.tag.name}”吗？已有关联将被清除且未来导入将自动跳过。',
            ),
          ),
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
              child: Text(context.l10n.t('tags.ignore')),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted) return;
    }

    setState(() => _isSaving = true);
    try {
      await _api.updateTag(widget.tag.id, status: status);
      if (!mounted) return;
      AppToast.success(
        context,
        status == 'ACTIVE'
            ? _tr('Tag activated.', '标签已启用。')
            : _tr('Tag ignored.', '标签已忽略。'),
      );
      await widget.onStatusChanged();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _deleteTag() async {
    if (_isSaving) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('common.delete')),
        content: Text(
          _tr(
            'Delete "${widget.tag.name}" permanently? All associations will be cleared.',
            '确定永久删除“${widget.tag.name}”吗？所有关联将被清除。',
          ),
        ),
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
            child: Text(context.l10n.t('common.delete')),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _isSaving = true);
    try {
      await _api.deleteTag(widget.tag.id);
      if (!mounted) return;
      AppToast.success(context, _tr('Tag deleted.', '标签已删除。'));
      await widget.onDeleted();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _pickMergeTarget() async {
    final candidates = widget.activeTags
        .where((t) => t.id != widget.tag.id)
        .toList()
      ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));

    if (candidates.isEmpty) {
      AppToast.warning(
        context,
        _tr('No other active tags available.', '没有其他可合并的已启用标签。'),
      );
      return;
    }

    final chosen = await showModalBottomSheet<TagItem>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.85,
        child: _TagTargetPickerSheet(tags: candidates),
      ),
    );
    if (chosen != null && mounted) {
      setState(() => _mergeTarget = chosen);
    }
  }

  Future<void> _executeMerge() async {
    final target = _mergeTarget;
    final libId = AppScope.read(context).activeLibraryId;
    if (target == null || libId == null || _isSaving) return;

    if (!_retainAsAlias) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(_tr('Merge Tag', '合并标签')),
          content: Text(
            _tr(
              'Merge "#${widget.tag.name}" into "#${target.name}" and delete "#${widget.tag.name}"?',
              '确定将“#${widget.tag.name}”合并到“#${target.name}”并删除“#${widget.tag.name}”吗？',
            ),
          ),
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
              child: Text(_tr('Merge', '合并')),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted) return;
    }

    setState(() => _isSaving = true);
    try {
      await _api.mergeTags(
        libId,
        sourceTagId: widget.tag.id,
        targetTagId: target.id,
        retainAsAlias: _retainAsAlias,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        _tr('Merged into #${target.name}.', '已合并到 #${target.name}。'),
      );
      await widget.onDeleted();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final canRetainAlias = widget.tag.aliases.isEmpty;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppColors.secondaryBackground(context),
            borderRadius: BorderRadius.circular(14),
          ),
          child: Center(
            child: TagBadge(
              name: _nameController.text.trim().isEmpty
                  ? widget.tag.name
                  : _nameController.text.trim(),
              color: _editColor,
            ),
          ),
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: GestureDetector(
                onTap: () => widget.onOpenPosts(widget.tag.id),
                child: Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppColors.secondaryBackground(context),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: AppColors.separator(context).withValues(alpha: 0.35),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        context.l10n.t('common.post_collections'),
                        style: TextStyle(
                          fontSize: 11.5,
                          color: AppColors.secondaryLabel(context),
                        ),
                      ),
                      const SizedBox(height: 4),
                      Row(
                        children: [
                          Icon(
                            LucideIcons.fileText,
                            size: 15,
                            color: AppColors.primary(context),
                          ),
                          const SizedBox(width: 6),
                          Text(
                            '${widget.tag.postCount}',
                            style: TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w700,
                              color: AppColors.primary(context),
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.secondaryBackground(context),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: AppColors.separator(context).withValues(alpha: 0.35),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      context.l10n.t('common.media_assets'),
                      style: TextStyle(
                        fontSize: 11.5,
                        color: AppColors.secondaryLabel(context),
                      ),
                    ),
                    const SizedBox(height: 4),
                    Row(
                      children: [
                        Icon(
                          LucideIcons.layers,
                          size: 15,
                          color: AppColors.secondaryLabel(context),
                        ),
                        const SizedBox(width: 6),
                        Text(
                          '${widget.tag.mediaCount}',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                            color: AppColors.label(context),
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 16),
        Text(
          context.l10n.t('tags.tag_name'),
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w600,
            color: AppColors.label(context),
          ),
        ),
        const SizedBox(height: 6),
        TextField(
          controller: _nameController,
          onChanged: (_) => setState(() {}),
          decoration: const InputDecoration(isDense: true),
        ),
        const SizedBox(height: 14),
        Text(
          context.l10n.t('tags.tag_color'),
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w600,
            color: AppColors.label(context),
          ),
        ),
        const SizedBox(height: 8),
        _ColorPalettePicker(
          color: _editColor,
          hexController: _colorController,
          onSelectColor: (c) => setState(() => _editColor = c),
        ),
        const SizedBox(height: 14),
        Text(
          context.l10n.t('tags.aliases'),
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w600,
            color: AppColors.label(context),
          ),
        ),
        const SizedBox(height: 6),
        TextField(
          controller: _aliasesController,
          decoration: const InputDecoration(
            isDense: true,
            hintText: 'alias1, alias2',
          ),
        ),
        const SizedBox(height: 16),
        SizedBox(
          width: double.infinity,
          child: FilledButton(
            onPressed:
                (_isSaving || _nameController.text.trim().isEmpty)
                    ? null
                    : _saveChanges,
            child: _isSaving
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Text(context.l10n.t('common.save')),
          ),
        ),
        if (widget.tag.status == 'ACTIVE') ...[
          const SizedBox(height: 22),
          Card.outlined(
            color: AppColors.secondaryBackground(context),
            margin: EdgeInsets.zero,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(14),
              side: BorderSide(
                color: AppColors.separator(context).withValues(alpha: 0.4),
              ),
            ),
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(
                        LucideIcons.gitMerge,
                        size: 15,
                        color: AppColors.secondaryLabel(context),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        context.l10n.t('tags.merge_into'),
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                          color: AppColors.label(context),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  OutlinedButton(
                    onPressed: _pickMergeTarget,
                    style: OutlinedButton.styleFrom(
                      backgroundColor: AppColors.card(context),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 10,
                      ),
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          _mergeTarget != null
                              ? '# ${_mergeTarget!.name}'
                              : _tr('Choose target tag...', '选择目标标签...'),
                          style: TextStyle(
                            fontSize: 13.5,
                            color: _mergeTarget != null
                                ? AppColors.label(context)
                                : AppColors.secondaryLabel(context),
                          ),
                        ),
                        Icon(
                          LucideIcons.chevronRight,
                          size: 15,
                          color: AppColors.secondaryLabel(context),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              context.l10n.t('tags.retain_alias'),
                              style: TextStyle(
                                fontSize: 13,
                                color: AppColors.label(context),
                              ),
                            ),
                            if (!canRetainAlias)
                              Text(
                                _tr(
                                  'Tags with existing aliases cannot become an alias.',
                                  '已有别名的标签不能被设为别名。',
                                ),
                                style: TextStyle(
                                  fontSize: 11.5,
                                  color: AppColors.secondaryLabel(context),
                                ),
                              ),
                          ],
                        ),
                      ),
                      Switch(
                        value: canRetainAlias ? _retainAsAlias : false,
                        onChanged: canRetainAlias
                            ? (v) => setState(() => _retainAsAlias = v)
                            : null,
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  SizedBox(
                    width: double.infinity,
                    child: _retainAsAlias
                        ? FilledButton(
                            onPressed: (_mergeTarget == null || _isSaving)
                                ? null
                                : _executeMerge,
                            child: Text(_tr('Set as Alias & Merge', '设为别名并合并')),
                          )
                        : OutlinedButton(
                            style: OutlinedButton.styleFrom(
                              foregroundColor:
                                  Theme.of(context).colorScheme.error,
                              side: BorderSide(
                                color: Theme.of(context).colorScheme.error
                                    .withValues(alpha: 0.45),
                              ),
                            ),
                            onPressed: (_mergeTarget == null || _isSaving)
                                ? null
                                : _executeMerge,
                            child: Text(_tr('Merge & Delete Source', '合并并删除源标签')),
                          ),
                  ),
                ],
              ),
            ),
          ),
        ],
        const SizedBox(height: 18),
        if (widget.tag.status == 'CANDIDATE') ...[
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _isSaving ? null : () => _setStatus('ACTIVE'),
              child: Text(context.l10n.t('tags.approve')),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (widget.tag.status != 'IGNORED') ...[
          SizedBox(
            width: double.infinity,
            child: FilledButton.tonal(
              onPressed: _isSaving ? null : () => _setStatus('IGNORED'),
              child: Text(context.l10n.t('tags.ignore')),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (widget.tag.status == 'IGNORED') ...[
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _isSaving ? null : () => _setStatus('ACTIVE'),
              child: Text(context.l10n.t('tags.restore_active')),
            ),
          ),
          const SizedBox(height: 8),
        ],
        SizedBox(
          width: double.infinity,
          child: OutlinedButton(
            style: OutlinedButton.styleFrom(
              foregroundColor: Theme.of(context).colorScheme.error,
              side: BorderSide(
                color: Theme.of(context).colorScheme.error.withValues(
                  alpha: 0.45,
                ),
              ),
            ),
            onPressed: _isSaving ? null : _deleteTag,
            child: Text(context.l10n.t('common.delete')),
          ),
        ),
      ],
    );
  }
}

class _TagTargetPickerSheet extends StatefulWidget {
  final List<TagItem> tags;

  const _TagTargetPickerSheet({required this.tags});

  @override
  State<_TagTargetPickerSheet> createState() => _TagTargetPickerSheetState();
}

class _TagTargetPickerSheetState extends State<_TagTargetPickerSheet> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final filtered = _query.trim().isEmpty
        ? widget.tags
        : widget.tags
            .where((t) => t.name.toLowerCase().contains(_query.trim().toLowerCase()))
            .toList();

    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(context.l10n.t('tags.merge_into')),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(12),
              child: SizedBox(
                height: 36,
                child: TextField(
                  onChanged: (v) => setState(() => _query = v),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: context.l10n.t('common.search'),
                    prefixIcon: const Icon(LucideIcons.search, size: 15),
                    prefixIconConstraints: const BoxConstraints(
                      minWidth: 34,
                      minHeight: 34,
                    ),
                  ),
                ),
              ),
            ),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
                children: [
                  Card.outlined(
                    color: AppColors.card(context),
                    margin: EdgeInsets.zero,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                      side: BorderSide(
                        color: AppColors.separator(context),
                        width: 0.5,
                      ),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: Column(
                      children: [
                        for (var i = 0; i < filtered.length; i++) ...[
                          ListTile(
                            dense: true,
                            onTap: () => Navigator.of(context).pop(filtered[i]),
                            title: Text('# ${filtered[i].name}'),
                            trailing: Text(
                              '${filtered[i].postCount + filtered[i].mediaCount}',
                              style: TextStyle(
                                fontSize: 12,
                                color: AppColors.secondaryLabel(context),
                                fontFeatures: const [
                                  FontFeature.tabularFigures(),
                                ],
                              ),
                            ),
                          ),
                          if (i < filtered.length - 1) const Divider(height: 1),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
