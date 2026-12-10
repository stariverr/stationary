import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';
import 'premium_image.dart';
import 'shared_components.dart';

/// Where the posts of a context open: a saved post opens on its own, one
/// known only by its reference opens on its platform, and media open in the
/// lightbox of the post they belong to.
class PostContextActions {
  final ValueChanged<PostListItem> openPost;
  final ValueChanged<String> openUrl;
  final void Function(String postId, List<Media> seed, int index) openMedia;

  const PostContextActions({
    required this.openPost,
    required this.openUrl,
    required this.openMedia,
  });
}

/// The reading layout's column (DESIGN.md "Post detail"): the conversation
/// above the opened post in a muted style, joined by a rail, with a dashed
/// stretch where replies are missing; the opened post as a card; its
/// author's thread continuing on the rail below; then its notes.
class PostReadingColumn extends StatelessWidget {
  final Post post;
  final List<Media> media;
  final int mediaTotal;
  final PostContext? context;
  final bool isContextError;
  final VoidCallback onRetryContext;
  final ValueChanged<int> onOpenOwnMedia;
  final PostContextActions actions;

  const PostReadingColumn({
    super.key,
    required this.post,
    required this.media,
    required this.mediaTotal,
    required this.context,
    required this.isContextError,
    required this.onRetryContext,
    required this.onOpenOwnMedia,
    required this.actions,
  });

  @override
  Widget build(BuildContext context) {
    final conversation = conversationOf(this.context);
    final thread = this.context?.thread ?? const <PostListItem>[];
    final separator = AppColors.separator(context).withValues(alpha: 0.45);

    return Center(
      child: ConstrainedBox(
        // max-w-3xl, as on the web.
        constraints: const BoxConstraints(maxWidth: 768),
        child: Padding(
          padding: EdgeInsets.symmetric(
            horizontal: AppLayout.isCompact(context) ? 8 : 24,
            vertical: AppLayout.isCompact(context) ? 16 : 32,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (isContextError)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                  child: ContextLoadError(onRetry: onRetryContext),
                ),
              for (final (index, row) in conversation.indexed)
                _ConversationRowView(
                  row: row,
                  railAbove: index > 0,
                  actions: actions,
                ),
              // The opened post. Its avatar lines up with the rail: 1px of
              // border plus 15px of padding.
              Container(
                padding: const EdgeInsets.fromLTRB(15, 16, 15, 16),
                decoration: BoxDecoration(
                  color: AppColors.card(context),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: separator, width: 1),
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.04),
                      blurRadius: 2,
                      offset: const Offset(0, 1),
                    ),
                  ],
                ),
                child: PostArticle(
                  post: post,
                  media: media,
                  mediaTotal: mediaTotal,
                  quotes: this.context?.quotes ?? const [],
                  actions: actions,
                  onOpenMedia: onOpenOwnMedia,
                ),
              ),
              for (final (index, item) in thread.indexed)
                _RailRow(
                  railAbove: true,
                  railBelow: index < thread.length - 1,
                  child: PostArticle(
                    post: item.toPost(),
                    media: item.media.map((m) => m.toMedia()).toList(),
                    actions: actions,
                    onOpen: () => actions.openPost(item),
                    onOpenMedia: (i) => actions.openMedia(
                      item.id,
                      item.media.map((m) => m.toMedia()).toList(),
                      i,
                    ),
                  ),
                ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
                child: Container(height: 0.7, color: separator),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
                child: NotesPanel(targetType: 'post', targetId: post.id),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The rail runs through the avatars' centre: the row's 16px padding plus
/// half the 32px avatar. Each row draws the stretch above its avatar and the
/// stretch below it, so consecutive rows join into one line that stops short
/// of each avatar.
const double _railX = 32;
const double _rowPadding = 16;
const double _avatarSize = 32;

class _RailRow extends StatelessWidget {
  final bool railAbove;
  final bool railBelow;
  final Widget child;

  const _RailRow({
    required this.railAbove,
    required this.railBelow,
    required this.child,
  });

  @override
  Widget build(BuildContext context) {
    final color = AppColors.separator(context);
    return Stack(
      children: [
        if (railAbove)
          Positioned(
            top: 0,
            height: 8,
            left: _railX - 0.5,
            child: Container(width: 1, color: color),
          ),
        if (railBelow)
          Positioned(
            top: 12 + _avatarSize + 4,
            bottom: 0,
            left: _railX - 0.5,
            child: Container(width: 1, color: color),
          ),
        Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: _rowPadding,
            vertical: 12,
          ),
          child: child,
        ),
      ],
    );
  }
}

