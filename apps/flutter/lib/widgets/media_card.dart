import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import 'app_toast.dart';
import 'media_inspector.dart';
import 'premium_image.dart';
import 'shared_components.dart';

class CardMenuAction {
  final String label;
  final IconData icon;
  final bool isDestructive;
  final VoidCallback onSelected;

  const CardMenuAction({
    required this.label,
    required this.icon,
    this.isDestructive = false,
    required this.onSelected,
  });
}

Future<void> showCardActionsSheet({
  required BuildContext context,
  required List<CardMenuAction> actions,
  String? title,
}) {
  final colorScheme = Theme.of(context).colorScheme;
  return showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (title != null && title.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(ctx).textTheme.titleSmall,
              ),
            ),
          for (final act in actions)
            ListTile(
              leading: Icon(
                act.icon,
                size: 20,
                color: act.isDestructive
                    ? colorScheme.error
                    : colorScheme.onSurfaceVariant,
              ),
              title: Text(
                act.label,
                style: TextStyle(
                  color: act.isDestructive
                      ? colorScheme.error
                      : colorScheme.onSurface,
                ),
              ),
              onTap: () {
                Navigator.pop(ctx);
                act.onSelected();
              },
            ),
          const SizedBox(height: 8),
        ],
      ),
    ),
  );
}

List<Widget> buildCardMenuItems(
  BuildContext context,
  List<CardMenuAction> actions,
) {
  final colorScheme = Theme.of(context).colorScheme;
  return [
    for (var i = 0; i < actions.length; i++) ...[
      if (i > 0 && actions[i].isDestructive) const Divider(height: 8),
      MenuItemButton(
        leadingIcon: Icon(
          actions[i].icon,
          size: 16,
          color: actions[i].isDestructive
              ? colorScheme.error
              : colorScheme.onSurfaceVariant,
        ),
        onPressed: actions[i].onSelected,
        child: Text(
          actions[i].label,
          style: TextStyle(
            color: actions[i].isDestructive
                ? colorScheme.error
                : colorScheme.onSurface,
          ),
        ),
      ),
    ],
  ];
}

class MediaCard extends StatefulWidget {
  final MediaListItem media;
  final bool isSelected;
  final bool isChecked;
  final bool canMove;
  final bool showCheckbox;
  final ValueChanged<bool> onToggleChecked;
  final VoidCallback onTap;
  final VoidCallback? onEdit;
  final VoidCallback? onMutated;

  const MediaCard({
    super.key,
    required this.media,
    this.isSelected = false,
    this.isChecked = false,
    this.canMove = true,
    this.showCheckbox = false,
    required this.onToggleChecked,
    required this.onTap,
    this.onEdit,
    this.onMutated,
  });

  @override
  State<MediaCard> createState() => _MediaCardState();
}

class _MediaCardState extends State<MediaCard> {
  final MenuController _menuController = MenuController();
  bool _hovered = false;

  String? get _previewUrl {
    final isVideo = widget.media.type.toUpperCase() == 'VIDEO';
    if (isVideo) {
      return widget.media.previews.poster?.url ??
          widget.media.previews.thumbnail?.url;
    }
    return widget.media.previews.thumbnail?.url ??
        widget.media.previews.poster?.url;
  }

  String _formatDate(String? iso) {
    if (iso == null || iso.isEmpty) return '';
    final parsed = DateTime.tryParse(iso)?.toLocal();
    if (parsed == null) return iso;
    String two(int n) => n.toString().padLeft(2, '0');
    return '${parsed.year}-${two(parsed.month)}-${two(parsed.day)}';
  }

  String _formatDuration(double? seconds) {
    if (seconds == null || !seconds.isFinite || seconds <= 0) return '';
    final total = seconds.round();
    final mins = total ~/ 60;
    final secs = total % 60;
    return '$mins:${secs.toString().padLeft(2, '0')}';
  }

