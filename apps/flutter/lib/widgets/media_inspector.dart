import 'package:material_ui/material_ui.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../pages/post_detail_page.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import 'app_toast.dart';
import 'shared_components.dart';

class MediaEditorSheet {
  static Future<void> show(
    BuildContext context, {
    required String mediaId,
    VoidCallback? onChanged,
  }) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetContext) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.88,
        minChildSize: 0.5,
        maxChildSize: 0.96,
        builder: (ctx, scrollController) => Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 0, 12, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      ctx.l10n.t('media.files_tracks'),
                      style: Theme.of(ctx).textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: () => Navigator.of(sheetContext).pop(),
                    child: Text(ctx.l10n.t('common.done')),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Expanded(
              child: MediaInspector(
                mediaId: mediaId,
                initialOpenFiles: true,
                scrollController: scrollController,
                onChanged: onChanged,
                onTrashed: () {
                  Navigator.of(sheetContext).pop();
                  onChanged?.call();
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class MediaInspector extends StatefulWidget {
  final String mediaId;
  final MatchedDetails? matchedDetails;
  final bool showPost;
  final bool initialOpenFiles;
  final ScrollController? scrollController;
  final VoidCallback? onChanged;
  final VoidCallback? onTrashed;
  final ValueChanged<String>? onSearch;

  const MediaInspector({
    super.key,
    required this.mediaId,
    this.matchedDetails,
    this.showPost = false,
    this.initialOpenFiles = false,
    this.scrollController,
    this.onChanged,
    this.onTrashed,
    this.onSearch,
  });

  @override
  State<MediaInspector> createState() => _MediaInspectorState();
}

class _MediaInspectorState extends State<MediaInspector> {
  final ApiService _api = ApiService();
  final TextEditingController _titleController = TextEditingController();
  final TextEditingController _publishedTimeController =
      TextEditingController();

  Media? _detail;
  Post? _parentPost;
  List<TagItem> _availableTags = const [];
  bool _isLoading = true;
  bool _loadingPost = false;
  String? _error;

  bool _isEditing = false;
  bool _isSaving = false;
  bool _isRating = false;
  bool _isRegenerating = false;
  late bool _filesOpen;

  @override
  void initState() {
    super.initState();
    _filesOpen = widget.initialOpenFiles;
    _loadAll();
  }

  @override
  void didUpdateWidget(covariant MediaInspector oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.mediaId != widget.mediaId) {
      _isEditing = false;
      _parentPost = null;
      _loadAll();
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    _publishedTimeController.dispose();
    super.dispose();
  }

  Future<void> _loadAll() async {
    setState(() {
      _isLoading = true;
      _error = null;
    });

    try {
      final detail = await _api.fetchMediaDetail(widget.mediaId);
      if (!mounted) return;

      final libraryId = AppScope.maybeOf(context)?.activeLibraryId;
      List<TagItem> tags = _availableTags;
      if (libraryId != null) {
        try {
          tags = await _api.fetchTags(libraryId);
        } catch (_) {}
      }

      if (!mounted) return;
      setState(() {
        _detail = detail;
        _availableTags = tags;
        _isLoading = false;
      });

      if (widget.showPost &&
          detail.postId != null &&
          detail.postId!.isNotEmpty) {
        _loadParentPost(detail.postId!);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _isLoading = false;
      });
    }
  }

  Future<void> _loadParentPost(String postId) async {
    setState(() => _loadingPost = true);
    try {
      final post = await _api.fetchPostDetail(postId);
      if (!mounted) return;
      setState(() {
        _parentPost = post;
        _loadingPost = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loadingPost = false);
    }
  }

  String _toLocalInput(String? iso) {
    if (iso == null || iso.isEmpty) return '';
    final parsed = DateTime.tryParse(iso)?.toLocal();
    if (parsed == null) return '';
    String two(int n) => n.toString().padLeft(2, '0');
    return '${parsed.year}-${two(parsed.month)}-${two(parsed.day)} ${two(parsed.hour)}:${two(parsed.minute)}';
  }

  String? _fromLocalInput(String raw) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return null;
    final parsed = DateTime.tryParse(trimmed.replaceFirst(' ', 'T'));
    if (parsed == null) return null;
    return parsed.toUtc().toIso8601String();
  }

  void _startEditing() {
    final d = _detail;
    if (d == null) return;
    _titleController.text = d.title;
    _publishedTimeController.text = _toLocalInput(
      d.publishedTime ?? d.createTime,
    );
    setState(() => _isEditing = true);
  }

  Future<void> _pickDateTime() async {
    final d = _detail;
    final current =
        DateTime.tryParse(
          _publishedTimeController.text.trim().replaceFirst(' ', 'T'),
        ) ??
        DateTime.tryParse(
          d?.publishedTime ?? d?.createTime ?? '',
        )?.toLocal() ??
        DateTime.now();
    final pickedDate = await showDatePicker(
      context: context,
      initialDate: current,
      firstDate: DateTime(1970),
      lastDate: DateTime(2100),
    );
    if (pickedDate == null || !mounted) return;
    final pickedTime = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(current),
    );
    if (pickedTime == null || !mounted) return;
    String two(int n) => n.toString().padLeft(2, '0');
    _publishedTimeController.text =
        '${pickedDate.year}-${two(pickedDate.month)}-${two(pickedDate.day)} '
        '${two(pickedTime.hour)}:${two(pickedTime.minute)}';
  }

  Future<void> _saveInfo() async {
    final d = _detail;
    if (d == null || _isSaving) return;
    setState(() => _isSaving = true);
    final nextTitle = _titleController.text.trim();
    final nextPublishedIso = _fromLocalInput(_publishedTimeController.text);

    try {
      await _api.updateMediaInfo(
        d.id,
        title: nextTitle,
        publishedTime: nextPublishedIso,
        clearPublishedTime: nextPublishedIso == null,
      );
      if (!mounted) return;
      setState(() {
        _detail = d.copyWith(
          title: nextTitle,
          publishedTime: nextPublishedIso,
          clearPublishedTime: nextPublishedIso == null,
        );
        _isEditing = false;
      });
      AppToast.success(
        context,
        trFallback(context, 'media.saved', 'Media info saved.', '媒体信息已保存。'),
      );
      widget.onChanged?.call();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _rate(int? value) async {
    final d = _detail;
    if (d == null || _isRating) return;
    final previous = d.rating;
    setState(() {
      _detail = d.copyWith(rating: value, clearRating: value == null);
      _isRating = true;
    });

    try {
      final saved = value == null
          ? await _api.deleteMediaRating(d.id)
          : await _api.setMediaRating(d.id, value);
      if (!mounted) return;
      setState(() {
        _detail = _detail?.copyWith(rating: saved, clearRating: saved == null);
      });
      widget.onChanged?.call();
    } catch (e) {
      if (mounted) {
        setState(() {
          _detail = _detail?.copyWith(
            rating: previous,
            clearRating: previous == null,
          );
        });
        AppToast.error(context, e.toString());
      }
    } finally {
      if (mounted) setState(() => _isRating = false);
    }
  }

  Future<void> _writeTags(List<String> nextTags) async {
    final d = _detail;
    if (d == null) return;
    final previous = List<String>.from(d.tags);
    setState(() => _detail = d.copyWith(tags: nextTags));
    try {
      await _api.replaceMediaTags(d.id, nextTags);
      widget.onChanged?.call();
    } catch (e) {
      if (mounted) {
        setState(() => _detail = _detail?.copyWith(tags: previous));
        AppToast.error(context, e.toString());
      }
    }
  }

  void _addTag(String tag) {
    final d = _detail;
    if (d == null) return;
    if (d.tags.any((t) => t.toLowerCase() == tag.toLowerCase())) return;
    _writeTags([...d.tags, tag]);
  }

  void _removeTag(String tag) {
    final d = _detail;
    if (d == null) return;
    _writeTags(d.tags.where((t) => t != tag).toList());
  }

  Future<void> _regeneratePreviews() async {
    final d = _detail;
    if (d == null || _isRegenerating) return;
    setState(() => _isRegenerating = true);
    try {
      await _api.regenerateMediaPreviews(d.id);
      if (mounted) {
        AppToast.success(context, context.l10n.t('media.previews_queued'));
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isRegenerating = false);
    }
  }

  bool get _hasFileIssue {
    final d = _detail;
    if (d == null) return false;
    return (d.errorKind != null && d.errorKind!.isNotEmpty) ||
        d.originals.any(
          (o) =>
              (o.errorKind != null && o.errorKind!.isNotEmpty) ||
              o.status == 'FAILED',
        ) ||
        d.captions.any(
          (c) =>
              (c.errorKind != null && c.errorKind!.isNotEmpty) ||
              c.status == 'FAILED',
        ) ||
        (d.coverSource?.errorKind != null &&
            d.coverSource!.errorKind!.isNotEmpty);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.55);

    if (_isLoading && _detail == null) {
      return const Center(
        child: SizedBox(
          width: 24,
          height: 24,
          child: CircularProgressIndicator(strokeWidth: 2.2),
        ),
      );
    }

    if (_error != null && _detail == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                LucideIcons.circleAlert,
                size: 32,
                color: AppColors.destructive(context),
              ),
              const SizedBox(height: 10),
              Text(
                _error!,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: AppColors.label(context)),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _loadAll,
                child: Text(l10n.t('common.retry')),
              ),
            ],
          ),
        ),
      );
    }

    final d = _detail;
    if (d == null) return const SizedBox.shrink();

    final formattedDuration = formatMediaDuration(d.duration);
    final publishedTime = d.publishedTime ?? d.createTime;

    return ListView(
      controller: widget.scrollController,
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 18),
      children: [
        // Title
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(
              child: Text(
                trFallback(context, 'media.title_label', 'Title', '标题'),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: secondary,
                ),
              ),
            ),
            if (!_isEditing)
              IconButton(
                padding: const EdgeInsets.all(4),
                constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                visualDensity: VisualDensity.compact,
                onPressed: _startEditing,
                icon: Icon(LucideIcons.pencil, size: 15, color: secondary),
              ),
          ],
        ),
        const SizedBox(height: 4),
        if (_isEditing)
          TextField(
            controller: _titleController,
            style: TextStyle(fontSize: 14, color: AppColors.label(context)),
            decoration: InputDecoration(
              hintText: l10n.t('media.untitled'),
              isDense: true,
            ),
          )
        else
          Text(
            d.title.isNotEmpty ? d.title : l10n.t('media.untitled'),
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w600,
              height: 1.4,
              color: AppColors.label(context),
            ),
          ),
        const SizedBox(height: 14),

        // Properties table
        Container(
          decoration: BoxDecoration(
            border: Border(
              top: BorderSide(color: separator, width: 0.5),
              bottom: BorderSide(color: separator, width: 0.5),
            ),
          ),
          child: Column(
            children: [
              _InspectorRow(
                label: l10n.t('rating.label'),
                separator: separator,
                child: RatingControl(
                  value: d.rating,
                  onChanged: _rate,
                  enabled: !_isRating,
                ),
              ),
              _InspectorRow(
                label: l10n.t('media.type_label'),
                separator: separator,
                child: Text(
                  l10n.mediaType(d.type),
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ),
              if (d.width != null && d.height != null)
                _InspectorRow(
                  label: l10n.t('common.dimensions'),
                  separator: separator,
                  child: Text(
                    '${d.width} × ${d.height}',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: AppColors.label(context),
                    ),
                  ),
                ),
              if (formattedDuration.isNotEmpty)
                _InspectorRow(
                  label: l10n.t('common.duration'),
                  separator: separator,
                  child: Text(
                    formattedDuration,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: AppColors.label(context),
                    ),
                  ),
                ),
              _InspectorRow(
                label: l10n.t('common.source'),
                separator: separator,
                child: Text(
                  d.source != null && d.source!.isNotEmpty
                      ? l10n.platform(d.source)
                      : '—',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ),
              _InspectorRow(
                label: l10n.t('post.published_time'),
                showBottomBorder: false,
                separator: separator,
                child: _isEditing
                    ? Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: _publishedTimeController,
                              style: TextStyle(
                                fontSize: 12.5,
                                color: AppColors.label(context),
                              ),
                              decoration: const InputDecoration(
                                hintText: 'YYYY-MM-DD HH:mm',
                                isDense: true,
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          IconButton(
                            padding: const EdgeInsets.all(6),
                            constraints: const BoxConstraints(
                              minWidth: 30,
                              minHeight: 30,
                            ),
                            visualDensity: VisualDensity.compact,
                            onPressed: _pickDateTime,
                            icon: Icon(
                              LucideIcons.calendar,
                              size: 16,
                              color: AppColors.primary(context),
                            ),
                          ),
                        ],
                      )
                    : Text(
                        formatLocalTimestamp(publishedTime),
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          color: AppColors.label(context),
                        ),
                      ),
              ),
            ],
          ),
        ),

        if (_isEditing) ...[
          const SizedBox(height: 10),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              TextButton(
                onPressed: _isSaving
                    ? null
                    : () => setState(() => _isEditing = false),
                child: Text(
                  l10n.t('common.cancel'),
                  style: const TextStyle(fontSize: 13),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: 14),
                ),
                onPressed: _isSaving ? null : _saveInfo,
                child: _isSaving
                    ? SizedBox(
                        width: 15,
                        height: 15,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Theme.of(context).colorScheme.onPrimary,
                        ),
                      )
                    : Text(
                        l10n.t('common.save'),
                        style: const TextStyle(fontSize: 13),
                      ),
              ),
            ],
          ),
        ],

        const SizedBox(height: 22),
        Container(height: 0.5, color: separator),
        const SizedBox(height: 18),

        // Tags
        Row(
          children: [
            Icon(LucideIcons.tag, size: 13.5, color: secondary),
            const SizedBox(width: 6),
            Text(
              l10n.t('common.tags'),
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: secondary,
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        TagEditor(
          tags: d.tags,
          availableTags: _availableTags,
          onAddTag: _addTag,
          onRemoveTag: _removeTag,
        ),

        const SizedBox(height: 22),
        Container(height: 0.5, color: separator),
        const SizedBox(height: 18),

        // Notes
        NotesPanel(targetType: 'media', targetId: widget.mediaId),

        // AI Panel
        if (d.ai != null &&
            (d.ai!.result != null || d.ai!.status == 'FAILED')) ...[
          const SizedBox(height: 20),
          Container(height: 0.7, color: separator),
          const SizedBox(height: 16),
          _MediaAiPanel(ai: d.ai!, onSearch: widget.onSearch),
        ],

        // Search Match Card
        if (widget.matchedDetails != null) ...[
          const SizedBox(height: 20),
          _MatchedDetailsCard(details: widget.matchedDetails!),
        ],

        const SizedBox(height: 22),
        Container(height: 0.5, color: separator),
        const SizedBox(height: 18),

        // Collapsible Files & Tracks
        GestureDetector(
          onTap: () => setState(() => _filesOpen = !_filesOpen),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            decoration: BoxDecoration(
              color: AppColors.card(context),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: separator, width: 0.5),
            ),
            child: Row(
              children: [
                Icon(LucideIcons.layers, size: 16, color: secondary),
                const SizedBox(width: 8),
                Text(
                  l10n.t('media.files_tracks'),
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
                if (d.originals.isNotEmpty) ...[
                  const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 7,
                      vertical: 1.5,
                    ),
                    decoration: BoxDecoration(
                      color: AppColors.fill(context),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      '${d.originals.length}',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        fontFeatures: const [FontFeature.tabularFigures()],
                        color: AppColors.label(context),
                      ),
                    ),
                  ),
                ],
                if (_hasFileIssue) ...[
                  const SizedBox(width: 6),
                  Container(
                    width: 6,
                    height: 6,
                    decoration: BoxDecoration(
                      color: AppColors.destructive(context),
                      shape: BoxShape.circle,
                    ),
                  ),
                ],
                const Spacer(),
                Icon(
                  _filesOpen ? LucideIcons.chevronUp : LucideIcons.chevronDown,
                  size: 16,
                  color: secondary,
                ),
              ],
            ),
          ),
        ),
        if (_filesOpen) ...[
          const SizedBox(height: 16),
          _MediaEditorSection(
            detail: d,
            onReload: () async {
              await _loadAll();
              widget.onChanged?.call();
            },
            onTrashed: () => widget.onTrashed?.call(),
          ),
        ],

        const SizedBox(height: 22),
        Container(height: 0.5, color: separator),
        const SizedBox(height: 18),

        // Regenerate Previews
        OutlinedButton.icon(
          onPressed: _isRegenerating ? null : _regeneratePreviews,
          style: OutlinedButton.styleFrom(
            minimumSize: const Size(double.infinity, 42),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(10),
            ),
          ),
          icon: _isRegenerating
              ? const SizedBox(
                  width: 15,
                  height: 15,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Icon(LucideIcons.refreshCw, size: 15),
          label: Text(
            l10n.t('media.regenerate_previews'),
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
          ),
        ),

        // Part of Post
        if (widget.showPost &&
            d.postId != null &&
            d.postId!.isNotEmpty) ...[
          const SizedBox(height: 20),
          Container(height: 0.7, color: separator),
          const SizedBox(height: 16),
          Row(
            children: [
              Icon(LucideIcons.layers, size: 13.5, color: secondary),
              const SizedBox(width: 6),
              Text(
                l10n.t('media.part_of_post'),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: secondary,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (_loadingPost && _parentPost == null)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Center(
                child: SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              ),
            )
          else if (_parentPost != null)
            Card.outlined(
              margin: EdgeInsets.zero,
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () {
                  Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => PostDetailPage(
                        postId: _parentPost!.id,
                        initialPost: _parentPost,
                      ),
                    ),
                  );
                },
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          _MiniAuthorAvatar(url: _parentPost!.authorAvatarUrl),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              _parentPost!.authorName ?? l10n.t('common.unknown'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13.5,
                                fontWeight: FontWeight.w600,
                                color: AppColors.label(context),
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(
                        (_parentPost!.description != null &&
                                _parentPost!.description!.isNotEmpty)
                            ? _parentPost!.description!
                            : _parentPost!.title,
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          height: 1.45,
                          color: secondary,
                        ),
                      ),
                      const SizedBox(height: 10),
                      Row(
                        children: [
                          Text(
                            l10n.t('media.view_post'),
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: AppColors.primary(context),
                            ),
                          ),
                          const SizedBox(width: 4),
                          Icon(
                            LucideIcons.chevronRight,
                            size: 14,
                            color: AppColors.primary(context),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ],
    );
  }
}

