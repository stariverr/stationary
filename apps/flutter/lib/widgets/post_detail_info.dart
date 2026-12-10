import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import 'app_toast.dart';
import 'shared_components.dart';

class PostSyncProblems extends StatefulWidget {
  final Post post;
  final List<Media> media;
  final ValueChanged<String> onEditMedia;
  final VoidCallback onRetried;

  const PostSyncProblems({
    super.key,
    required this.post,
    required this.media,
    required this.onEditMedia,
    required this.onRetried,
  });

  @override
  State<PostSyncProblems> createState() => _PostSyncProblemsState();
}

class _PostSyncProblemsState extends State<PostSyncProblems> {
  bool _isRetrying = false;

  Future<void> _retry() async {
    if (_isRetrying) return;
    setState(() => _isRetrying = true);
    try {
      final count = await ApiService().retrySync(postIds: [widget.post.id]);
      if (!mounted) return;
      if (count > 0) {
        AppToast.success(
          context,
          context.l10n.t('sync.retry_queued', {'count': count}),
        );
      } else {
        AppToast.show(context, context.l10n.t('sync.nothing_to_retry'));
      }
      widget.onRetried();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isRetrying = false);
    }
  }

  Future<void> _openPlatform() async {
    final url = widget.post.url;
    if (url == null || url.isEmpty) return;
    final uri = Uri.tryParse(url);
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final status = widget.post.syncStatus;
    if (status == null || status == 'COMPLETED') {
      return const SizedBox.shrink();
    }

    final failedMedia = widget.media
        .where((item) => item.errorKind != null && item.errorKind!.isNotEmpty)
        .toList();
    final needsReshare =
        widget.post.errorKind == 'SOURCE_UNAVAILABLE' ||
        failedMedia.any((item) => item.errorKind == 'SOURCE_UNAVAILABLE');
    final isFailed =
        status == 'FAILED' || failedMedia.any((m) => m.syncStatus == 'FAILED');

    bool skipSingleMediaNote(Media item) =>
        failedMedia.length == 1 &&
        item.errorKind == widget.post.errorKind &&
        item.syncStatus == widget.post.syncStatus;

    final tone = isFailed
        ? AppColors.destructive(context)
        : AppColors.warning(context);

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.09),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: tone.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(LucideIcons.triangleAlert, size: 14, color: tone),
                        const SizedBox(width: 6),
                        Text(
                          context.l10n.t('post_detail.sync_problems'),
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                            color: AppColors.label(context),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    SourceErrorNote(
                      status: widget.post.syncStatus,
                      errorKind: widget.post.errorKind,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  if (needsReshare &&
                      widget.post.url != null &&
                      widget.post.url!.isNotEmpty)
                    OutlinedButton.icon(
                      onPressed: _openPlatform,
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 32),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 6,
                        ),
                      ),
                      icon: const Icon(LucideIcons.externalLink, size: 13),
                      label: Text(
                        trFallback(
                          context,
                          'sync.open_platform',
                          'Open Source',
                          '打开原帖',
                        ),
                        style: const TextStyle(fontSize: 12),
                      ),
                    ),
                  if (canRetrySync(
                    widget.post.syncStatus,
                    widget.post.errorKind,
                  ))
                    FilledButton.tonalIcon(
                      onPressed: _isRetrying ? null : _retry,
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(0, 32),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 6,
                        ),
                      ),
                      icon: _isRetrying
                          ? const SizedBox(
                              width: 13,
                              height: 13,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(LucideIcons.rotateCcw, size: 13),
                      label: Text(
                        context.l10n.t('sync.retry'),
                        style: const TextStyle(fontSize: 12),
                      ),
                    ),
                ],
              ),
            ],
          ),
          if (failedMedia.isNotEmpty) ...[
            const SizedBox(height: 10),
            Container(
              height: 0.7,
              color: AppColors.separator(context).withValues(alpha: 0.4),
            ),
            const SizedBox(height: 4),
            for (var i = 0; i < failedMedia.length; i++) ...[
              if (i > 0)
                Container(
                  height: 0.6,
                  color: AppColors.separator(context).withValues(alpha: 0.25),
                ),
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '#${failedMedia[i].position + 1} · ${failedMedia[i].title.isNotEmpty ? failedMedia[i].title : context.l10n.mediaType(failedMedia[i].type)}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w500,
                              color: AppColors.label(context),
                            ),
                          ),
                          if (!skipSingleMediaNote(failedMedia[i])) ...[
                            const SizedBox(height: 3),
                            SourceErrorNote(
                              status: failedMedia[i].syncStatus,
                              errorKind: failedMedia[i].errorKind,
                              compact: true,
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton.icon(
                      onPressed: () => widget.onEditMedia(failedMedia[i].id),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 30),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 4,
                        ),
                      ),
                      icon: const Icon(LucideIcons.pencil, size: 12),
                      label: Text(
                        context.l10n.t('common.edit'),
                        style: const TextStyle(fontSize: 12),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}

