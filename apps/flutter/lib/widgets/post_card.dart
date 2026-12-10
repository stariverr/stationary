import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import 'app_toast.dart';
import 'media_card.dart';
import 'premium_image.dart';
import 'selection.dart';
import 'shared_components.dart';

class PostCard extends StatefulWidget {
  final PostListItem post;
  final String layoutMode; // 'grid' | 'list'
  final String aspectRatioKey;
  final bool isSelected;
  final bool isChecked;
  final bool showCheckbox;
  final ValueChanged<bool> onToggleChecked;
  final VoidCallback onTap;

  /// Replaces the long-press actions sheet, where long-press selects.
  final VoidCallback? onLongPress;
  final VoidCallback? onMutated;

  const PostCard({
    super.key,
    required this.post,
    this.layoutMode = 'grid',
    this.aspectRatioKey = '4:3',
    this.isSelected = false,
    this.isChecked = false,
    this.showCheckbox = false,
    required this.onToggleChecked,
    required this.onTap,
    this.onLongPress,
    this.onMutated,
  });

  static double aspectRatioForKey(String key) {
    switch (key) {
      case '3:4':
        return 3 / 4;
      case '4:3':
        return 4 / 3;
      case '16:9':
        return 16 / 9;
      case '1:1':
        return 1.0;
      case '3:2':
        return 3 / 2;
      case '9:16':
        return 9 / 16;
      case 'auto':
      default:
        return 1.0;
    }
  }

  @override
  State<PostCard> createState() => _PostCardState();
}

class _PostCardState extends State<PostCard> {
  final MenuController _menuController = MenuController();
  bool _hovered = false;

  MediaPreview? get _firstMedia => widget.post.media.firstOrNull;

  String? get _previewUrl {
    final first = _firstMedia;
    if (first == null) return null;
    if (first.type.toUpperCase() == 'VIDEO') {
      return first.previews.poster?.url ?? first.previews.thumbnail?.url;
    }
    return first.previews.thumbnail?.url ?? first.previews.poster?.url;
  }

  String _formatDuration(double? seconds) {
    if (seconds == null || !seconds.isFinite || seconds <= 0) return '';
    final total = seconds.round();
    final mins = total ~/ 60;
    final secs = total % 60;
    return '$mins:${secs.toString().padLeft(2, '0')}';
  }