class _InspectorRow extends StatelessWidget {
  final String label;
  final Widget child;
  final Color separator;
  final bool showBottomBorder;

  const _InspectorRow({
    required this.label,
    required this.child,
    required this.separator,
    this.showBottomBorder = true,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 10),
      decoration: BoxDecoration(
        border: showBottomBorder
            ? Border(bottom: BorderSide(color: separator, width: 0.5))
            : null,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          SizedBox(
            width: 96,
            child: Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w500,
                color: AppColors.secondaryLabel(context),
              ),
            ),
          ),
          Expanded(child: child),
        ],
      ),
    );
  }
}

class _MiniAuthorAvatar extends StatelessWidget {
  final String? url;
  const _MiniAuthorAvatar({required this.url});

  @override
  Widget build(BuildContext context) {
    final fallback = Container(
      width: 24,
      height: 24,
      decoration: BoxDecoration(
        color: AppColors.fill(context),
        shape: BoxShape.circle,
      ),
      child: Icon(
        LucideIcons.user,
        size: 12,
        color: AppColors.secondaryLabel(context),
      ),
    );
    if (url == null || url!.isEmpty) return fallback;
    return ClipOval(
      child: Image.network(
        ApiService().resolveUrl(url!),
        headers: ApiService().authHeaders,
        width: 24,
        height: 24,
        fit: BoxFit.cover,
        errorBuilder: (_, _, _) => fallback,
      ),
    );
  }
}

