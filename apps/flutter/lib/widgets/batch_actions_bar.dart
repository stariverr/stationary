import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import 'app_toast.dart';
import 'shared_components.dart';

class BatchActionsBar extends StatefulWidget {
  final List<String> postIds;
  final List<String> mediaIds;
  final List<PostListItem> posts;
  final List<MediaListItem> media;
  final bool allVisibleSelected;
  final bool canSelectVisible;
  final VoidCallback onToggleVisible;
  final VoidCallback onMoved;
  final VoidCallback onCancel;

  const BatchActionsBar({
    super.key,
    this.postIds = const [],
    this.mediaIds = const [],
    this.posts = const [],
    this.media = const [],
    this.allVisibleSelected = false,
    this.canSelectVisible = false,
    required this.onToggleVisible,
    required this.onMoved,
    required this.onCancel,
  });

  @override
  State<BatchActionsBar> createState() => _BatchActionsBarState();
}

class _BatchActionsBarState extends State<BatchActionsBar> {
  String? _targetLibraryId;
  bool _isMoving = false;
  bool _isRegenerating = false;
  bool _isRetryingSync = false;
  bool _isQueueingAi = false;
  bool _isLinking = false;

  bool get _isBusy =>
      _isMoving ||
      _isRegenerating ||
      _isRetryingSync ||
      _isQueueingAi ||
      _isLinking;

  int get _itemCount => widget.postIds.length + widget.mediaIds.length;

  bool get _hasSelectedMedia {
    if (widget.mediaIds.isNotEmpty) return true;
    return widget.posts.any((p) => p.media.isNotEmpty);
  }

  bool get _hasRetryableFailure {
    return widget.media.any((m) => canRetrySync(m.syncStatus, m.errorKind)) ||
        widget.posts.any((p) => canRetrySync(p.syncStatus, p.errorKind));
  }

  List<LibraryItem> _targetLibraries(AppState appState) {
    final activeId = appState.activeLibraryId;
    return appState.libraries.where((lib) => lib.id != activeId).toList();
  }

  String? _resolvedTargetLibraryId(List<LibraryItem> targets) {
    if (targets.isEmpty) return null;
    if (_targetLibraryId != null &&
        targets.any((lib) => lib.id == _targetLibraryId)) {
      return _targetLibraryId;
    }
    return targets.first.id;
  }