class _ConversationRowView extends StatelessWidget {
  final ConversationRow row;
  final bool railAbove;
  final PostContextActions actions;

  const _ConversationRowView({
    required this.row,
    required this.railAbove,
    required this.actions,
  });

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final muted = AppColors.secondaryLabel(context);
    switch (row) {
      case ConversationGap(:final url):
        // The missing replies: a dashed stretch of the rail, linking to them
        // on the platform when known.
        return Stack(
          children: [
            Positioned(
              top: 0,
              bottom: 0,
              left: _railX - 0.5,
              child: CustomPaint(
                size: const Size(1, double.infinity),
                painter: _DashedLinePainter(muted.withValues(alpha: 0.5)),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(_rowPadding + 36, 12, 16, 12),
              child: Align(
                alignment: Alignment.centerLeft,
                child: _InlineLink(
                  label: l10n.t('post_detail.context.gap'),
                  url: url,
                  onOpen: actions.openUrl,
                ),
              ),
            ),
          ],
        );
      case ConversationPost(:final node):
        final saved = node.post;
        return _RailRow(
          railAbove: railAbove,
          railBelow: true,
          child: saved != null
              ? PostArticle(
                  post: saved.toPost(),
                  media: saved.media.map((m) => m.toMedia()).toList(),
                  muted: true,
                  actions: actions,
                  onOpen: () => actions.openPost(saved),
                  onOpenMedia: (i) => actions.openMedia(
                    saved.id,
                    saved.media.map((m) => m.toMedia()).toList(),
                    i,
                  ),
                )
              // A root known only by the reference: a placeholder on the
              // rail, opening on the platform.
              : Row(
                  children: [
                    CustomPaint(
                      size: const Size.square(_avatarSize),
                      painter: _DashedCirclePainter(
                        muted.withValues(alpha: 0.5),
                      ),
                    ),
                    const SizedBox(width: 4),
                    Flexible(
                      child: _InlineLink(
                        label: l10n.t('post_detail.context.not_saved', {
                          'platform': l10n.platform(node.source),
                        }),
                        url: node.url,
                        onOpen: actions.openUrl,
                      ),
                    ),
                  ],
                ),
        );
    }
  }
}

/// A quiet line of text that opens [url] on its platform, or plain text when
/// the import named no link.
class _InlineLink extends StatelessWidget {
  final String label;
  final String? url;
  final ValueChanged<String> onOpen;

  const _InlineLink({
    required this.label,
    required this.url,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final muted = AppColors.secondaryLabel(context);
    final text = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Flexible(
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 12, color: muted),
          ),
        ),
        if (url != null) ...[
          const SizedBox(width: 6),
          Icon(LucideIcons.externalLink, size: 13, color: muted),
        ],
      ],
    );
    final padded = ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 32),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8),
        child: Align(
          alignment: Alignment.centerLeft,
          widthFactor: 1,
          child: text,
        ),
      ),
    );
    if (url == null) return padded;
    return InkWell(
      borderRadius: BorderRadius.circular(6),
      onTap: () => onOpen(url!),
      child: padded,
    );
  }
}

/// One post as it reads: author row, body, inline media and the posts it
/// quotes. It knows nothing of the conversation around it; each caller
/// decides only how loud it is ([muted]) and where it opens ([onOpen]).
class PostArticle extends StatelessWidget {
  final Post post;