  Future<void> _regeneratePreviews() async {
    final first = _firstMedia;
    if (first == null) return;
    try {
      await ApiService().regenerateMediaPreviews(first.id);
      if (mounted) {
        AppToast.success(context, context.l10n.t('media.previews_queued'));
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _retrySync() async {
    try {
      final count = await ApiService().retrySync(postIds: [widget.post.id]);
      if (!mounted) return;
      if (count > 0) {
        AppToast.success(
          context,
          context.l10n.t('sync.retry_queued', {'count': count}),
        );
        AppScope.read(context).notifyDataChanged();
        widget.onMutated?.call();
      } else {
        AppToast.show(context, context.l10n.t('sync.nothing_to_retry'));
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _queueAi() async {
    try {
      await ApiService().queueMediaAi(postIds: [widget.post.id]);
      if (mounted) {
        AppToast.success(context, context.l10n.t('media.ai_queued'));
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _copyLink() async {
    final link = '${ApiService().baseUrl}/posts/${widget.post.id}';
    await Clipboard.setData(ClipboardData(text: link));
    if (mounted) {
      AppToast.success(context, context.l10n.t('common.link_copied'));
    }
  }

  Future<void> _trashPost() async {
    try {
      await ApiService().trashPost(widget.post.id);
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('post.trashed'));
      AppScope.read(context).notifyDataChanged();
      widget.onMutated?.call();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  List<CardMenuAction> _buildActions(BuildContext context) {
    final l10n = context.l10n;
    return [
      if (widget.post.type == 'MULTI_MEDIA' && _firstMedia != null)
        CardMenuAction(
          label: l10n.t('media.regenerate_previews'),
          icon: LucideIcons.image,
          onSelected: _regeneratePreviews,
        ),
      if (canRetrySync(widget.post.syncStatus, widget.post.errorKind))
        CardMenuAction(
          label: l10n.t('sync.retry'),
          icon: LucideIcons.rotateCcw,
          onSelected: _retrySync,
        ),
      CardMenuAction(
        label: l10n.t('media.queue_ai'),
        icon: LucideIcons.sparkles,
        onSelected: _queueAi,
      ),
      CardMenuAction(
        label: l10n.t('common.copy_link'),
        icon: LucideIcons.link,
        onSelected: _copyLink,
      ),
      CardMenuAction(
        label: l10n.t('media.trash_media'),
        icon: LucideIcons.trash2,
        isDestructive: true,
        onSelected: _trashPost,
      ),
    ];
  }

  Widget _buildMediaPreviewBox(
    BuildContext context, {
    bool fillExpanded = false,
  }) {
    final post = widget.post;
    final colorScheme = Theme.of(context).colorScheme;
    final preview = _previewUrl;
    final first = _firstMedia;
    final upperType = first?.type.toUpperCase() ?? '';
    final isVideo = upperType == 'VIDEO';
    final isLivePhoto = upperType == 'LIVE_PHOTO';
    final isText = post.type == 'TEXT';
    final isList = widget.layoutMode == 'list';
    final showCheck = widget.showCheckbox || widget.isChecked || _hovered;
    final durationText = isVideo ? _formatDuration(first?.duration) : '';

    // A post without media of its own takes its quoted post's cover
    // (docs/content_model.zh-Hans.md "4.4"); without one it shows its text.
    final quoteCover = isText ? post.quoteCover?.thumbnail?.url : null;

    final Widget content;
    if (quoteCover != null) {
      content = PremiumImage(
        imageUrl: ApiService().resolveUrl(quoteCover),
        fit: BoxFit.cover,
      );
    } else if (isText) {
      final quoteBody =
          (post.description?.isNotEmpty == true
                  ? post.description!
                  : post.title)
              .trim();
      content = Container(
        color: colorScheme.surfaceContainerLow,
        padding: EdgeInsets.all(isList ? 8 : 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Row(
              children: [
                Icon(
                  LucideIcons.quote,
                  size: isList ? 12 : 14,
                  color: colorScheme.onSurfaceVariant,
                ),
                const SizedBox(width: 5),
                Text(
                  context.l10n.isZh ? '纯文帖子' : 'Note',
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w600,
                    color: colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Expanded(
              child: Align(
                alignment: Alignment.topLeft,
                child: Text(
                  quoteBody,
                  maxLines: isList ? 2 : 6,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: isList ? 11.5 : 12.5,
                    height: 1.4,
                    color: colorScheme.onSurface.withValues(alpha: 0.88),
                  ),
                ),
              ),
            ),
          ],
        ),
      );
    } else if (preview != null) {
      content = PremiumImage(
        imageUrl: ApiService().resolveUrl(preview),
        fit: BoxFit.cover,
      );
    } else {
      content = ColoredBox(
        color: colorScheme.surfaceContainer,
        child: Center(
          child: Icon(
            isVideo ? LucideIcons.play : LucideIcons.image,
            size: 26,
            color: colorScheme.onSurfaceVariant,
          ),
        ),
      );
    }

    final box = DecoratedBox(
      position: DecorationPosition.foreground,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(8),
        border: Border.all(
          color: colorScheme.outlineVariant.withValues(alpha: 0.65),
          width: 0.5,
        ),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Stack(
          fit: StackFit.expand,
          children: [
            content,
            if (!isText && isVideo)
              Center(
                child: Container(
                  width: isList ? 26 : 32,
                  height: isList ? 26 : 32,
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.52),
                    shape: BoxShape.circle,
                    border: Border.all(
                      color: Colors.white.withValues(alpha: 0.3),
                      width: 0.5,
                    ),
                  ),
                  child: Icon(
                    LucideIcons.play,
                    size: isList ? 12 : 14,
                    color: Colors.white,
                  ),
                ),
              ),
            if (showCheck)
              Positioned(
                top: 2,
                left: 2,
                child: SelectionCheck(
                  checked: widget.isChecked,
                  size: isList ? 20 : 22,
                  onTap: () => widget.onToggleChecked(!widget.isChecked),
                ),
              ),
            if (!isText && isLivePhoto && !showCheck)
              const Positioned(
                top: 6,
                left: 6,
                child: _PostCornerPill(label: 'LIVE'),
              ),
            if (post.media.length > 1)
              Positioned(
                top: 6,
                right: 6,
                child: _PostCornerPill(
                  icon: LucideIcons.layers,
                  label: '+${post.media.length - 1}',
                ),
              ),
            if (durationText.isNotEmpty && !isList)
              Positioned(
                bottom: 6,
                left: 6,
                child: _PostCornerPill(label: durationText),
              ),
            if (post.rating != null)
              Positioned(
                bottom: 6,
                right: 6,
                child: RatingBadge(rating: post.rating),
              ),
          ],
        ),
      ),
    );

    if (isList) {
      return SizedBox(width: 116, height: 84, child: box);
    }
    if (fillExpanded) {
      return SizedBox.expand(child: box);
    }
    return AspectRatio(
      aspectRatio: PostCard.aspectRatioForKey(widget.aspectRatioKey),
      child: box,
    );
  }

  Widget _buildMetadata(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final post = widget.post;
    final first = _firstMedia;
    // Unknown author or platform says nothing on a card, so it is left out.
    final author = post.authorName?.trim() ?? '';
    final source = post.source?.trim().toUpperCase();
    final platform = (source == null || source.isEmpty || source == 'UNKNOWN')
        ? null
        : post.source;
    final pColor = AppColors.platformColor(platform, context);
    final dims =
        (post.type != 'TEXT' && first?.width != null && first?.height != null)
        ? '${first!.width}×${first.height}'
        : '';
    // A root's title is often its whole text: one line reads it with its line
    // breaks as spaces, as the web's `truncate` does.
    final reply = replyLine(
      post.replyTo,
      l10n.t,
    )?.replaceAll(RegExp(r'\s+'), ' ');
    final isList = widget.layoutMode == 'list';
    final hasSyncNote =
        post.errorKind != null ||
        (post.syncStatus != null && post.syncStatus != 'COMPLETED');

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        // What a reply answers, like the platform's "Replying to", directly
        // above the text it introduces (docs/content_model.zh-Hans.md "4.4").
        if (reply != null) ...[
          Text(
            reply,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11.5,
              color: colorScheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: 2),
        ],
        Text(
          post.title.trim().isEmpty ? l10n.t('post.untitled') : post.title,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            fontSize: 13.5,
            fontWeight: FontWeight.w500,
            height: 1.25,
            color: colorScheme.onSurface,
          ),
        ),
        const SizedBox(height: 4),
        Row(
          children: [
            if (author.isNotEmpty) ...[
              _AuthorAvatar(url: post.authorAvatarUrl, name: author),
              const SizedBox(width: 5),
            ],
            Expanded(
              child: Text(
                [author, dims].where((s) => s.isNotEmpty).join(' · '),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 11.5,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: colorScheme.onSurfaceVariant,
                ),
              ),
            ),
            if (platform != null) ...[
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 5.5,
                  vertical: 1.5,
                ),
                decoration: BoxDecoration(
                  color: pColor.withValues(alpha: 0.11),
                  borderRadius: BorderRadius.circular(5),
                ),
                child: Text(
                  l10n.platform(platform),
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w600,
                    color: pColor,
                  ),
                ),
              ),
            ],
          ],
        ),
        if (hasSyncNote) ...[
          const SizedBox(height: 4),
          SourceErrorNote(
            status: post.syncStatus,
            errorKind: post.errorKind,
            compact: true,
          ),
        ],
        if (post.tags.isNotEmpty) ...[
          const SizedBox(height: 5),
          Wrap(
            spacing: 4,
            runSpacing: 4,
            children: [
              for (final tag in post.tags.take(isList ? 4 : 2))
                _SoftTagChip(label: tag),
              if (post.tags.length > (isList ? 4 : 2))
                _SoftTagChip(label: '+${post.tags.length - (isList ? 4 : 2)}'),
            ],
          ),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    final isHighlighted = widget.isSelected || widget.isChecked;
    final isList = widget.layoutMode == 'list';
    final titleText = widget.post.title.trim().isEmpty
        ? context.l10n.t('post.untitled')
        : widget.post.title;
    final actions = _buildActions(context);

    final Color bgColor;
    if (isHighlighted) {
      bgColor = colorScheme.tertiary.withValues(alpha: 0.08);
    } else if (isList) {
      bgColor = colorScheme.surfaceContainerLowest;
    } else {
      bgColor = Colors.transparent;
    }

    return MenuAnchor(
      controller: _menuController,
      menuChildren: buildCardMenuItems(context, actions),
      child: MouseRegion(
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          onSecondaryTapUp: (details) =>
              _menuController.open(position: details.localPosition),
          child: Material(
            color: bgColor,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: isHighlighted
                  ? BorderSide(color: colorScheme.tertiary, width: 2)
                  : (isList
                        ? BorderSide(
                            color: colorScheme.outlineVariant,
                            width: 0.8,
                          )
                        : BorderSide.none),
            ),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              borderRadius: BorderRadius.circular(12),
              hoverColor: colorScheme.surfaceContainerLow,
              onTap: widget.onTap,
              onLongPress:
                  widget.onLongPress ??
                  () => showCardActionsSheet(
                    context: context,
                    actions: actions,
                    title: titleText,
                  ),
              child: Padding(
                padding: EdgeInsets.all(isList ? 10 : 6),
                child: isList
                    ? Row(
                        crossAxisAlignment: CrossAxisAlignment.center,
                        children: [
                          _buildMediaPreviewBox(context),
                          const SizedBox(width: 12),
                          Expanded(child: _buildMetadata(context)),
                        ],
                      )
                    : LayoutBuilder(
                        builder: (ctx, constraints) {
                          final bounded = constraints.hasBoundedHeight;
                          final preview = _buildMediaPreviewBox(
                            ctx,
                            fillExpanded: bounded,
                          );
                          final meta = Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 2),
                            child: _buildMetadata(ctx),
                          );
                          return Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            mainAxisSize: bounded
                                ? MainAxisSize.max
                                : MainAxisSize.min,
                            children: [
                              if (bounded)
                                Expanded(child: preview)
                              else
                                preview,
                              const SizedBox(height: 6),
                              meta,
                            ],
                          );
                        },
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SoftTagChip extends StatelessWidget {
  final String label;

  const _SoftTagChip({required this.label});

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(
        color: colorScheme.secondaryContainer,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w500,
          color: colorScheme.onSecondaryContainer,
        ),
      ),
    );
  }
}

class _PostCornerPill extends StatelessWidget {
  final IconData? icon;
  final String label;

  const _PostCornerPill({this.icon, required this.label});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2.5),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.62),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(
          color: Colors.white.withValues(alpha: 0.18),
          width: 0.5,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 10, color: Colors.white),
            const SizedBox(width: 3),
          ],
          Text(
            label,
            style: const TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w600,
              fontFeatures: [FontFeature.tabularFigures()],
              color: Colors.white,
              letterSpacing: 0.2,
            ),
          ),
        ],
      ),
    );
  }
}

class _AuthorAvatar extends StatelessWidget {
  final String? url;
  final String name;

  const _AuthorAvatar({required this.url, required this.name});

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    final initial = name.trim().isNotEmpty
        ? name.trim().characters.first.toUpperCase()
        : 'U';
    if (url != null && url!.isNotEmpty) {
      return ClipOval(
        child: SizedBox(
          width: 16,
          height: 16,
          child: PremiumImage(
            imageUrl: ApiService().resolveUrl(url!),
            fit: BoxFit.cover,
          ),
        ),
      );
    }
    return CircleAvatar(
      radius: 8,
      backgroundColor: colorScheme.secondaryContainer,
      child: Text(
        initial,
        style: TextStyle(
          fontSize: 9.5,
          fontWeight: FontWeight.w600,
          color: colorScheme.onSecondaryContainer,
        ),
      ),
    );
  }
}