class _MediaAiPanel extends StatelessWidget {
  final MediaAiView ai;
  final ValueChanged<String>? onSearch;

  const _MediaAiPanel({required this.ai, this.onSearch});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final result = ai.result;
    final secondary = AppColors.secondaryLabel(context);
    final purple = AppColors.purple(context);

    Widget chipSection(String label, List<String> values, bool searchable) {
      if (values.isEmpty) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.only(top: 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: TextStyle(fontSize: 12, color: secondary)),
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final v in values)
                  GestureDetector(
                    onTap: searchable && onSearch != null
                        ? () => onSearch!(v)
                        : null,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: purple.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(6),
                        border: Border.all(
                          color: purple.withValues(alpha: 0.28),
                          width: 0.7,
                        ),
                      ),
                      child: Text(
                        v,
                        style: TextStyle(
                          fontSize: 12,
                          color: purple,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ],
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Icon(LucideIcons.sparkles, size: 14, color: purple),
            const SizedBox(width: 6),
            Text(
              l10n.t('media.ai_title'),
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: secondary,
              ),
            ),
          ],
        ),
        if (ai.status == 'FAILED' && ai.error != null) ...[
          const SizedBox(height: 8),
          Text(
            ai.error!,
            style: TextStyle(
              fontSize: 12.5,
              color: AppColors.destructive(context),
            ),
          ),
        ],
        if (result != null) ...[
          if (result.caption.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              result.caption,
              style: TextStyle(
                fontSize: 13.5,
                height: 1.45,
                color: AppColors.label(context),
              ),
            ),
          ],
          if (result.scene.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              l10n.t('media.ai_scene'),
              style: TextStyle(fontSize: 12, color: secondary),
            ),
            const SizedBox(height: 3),
            Text(
              result.scene,
              style: TextStyle(
                fontSize: 12.5,
                height: 1.4,
                color: AppColors.label(context),
              ),
            ),
          ],
          chipSection(l10n.t('media.ai_tags'), result.tags, true),
          chipSection(l10n.t('media.ai_objects'), result.objects, true),
          chipSection(l10n.t('media.ai_styles'), result.styles, true),
          chipSection(l10n.t('media.ai_colors'), result.colors, false),
          if (result.ocrText.isNotEmpty) ...[
            const SizedBox(height: 12),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  l10n.t('media.ai_ocr'),
                  style: TextStyle(fontSize: 12, color: secondary),
                ),
                TextButton.icon(
                  style: TextButton.styleFrom(
                    minimumSize: const Size(0, 28),
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    foregroundColor: secondary,
                  ),
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: result.ocrText));
                    if (context.mounted) {
                      AppToast.success(
                        context,
                        trFallback(context, 'media.ai_copied', 'Copied', '已复制'),
                      );
                    }
                  },
                  icon: const Icon(LucideIcons.copy, size: 13),
                  label: Text(
                    l10n.t('common.copy'),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: AppColors.fill(context),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: AppColors.separator(context).withValues(alpha: 0.4),
                ),
              ),
              child: Text(
                result.ocrText,
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.45,
                  color: AppColors.label(context),
                ),
              ),
            ),
          ],
          if (result.model.isNotEmpty || result.generatedTime != null) ...[
            const SizedBox(height: 10),
            Text(
              [
                if (result.model.isNotEmpty) result.model,
                if (result.generatedTime != null)
                  formatLocalTimestamp(result.generatedTime, dateOnly: true),
              ].join(' · '),
              style: TextStyle(fontSize: 11.5, color: secondary),
            ),
          ],
        ],
      ],
    );
  }
}

class _MatchedDetailsCard extends StatelessWidget {
  final MatchedDetails details;

  const _MatchedDetailsCard({required this.details});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.55);

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.card(context),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: separator, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                LucideIcons.sparkles,
                size: 14,
                color: AppColors.warning(context),
              ),
              const SizedBox(width: 6),
              Text(
                l10n.t('media.match_reason'),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
            ],
          ),
          if (details.hasKeyword) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                Container(
                  width: 6,
                  height: 6,
                  decoration: BoxDecoration(
                    color: AppColors.info(context),
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 6),
                Text(
                  trFallback(
                    context,
                    'search.keyword',
                    'Keyword Match',
                    '关键词匹配',
                  ),
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ],
            ),
          ],
          if (details.hasRerank) ...[
            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Row(
                  children: [
                    Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(
                        color: AppColors.success(context),
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(
                      trFallback(
                        context,
                        'search.rerank',
                        'Rerank Score',
                        '重排相关性',
                      ),
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.label(context),
                      ),
                    ),
                  ],
                ),
                Text(
                  details.rerankScore!.toStringAsFixed(4),
                  style: TextStyle(
                    fontSize: 11.5,
                    fontFeatures: const [FontFeature.tabularFigures()],
                    color: AppColors.success(context),
                  ),
                ),
              ],
            ),
          ],
          if (details.hasTextSemantic) ...[
            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Row(
                  children: [
                    Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(
                        color: AppColors.purple(context),
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(
                      trFallback(
                        context,
                        'search.text_semantic',
                        'Text Semantic',
                        '文本语义',
                      ),
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.label(context),
                      ),
                    ),
                  ],
                ),
                if (details.textSemanticDistance != null)
                  Text(
                    'd=${details.textSemanticDistance!.toStringAsFixed(4)}',
                    style: TextStyle(
                      fontSize: 11.5,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: AppColors.purple(context),
                    ),
                  ),
              ],
            ),
            if (details.textSemanticCaption != null) ...[
              const SizedBox(height: 4),
              Text(
                '"${details.textSemanticCaption}"',
                style: TextStyle(
                  fontSize: 12,
                  fontStyle: FontStyle.italic,
                  color: secondary,
                ),
              ),
            ],
          ],
          if (details.hasVisualSemantic) ...[
            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Row(
                  children: [
                    Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(
                        color: AppColors.warning(context),
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(
                      trFallback(
                        context,
                        'search.visual_semantic',
                        'Visual Semantic',
                        '视觉语义',
                      ),
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.label(context),
                      ),
                    ),
                  ],
                ),
                if (details.visualSemanticDistance != null)
                  Text(
                    'd=${details.visualSemanticDistance!.toStringAsFixed(4)}',
                    style: TextStyle(
                      fontSize: 11.5,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: AppColors.warning(context),
                    ),
                  ),
              ],
            ),
            if (details.visualSemanticScene != null) ...[
              const SizedBox(height: 4),
              Text(
                details.visualSemanticScene!,
                style: TextStyle(fontSize: 12, color: secondary),
              ),
            ],
            if (details.visualSemanticStyles != null &&
                details.visualSemanticStyles!.isNotEmpty) ...[
              const SizedBox(height: 6),
              Wrap(
                spacing: 4,
                runSpacing: 4,
                children: [
                  for (final s in details.visualSemanticStyles!)
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.fill(context),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text(
                        s,
                        style: TextStyle(
                          fontSize: 11,
                          color: AppColors.label(context),
                        ),
                      ),
                    ),
                ],
              ),
            ],
          ],
        ],
      ),
    );
  }
}