  /// The post's media in order; the first four show.
  final List<Media> media;

  /// How many media the post has, when more than [media] lists.
  final int? mediaTotal;
  final List<PostContextNode> quotes;

  /// A context post: quieter, so the post the page is about stands out.
  final bool muted;

  /// Opens the post on its own. The whole post is then tappable; its media
  /// and quotes keep their own targets.
  final VoidCallback? onOpen;
  final ValueChanged<int> onOpenMedia;
  final PostContextActions actions;

  const PostArticle({
    super.key,
    required this.post,
    required this.media,
    this.mediaTotal,
    this.quotes = const [],
    this.muted = false,
    this.onOpen,
    required this.onOpenMedia,
    required this.actions,
  });

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final label = AppColors.label(context);
    final secondary = AppColors.secondaryLabel(context);
    final body = (post.description?.trim().isNotEmpty == true)
        ? post.description!.trim()
        : post.title.trim();
    final time = post.publishedTime ?? post.createTime;
    final author = post.authorName?.trim().isNotEmpty == true
        ? post.authorName!
        : l10n.t('post_detail.reading.unknown_author');

    final article = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            AuthorAvatar(url: post.authorAvatarUrl, size: _avatarSize),
            const SizedBox(width: 12),
            Flexible(
              child: Text(
                author,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w600,
                  color: muted ? secondary : label,
                ),
              ),
            ),
            const SizedBox(width: 8),
            Text(
              l10n.platform(post.source),
              style: TextStyle(fontSize: 12, color: secondary),
            ),
            if (time != null) ...[
              const SizedBox(width: 8),
              Text(
                formatLocalTimestamp(time),
                style: TextStyle(
                  fontSize: 12,
                  color: secondary,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  decoration: onOpen != null ? TextDecoration.underline : null,
                  decorationColor: secondary.withValues(alpha: 0.5),
                ),
              ),
            ],
          ],
        ),
        Padding(
          padding: const EdgeInsets.only(left: _avatarSize + 12, top: 4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (body.isNotEmpty)
                SelectableText(
                  body,
                  style: muted
                      ? TextStyle(fontSize: 14, height: 1.7, color: secondary)
                      : TextStyle(fontSize: 15, height: 1.85, color: label),
                ),
              if (media.isNotEmpty) ...[
                const SizedBox(height: 12),
                Align(
                  alignment: Alignment.centerLeft,
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      maxWidth: muted ? 448 : double.infinity,
                    ),
                    child: _MediaTiles(
                      media: media,
                      total: mediaTotal ?? media.length,
                      onOpen: onOpenMedia,
                    ),
                  ),
                ),
              ],
              for (final node in quotes) ...[
                const SizedBox(height: 10),
                PostQuoteCard(node: node, actions: actions),
              ],
            ],
          ),
        ),
      ],
    );

    if (onOpen == null) return article;
    return Semantics(
      button: true,
      label: l10n.t('post_detail.reading.open_post', {'author': author}),
      child: InkWell(
        onTap: onOpen,
        borderRadius: BorderRadius.circular(8),
        child: article,
      ),
    );
  }
}

/// Up to four tiles: one wide, two side by side, three with a tall first,
/// four in a square; "+N" on the last when the post has more.
class _MediaTiles extends StatelessWidget {
  static const int maxTiles = 4;
  static const double gap = 4;

  final List<Media> media;
  final int total;
  final ValueChanged<int> onOpen;

