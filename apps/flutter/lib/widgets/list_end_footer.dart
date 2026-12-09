import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../theme/app_theme.dart';

/// How far from the end of a scrolling list the next page starts loading.
const double loadMoreThreshold = 800;

/// True when a scroll update has come close enough to the end of the list
/// that the next page should load.
bool isNearListEnd(ScrollNotification notification) =>
    notification.metrics.axis == Axis.vertical &&
    notification.metrics.extentAfter < loadMoreThreshold;

/// The end of an endlessly scrolling list: a spinner while the next page
/// loads, then a quiet item count once everything is shown, as Photos does.
class ListEndFooter extends StatelessWidget {
  final bool loadingMore;
  final bool reachedEnd;
  final int total;

  const ListEndFooter({
    super.key,
    required this.loadingMore,
    required this.reachedEnd,
    required this.total,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 56,
      child: Center(
        child: loadingMore
            ? const SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator.adaptive(strokeWidth: 2),
              )
            : reachedEnd && total > 0
            ? Text(
                context.l10n.t('common.total_items', {'count': total}),
                style: TextStyle(
                  fontSize: 13,
                  color: AppColors.secondaryLabel(context),
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              )
            : const SizedBox.shrink(),
      ),
    );
  }
}

/// The end of a list browsed one page at a time: step back and forward, or
/// pick a page from the menu under the page number.
class ListPager extends StatelessWidget {
  final int page;
  final int pageCount;
  final int total;
  final ValueChanged<int> onPageChanged;

  const ListPager({
    super.key,
    required this.page,
    required this.pageCount,
    required this.total,
    required this.onPageChanged,
  });

  @override
  Widget build(BuildContext context) {
    if (total == 0) return const SizedBox(height: 56);
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    const figures = [FontFeature.tabularFigures()];
    final count = Text(
      l10n.t('common.total_items', {'count': total}),
      style: TextStyle(fontSize: 12, color: secondary, fontFeatures: figures),
    );
    if (pageCount <= 1) {
      return SizedBox(height: 56, child: Center(child: count));
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              IconButton(
                tooltip: l10n.t('common.previous_page'),
                onPressed: page > 1 ? () => onPageChanged(page - 1) : null,
                icon: const Icon(LucideIcons.chevronLeft, size: 20),
              ),
              const SizedBox(width: 4),
              PopupMenuButton<int>(
                tooltip: l10n.t('common.page_n_of', {
                  'page': page,
                  'pages': pageCount,
                }),
                initialValue: page,
                onSelected: onPageChanged,
                position: PopupMenuPosition.over,
                constraints: const BoxConstraints(maxHeight: 360),
                itemBuilder: (context) => [
                  for (var p = 1; p <= pageCount; p++)
                    PopupMenuItem<int>(
                      value: p,
                      height: 40,
                      child: Text(
                        l10n.t('common.page_n_of', {
                          'page': p,
                          'pages': pageCount,
                        }),
                        style: const TextStyle(fontFeatures: figures),
                      ),
                    ),
                ],
                child: Container(
                  constraints: const BoxConstraints(minWidth: 72),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.fill(context),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    '$page / $pageCount',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                      fontFeatures: figures,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 4),
              IconButton(
                tooltip: l10n.t('common.next_page'),
                onPressed: page < pageCount
                    ? () => onPageChanged(page + 1)
                    : null,
                icon: const Icon(LucideIcons.chevronRight, size: 20),
              ),
            ],
          ),
          const SizedBox(height: 4),
          count,
        ],
      ),
    );
  }
}