class _MediaEditorSection extends StatefulWidget {
  final Media detail;
  final Future<void> Function() onReload;
  final VoidCallback onTrashed;

  const _MediaEditorSection({
    required this.detail,
    required this.onReload,
    required this.onTrashed,
  });

  @override
  State<_MediaEditorSection> createState() => _MediaEditorSectionState();
}

class _MediaEditorSectionState extends State<_MediaEditorSection> {
  final ApiService _api = ApiService();
  String? _busyKey;
  final Map<String, TextEditingController> _labelControllers = {};
  final Map<String, TextEditingController> _langControllers = {};
  final Set<String> _expandedErrors = {};

  @override
  void initState() {
    super.initState();
    _syncTrackControllers();
  }

  @override
  void didUpdateWidget(covariant _MediaEditorSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.detail != widget.detail) {
      _syncTrackControllers();
    }
  }

  @override
  void dispose() {
    for (final c in _labelControllers.values) {
      c.dispose();
    }
    for (final c in _langControllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  void _syncTrackControllers() {
    final ids = <String>{};
    for (final c in widget.detail.captions) {
      ids.add(c.id);
      _labelControllers.putIfAbsent(
        c.id,
        () => TextEditingController(text: c.label ?? ''),
      );
      _langControllers.putIfAbsent(
        c.id,
        () => TextEditingController(text: c.language ?? ''),
      );
    }
    for (final t in widget.detail.playback?.audioTracks ?? const []) {
      ids.add(t.id);
      _labelControllers.putIfAbsent(
        t.id,
        () => TextEditingController(text: t.label ?? ''),
      );
      _langControllers.putIfAbsent(
        t.id,
        () => TextEditingController(text: t.language ?? ''),
      );
    }
    _labelControllers.removeWhere((k, c) {
      if (!ids.contains(k)) {
        c.dispose();
        return true;
      }
      return false;
    });
    _langControllers.removeWhere((k, c) {
      if (!ids.contains(k)) {
        c.dispose();
        return true;
      }
      return false;
    });
  }

  Future<void> _runEdit(
    String key,
    Future<void> Function() action,
    String successMsg,
  ) async {
    if (_busyKey != null) return;
    setState(() => _busyKey = key);
    try {
      await action();
      if (!mounted) return;
      AppToast.success(context, successMsg);
      await widget.onReload();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _busyKey = null);
    }
  }

  Future<({String name, Uint8List bytes})?> _pickFile({
    List<String>? extensions,
  }) async {
    final result = await FilePicker.platform.pickFiles(
      allowMultiple: false,
      withData: true,
      type: extensions != null ? FileType.custom : FileType.any,
      allowedExtensions: extensions,
    );
    if (result == null || result.files.isEmpty) return null;
    final picked = result.files.first;
    final bytes = picked.bytes;
    if (bytes == null) {
      if (mounted) {
        AppToast.error(
          context,
          trFallback(
            context,
            'media.editor.read_failed',
            'Unable to read selected file bytes.',
            '无法读取所选文件。',
          ),
        );
      }
      return null;
    }
    return (name: picked.name, bytes: bytes);
  }

  Future<void> _withDraftUpload(
    ({String name, Uint8List bytes}) file,
    Future<void> Function(String draftFileId) use,
  ) async {
    final libraryId = AppScope.maybeOf(context)?.activeLibraryId;
    if (libraryId == null) {
      throw Exception('No active library selected');
    }
    final presign = await _api.presignDraftUpload(libraryId, file.name);
    await _api.uploadToPresignedUrl(
      presign.url,
      mimeType: presign.mimeType,
      contentLength: file.bytes.length,
      bytes: file.bytes,
    );
    final draft = await _api.confirmDraftUpload(
      libraryId: libraryId,
      fileId: presign.fileId,
      fileName: file.name,
      path: presign.path,
      bucket: presign.bucket,
      mimeType: presign.mimeType,
      size: file.bytes.length,
      uploadToken: presign.uploadToken ?? '',
    );
    try {
      await use(draft.id);
    } catch (_) {
      await _api.deleteDraftFile(draft.id).catchError((_) {});
      rethrow;
    }
    if (mounted) {
      await AppScope.maybeOf(context)?.refreshDraftCount();
    }
  }

  Future<void> _openChangeTypeDialog([MediaOriginal? mismatched]) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetCtx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.78,
        minChildSize: 0.45,
        maxChildSize: 0.94,
        builder: (ctx, scrollController) => _ChangeTypeSheet(
          media: widget.detail,
          preselectedDropIds: mismatched != null ? [mismatched.id] : const [],
          scrollController: scrollController,
          onChanged: () async {
            await widget.onReload();
          },
        ),
      ),
    );
  }

  Future<void> _addAudioOriginal() async {
    final file = await _pickFile();
    if (file == null || !mounted) return;
    await _runEdit(
      'original:new',
      () => _withDraftUpload(
        file,
        (draftId) => _api.addMediaOriginal(widget.detail.id, draftId),
      ),
      trFallback(context, 'media.original_added', 'Audio file added.', '已添加音轨文件。'),
    );
  }

  Future<void> _replaceOriginal(MediaOriginal original) async {
    final file = await _pickFile();
    if (file == null || !mounted) return;
    await _runEdit(
      'original:${original.id}',
      () => _withDraftUpload(
        file,
        (draftId) => _api.addMediaOriginal(
          widget.detail.id,
          draftId,
          replaces: original.id,
        ),
      ),
      trFallback(context, 'media.original_replaced', 'File replaced.', '源文件已替换。'),
    );
  }

  Future<void> _deleteOriginal(MediaOriginal original) async {
    final ok = await _confirmAction(
      trFallback(
        context,
        'media.delete_original_confirm',
        'Delete this original file?',
        '确定删除此源文件吗？',
      ),
    );
    if (!ok || !mounted) return;
    await _runEdit(
      'original:${original.id}',
      () => _api.deleteMediaOriginal(widget.detail.id, original.id),
      trFallback(context, 'media.original_deleted', 'File deleted.', '已删除源文件。'),
    );
  }

  Future<void> _downloadOriginal(MediaOriginal original) async {
    if (_busyKey != null) return;
    setState(() => _busyKey = 'original:${original.id}');
    try {
      final url = await _api.getOriginalDownloadUrl(
        widget.detail.id,
        original.id,
      );
      final uri = Uri.tryParse(_api.resolveUrl(url));
      if (uri != null) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _busyKey = null);
    }
  }

  Future<void> _addCaption() async {
    final file = await _pickFile(extensions: ['srt', 'vtt', 'ass']);
    if (file == null || !mounted) return;
    await _runEdit(
      'caption:new',
      () => _withDraftUpload(
        file,
        (draftId) => _api.addMediaCaption(widget.detail.id, draftId),
      ),
      trFallback(context, 'media.caption_added', 'Caption added.', '字幕已添加。'),
    );
  }

  Future<void> _replaceCaption(MediaCaption caption) async {
    final file = await _pickFile(extensions: ['srt', 'vtt', 'ass']);
    if (file == null || !mounted) return;
    await _runEdit(
      'caption:${caption.id}',
      () => _withDraftUpload(
        file,
        (draftId) => _api.addMediaCaption(
          widget.detail.id,
          draftId,
          replaces: caption.id,
        ),
      ),
      trFallback(context, 'media.caption_replaced', 'Caption replaced.', '字幕已替换。'),
    );
  }

  Future<void> _deleteCaption(MediaCaption caption) async {
    final ok = await _confirmAction(
      trFallback(
        context,
        'media.delete_caption_confirm',
        'Delete this caption?',
        '确定删除此字幕吗？',
      ),
    );
    if (!ok || !mounted) return;
    await _runEdit(
      'caption:${caption.id}',
      () => _api.deleteMediaCaption(widget.detail.id, caption.id),
      trFallback(context, 'media.caption_deleted', 'Caption deleted.', '已删除字幕。'),
    );
  }

  Future<void> _uploadCover() async {
    final file = await _pickFile();
    if (file == null || !mounted) return;
    final ext = DraftMediaRules.getFileExtension(file.name);
    await _runEdit(
      'cover:upload',
      () async {
        final presign = await _api.presignMediaCoverUpload(
          widget.detail.id,
          file.name,
        );
        await _api.uploadToPresignedUrl(
          presign.url,
          mimeType: presign.mimeType,
          contentLength: file.bytes.length,
          bytes: file.bytes,
        );
        await _api.setMediaCover(
          widget.detail.id,
          fileId: presign.fileId,
          path: presign.path,
          bucket: presign.bucket,
          mimeType: presign.mimeType,
          extension: presign.extension ?? (ext.isNotEmpty ? ext : 'jpg'),
          size: file.bytes.length,
        );
      },
      trFallback(context, 'media.cover_uploaded', 'Cover uploaded.', '封面已更新。'),
    );
  }

  Future<void> _deleteCover() async {
    final ok = await _confirmAction(
      trFallback(
        context,
        'media.cover_delete_confirm',
        'Remove this cover?',
        '确定移除此封面吗？',
      ),
    );
    if (!ok || !mounted) return;
    await _runEdit(
      'cover:delete',
      () => _api.deleteMediaCover(widget.detail.id),
      trFallback(context, 'media.cover_deleted', 'Cover removed.', '封面已移除。'),
    );
  }

  Future<void> _trashMedia() async {
    final ok = await _confirmAction(
      context.l10n.t('media.trash_confirm'),
      isDestructive: true,
    );
    if (!ok || !mounted) return;
    setState(() => _busyKey = 'media:trash');
    try {
      await _api.trashMedia(widget.detail.id);
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('media.trashed'));
      widget.onTrashed();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _busyKey = null);
    }
  }

  Future<bool> _confirmAction(String title, {bool isDestructive = true}) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        title: Text(title),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogCtx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: isDestructive
                ? FilledButton.styleFrom(
                    backgroundColor: Theme.of(dialogCtx).colorScheme.error,
                    foregroundColor: Theme.of(dialogCtx).colorScheme.onError,
                  )
                : null,
            onPressed: () => Navigator.of(dialogCtx).pop(true),
            child: Text(context.l10n.t('common.confirm')),
          ),
        ],
      ),
    );
    return res == true;
  }

  String _originalKindLabel(BuildContext context, MediaOriginal o) {
    final kind = o.kind;
    if (kind == null || kind.isEmpty) return context.l10n.t('common.unknown');
    return context.l10n.mediaType(kind);
  }

  bool _trackInfoChanged(String id, String? language, String? label) {
    final l = _labelControllers[id]?.text.trim() ?? '';
    final g = _langControllers[id]?.text.trim() ?? '';
    return l != (label ?? '') || g != (language ?? '');
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final d = widget.detail;
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.55);
    final audioTracks = d.playback?.audioTracks ?? const [];
    final hasCaptions = d.type == 'VIDEO' || d.type == 'AUDIO';
    final canAddAudio = d.type == 'VIDEO';
    final canHaveCover = DraftMediaRules.canHaveCover(d.type);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Change Type row
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: AppColors.card(context),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: separator, width: 0.8),
          ),
          child: Row(
            children: [
              Icon(LucideIcons.shapes, size: 15, color: secondary),
              const SizedBox(width: 8),
              Text(
                l10n.t('media.type_label'),
                style: TextStyle(fontSize: 12.5, color: secondary),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l10n.mediaType(d.type),
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ),
              FilledButton.tonal(
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 30),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                ),
                onPressed: _busyKey != null ? null : () => _openChangeTypeDialog(),
                child: Text(
                  l10n.t('media.change_type'),
                  style: const TextStyle(fontSize: 12),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),

        // Originals
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Row(
              children: [
                Icon(LucideIcons.fileStack, size: 14, color: secondary),
                const SizedBox(width: 6),
                Text(
                  l10n.t('media.originals'),
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ],
            ),
            if (canAddAudio)
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 30),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                ),
                onPressed: _busyKey != null ? null : _addAudioOriginal,
                icon: _busyKey == 'original:new'
                    ? const SizedBox(
                        width: 13,
                        height: 13,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(LucideIcons.plus, size: 13),
                label: Text(
                  l10n.t('media.add_audio'),
                  style: const TextStyle(fontSize: 12),
                ),
              ),
          ],
        ),
        const SizedBox(height: 8),
        for (final original in d.originals) ...[
          _buildOriginalCard(context, original, d, separator, secondary),
          const SizedBox(height: 8),
        ],

        // Audio tracks (when > 1)
        if (audioTracks.length > 1) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              Icon(LucideIcons.audioLines, size: 14, color: secondary),
              const SizedBox(width: 6),
              Text(
                l10n.t('media.audio_tracks'),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          for (final track in audioTracks) ...[
            _buildAudioTrackCard(context, track, separator, secondary),
            const SizedBox(height: 8),
          ],
        ],

        // Captions
        if (hasCaptions) ...[
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  Icon(LucideIcons.captions, size: 14, color: secondary),
                  const SizedBox(width: 6),
                  Text(
                    l10n.t('media.captions'),
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                    ),
                  ),
                ],
              ),
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 30),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                ),
                onPressed: _busyKey != null ? null : _addCaption,
                icon: _busyKey == 'caption:new'
                    ? const SizedBox(
                        width: 13,
                        height: 13,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(LucideIcons.plus, size: 13),
                label: Text(
                  l10n.t('media.add_caption'),
                  style: const TextStyle(fontSize: 12),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (d.captions.isEmpty)
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: separator, width: 0.8),
              ),
              child: Text(
                trFallback(
                  context,
                  'media.no_captions',
                  'No captions attached.',
                  '暂无字幕。',
                ),
                style: TextStyle(fontSize: 12, color: secondary),
              ),
            )
          else
            for (final caption in d.captions) ...[
              _buildCaptionCard(context, caption, separator, secondary),
              const SizedBox(height: 8),
            ],
        ],

        // Cover & Previews
        if (canHaveCover) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              Icon(LucideIcons.image, size: 14, color: secondary),
              const SizedBox(width: 6),
              Text(
                l10n.t('media.cover'),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: AppColors.card(context),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: separator, width: 0.8),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Container(
                        width: 56,
                        height: 56,
                        color: AppColors.fill(context),
                        child: d.cover != null
                            ? Image.network(
                                _api.resolveUrl(d.cover!.url),
                                headers: _api.authHeaders,
                                fit: BoxFit.cover,
                                errorBuilder: (_, _, _) => Icon(
                                  LucideIcons.imageOff,
                                  size: 16,
                                  color: secondary,
                                ),
                              )
                            : Icon(
                                LucideIcons.imageOff,
                                size: 16,
                                color: secondary,
                              ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          FilledButton.tonalIcon(
                            style: FilledButton.styleFrom(
                              minimumSize: const Size(0, 30),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 5,
                              ),
                            ),
                            onPressed: _busyKey != null ? null : _uploadCover,
                            icon: _busyKey == 'cover:upload'
                                ? const SizedBox(
                                    width: 13,
                                    height: 13,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : const Icon(LucideIcons.upload, size: 13),
                            label: Text(
                              d.cover != null
                                  ? l10n.t('media.replace')
                                  : l10n.t('media.upload_cover'),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ),
                          if (d.cover != null)
                            FilledButton.tonalIcon(
                              style: FilledButton.styleFrom(
                                minimumSize: const Size(0, 30),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 10,
                                  vertical: 5,
                                ),
                                backgroundColor: AppColors.destructive(context)
                                    .withValues(alpha: 0.1),
                                foregroundColor: AppColors.destructive(context),
                              ),
                              onPressed:
                                  _busyKey != null ? null : _deleteCover,
                              icon: const Icon(LucideIcons.trash2, size: 13),
                              label: Text(
                                l10n.t('media.remove_cover'),
                                style: const TextStyle(fontSize: 12),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
                if (d.coverSource != null &&
                    (d.coverSource!.errorKind != null ||
                        d.coverSource!.lastError != null)) ...[
                  const SizedBox(height: 10),
                  Container(height: 0.7, color: separator),
                  const SizedBox(height: 8),
                  if (d.coverSource!.errorKind != null)
                    SourceErrorNote(
                      status: d.coverSource!.status,
                      errorKind: d.coverSource!.errorKind,
                    ),
                  if (canManualRetrySync(
                    d.coverSource!.status,
                    d.coverSource!.errorKind,
                  )) ...[
                    const SizedBox(height: 8),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 30),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 4,
                          ),
                        ),
                        onPressed: _busyKey != null
                            ? null
                            : () => _runEdit(
                                  'cover:retry',
                                  () => _api.retryMediaCover(d.id),
                                  trFallback(
                                    context,
                                    'media.source_retried',
                                    'Retry queued.',
                                    '已加入重试队列。',
                                  ),
                                ),
                        child: Text(
                          l10n.t('sync.retry'),
                          style: const TextStyle(fontSize: 12),
                        ),
                      ),
                    ),
                  ],
                  if (d.coverSource!.lastError != null)
                    _buildTechnicalErrorToggle(
                      'cover',
                      d.coverSource!.lastError!,
                    ),
                ],
              ],
            ),
          ),
        ],

        // Previews grid
        const SizedBox(height: 14),
        Text(
          trFallback(context, 'media.previews_title', 'Previews', '系统预览图'),
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: secondary,
          ),
        ),
        const SizedBox(height: 8),
        _buildPreviewsGrid(context, d.previews, separator, secondary),

        // Trash Media button
        const SizedBox(height: 18),
        FilledButton.tonalIcon(
          style: FilledButton.styleFrom(
            minimumSize: const Size(double.infinity, 42),
            backgroundColor: AppColors.destructive(context)
                .withValues(alpha: 0.1),
            foregroundColor: AppColors.destructive(context),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(10),
            ),
          ),
          onPressed: _busyKey != null ? null : _trashMedia,
          icon: _busyKey == 'media:trash'
              ? SizedBox(
                  width: 15,
                  height: 15,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: AppColors.destructive(context),
                  ),
                )
              : const Icon(LucideIcons.trash2, size: 15),
          label: Text(
            l10n.t('media.trash_media'),
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          ),
        ),
      ],
    );
  }

  Widget _buildOriginalCard(
    BuildContext context,
    MediaOriginal original,
    Media detail,
    Color separator,
    Color secondary,
  ) {
    final isMain = original.url != null && original.url == detail.url;
    final sizeText = formatByteSize(original.size);
    final metaParts = [
      if (original.mimeType != null && original.mimeType!.isNotEmpty)
        original.mimeType!,
      if (sizeText.isNotEmpty) sizeText,
      if (original.status != 'COMPLETED' &&
          (original.errorKind == null || original.errorKind!.isEmpty))
        original.status,
    ];

    return Container(
      decoration: BoxDecoration(
        color: AppColors.card(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: separator, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.all(10),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(
                            _originalKindLabel(context, original),
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: AppColors.label(context),
                            ),
                          ),
                          if (isMain) ...[
                            const SizedBox(width: 6),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 6,
                                vertical: 1,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.fill(context),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Text(
                                trFallback(
                                  context,
                                  'media.main_original',
                                  'Main',
                                  '主文件',
                                ),
                                style: TextStyle(
                                  fontSize: 10,
                                  color: secondary,
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                      if (metaParts.isNotEmpty) ...[
                        const SizedBox(height: 3),
                        Text(
                          metaParts.join(' · '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 11.5, color: secondary),
                        ),
                      ],
                    ],
                  ),
                ),
                if (_busyKey == 'original:${original.id}')
                  const Padding(
                    padding: EdgeInsets.only(right: 6),
                    child: SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                  ),
                if (original.url != null)
                  IconButton(
                    padding: const EdgeInsets.all(6),
                    constraints: const BoxConstraints(
                      minWidth: 28,
                      minHeight: 28,
                    ),
                    visualDensity: VisualDensity.compact,
                    onPressed:
                        _busyKey != null ? null : () => _downloadOriginal(original),
                    icon: Icon(
                      LucideIcons.download,
                      size: 14,
                      color: AppColors.label(context),
                    ),
                  ),
                FilledButton.tonal(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(0, 28),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 4,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(7),
                    ),
                  ),
                  onPressed:
                      _busyKey != null ? null : () => _replaceOriginal(original),
                  child: Text(
                    context.l10n.t('media.replace'),
                    style: const TextStyle(fontSize: 11.5),
                  ),
                ),
                const SizedBox(width: 4),
                IconButton(
                  padding: const EdgeInsets.all(6),
                  constraints: const BoxConstraints(
                    minWidth: 28,
                    minHeight: 28,
                  ),
                  visualDensity: VisualDensity.compact,
                  onPressed:
                      _busyKey != null ? null : () => _deleteOriginal(original),
                  icon: Icon(
                    LucideIcons.trash2,
                    size: 14,
                    color: AppColors.destructive(context),
                  ),
                ),
              ],
            ),
          ),
          if (original.errorKind != null || original.lastError != null)
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: original.status == 'FAILED'
                    ? AppColors.destructive(context).withValues(alpha: 0.08)
                    : AppColors.warning(context).withValues(alpha: 0.08),
                border: Border(top: BorderSide(color: separator, width: 0.7)),
                borderRadius: const BorderRadius.vertical(
                  bottom: Radius.circular(10),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (original.errorKind != null)
                    SourceErrorNote(
                      status: original.status,
                      errorKind: original.errorKind,
                      declaredKind: original.kind,
                    ),
                  if (canManualRetrySync(
                        original.status,
                        original.errorKind,
                      ) ||
                      (original.errorKind == 'KIND_MISMATCH' &&
                          original.status == 'FAILED') ||
                      (original.errorKind == 'SOURCE_UNAVAILABLE' &&
                          original.status == 'FAILED' &&
                          detail.postUrl != null)) ...[
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        if (canManualRetrySync(
                          original.status,
                          original.errorKind,
                        ))
                          FilledButton(
                            style: FilledButton.styleFrom(
                              minimumSize: const Size(0, 30),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 4,
                              ),
                            ),
                            onPressed: _busyKey != null
                                ? null
                                : () => _runEdit(
                                      'original:${original.id}',
                                      () => _api.retryMediaOriginal(
                                        detail.id,
                                        original.id,
                                      ),
                                      trFallback(
                                        context,
                                        'media.source_retried',
                                        'Retry queued.',
                                        '已加入重试队列。',
                                      ),
                                    ),
                            child: Text(
                              context.l10n.t('sync.retry'),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ),
                        if (original.errorKind == 'KIND_MISMATCH' &&
                            original.status == 'FAILED')
                          OutlinedButton(
                            style: OutlinedButton.styleFrom(
                              minimumSize: const Size(0, 30),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 4,
                              ),
                            ),
                            onPressed: _busyKey != null
                                ? null
                                : () => _openChangeTypeDialog(original),
                            child: Text(
                              context.l10n.t('media.change_type'),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ),
                        if (original.errorKind == 'SOURCE_UNAVAILABLE' &&
                            original.status == 'FAILED' &&
                            detail.postUrl != null)
                          OutlinedButton(
                            style: OutlinedButton.styleFrom(
                              minimumSize: const Size(0, 30),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 4,
                              ),
                            ),
                            onPressed: () {
                              final uri = Uri.tryParse(detail.postUrl!);
                              if (uri != null) {
                                launchUrl(
                                  uri,
                                  mode: LaunchMode.externalApplication,
                                );
                              }
                            },
                            child: Text(
                              trFallback(
                                context,
                                'sync.open_platform',
                                'Open Source',
                                '打开原帖',
                              ),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ),
                      ],
                    ),
                  ],
                  if (original.lastError != null)
                    _buildTechnicalErrorToggle(
                      'orig_${original.id}',
                      original.lastError!,
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildAudioTrackCard(
    BuildContext context,
    PlaybackAudioTrack track,
    Color separator,
    Color secondary,
  ) {
    final labelCtrl = _labelControllers[track.id]!;
    final langCtrl = _langControllers[track.id]!;
    final dirty = _trackInfoChanged(track.id, track.language, track.label);

    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: AppColors.card(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: separator, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Text(
                '${track.codec.toUpperCase()} · ${track.channels}ch',
                style: TextStyle(
                  fontSize: 11.5,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: secondary,
                ),
              ),
              const Spacer(),
              FilledButton.tonalIcon(
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 28),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 4,
                  ),
                  backgroundColor: track.isDefault
                      ? AppColors.warning(context).withValues(alpha: 0.14)
                      : null,
                  foregroundColor: track.isDefault
                      ? AppColors.warning(context)
                      : AppColors.label(context),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(7),
                  ),
                ),
                onPressed: (_busyKey != null || track.isDefault)
                    ? null
                    : () => _runEdit(
                          'audio:${track.id}',
                          () => _api.updateAudioTrack(
                            widget.detail.id,
                            track.id,
                            isDefault: true,
                          ),
                          trFallback(
                            context,
                            'media.saved',
                            'Saved.',
                            '已保存。',
                          ),
                        ),
                icon: Icon(
                  track.isDefault
                      ? Icons.star_rounded
                      : Icons.star_outline_rounded,
                  size: 14,
                  color: track.isDefault
                      ? AppColors.warning(context)
                      : secondary,
                ),
                label: Text(
                  track.isDefault
                      ? trFallback(
                          context,
                          'media.default',
                          'Default',
                          '默认',
                        )
                      : trFallback(
                          context,
                          'media.make_default',
                          'Set Default',
                          '设为默认',
                        ),
                  style: const TextStyle(fontSize: 11.5),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                flex: 3,
                child: TextField(
                  controller: labelCtrl,
                  style: TextStyle(
                    fontSize: 12.5,
                    color: AppColors.label(context),
                  ),
                  decoration: InputDecoration(
                    hintText: trFallback(
                      context,
                      'media.track_label',
                      'Label',
                      '轨道名称',
                    ),
                    isDense: true,
                  ),
                  onChanged: (_) => setState(() {}),
                ),
              ),
              const SizedBox(width: 6),
              Expanded(
                flex: 2,
                child: TextField(
                  controller: langCtrl,
                  style: TextStyle(
                    fontSize: 12.5,
                    color: AppColors.label(context),
                  ),
                  decoration: InputDecoration(
                    hintText: trFallback(
                      context,
                      'media.track_language',
                      'Lang',
                      '语言',
                    ),
                    isDense: true,
                  ),
                  onChanged: (_) => setState(() {}),
                ),
              ),
              if (dirty) ...[
                const SizedBox(width: 6),
                FilledButton(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(0, 32),
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                  ),
                  onPressed: _busyKey != null
                      ? null
                      : () => _runEdit(
                            'audio:${track.id}',
                            () => _api.updateAudioTrack(
                              widget.detail.id,
                              track.id,
                              label: labelCtrl.text.trim().isNotEmpty
                                  ? labelCtrl.text.trim()
                                  : null,
                              clearLabel: labelCtrl.text.trim().isEmpty,
                              language: langCtrl.text.trim().isNotEmpty
                                  ? langCtrl.text.trim()
                                  : null,
                              clearLanguage: langCtrl.text.trim().isEmpty,
                            ),
                            trFallback(
                              context,
                              'media.saved',
                              'Saved.',
                              '已保存。',
                            ),
                          ),
                  child: Text(
                    context.l10n.t('common.save'),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildCaptionCard(
    BuildContext context,
    MediaCaption caption,
    Color separator,
    Color secondary,
  ) {
    final labelCtrl = _labelControllers[caption.id]!;
    final langCtrl = _langControllers[caption.id]!;
    final dirty = _trackInfoChanged(
      caption.id,
      caption.language,
      caption.label,
    );

    return Container(
      decoration: BoxDecoration(
        color: AppColors.card(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: separator, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.all(10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      flex: 3,
                      child: TextField(
                        controller: labelCtrl,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: AppColors.label(context),
                        ),
                        decoration: InputDecoration(
                          hintText: trFallback(
                            context,
                            'media.track_label',
                            'Label',
                            '字幕名称',
                          ),
                          isDense: true,
                        ),
                        onChanged: (_) => setState(() {}),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      flex: 2,
                      child: TextField(
                        controller: langCtrl,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: AppColors.label(context),
                        ),
                        decoration: InputDecoration(
                          hintText: trFallback(
                            context,
                            'media.track_language',
                            'Lang',
                            '语言',
                          ),
                          isDense: true,
                        ),
                        onChanged: (_) => setState(() {}),
                      ),
                    ),
                    if (dirty) ...[
                      const SizedBox(width: 6),
                      FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 32),
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                        ),
                        onPressed: _busyKey != null
                            ? null
                            : () => _runEdit(
                                  'caption:${caption.id}',
                                  () => _api.updateMediaCaption(
                                    widget.detail.id,
                                    caption.id,
                                    label: labelCtrl.text.trim().isNotEmpty
                                        ? labelCtrl.text.trim()
                                        : null,
                                    clearLabel: labelCtrl.text.trim().isEmpty,
                                    language: langCtrl.text.trim().isNotEmpty
                                        ? langCtrl.text.trim()
                                        : null,
                                    clearLanguage:
                                        langCtrl.text.trim().isEmpty,
                                  ),
                                  trFallback(
                                    context,
                                    'media.saved',
                                    'Saved.',
                                    '已保存。',
                                  ),
                                ),
                        child: Text(
                          context.l10n.t('common.save'),
                          style: const TextStyle(fontSize: 12),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (caption.origin == 'EMBEDDED')
                      Text(
                        trFallback(
                          context,
                          'media.embedded_caption',
                          'Embedded',
                          '内嵌',
                        ),
                        style: TextStyle(fontSize: 11.5, color: secondary),
                      ),
                    FilledButton.tonalIcon(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(0, 28),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        backgroundColor: caption.isDefault
                            ? AppColors.warning(context).withValues(alpha: 0.14)
                            : null,
                        foregroundColor: caption.isDefault
                            ? AppColors.warning(context)
                            : AppColors.label(context),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(7),
                        ),
                      ),
                      onPressed: _busyKey != null
                          ? null
                          : () => _runEdit(
                                'caption:${caption.id}',
                                () => _api.updateMediaCaption(
                                  widget.detail.id,
                                  caption.id,
                                  isDefault: !caption.isDefault,
                                ),
                                trFallback(
                                  context,
                                  'media.saved',
                                  'Saved.',
                                  '已保存。',
                                ),
                              ),
                      icon: Icon(
                        caption.isDefault
                            ? Icons.star_rounded
                            : Icons.star_outline_rounded,
                        size: 14,
                        color: caption.isDefault
                            ? AppColors.warning(context)
                            : secondary,
                      ),
                      label: Text(
                        caption.isDefault
                            ? trFallback(
                                context,
                                'media.default',
                                'Default',
                                '默认',
                              )
                            : trFallback(
                                context,
                                'media.make_default',
                                'Set Default',
                                '设为默认',
                              ),
                        style: const TextStyle(fontSize: 11.5),
                      ),
                    ),
                    if (caption.origin == 'FILE')
                      FilledButton.tonal(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 28),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 4,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(7),
                          ),
                        ),
                        onPressed: _busyKey != null
                            ? null
                            : () => _replaceCaption(caption),
                        child: Text(
                          context.l10n.t('media.replace'),
                          style: const TextStyle(fontSize: 11.5),
                        ),
                      ),
                    IconButton(
                      padding: const EdgeInsets.all(4),
                      constraints: const BoxConstraints(
                        minWidth: 28,
                        minHeight: 28,
                      ),
                      visualDensity: VisualDensity.compact,
                      onPressed: _busyKey != null
                          ? null
                          : () => _deleteCaption(caption),
                      icon: Icon(
                        LucideIcons.trash2,
                        size: 14,
                        color: AppColors.destructive(context),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          if (caption.errorKind != null || caption.lastError != null)
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: caption.status == 'FAILED'
                    ? AppColors.destructive(context).withValues(alpha: 0.08)
                    : AppColors.warning(context).withValues(alpha: 0.08),
                border: Border(top: BorderSide(color: separator, width: 0.7)),
                borderRadius: const BorderRadius.vertical(
                  bottom: Radius.circular(10),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (caption.errorKind != null)
                    SourceErrorNote(
                      status: caption.status,
                      errorKind: caption.errorKind,
                    ),
                  if (canManualRetrySync(caption.status, caption.errorKind)) ...[
                    const SizedBox(height: 8),
                    FilledButton(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(0, 30),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 4,
                        ),
                      ),
                      onPressed: _busyKey != null
                          ? null
                          : () => _runEdit(
                                'caption:${caption.id}',
                                () => _api.retryMediaCaption(
                                  widget.detail.id,
                                  caption.id,
                                ),
                                trFallback(
                                  context,
                                  'media.source_retried',
                                  'Retry queued.',
                                  '已加入重试队列。',
                                ),
                              ),
                      child: Text(
                        context.l10n.t('sync.retry'),
                        style: const TextStyle(fontSize: 12),
                      ),
                    ),
                  ],
                  if (caption.lastError != null)
                    _buildTechnicalErrorToggle(
                      'cap_${caption.id}',
                      caption.lastError!,
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildPreviewsGrid(
    BuildContext context,
    MediaPreviews previews,
    Color separator,
    Color secondary,
  ) {
    final tiers = [
      (label: 'Small', image: previews.small),
      (label: 'Medium', image: previews.medium),
      (label: 'Large', image: previews.large),
    ];
    if (tiers.every((t) => t.image == null)) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: separator, width: 0.8),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              trFallback(
                context,
                'media.previews_missing',
                'No previews generated yet.',
                '暂无预览图。',
              ),
              style: TextStyle(fontSize: 12, color: secondary),
            ),
            Text(
              '0 / 3',
              style: TextStyle(
                fontSize: 11.5,
                fontFeatures: const [FontFeature.tabularFigures()],
                color: secondary,
              ),
            ),
          ],
        ),
      );
    }

    return Column(
      children: [
        for (final tier in tiers)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: AppColors.card(context),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: separator, width: 0.8),
              ),
              child: Row(
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(6),
                    child: Container(
                      width: 40,
                      height: 40,
                      color: AppColors.fill(context),
                      child: tier.image != null
                          ? Image.network(
                              _api.resolveUrl(tier.image!.url),
                              headers: _api.authHeaders,
                              fit: BoxFit.cover,
                              errorBuilder: (_, _, _) => Icon(
                                LucideIcons.imageOff,
                                size: 14,
                                color: secondary,
                              ),
                            )
                          : Icon(
                              LucideIcons.imageOff,
                              size: 14,
                              color: secondary,
                            ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          tier.label,
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w500,
                            color: AppColors.label(context),
                          ),
                        ),
                        Text(
                          tier.image != null
                              ? '${tier.image!.width}×${tier.image!.height}'
                              : '—',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontFeatures: const [FontFeature.tabularFigures()],
                            color: secondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildTechnicalErrorToggle(String key, String errorText) {
    final expanded = _expandedErrors.contains(key);
    final secondary = AppColors.secondaryLabel(context);
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          GestureDetector(
            onTap: () {
              setState(() {
                if (expanded) {
                  _expandedErrors.remove(key);
                } else {
                  _expandedErrors.add(key);
                }
              });
            },
            child: Text(
              expanded
                  ? trFallback(
                      context,
                      'media.hide_technical',
                      'Hide error details',
                      '隐藏技术详情',
                    )
                  : trFallback(
                      context,
                      'media.show_technical',
                      'Show error details',
                      '查看技术详情',
                    ),
              style: TextStyle(
                fontSize: 11.5,
                color: secondary,
                decoration: TextDecoration.underline,
              ),
            ),
          ),
          if (expanded) ...[
            const SizedBox(height: 4),
            Text(
              errorText,
              style: TextStyle(fontSize: 11, color: secondary),
            ),
          ],
        ],
      ),
    );
  }
}

