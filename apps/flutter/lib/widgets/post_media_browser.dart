import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';
import 'shared_components.dart';

class PostMediaBrowser extends StatefulWidget {
  final String postId;
  final List<Media> list;
  final String? activeMediaId;
  final bool isLoading;
  final int total;
  final int page;
  final int totalPages;
  final ValueChanged<String> onSelectMedia;
  final ValueChanged<String> onInspectMedia;
  final ValueChanged<String> onEditMedia;
  final VoidCallback onPrevPage;
  final VoidCallback onNextPage;
  final ValueChanged<String> onSearchChange;
  final ValueChanged<String?> onTypeChange;
  final VoidCallback onUploadMedia;
  final VoidCallback onLinkOrphan;
  final void Function(String mediaId, String direction) onShiftMedia;
  final ValueChanged<String> onUnlinkMedia;
  final ValueChanged<String> onTrashMedia;

  const PostMediaBrowser({
    super.key,
    required this.postId,
    required this.list,
    required this.activeMediaId,
    required this.isLoading,
    required this.total,
    required this.page,
    required this.totalPages,
    required this.onSelectMedia,
    required this.onInspectMedia,
    required this.onEditMedia,
    required this.onPrevPage,
    required this.onNextPage,
    required this.onSearchChange,
    required this.onTypeChange,
    required this.onUploadMedia,
    required this.onLinkOrphan,
    required this.onShiftMedia,
    required this.onUnlinkMedia,
    required this.onTrashMedia,
  });

  @override
  State<PostMediaBrowser> createState() => _PostMediaBrowserState();
}

class _PostMediaBrowserState extends State<PostMediaBrowser> {
  final TextEditingController _searchController = TextEditingController();
  Timer? _debounce;
  String _selectedType = 'ALL';

  static const List<String> _typeOptions = [
    'ALL',
    'VIDEO',
    'IMAGE',
    'LIVE_PHOTO',
    'AUDIO',
    'PDF',
  ];