class PostDetailInfo extends StatefulWidget {
  final Post post;
  final List<TagItem> availableTags;
  final ValueChanged<Post> onPostUpdated;

  /// False in the reading layout, whose column already shows the body.
  final bool showDescription;

  const PostDetailInfo({
    super.key,
    required this.post,
    this.showDescription = true,
    required this.availableTags,
    required this.onPostUpdated,
  });

  @override
  State<PostDetailInfo> createState() => _PostDetailInfoState();
}

class _PostDetailInfoState extends State<PostDetailInfo> {
  final ApiService _api = ApiService();
  final TextEditingController _titleController = TextEditingController();
  final TextEditingController _descriptionController = TextEditingController();
  final TextEditingController _publishedTimeController =
      TextEditingController();
  final TextEditingController _urlController = TextEditingController();

  bool _isEditing = false;
  bool _isSaving = false;
  bool _isRating = false;
  late List<TagItem> _knownTags;

  @override
  void initState() {
    super.initState();
    _knownTags = List<TagItem>.from(widget.availableTags);
  }

  @override
  void didUpdateWidget(covariant PostDetailInfo oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.post.id != widget.post.id) {
      _isEditing = false;
    }
    if (widget.availableTags != oldWidget.availableTags) {
      _knownTags = List<TagItem>.from(widget.availableTags);
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    _descriptionController.dispose();
    _publishedTimeController.dispose();
    _urlController.dispose();
    super.dispose();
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
    final normalized = trimmed.replaceFirst(' ', 'T');
    final parsed = DateTime.tryParse(normalized);
    if (parsed == null) return null;
    return parsed.toUtc().toIso8601String();
  }

  void _startEditing() {
    _titleController.text = widget.post.title;
    _descriptionController.text = widget.post.description ?? '';
    _publishedTimeController.text = _toLocalInput(
      widget.post.publishedTime ?? widget.post.createTime,
    );
    _urlController.text = widget.post.url ?? '';
    setState(() => _isEditing = true);
  }