class _ChangeTypeSheet extends StatefulWidget {
  final Media media;
  final List<String> preselectedDropIds;
  final ScrollController scrollController;
  final Future<void> Function() onChanged;

  const _ChangeTypeSheet({
    required this.media,
    required this.preselectedDropIds,
    required this.scrollController,
    required this.onChanged,
  });

  @override
  State<_ChangeTypeSheet> createState() => _ChangeTypeSheetState();
}

class _ChangeTypeSheetState extends State<_ChangeTypeSheet> {
  late String _newType;
  late Set<String> _keptIds;
  bool _isSaving = false;
  String? _error;

  static const Map<String, Map<String, List<int>>> _originalLimits = {
    'VIDEO': {
      'VIDEO': [1, 1],
      'AUDIO': [0, 9999],
    },
    'AUDIO': {
      'AUDIO': [1, 1],
    },
    'LIVE_PHOTO': {
      'IMAGE': [1, 1],
      'VIDEO': [1, 1],
    },
    'IMAGE': {
      'IMAGE': [1, 1],
    },
    'PDF': {
      'PDF': [1, 1],
    },
  };

  @override
  void initState() {
    super.initState();
    _newType = widget.media.type;
    _resetSelection(_newType);
  }

  bool _takesOriginalKind(String mediaType, String? kind) {
    if (kind == null) return false;
    return _originalLimits[mediaType]?.containsKey(kind) ?? false;
  }