  const _MediaTiles({
    required this.media,
    required this.total,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final tiles = media.take(maxTiles).toList();
    final hidden = (total - tiles.length).clamp(0, total);
    Widget tile(int i) => _MediaTile(
      item: tiles[i],
      number: i + 1,
      hidden: i == tiles.length - 1 ? hidden : 0,
      onTap: () => onOpen(i),
    );

    final Widget grid = switch (tiles.length) {
      1 => AspectRatio(aspectRatio: 16 / 9, child: tile(0)),
      2 => Row(
        children: [
          Expanded(child: AspectRatio(aspectRatio: 1, child: tile(0))),
          const SizedBox(width: gap),
          Expanded(child: AspectRatio(aspectRatio: 1, child: tile(1))),
        ],
      ),
      3 => AspectRatio(
        aspectRatio: 16 / 9,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(child: tile(0)),
            const SizedBox(width: gap),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(child: tile(1)),
                  const SizedBox(height: gap),
                  Expanded(child: tile(2)),
                ],
              ),
            ),
          ],
        ),
      ),
      _ => AspectRatio(
        aspectRatio: 16 / 9,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final rowStart in [0, 2]) ...[
              if (rowStart > 0) const SizedBox(height: gap),
              Expanded(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Expanded(child: tile(rowStart)),
                    const SizedBox(width: gap),
                    Expanded(child: tile(rowStart + 1)),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    };

    return ClipRRect(
      borderRadius: BorderRadius.circular(8),
      child: DecoratedBox(
        position: DecorationPosition.foreground,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: AppColors.imageOutline(context), width: 1),
        ),
        child: grid,
      ),
    );
  }
}

class _MediaTile extends StatelessWidget {
  final Media item;
  final int number;
  final int hidden;
  final VoidCallback onTap;