  Future<void> _regeneratePreviews() async {
    try {
      await ApiService().regenerateMediaPreviews(widget.media.id);
      if (mounted) {
        AppToast.success(context, context.l10n.t('media.previews_queued'));
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _retrySync() async {
    try {
      final count = await ApiService().retrySync(mediaIds: [widget.media.id]);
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
      await ApiService().queueMediaAi(mediaIds: [widget.media.id]);
      if (mounted) {
        AppToast.success(context, context.l10n.t('media.ai_queued'));
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _trashMedia() async {
    try {
      await ApiService().trashMedia(widget.media.id);
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('media.trashed'));
      AppScope.read(context).notifyDataChanged();
      widget.onMutated?.call();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  void _openEditor() {
    if (widget.onEdit != null) {
      widget.onEdit!();
      return;
    }
    MediaEditorSheet.show(
      context,
      mediaId: widget.media.id,
      onChanged: () {
        AppScope.read(context).notifyDataChanged();
        widget.onMutated?.call();
      },
    );
  }

  List<CardMenuAction> _buildActions(BuildContext context) {
    final l10n = context.l10n;
    return [
      CardMenuAction(
        label: l10n.t('media.regenerate_previews'),
        icon: LucideIcons.image,
        onSelected: _regeneratePreviews,
      ),
      if (canRetrySync(widget.media.syncStatus, widget.media.errorKind))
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
        label: l10n.t('media.trash_media'),
        icon: LucideIcons.trash2,
        isDestructive: true,
        onSelected: _trashMedia,
      ),
    ];
  }

  bool get _hasStatusRow =>
      widget.media.errorKind != null ||
      (widget.media.syncStatus != null &&
          widget.media.syncStatus != 'COMPLETED') ||
      widget.media.aiStatus != null;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colorScheme = theme.colorScheme;
    final media = widget.media;
    final preview = _previewUrl;
    final upperType = media.type.toUpperCase();
    final isVideo = upperType == 'VIDEO';
    final isLivePhoto = upperType == 'LIVE_PHOTO';
    final dateStr = _formatDate(media.publishedTime ?? media.createTime);
    final dims = (media.width != null && media.height != null)
        ? '${media.width}×${media.height}'
        : '';
    final subtitle = [dateStr, dims].where((s) => s.isNotEmpty).join(' · ');
    final durationText = isVideo ? _formatDuration(media.duration) : '';
    final titleText = (media.title != null && media.title!.trim().isNotEmpty)
        ? media.title!
        : l10n.t('media.untitled');
    final isHighlighted = widget.isSelected || widget.isChecked;
    final actions = _buildActions(context);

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
            color: isHighlighted
                ? colorScheme.primary.withValues(alpha: 0.07)
                : Colors.transparent,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: isHighlighted
                  ? BorderSide(color: colorScheme.primary, width: 1.5)
                  : BorderSide.none,
            ),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              borderRadius: BorderRadius.circular(12),
              hoverColor: colorScheme.surfaceContainerLow,
              onTap: widget.onTap,
              onLongPress: () => showCardActionsSheet(
                context: context,
                actions: actions,
                title: titleText,
              ),
              child: Padding(
                padding: const EdgeInsets.all(6),
                child: LayoutBuilder(
                  builder: (ctx, constraints) {
                    final bounded = constraints.hasBoundedHeight;
                    final previewClip = DecoratedBox(
                      position: DecorationPosition.foreground,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: colorScheme.outlineVariant.withValues(
                            alpha: 0.65,
                          ),
                          width: 0.5,
                        ),
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(8),
                        child: Stack(
                          fit: StackFit.expand,
                          children: [
                            ColoredBox(
                              color: colorScheme.surfaceContainer,
                              child: preview != null
                                  ? PremiumImage(
                                      imageUrl: ApiService().resolveUrl(
                                        preview,
                                      ),
                                      fit: BoxFit.cover,
                                    )
                                  : _MediaTypeFallback(type: media.type),
                            ),
                            if (isVideo)
                              Center(
                                child: Container(
                                  width: 34,
                                  height: 34,
                                  decoration: BoxDecoration(
                                    color: Colors.black.withValues(alpha: 0.52),
                                    shape: BoxShape.circle,
                                    border: Border.all(
                                      color: Colors.white.withValues(
                                        alpha: 0.3,
                                      ),
                                      width: 0.5,
                                    ),
                                  ),
                                  child: const Icon(
                                    LucideIcons.play,
                                    size: 14,
                                    color: Colors.white,
                                  ),
                                ),
                              ),
                            if (widget.canMove &&
                                (widget.showCheckbox ||
                                    widget.isChecked ||
                                    _hovered))
                              Positioned(
                                top: 6,
                                left: 6,
                                child: Material(
                                  color: Colors.black.withValues(alpha: 0.35),
                                  borderRadius: BorderRadius.circular(6),
                                  child: SizedBox(
                                    width: 24,
                                    height: 24,
                                    child: Checkbox(
                                      value: widget.isChecked,
                                      materialTapTargetSize:
                                          MaterialTapTargetSize.shrinkWrap,
                                      visualDensity: VisualDensity.compact,
                                      side: const BorderSide(
                                        color: Colors.white,
                                        width: 1.5,
                                      ),
                                      onChanged: (val) => widget
                                          .onToggleChecked(val ?? false),
                                    ),
                                  ),
                                ),
                              ),
                            if (isLivePhoto &&
                                !(widget.canMove &&
                                    (widget.showCheckbox ||
                                        widget.isChecked ||
                                        _hovered)))
                              const Positioned(
                                top: 6,
                                left: 6,
                                child: _CornerPill(label: 'LIVE'),
                              ),
                            if (media.mediaCount > 1)
                              Positioned(
                                top: 6,
                                right: 6,
                                child: _CornerPill(
                                  icon: LucideIcons.layers,
                                  label: '+${media.mediaCount - 1}',
                                ),
                              ),
                            if (durationText.isNotEmpty)
                              Positioned(
                                bottom: 6,
                                left: 6,
                                child: _CornerPill(label: durationText),
                              ),
                            if (media.rating != null)
                              Positioned(
                                bottom: 6,
                                right: 6,
                                child: RatingBadge(rating: media.rating),
                              ),
                          ],
                        ),
                      ),
                    );

                    final metadataWidget = Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 2),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            titleText,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w500,
                              height: 1.25,
                              color: colorScheme.onSurface,
                            ),
                          ),
                          if (subtitle.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              subtitle,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 11.5,
                                fontFeatures: const [
                                  FontFeature.tabularFigures(),
                                ],
                                color: colorScheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                          if (_hasStatusRow) ...[
                            const SizedBox(height: 4),
                            Wrap(
                              spacing: 6,
                              runSpacing: 3,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              children: [
                                SourceErrorNote(
                                  status: media.syncStatus,
                                  errorKind: media.errorKind,
                                  compact: true,
                                  onTap: media.errorKind != null
                                      ? _openEditor
                                      : null,
                                ),
                                if (media.aiStatus != null)
                                  _AiStatusLabel(status: media.aiStatus!),
                              ],
                            ),
                          ],
                          if (media.matchedDetails != null &&
                              (media.matchedDetails!.hasKeyword ||
                                  media.matchedDetails!.hasTextSemantic ||
                                  media.matchedDetails!.hasVisualSemantic)) ...[
                            const SizedBox(height: 4),
                            Wrap(
                              spacing: 4,
                              runSpacing: 4,
                              children: [
                                if (media.matchedDetails!.hasKeyword)
                                  _MatchChip(
                                    label: l10n.isZh ? '关键词' : 'Keyword',
                                    color: colorScheme.tertiary,
                                  ),
                                if (media.matchedDetails!.hasTextSemantic)
                                  _MatchChip(
                                    label: l10n.isZh ? '文本 AI' : 'Text AI',
                                    color: colorScheme.secondary,
                                  ),
                                if (media.matchedDetails!.hasVisualSemantic)
                                  _MatchChip(
                                    label: l10n.isZh ? '视觉 AI' : 'Visual AI',
                                    color: colorScheme.primary,
                                  ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    );

                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      mainAxisSize:
                          bounded ? MainAxisSize.max : MainAxisSize.min,
                      children: [
                        if (bounded)
                          Expanded(child: SizedBox.expand(child: previewClip))
                        else
                          AspectRatio(aspectRatio: 4 / 3, child: previewClip),
                        const SizedBox(height: 6),
                        metadataWidget,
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

class _CornerPill extends StatelessWidget {
  final IconData? icon;
  final String label;

  const _CornerPill({this.icon, required this.label});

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

class _MediaTypeFallback extends StatelessWidget {
  final String type;

  const _MediaTypeFallback({required this.type});

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.onSurfaceVariant;
    final IconData icon;
    switch (type.toUpperCase()) {
      case 'VIDEO':
        icon = LucideIcons.play;
      case 'AUDIO':
        icon = LucideIcons.music;
      case 'PDF':
        icon = LucideIcons.fileText;
      default:
        icon = LucideIcons.image;
    }
    return Center(child: Icon(icon, size: 28, color: color));
  }
}

class _AiStatusLabel extends StatelessWidget {
  final String status;

  const _AiStatusLabel({required this.status});

  @override
  Widget build(BuildContext context) {
    final isZh = context.l10n.isZh;
    final colorScheme = Theme.of(context).colorScheme;
    switch (status.toUpperCase()) {
      case 'COMPLETED':
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              LucideIcons.sparkles,
              size: 11,
              color: colorScheme.onSurfaceVariant,
            ),
            const SizedBox(width: 3),
            Text(
              isZh ? 'AI 就绪' : 'AI Ready',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w500,
                color: colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        );
      case 'PENDING':
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              LucideIcons.clock,
              size: 11,
              color: colorScheme.onSurfaceVariant,
            ),
            const SizedBox(width: 3),
            Text(
              isZh ? 'AI 处理中' : 'AI Pending',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w500,
                color: colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        );
      case 'FAILED':
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(LucideIcons.circleAlert, size: 11, color: colorScheme.error),
            const SizedBox(width: 3),
            Text(
              isZh ? 'AI 失败' : 'AI Failed',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w500,
                color: colorScheme.error,
              ),
            ),
          ],
        );
      default:
        return const SizedBox.shrink();
    }
  }
}

class _MatchChip extends StatelessWidget {
  final String label;
  final Color color;

  const _MatchChip({required this.label, required this.color});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w600,
          color: color,
        ),
      ),
    );
  }
}