  String? _compositionError(String mediaType, List<String?> kinds) {
    if (kinds.any((k) => k == null)) {
      return trFallback(
        context,
        'media.change_type_unknown_original',
        'Some original files have an unknown kind and cannot be validated.',
        '部分源文件类型未知，无法校验组合规则。',
      );
    }
    final limits = _originalLimits[mediaType] ?? const {};
    for (final kind in const ['IMAGE', 'VIDEO', 'AUDIO', 'PDF']) {
      final range = limits[kind] ?? const [0, 0];
      final count = kinds.where((k) => k == kind).length;
      if (count < range[0] || count > range[1]) {
        return _requirementText(mediaType);
      }
    }
    return null;
  }

  String _requirementText(String type) {
    switch (type) {
      case 'VIDEO':
        return trFallback(
          context,
          'media.req_video',
          'Requires 1 video original (and optional audio originals).',
          '需要 1 个视频源文件（可附带额外音轨文件）。',
        );
      case 'AUDIO':
        return trFallback(
          context,
          'media.req_audio',
          'Requires 1 audio original.',
          '需要 1 个音频源文件。',
        );
      case 'LIVE_PHOTO':
        return trFallback(
          context,
          'media.req_live_photo',
          'Requires 1 image original and 1 video original.',
          '需要 1 个图片源文件和 1 个视频源文件。',
        );
      case 'PDF':
        return trFallback(
          context,
          'media.req_pdf',
          'Requires 1 PDF original.',
          '需要 1 个 PDF 源文件。',
        );
      default:
        return trFallback(
          context,
          'media.req_image',
          'Requires 1 image original.',
          '需要 1 个图片源文件。',
        );
    }
  }