  Future<void> _openPostPicker(AppState appState) async {
    final libraryId = appState.activeLibraryId;
    if (libraryId == null || widget.mediaIds.isEmpty) return;

    final selectedPostId = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 560),
      builder: (ctx) => _PostPickerSheet(libraryId: libraryId),
    );

    if (selectedPostId == null || !mounted) return;

    setState(() => _isLinking = true);
    try {
      await ApiService().bindPostMedia(selectedPostId, widget.mediaIds);
      if (!mounted) return;
      AppToast.success(
        context,
        context.l10n.isZh ? '已关联到所选帖子。' : 'Media linked to post.',
      );
      appState.notifyDataChanged();
      widget.onMoved();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isLinking = false);
    }
  }

  Future<void> _handleBatchRegenerate(AppState appState) async {
    final libraryId = appState.activeLibraryId;
    if (libraryId == null || _itemCount == 0) return;
    setState(() => _isRegenerating = true);
    try {
      final count = await ApiService().batchRegeneratePreviews(
        libraryId: libraryId,
        mediaIds: widget.mediaIds.isNotEmpty ? widget.mediaIds : null,
        postIds: widget.postIds.isNotEmpty ? widget.postIds : null,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        context.l10n.isZh
            ? '已将 $count 项加入预览图生成队列。'
            : 'Queued preview generation for $count item(s).',
      );
      widget.onCancel();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isRegenerating = false);
    }
  }

  Future<void> _handleBatchRetrySync(AppState appState) async {
    if (_itemCount == 0) return;
    setState(() => _isRetryingSync = true);
    try {
      final count = await ApiService().retrySync(
        postIds: widget.postIds.isNotEmpty ? widget.postIds : null,
        mediaIds: widget.mediaIds.isNotEmpty ? widget.mediaIds : null,
      );
      if (!mounted) return;
      if (count > 0) {
        AppToast.success(
          context,
          context.l10n.t('sync.retry_queued', {'count': count}),
        );
        appState.notifyDataChanged();
      } else {
        AppToast.show(context, context.l10n.t('sync.nothing_to_retry'));
      }
      widget.onCancel();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isRetryingSync = false);
    }
  }

  Future<void> _handleBatchQueueAi() async {
    if (_itemCount == 0) return;
    setState(() => _isQueueingAi = true);
    try {
      await ApiService().queueMediaAi(
        postIds: widget.postIds.isNotEmpty ? widget.postIds : null,
        mediaIds: widget.mediaIds.isNotEmpty ? widget.mediaIds : null,
      );
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('media.ai_queued'));
      widget.onCancel();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isQueueingAi = false);
    }
  }

  Future<void> _handleMove(AppState appState, String? targetId) async {
    if (_itemCount == 0 || targetId == null || _isMoving) return;
    setState(() => _isMoving = true);
    try {
      await ApiService().moveLibraryItems(
        targetLibraryId: targetId,
        postIds: widget.postIds,
        mediaIds: widget.mediaIds,
      );
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('common.items_moved'));
      appState.notifyDataChanged();
      widget.onMoved();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isMoving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final targets = _targetLibraries(appState);
    final resolvedTargetId = _resolvedTargetLibraryId(targets);
    final resolvedTarget = targets
        .where((lib) => lib.id == resolvedTargetId)
        .firstOrNull;
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;

    return SafeArea(
      top: false,
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 920),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
            child: Material(
              elevation: 6,
              color: colorScheme.surfaceContainerHigh,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(18),
                side: BorderSide(
                  color: colorScheme.outlineVariant,
                  width: 0.8,
                ),
              ),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 10,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: Wrap(
                            spacing: 8,
                            runSpacing: 6,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 10,
                                  vertical: 4,
                                ),
                                decoration: BoxDecoration(
                                  color: colorScheme.primaryContainer,
                                  borderRadius: BorderRadius.circular(999),
                                ),
                                child: Text(
                                  l10n.t('common.selected_count', {
                                    'count': _itemCount,
                                  }),
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w600,
                                    fontFeatures: const [
                                      FontFeature.tabularFigures(),
                                    ],
                                    color: colorScheme.onPrimaryContainer,
                                  ),
                                ),
                              ),
                              _PillActionButton(
                                icon: LucideIcons.squareCheck,
                                label: widget.allVisibleSelected
                                    ? (l10n.isZh ? '取消当前页' : 'Deselect Visible')
                                    : (l10n.isZh ? '全选当前页' : 'Select Visible'),
                                enabled: widget.canSelectVisible && !_isMoving,
                                onTap: widget.onToggleVisible,
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 4),
                        Tooltip(
                          message: l10n.t('common.close'),
                          child: IconButton(
                            onPressed: _isMoving ? null : widget.onCancel,
                            visualDensity: VisualDensity.compact,
                            icon: const Icon(LucideIcons.x, size: 17),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (widget.mediaIds.isNotEmpty &&
                            widget.postIds.isEmpty)
                          _PillActionButton(
                            icon: LucideIcons.link,
                            label: l10n.t('common.link_to_post'),
                            loading: _isLinking,
                            enabled: !_isBusy,
                            onTap: () => _openPostPicker(appState),
                          ),
                        if (_hasSelectedMedia)
                          _PillActionButton(
                            icon: LucideIcons.image,
                            label: l10n.t('media.regenerate_previews'),
                            loading: _isRegenerating,
                            enabled: !_isBusy && _itemCount > 0,
                            onTap: () => _handleBatchRegenerate(appState),
                          ),
                        if (_hasRetryableFailure)
                          _PillActionButton(
                            icon: LucideIcons.rotateCcw,
                            label: l10n.t('sync.retry'),
                            loading: _isRetryingSync,
                            enabled: !_isBusy && _itemCount > 0,
                            onTap: () => _handleBatchRetrySync(appState),
                          ),
                        _PillActionButton(
                          icon: LucideIcons.sparkles,
                          label: l10n.t('media.queue_ai'),
                          loading: _isQueueingAi,
                          enabled: !_isBusy && _itemCount > 0,
                          onTap: _handleBatchQueueAi,
                        ),
                        MenuAnchor(
                          menuChildren: [
                            for (final lib in targets)
                              MenuItemButton(
                                leadingIcon: Icon(
                                  lib.id == resolvedTargetId
                                      ? LucideIcons.check
                                      : LucideIcons.folder,
                                  size: 15,
                                ),
                                onPressed: () =>
                                    setState(() => _targetLibraryId = lib.id),
                                child: Text(lib.name),
                              ),
                          ],
                          builder: (ctx, ctrl, child) => _PillActionButton(
                            icon: LucideIcons.folderInput,
                            label: resolvedTarget?.name ??
                                l10n.t('common.no_target_library'),
                            trailingIcon: targets.isNotEmpty
                                ? LucideIcons.chevronDown
                                : null,
                            enabled: targets.isNotEmpty && !_isMoving,
                            onTap: () {
                              if (ctrl.isOpen) {
                                ctrl.close();
                              } else {
                                ctrl.open();
                              }
                            },
                          ),
                        ),
                        FilledButton.icon(
                          onPressed:
                              (resolvedTargetId != null &&
                                  _itemCount > 0 &&
                                  !_isBusy)
                              ? () => _handleMove(appState, resolvedTargetId)
                              : null,
                          style: FilledButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 14,
                              vertical: 8,
                            ),
                            shape: const StadiumBorder(),
                          ),
                          icon: _isMoving
                              ? SizedBox(
                                  width: 14,
                                  height: 14,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: colorScheme.onPrimary,
                                  ),
                                )
                              : const Icon(LucideIcons.arrowRight, size: 14),
                          label: Text(
                            l10n.t('common.move'),
                            style: const TextStyle(fontSize: 12.5),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _PillActionButton extends StatelessWidget {
  final IconData icon;
  final IconData? trailingIcon;
  final String label;
  final bool enabled;
  final bool loading;
  final VoidCallback onTap;

  const _PillActionButton({
    required this.icon,
    this.trailingIcon,
    required this.label,
    this.enabled = true,
    this.loading = false,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    return FilledButton.tonal(
      onPressed: enabled ? onTap : null,
      style: FilledButton.styleFrom(
        visualDensity: VisualDensity.compact,
        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
        shape: const StadiumBorder(),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (loading)
            SizedBox(
              width: 13,
              height: 13,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: colorScheme.onSecondaryContainer,
              ),
            )
          else
            Icon(icon, size: 13.5),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12),
            ),
          ),
          if (trailingIcon != null) ...[
            const SizedBox(width: 4),
            Icon(trailingIcon, size: 12),
          ],
        ],
      ),
    );
  }
}