  @override
  void didUpdateWidget(covariant PostMediaBrowser oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.postId != widget.postId) {
      _searchController.clear();
      _selectedType = 'ALL';
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  void _onSearchTextChanged(String val) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (mounted) widget.onSearchChange(val.trim());
    });
  }

  void _selectType(String type) {
    setState(() => _selectedType = type);
    widget.onTypeChange(type == 'ALL' ? null : type);
  }

  IconData _iconForType(String type) {
    switch (type.toUpperCase()) {
      case 'VIDEO':
        return LucideIcons.film;
      case 'AUDIO':
        return LucideIcons.music;
      case 'PDF':
        return LucideIcons.fileText;
      default:
        return LucideIcons.image;
    }
  }

  Future<void> _showItemActions(Media item) async {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      useSafeArea: true,
      builder: (sheetCtx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  item.title.isNotEmpty
                      ? item.title
                      : l10n.t('post_detail.media_item', {
                          'number': item.position + 1,
                        }),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(sheetCtx).textTheme.titleSmall?.copyWith(
                    color: cs.onSurfaceVariant,
                  ),
                ),
              ),
            ),
            const Divider(height: 1),
            if (item.position > 0)
              ListTile(
                leading: const Icon(LucideIcons.arrowUp, size: 18),
                title: Text(l10n.t('post_detail.move_up')),
                onTap: () {
                  Navigator.of(sheetCtx).pop();
                  widget.onShiftMedia(item.id, 'left');
                },
              ),
            if (item.position < widget.total - 1)
              ListTile(
                leading: const Icon(LucideIcons.arrowDown, size: 18),
                title: Text(l10n.t('post_detail.move_down')),
                onTap: () {
                  Navigator.of(sheetCtx).pop();
                  widget.onShiftMedia(item.id, 'right');
                },
              ),
            ListTile(
              leading: const Icon(LucideIcons.slidersHorizontal, size: 18),
              title: Text(
                trFallback(
                  context,
                  'post_detail.inspect_media',
                  'Inspect Media',
                  '查看媒体详情',
                ),
              ),
              onTap: () {
                Navigator.of(sheetCtx).pop();
                widget.onInspectMedia(item.id);
              },
            ),
            ListTile(
              leading: const Icon(LucideIcons.layers, size: 18),
              title: Text(l10n.t('media.files_tracks')),
              onTap: () {
                Navigator.of(sheetCtx).pop();
                widget.onEditMedia(item.id);
              },
            ),
            ListTile(
              leading: const Icon(LucideIcons.unlink, size: 18),
              title: Text(l10n.t('post_detail.unlink_media')),
              onTap: () {
                Navigator.of(sheetCtx).pop();
                widget.onUnlinkMedia(item.id);
              },
            ),
            ListTile(
              leading: Icon(LucideIcons.trash2, size: 18, color: cs.error),
              title: Text(
                l10n.t('media.trash_media'),
                style: TextStyle(color: cs.error),
              ),
              onTap: () {
                Navigator.of(sheetCtx).pop();
                widget.onTrashMedia(item.id);
              },
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final separator = AppColors.separator(context).withValues(alpha: 0.55);
    final secondary = AppColors.secondaryLabel(context);

    final rangeText = widget.list.isEmpty
        ? '0 / ${widget.total}'
        : '${widget.list.first.position + 1}–${widget.list.last.position + 1} / ${widget.total}';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Search + Action buttons
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _searchController,
                style: TextStyle(fontSize: 13.5, color: cs.onSurface),
                decoration: InputDecoration(
                  hintText: l10n.t('common.search'),
                  prefixIcon: const Icon(LucideIcons.search, size: 15),
                  suffixIcon: _searchController.text.isNotEmpty
                      ? IconButton(
                          onPressed: () {
                            _searchController.clear();
                            _onSearchTextChanged('');
                            setState(() {});
                          },
                          icon: const Icon(LucideIcons.x, size: 14),
                        )
                      : null,
                  isDense: true,
                ),
                onChanged: (val) {
                  setState(() {});
                  _onSearchTextChanged(val);
                },
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filledTonal(
              onPressed: widget.onUploadMedia,
              tooltip: l10n.t('post_detail.upload_media'),
              constraints: const BoxConstraints.tightFor(width: 36, height: 36),
              style: IconButton.styleFrom(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              icon: const Icon(LucideIcons.plus, size: 16),
            ),
            const SizedBox(width: 6),
            IconButton.filledTonal(
              onPressed: widget.onLinkOrphan,
              tooltip: l10n.t('post_detail.link_media'),
              constraints: const BoxConstraints.tightFor(width: 36, height: 36),
              style: IconButton.styleFrom(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              icon: const Icon(LucideIcons.link, size: 16),
            ),
          ],
        ),
        const SizedBox(height: 10),

        // Type filter chips
        SizedBox(
          height: 34,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            itemCount: _typeOptions.length,
            separatorBuilder: (_, _) => const SizedBox(width: 6),
            itemBuilder: (context, idx) {
              final type = _typeOptions[idx];
              final isSelected = _selectedType == type;
              final label = type == 'ALL'
                  ? l10n.t('common.all_media_types')
                  : l10n.mediaType(type);
              return ChoiceChip(
                label: Text(label, style: const TextStyle(fontSize: 12)),
                selected: isSelected,
                onSelected: (_) => _selectType(type),
                showCheckmark: false,
                visualDensity: VisualDensity.compact,
                padding: const EdgeInsets.symmetric(horizontal: 6),
                shape: const StadiumBorder(),
              );
            },
          ),
        ),
        const SizedBox(height: 10),
        Container(height: 0.5, color: separator),

        // List
        Expanded(
          child: widget.isLoading && widget.list.isEmpty
              ? const Center(
                  child: SizedBox(
                    width: 24,
                    height: 24,
                    child: CircularProgressIndicator(strokeWidth: 2.2),
                  ),
                )
              : widget.list.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(LucideIcons.image, size: 30, color: secondary),
                            const SizedBox(height: 8),
                            Text(
                              l10n.t('post_detail.no_media'),
                              style: TextStyle(fontSize: 13, color: secondary),
                            ),
                          ],
                        ),
                      ),
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      itemCount: widget.list.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 8),
                      itemBuilder: (context, idx) {
                        final item = widget.list[idx];
                        final isActive = widget.activeMediaId == item.id;
                        final thumbUrl = item.previews.thumbnail?.url;
                        final title = item.title.isNotEmpty
                            ? item.title
                            : l10n.t('post_detail.media_item', {
                                'number': item.position + 1,
                              });

                        return Material(
                          color: isActive
                              ? cs.primary.withValues(alpha: 0.08)
                              : Colors.transparent,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                            side: isActive
                                ? BorderSide(color: cs.primary, width: 1.2)
                                : BorderSide.none,
                          ),
                          clipBehavior: Clip.antiAlias,
                          child: InkWell(
                            onTap: () => widget.onSelectMedia(item.id),
                            child: Padding(
                              padding: const EdgeInsets.all(8),
                              child: Row(
                                children: [
                                  Container(
                                    width: 56,
                                    height: 38,
                                    decoration: BoxDecoration(
                                      borderRadius: BorderRadius.circular(6),
                                      border: Border.all(
                                        color: AppColors.isDark(context)
                                            ? Colors.white.withValues(alpha: 0.10)
                                            : Colors.black.withValues(alpha: 0.08),
                                        width: 0.5,
                                      ),
                                    ),
                                    child: ClipRRect(
                                      borderRadius: BorderRadius.circular(5.5),
                                      child: ColoredBox(
                                        color: AppColors.fill(context),
                                        child: thumbUrl != null
                                            ? Image.network(
                                                ApiService().resolveUrl(thumbUrl),
                                                headers: ApiService().authHeaders,
                                                fit: BoxFit.cover,
                                                errorBuilder: (_, _, _) => Icon(
                                                  _iconForType(item.type),
                                                  size: 16,
                                                  color: secondary,
                                                ),
                                              )
                                            : Icon(
                                                _iconForType(item.type),
                                                size: 16,
                                                color: secondary,
                                              ),
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                title,
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  fontSize: 12.5,
                                                  fontWeight: FontWeight.w600,
                                                  color: AppColors.label(context),
                                                ),
                                              ),
                                            ),
                                            const SizedBox(width: 6),
                                            Text(
                                              '#${item.position + 1}',
                                              style: TextStyle(
                                                fontSize: 11.5,
                                                fontFeatures: const [
                                                  FontFeature.tabularFigures(),
                                                ],
                                                color: secondary,
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 4),
                                        Row(
                                          children: [
                                            Container(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                horizontal: 6,
                                                vertical: 2,
                                              ),
                                              decoration: BoxDecoration(
                                                color: AppColors.fill(context),
                                                borderRadius:
                                                    BorderRadius.circular(5),
                                              ),
                                              child: Text(
                                                l10n.mediaType(item.type),
                                                style: TextStyle(
                                                  fontSize: 10.5,
                                                  fontWeight: FontWeight.w500,
                                                  color: secondary,
                                                ),
                                              ),
                                            ),
                                            if (item.errorKind != null) ...[
                                              const SizedBox(width: 6),
                                              Icon(
                                                LucideIcons.circleAlert,
                                                size: 12,
                                                color: AppColors.destructive(
                                                  context,
                                                ),
                                              ),
                                            ],
                                          ],
                                        ),
                                      ],
                                    ),
                                  ),
                                  IconButton(
                                    padding: const EdgeInsets.all(6),
                                    constraints: const BoxConstraints(
                                      minWidth: 32,
                                      minHeight: 32,
                                    ),
                                    visualDensity: VisualDensity.compact,
                                    onPressed: () => _showItemActions(item),
                                    icon: Icon(
                                      LucideIcons.ellipsisVertical,
                                      size: 16,
                                      color: secondary,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
                    ),
        ),

        // Pagination footer
        Container(height: 0.7, color: separator),
        Padding(
          padding: const EdgeInsets.only(top: 10),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                rangeText,
                style: TextStyle(
                  fontSize: 12,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: secondary,
                ),
              ),
              Row(
                children: [
                  IconButton(
                    padding: const EdgeInsets.all(6),
                    constraints: const BoxConstraints(
                      minWidth: 32,
                      minHeight: 32,
                    ),
                    visualDensity: VisualDensity.compact,
                    onPressed: (widget.page > 1 && !widget.isLoading)
                        ? widget.onPrevPage
                        : null,
                    icon: const Icon(LucideIcons.chevronLeft, size: 17),
                  ),
                  IconButton(
                    padding: const EdgeInsets.all(6),
                    constraints: const BoxConstraints(
                      minWidth: 32,
                      minHeight: 32,
                    ),
                    visualDensity: VisualDensity.compact,
                    onPressed: (widget.page < widget.totalPages &&
                            !widget.isLoading)
                        ? widget.onNextPage
                        : null,
                    icon: const Icon(LucideIcons.chevronRight, size: 17),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}