  void _resetSelection(String targetType) {
    final preDrop = widget.preselectedDropIds.toSet();
    final compatible = widget.media.originals
        .where((o) => _takesOriginalKind(targetType, o.kind))
        .toList();
    final withoutBroken = compatible
        .where((o) => o.errorKind != 'KIND_MISMATCH' && !preDrop.contains(o.id))
        .toList();
    if (targetType == widget.media.type &&
        _compositionErrorSimple(
              targetType,
              withoutBroken.map((o) => o.kind).toList(),
            ) !=
            null) {
      _keptIds = compatible.map((o) => o.id).toSet();
    } else {
      _keptIds = withoutBroken.map((o) => o.id).toSet();
    }
  }

  String? _compositionErrorSimple(String mediaType, List<String?> kinds) {
    if (kinds.any((k) => k == null)) return 'unknown';
    final limits = _originalLimits[mediaType] ?? const {};
    for (final kind in const ['IMAGE', 'VIDEO', 'AUDIO', 'PDF']) {
      final range = limits[kind] ?? const [0, 0];
      final count = kinds.where((k) => k == kind).length;
      if (count < range[0] || count > range[1]) return 'invalid';
    }
    return null;
  }

  Future<void> _submit() async {
    final deleteIds = widget.media.originals
        .where((o) => !_keptIds.contains(o.id))
        .map((o) => o.id)
        .toList();
    setState(() {
      _isSaving = true;
      _error = null;
    });
    try {
      await ApiService().changeMediaType(
        widget.media.id,
        _newType,
        deleteOriginalIds: deleteIds,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        trFallback(
          context,
          'media.type_changed',
          'Media type updated.',
          '媒体类型已更改。',
        ),
      );
      await widget.onChanged();
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString().replaceFirst('Exception: ', '');
          _isSaving = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.55);
    final deleteIds = widget.media.originals
        .where((o) => !_keptIds.contains(o.id))
        .map((o) => o.id)
        .toList();
    final keptOriginals = widget.media.originals
        .where((o) => _keptIds.contains(o.id))
        .toList();
    final compError = _compositionError(
      _newType,
      keptOriginals.map((o) => o.kind).toList(),
    );
    final hasChange = _newType != widget.media.type || deleteIds.isNotEmpty;
    final canSubmit = !_isSaving && hasChange && compError == null;

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
          child: Row(
            children: [
              TextButton(
                onPressed: _isSaving ? null : () => Navigator.of(context).pop(),
                child: Text(l10n.t('common.cancel')),
              ),
              Expanded(
                child: Text(
                  l10n.t('media.change_type'),
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              FilledButton(
                onPressed: canSubmit ? _submit : null,
                child: _isSaving
                    ? SizedBox(
                        width: 15,
                        height: 15,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Theme.of(context).colorScheme.onPrimary,
                        ),
                      )
                    : Text(l10n.t('common.confirm')),
              ),
            ],
          ),
        ),
        const Divider(height: 1),
        Expanded(
          child: ListView(
            controller: widget.scrollController,
            padding: const EdgeInsets.all(16),
            children: [
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final type in DraftMediaRules.mediaTypes)
                    ChoiceChip(
                      label: Text(
                        l10n.mediaType(type),
                        style: const TextStyle(fontSize: 12.5),
                      ),
                      selected: _newType == type,
                      onSelected: _isSaving
                          ? null
                          : (_) {
                              setState(() {
                                _newType = type;
                                _resetSelection(type);
                                _error = null;
                              });
                            },
                    ),
                ],
              ),
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: (hasChange && compError != null)
                      ? AppColors.destructive(context).withValues(alpha: 0.08)
                      : AppColors.card(context),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: (hasChange && compError != null)
                        ? AppColors.destructive(context).withValues(alpha: 0.3)
                        : separator,
                  ),
                ),
                child: Text(
                  compError ?? _requirementText(_newType),
                  style: TextStyle(
                    fontSize: 12.5,
                    color: (hasChange && compError != null)
                        ? AppColors.destructive(context)
                        : secondary,
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Text(
                trFallback(
                  context,
                  'media.keep_originals',
                  'Originals to Keep',
                  '保留的源文件',
                ),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
              const SizedBox(height: 8),
              for (final original in widget.media.originals) ...[
                Builder(
                  builder: (context) {
                    final compatible = _takesOriginalKind(_newType, original.kind);
                    final kept = _keptIds.contains(original.id);
                    return Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: AppColors.card(context),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: separator),
                      ),
                      child: Row(
                        children: [
                          Checkbox(
                            value: kept,
                            onChanged: (_isSaving || !compatible)
                                ? null
                                : (val) {
                                    setState(() {
                                      if (val == true) {
                                        _keptIds.add(original.id);
                                      } else {
                                        _keptIds.remove(original.id);
                                      }
                                      _error = null;
                                    });
                                  },
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${original.kind ?? l10n.t('common.unknown')}'
                                  '${original.mimeType != null ? ' · ${original.mimeType}' : ''}',
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w600,
                                    color: compatible
                                        ? AppColors.label(context)
                                        : secondary,
                                    decoration: compatible
                                        ? null
                                        : TextDecoration.lineThrough,
                                  ),
                                ),
                                if (original.errorKind != null) ...[
                                  const SizedBox(height: 4),
                                  SourceErrorNote(
                                    status: original.status,
                                    errorKind: original.errorKind,
                                    declaredKind: original.kind,
                                    compact: true,
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(
                  _error!,
                  style: TextStyle(
                    fontSize: 12.5,
                    color: AppColors.destructive(context),
                  ),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}