  const _MediaTile({
    required this.item,
    required this.number,
    required this.hidden,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final thumb = item.previews.thumbnail?.url;
    final isTimed = item.type == 'VIDEO' || item.type == 'AUDIO';
    final duration = isTimed ? formatMediaDuration(item.duration) : '';
    return Semantics(
      button: true,
      label: l10n.t('post_detail.media_item', {'number': number}),
      child: GestureDetector(
        onTap: onTap,
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: ColoredBox(
            color: AppColors.fill(context),
            child: Stack(
              fit: StackFit.expand,
              children: [
                if (thumb != null)
                  PremiumImage(
                    imageUrl: ApiService().resolveUrl(thumb),
                    fit: BoxFit.cover,
                  )
                else
                  Icon(
                    item.type == 'VIDEO'
                        ? LucideIcons.film
                        : item.type == 'AUDIO'
                        ? LucideIcons.music
                        : LucideIcons.image,
                    size: 20,
                    color: AppColors.secondaryLabel(context),
                  ),
                if (item.type == 'VIDEO')
                  Center(
                    child: Container(
                      width: 40,
                      height: 40,
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.55),
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        LucideIcons.play,
                        size: 16,
                        color: Colors.white,
                      ),
                    ),
                  ),
                if (duration.isNotEmpty)
                  Positioned(
                    left: 6,
                    bottom: 6,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.6),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        duration,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                          fontFeatures: [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                  ),
                if (hidden > 0)
                  ColoredBox(
                    color: Colors.black.withValues(alpha: 0.55),
                    child: Center(
                      child: Text(
                        '+$hidden',
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 18,
                          fontWeight: FontWeight.w600,
                          fontFeatures: [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A post another post quotes, as a card inside it. A saved post opens on its
/// own; one known only by its reference opens on its platform.
class PostQuoteCard extends StatelessWidget {
  final PostContextNode node;
  final PostContextActions actions;

  const PostQuoteCard({super.key, required this.node, required this.actions});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final quoted = node.post;
    if (quoted == null) {
      return _DashedCard(
        url: node.url,
        onOpen: actions.openUrl,
        label: l10n.t('post_detail.context.not_saved', {
          'platform': l10n.platform(node.source),
        }),
      );
    }

    final label = AppColors.label(context);
    final secondary = AppColors.secondaryLabel(context);
    final cover = quoted.media.firstOrNull?.previews.thumbnail?.url;
    final time = quoted.publishedTime ?? quoted.createTime;
    final body = (quoted.description?.trim().isNotEmpty == true)
        ? quoted.description!.trim()
        : quoted.title.trim().isNotEmpty
        ? quoted.title.trim()
        : l10n.t('post.untitled');

    return Material(
      color: AppColors.card(context),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: AppColors.separator(context)),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => actions.openPost(quoted),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        AuthorAvatar(url: quoted.authorAvatarUrl, size: 20),
                        const SizedBox(width: 8),
                        Flexible(
                          child: Text(
                            quoted.authorName ??
                                l10n.t('post_detail.reading.unknown_author'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                              color: label,
                            ),
                          ),
                        ),
                        if (time != null) ...[
                          const SizedBox(width: 8),
                          Text(
                            formatLocalTimestamp(time, dateOnly: true),
                            style: TextStyle(fontSize: 12, color: secondary),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      body,
                      maxLines: 4,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13.5,
                        height: 1.5,
                        color: label.withValues(alpha: 0.9),
                      ),
                    ),
                  ],
                ),
              ),
              if (cover != null) ...[
                const SizedBox(width: 12),
                ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: SizedBox.square(
                    dimension: 64,
                    child: PremiumImage(
                      imageUrl: ApiService().resolveUrl(cover),
                      fit: BoxFit.cover,
                    ),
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

/// The context of a reply or a quote at the top of the stage layout's
/// details: root, gap, parents, then the quoted posts, one line each
/// (DESIGN.md "Post detail").
class PostContextCards extends StatelessWidget {
  final PostContext? context;
  final bool isError;
  final VoidCallback onRetry;
  final PostContextActions actions;

  const PostContextCards({
    super.key,
    required this.context,
    required this.isError,
    required this.onRetry,
    required this.actions,
  });

  @override
  Widget build(BuildContext context) {
    if (isError) return ContextLoadError(onRetry: onRetry);
    final l10n = context.l10n;
    final groups = [
      ('conversation', conversationOf(this.context)),
      (
        'quoted',
        [
          for (final node in this.context?.quotes ?? const <PostContextNode>[])
            ConversationPost(node),
        ],
      ),
    ].where((group) => group.$2.isNotEmpty).toList();
    if (groups.isEmpty) return const SizedBox.shrink();

    final secondary = AppColors.secondaryLabel(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (id, rows) in groups) ...[
          Text(
            l10n.t('post_detail.context.$id'),
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: secondary,
            ),
          ),
          const SizedBox(height: 6),
          for (final row in rows) ...[
            _ContextLine(row: row, actions: actions),
            const SizedBox(height: 6),
          ],
          const SizedBox(height: 10),
        ],
      ],
    );
  }
}

class _ContextLine extends StatelessWidget {
  final ConversationRow row;
  final PostContextActions actions;

  const _ContextLine({required this.row, required this.actions});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    switch (row) {
      case ConversationGap(:final url):
        return _DashedCard(
          url: url,
          onOpen: actions.openUrl,
          label: l10n.t('post_detail.context.gap'),
        );
      case ConversationPost(:final node):
        final saved = node.post;
        if (saved == null) {
          return _DashedCard(
            url: node.url,
            onOpen: actions.openUrl,
            label: l10n.t('post_detail.context.not_saved', {
              'platform': l10n.platform(node.source),
            }),
          );
        }
        final body = (saved.description?.trim().isNotEmpty == true)
            ? saved.description!.trim()
            : saved.title.trim().isNotEmpty
            ? saved.title.trim()
            : l10n.t('post.untitled');
        return Material(
          color: AppColors.card(context),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(color: AppColors.separator(context)),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () => actions.openPost(saved),
            child: SizedBox(
              height: 40,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Row(
                  children: [
                    AuthorAvatar(url: saved.authorAvatarUrl, size: 20),
                    const SizedBox(width: 8),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 140),
                      child: Text(
                        saved.authorName ??
                            l10n.t('post_detail.reading.unknown_author'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: AppColors.label(context),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        body.replaceAll('\n', ' '),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12,
                          color: AppColors.secondaryLabel(context),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
    }
  }
}

/// A card for a post known only by its reference, or for missing replies:
/// dashed, quiet, opening on the platform when there is a link.
class _DashedCard extends StatelessWidget {
  final String label;
  final String? url;
  final ValueChanged<String> onOpen;

  const _DashedCard({
    required this.label,
    required this.url,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final muted = AppColors.secondaryLabel(context);
    final content = CustomPaint(
      painter: _DashedRRectPainter(muted.withValues(alpha: 0.5)),
      child: SizedBox(
        height: 40,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, color: muted),
                ),
              ),
              if (url != null)
                Icon(LucideIcons.externalLink, size: 13, color: muted),
            ],
          ),
        ),
      ),
    );
    if (url == null) return content;
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: () => onOpen(url!),
        child: content,
      ),
    );
  }
}

class ContextLoadError extends StatelessWidget {
  final VoidCallback onRetry;

  const ContextLoadError({super.key, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    final muted = AppColors.secondaryLabel(context);
    return CustomPaint(
      painter: _DashedRRectPainter(muted.withValues(alpha: 0.5)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 6, 6),
        child: Row(
          children: [
            Expanded(
              child: Text(
                context.l10n.t('post_detail.context.load_error'),
                style: TextStyle(fontSize: 12, color: muted),
              ),
            ),
            TextButton(
              onPressed: onRetry,
              child: Text(context.l10n.t('common.retry')),
            ),
          ],
        ),
      ),
    );
  }
}

class AuthorAvatar extends StatelessWidget {
  final String? url;
  final double size;

  const AuthorAvatar({super.key, required this.url, required this.size});

  @override
  Widget build(BuildContext context) {
    final api = ApiService();
    final secondary = AppColors.secondaryLabel(context);
    final fallback = Icon(LucideIcons.user, size: size / 2, color: secondary);
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: AppColors.fill(context),
        shape: BoxShape.circle,
        border: Border.all(color: AppColors.separator(context), width: 0.5),
      ),
      clipBehavior: Clip.antiAlias,
      child: (url != null && url!.isNotEmpty)
          ? Image.network(
              api.resolveUrl(url!),
              headers: api.authHeaders,
              fit: BoxFit.cover,
              errorBuilder: (_, _, _) => fallback,
            )
          : fallback,
    );
  }
}

const double _dash = 4;
const double _dashGap = 3;

void _drawDashed(Canvas canvas, Path path, Paint paint) {
  for (final metric in path.computeMetrics()) {
    var distance = 0.0;
    while (distance < metric.length) {
      canvas.drawPath(metric.extractPath(distance, distance + _dash), paint);
      distance += _dash + _dashGap;
    }
  }
}

Paint _strokePaint(Color color) => Paint()
  ..color = color
  ..style = PaintingStyle.stroke
  ..strokeWidth = 1;

class _DashedLinePainter extends CustomPainter {
  final Color color;
  const _DashedLinePainter(this.color);

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()
      ..moveTo(0.5, 0)
      ..lineTo(0.5, size.height);
    _drawDashed(canvas, path, _strokePaint(color));
  }

  @override
  bool shouldRepaint(_DashedLinePainter old) => old.color != color;
}

class _DashedCirclePainter extends CustomPainter {
  final Color color;
  const _DashedCirclePainter(this.color);

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()..addOval((Offset.zero & size).deflate(0.5));
    _drawDashed(canvas, path, _strokePaint(color));
  }

  @override
  bool shouldRepaint(_DashedCirclePainter old) => old.color != color;
}

class _DashedRRectPainter extends CustomPainter {
  final Color color;
  const _DashedRRectPainter(this.color);

  @override
  void paint(Canvas canvas, Size size) {
    final rect = (Offset.zero & size).deflate(0.5);
    final path = Path()
      ..addRRect(RRect.fromRectAndRadius(rect, const Radius.circular(8)));
    _drawDashed(canvas, path, _strokePaint(color));
  }

  @override
  bool shouldRepaint(_DashedRRectPainter old) => old.color != color;
}