  Future<void> _pickDateTime() async {
    final current =
        DateTime.tryParse(
          _publishedTimeController.text.trim().replaceFirst(' ', 'T'),
        ) ??
        DateTime.tryParse(
          widget.post.publishedTime ?? widget.post.createTime ?? '',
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

  Future<void> _saveEditing() async {
    if (_isSaving) return;
    setState(() => _isSaving = true);
    final nextTitle = _titleController.text.trim();
    final nextDesc = _descriptionController.text.trim();
    final nextPublishedIso = _fromLocalInput(_publishedTimeController.text);
    final nextUrl = _urlController.text.trim();

    try {
      await _api.updatePostInfo(
        widget.post.id,
        title: nextTitle,
        description: nextDesc,
        publishedTime: nextPublishedIso,
        clearPublishedTime: nextPublishedIso == null,
        url: nextUrl.isNotEmpty ? nextUrl : null,
        clearUrl: nextUrl.isEmpty,
      );
      if (!mounted) return;
      widget.onPostUpdated(
        widget.post.copyWith(
          title: nextTitle.isNotEmpty ? nextTitle : widget.post.title,
          description: nextDesc,
          publishedTime: nextPublishedIso,
          clearPublishedTime: nextPublishedIso == null,
          url: nextUrl.isNotEmpty ? nextUrl : null,
          clearUrl: nextUrl.isEmpty,
        ),
      );
      AppToast.success(
        context,
        trFallback(context, 'post.updated', 'Post updated.', '帖子信息已更新。'),
      );
      setState(() => _isEditing = false);
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _rate(int? value) async {
    if (_isRating) return;
    final previous = widget.post.rating;
    widget.onPostUpdated(
      widget.post.copyWith(rating: value, clearRating: value == null),
    );
    setState(() => _isRating = true);
    try {
      final serverRating = value == null
          ? await _api.deletePostRating(widget.post.id)
          : await _api.setPostRating(widget.post.id, value);
      if (!mounted) return;
      widget.onPostUpdated(
        widget.post.copyWith(
          rating: serverRating,
          clearRating: serverRating == null,
        ),
      );
    } catch (e) {
      if (mounted) {
        widget.onPostUpdated(
          widget.post.copyWith(rating: previous, clearRating: previous == null),
        );
        AppToast.error(context, e.toString());
      }
    } finally {
      if (mounted) setState(() => _isRating = false);
    }
  }

  Future<void> _writeTags(List<String> nextTags) async {
    final prevTags = List<String>.from(widget.post.tags);
    widget.onPostUpdated(widget.post.copyWith(tags: nextTags));
    try {
      final libraryId =
          widget.post.libraryId ?? AppScope.maybeOf(context)?.activeLibraryId;
      if (_knownTags.isEmpty && libraryId != null) {
        _knownTags = await _api.fetchTags(libraryId);
      }

      final tagIds = <String>[];
      for (final name in nextTags) {
        final lower = name.toLowerCase();
        var match = _knownTags
            .where((t) => t.name.toLowerCase() == lower)
            .firstOrNull;
        if (match == null && libraryId != null) {
          match = await _api.createTag(libraryId, name: name);
          _knownTags = [..._knownTags, match];
        }
        if (match != null) {
          tagIds.add(match.id);
        }
      }

      await _api.replacePostTags(widget.post.id, tagIds);
    } catch (e) {
      if (mounted) {
        widget.onPostUpdated(widget.post.copyWith(tags: prevTags));
        AppToast.error(context, e.toString());
      }
    }
  }

  void _addTag(String tag) {
    final exists = widget.post.tags.any(
      (t) => t.toLowerCase() == tag.toLowerCase(),
    );
    if (exists) return;
    _writeTags([...widget.post.tags, tag]);
  }

  void _removeTag(String tag) {
    _writeTags(widget.post.tags.where((t) => t != tag).toList());
  }

  Future<void> _openSourceUrl() async {
    final raw = widget.post.url;
    if (raw == null || raw.isEmpty) return;
    final uri = Uri.tryParse(raw);
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final post = widget.post;
    final labelColor = AppColors.label(context);
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.55);
    final firstMedia = post.media.isNotEmpty ? post.media.first : null;
    final hasDimensions =
        post.type != 'TEXT' &&
        firstMedia?.width != null &&
        firstMedia?.height != null;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Title + Description
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: _isEditing
                  ? Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l10n.t('post.title_label'),
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w500,
                            color: secondary,
                          ),
                        ),
                        const SizedBox(height: 6),
                        TextField(
                          controller: _titleController,
                          style: TextStyle(fontSize: 14, color: labelColor),
                          decoration: InputDecoration(
                            hintText: l10n.t('post.untitled'),
                            isDense: true,
                          ),
                        ),
                      ],
                    )
                  // Imported posts often carry their whole text as the title. Where that text already reads in full
                  // beside this panel (the reading layout), two lines are enough to name the post; editing shows it all.
                  : Text(
                      post.title.isNotEmpty
                          ? post.title
                          : l10n.t('post.untitled'),
                      maxLines: widget.showDescription ? null : 2,
                      overflow: widget.showDescription
                          ? null
                          : TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.w700,
                        height: 1.3,
                        letterSpacing: -0.35,
                        color: labelColor,
                      ),
                    ),
            ),
            if (!_isEditing)
              IconButton(
                padding: const EdgeInsets.all(6),
                constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                visualDensity: VisualDensity.compact,
                onPressed: _startEditing,
                icon: Icon(LucideIcons.pencil, size: 16, color: secondary),
              ),
          ],
        ),
        const SizedBox(height: 10),
        if (_isEditing) ...[
          Text(
            l10n.t('common.description'),
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w500,
              color: secondary,
            ),
          ),
          const SizedBox(height: 6),
          TextField(
            controller: _descriptionController,
            maxLines: 5,
            minLines: 3,
            style: TextStyle(fontSize: 13.5, color: labelColor),
            decoration: InputDecoration(
              hintText: l10n.t('common.no_description'),
              contentPadding: const EdgeInsets.all(12),
            ),
          ),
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
                onPressed: _isSaving ? null : _saveEditing,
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
        ] else if (widget.showDescription)
          Text(
            (post.description != null && post.description!.isNotEmpty)
                ? post.description!
                : l10n.t('common.no_description'),
            style: TextStyle(fontSize: 13.5, height: 1.5, color: secondary),
          ),

        const SizedBox(height: 22),
        Container(height: 0.5, color: separator),
        const SizedBox(height: 18),

        // Properties
        Text(
          l10n.t('post_detail.properties'),
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: secondary,
          ),
        ),
        const SizedBox(height: 8),
        Container(
          decoration: BoxDecoration(
            border: Border(
              top: BorderSide(color: separator, width: 0.5),
              bottom: BorderSide(color: separator, width: 0.5),
            ),
          ),
          child: Column(
            children: [
              _PropertyRow(
                label: l10n.t('rating.label'),
                separator: separator,
                child: RatingControl(
                  value: post.rating,
                  onChanged: _rate,
                  enabled: !_isRating,
                ),
              ),
              _PropertyRow(
                label: l10n.t('common.author'),
                separator: separator,
                child: Row(
                  children: [
                    _AuthorAvatar(url: post.authorAvatarUrl),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        post.authorName ?? l10n.t('common.unknown'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: labelColor,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              _PropertyRow(
                label: l10n.t('common.platform'),
                separator: separator,
                child: Text(
                  l10n.platform(post.source),
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: labelColor,
                  ),
                ),
              ),
              _PropertyRow(
                label: l10n.t('common.created'),
                separator: separator,
                child: _isEditing
                    ? Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: _publishedTimeController,
                              style: TextStyle(
                                fontSize: 12.5,
                                color: labelColor,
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
                              minWidth: 32,
                              minHeight: 32,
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
                        formatLocalTimestamp(
                          post.publishedTime ?? post.createTime,
                        ),
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          color: labelColor,
                        ),
                      ),
              ),
              if (hasDimensions)
                _PropertyRow(
                  label: l10n.t('common.dimensions'),
                  separator: separator,
                  child: Text(
                    '${firstMedia!.width} × ${firstMedia.height}',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: labelColor,
                    ),
                  ),
                ),
              if (post.eid != null && post.eid!.isNotEmpty)
                _PropertyRow(
                  label: 'EID',
                  separator: separator,
                  child: Text(
                    post.eid!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: labelColor,
                    ),
                  ),
                ),
              _PropertyRow(
                label: l10n.t('common.source'),
                showBottomBorder: false,
                separator: separator,
                child: _isEditing
                    ? TextField(
                        controller: _urlController,
                        keyboardType: TextInputType.url,
                        style: TextStyle(fontSize: 12.5, color: labelColor),
                        decoration: const InputDecoration(
                          hintText: 'https://...',
                          isDense: true,
                        ),
                      )
                    : (post.url != null && post.url!.isNotEmpty)
                    ? InkWell(
                        borderRadius: BorderRadius.circular(6),
                        onTap: _openSourceUrl,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            vertical: 4,
                            horizontal: 2,
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                l10n.t('common.link'),
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: AppColors.primary(context),
                                ),
                              ),
                              const SizedBox(width: 4),
                              Icon(
                                LucideIcons.externalLink,
                                size: 13,
                                color: AppColors.primary(context),
                              ),
                            ],
                          ),
                        ),
                      )
                    : Text(
                        '—',
                        style: TextStyle(fontSize: 13, color: secondary),
                      ),
              ),
            ],
          ),
        ),

        const SizedBox(height: 20),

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
          tags: post.tags,
          availableTags: _knownTags,
          onAddTag: _addTag,
          onRemoveTag: _removeTag,
        ),
      ],
    );
  }
}

class _PropertyRow extends StatelessWidget {
  final String label;
  final Widget child;
  final Color separator;
  final bool showBottomBorder;

  const _PropertyRow({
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

class _AuthorAvatar extends StatelessWidget {
  final String? url;

  const _AuthorAvatar({required this.url});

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
        size: 13,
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