class _PostPickerSheet extends StatefulWidget {
  final String libraryId;

  const _PostPickerSheet({required this.libraryId});

  @override
  State<_PostPickerSheet> createState() => _PostPickerSheetState();
}

class _PostPickerSheetState extends State<_PostPickerSheet> {
  final TextEditingController _searchCtrl = TextEditingController();
  List<PostListItem> _posts = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadPosts();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadPosts() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final result = await ApiService().fetchPosts(
        widget.libraryId,
        count: 100,
      );
      if (mounted) {
        setState(() {
          _posts = result.posts;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString().replaceFirst('Exception: ', '');
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final query = _searchCtrl.text.trim().toLowerCase();
    final filtered = query.isEmpty
        ? _posts
        : _posts
            .where(
              (p) =>
                  p.title.toLowerCase().contains(query) ||
                  (p.authorName ?? '').toLowerCase().contains(query),
            )
            .toList();
    final maxHeight = MediaQuery.sizeOf(context).height * 0.72;

    return SizedBox(
      height: maxHeight,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 12, 8),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    l10n.t('common.link_to_post'),
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: Text(l10n.t('common.cancel')),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
            child: TextField(
              controller: _searchCtrl,
              decoration: InputDecoration(
                hintText: l10n.t('grid.search_posts'),
                prefixIcon: const Icon(LucideIcons.search, size: 16),
                isDense: true,
              ),
              onChanged: (_) => setState(() {}),
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            _error!,
                            style: TextStyle(color: colorScheme.error),
                          ),
                          const SizedBox(height: 10),
                          FilledButton.tonal(
                            onPressed: _loadPosts,
                            child: Text(l10n.t('common.retry')),
                          ),
                        ],
                      ),
                    ),
                  )
                : filtered.isEmpty
                ? Center(
                    child: Text(
                      l10n.t('grid.empty_posts'),
                      style: TextStyle(color: colorScheme.onSurfaceVariant),
                    ),
                  )
                : ListView.separated(
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (ctx, i) {
                      final post = filtered[i];
                      return ListTile(
                        title: Text(
                          post.title.isEmpty
                              ? l10n.t('post.untitled')
                              : post.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: (post.authorName ?? '').isNotEmpty
                            ? Text(
                                post.authorName!,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              )
                            : null,
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              '${post.media.length}',
                              style: TextStyle(
                                fontSize: 12,
                                fontFeatures: const [
                                  FontFeature.tabularFigures(),
                                ],
                                color: colorScheme.onSurfaceVariant,
                              ),
                            ),
                            const SizedBox(width: 4),
                            Icon(
                              LucideIcons.chevronRight,
                              size: 16,
                              color: colorScheme.onSurfaceVariant,
                            ),
                          ],
                        ),
                        onTap: () => Navigator.pop(context, post.id),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
