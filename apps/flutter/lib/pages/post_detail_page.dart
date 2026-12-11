import 'dart:async';
import 'dart:ui';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:gal/gal.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../services/media_decoder.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/create_sheets.dart';
import '../widgets/media_card.dart';
import '../widgets/media_inspector.dart';
import '../widgets/page_header.dart';
import '../widgets/post_detail_info.dart';
import '../widgets/post_media_browser.dart';
import '../widgets/post_reading_column.dart';
import '../widgets/premium_image.dart';
import '../widgets/premium_live_photo_player.dart';
import '../widgets/premium_video_player.dart';
import '../widgets/shared_components.dart';
import 'media_lightbox.dart';

class PostDetailPage extends StatefulWidget {
  final String postId;
  final Post? initialPost;
  final String? initialPreviewUrl;

  static final Map<String, Post> detailCache = {};

  const PostDetailPage({
    super.key,
    required this.postId,
    this.initialPost,
    this.initialPreviewUrl,
  });

  @override
  State<PostDetailPage> createState() => _PostDetailPageState();
}

class _PostDetailPageState extends State<PostDetailPage> {
  final ApiService _api = ApiService();
  final FocusNode _focusNode = FocusNode();
  late PageController _pageController;

  Post? _post;
  List<Media> _mediaList = const [];
  List<TagItem> _availableTags = const [];

  bool _isLoadingPost = true;
  bool _isLoadingMedia = false;
  String? _errorMessage;

  int _mediaPage = 1;
  int _mediaTotal = 0;
  int _mediaTotalPages = 1;
  String _mediaKeyword = '';
  String? _mediaTypeFilter;
  String? _landOnEdge; // 'first' | 'last'

  String? _activeMediaId;
  int _currentIndex = 0;

  String _focus = 'post'; // 'post' | 'media'
  bool _isManagingMedia = false;
  bool _initialOpenFiles = false;

  bool _isDownloading = false;

  /// The posts this one depends on and its thread; null until loaded.
  PostContext? _context;
  bool _isContextError = false;

  /// The whole conversation below this post when it is a root with saved
  /// replies, a page of branches at a time, as on the web. Empty for any other
  /// post, which then shows its own path and the other replies instead.
  static const _treePageSize = 10;
  final List<PostConversationPage> _treePages = [];
  List<ConversationTreeNode> _tree = const [];
  bool _isTreeError = false;
  bool _isLoadingTree = false;

  /// The other saved replies in this post's conversation, loaded a page at a
  /// time, as on the web.
  static const _repliesPageSize = 10;
  final List<PostListItem> _replies = [];
  int _repliesTotal = 0;
  int _repliesPage = 0;
  bool _isLoadingReplies = false;

  @override
  void initState() {
    super.initState();
    _pageController = PageController(initialPage: 0);
    if (widget.initialPost != null) {
      _post = widget.initialPost;
      _mediaList = widget.initialPost!.media;
      _mediaTotal =
          widget.initialPost!.mediaCount ?? widget.initialPost!.media.length;
      _activeMediaId = _mediaList.firstOrNull?.id;
      _isLoadingPost = false;
      PostDetailPage.detailCache[widget.postId] = widget.initialPost!;
    } else if (PostDetailPage.detailCache.containsKey(widget.postId)) {
      final cached = PostDetailPage.detailCache[widget.postId]!;
      _post = cached;
      _mediaList = cached.media;
      _mediaTotal = cached.mediaCount ?? cached.media.length;
      _activeMediaId = _mediaList.firstOrNull?.id;
      _isLoadingPost = false;
    }
    _refreshAll();
  }

  @override
  void dispose() {
    _focusNode.dispose();
    _pageController.dispose();
    super.dispose();
  }

  Future<void> _refreshAll() async {
    await Future.wait([
      _loadPostDetail(),
      _loadMediaPage(resetEdge: false),
      _loadTags(),
      _loadContext(),
      _loadTree(),
    ]);
  }

  /// The first page of the conversation tree, or with [more] the next one.
  /// The other replies are for a reply's path, so they load only once the
  /// tree has come back empty; a root's tree already holds every one.
  Future<void> _loadTree({bool more = false}) async {
    if (_isLoadingTree) return;
    // The first load runs from initState, before the first build.
    _isLoadingTree = true;
    if (more || _isTreeError) setState(() => _isTreeError = false);
    try {
      final loaded = await _api.fetchConversation(
        widget.postId,
        page: more ? _treePages.length + 1 : 1,
        pageSize: _treePageSize,
      );
      if (!mounted) return;
      setState(() {
        if (!more) _treePages.clear();
        _treePages.add(loaded);
        _tree = conversationTree(_treePages);
        if (_tree.isNotEmpty) _replies.clear();
      });
      if (_tree.isEmpty) await _loadReplies();
    } catch (_) {
      if (mounted) setState(() => _isTreeError = true);
    } finally {
      _isLoadingTree = false;
      if (mounted && more) setState(() {});
    }
  }

  ConversationBranches get _conversationBranches => ConversationBranches(
    branches: _tree,
    total: _treePages.firstOrNull?.total ?? 0,
    isLoadingMore: _isLoadingTree,
    onLoadMore: () => _loadTree(more: true),
  );

  /// The context and the tree fail apart, and retry apart.
  bool get _isConversationError => _isContextError || _isTreeError;

  void _retryConversation() {
    if (_isContextError) _loadContext();
    if (_isTreeError) _loadTree();
  }

  /// The first page of the other saved replies, or with [more] the next one.
  /// The list adds to the page rather than carrying it, so a failed load
  /// leaves it out, as on the web.
  Future<void> _loadReplies({bool more = false}) async {
    if (_isLoadingReplies) return;
    // The first load runs from initState, before the first build.
    _isLoadingReplies = true;
    if (more) setState(() {});
    try {
      final loaded = await _api.fetchConversationReplies(
        widget.postId,
        page: more ? _repliesPage + 1 : 1,
        pageSize: _repliesPageSize,
      );
      if (!mounted) return;
      setState(() {
        if (!more) _replies.clear();
        _replies.addAll(loaded.list);
        _repliesTotal = loaded.total;
        _repliesPage = loaded.page;
      });
    } catch (_) {
      // Left out: see above.
    } finally {
      _isLoadingReplies = false;
      if (mounted && more) setState(() {});
    }
  }

  ConversationReplies get _conversationReplies => ConversationReplies(
    items: _replies,
    total: _repliesTotal,
    isLoadingMore: _isLoadingReplies,
    onLoadMore: () => _loadReplies(more: true),
  );

  Future<void> _loadContext() async {
    if (_isContextError) setState(() => _isContextError = false);
    try {
      final loaded = await _api.fetchPostContext(widget.postId);
      if (mounted) setState(() => _context = loaded);
    } catch (_) {
      if (mounted) setState(() => _isContextError = true);
    }
  }

  /// The reading layout or the stage (DESIGN.md "Post detail"). A post with
  /// media waits for its context, since its author's thread can make it a
  /// reading post; a failed context load leaves it on the stage.
  PostLayout? get _layout {
    final post = _post;
    if (post == null) return null;
    final mediaCount = post.mediaCount ?? post.media.length;
    final threadLength =
        _context?.thread.length ?? (_isContextError ? 0 : null);
    return postLayout(mediaCount: mediaCount, threadLength: threadLength);
  }

  late final PostContextActions _contextActions = PostContextActions(
    openPost: (item) => Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) =>
            PostDetailPage(postId: item.id, initialPost: item.toPost()),
      ),
    ),
    openUrl: (raw) {
      final uri = Uri.tryParse(raw);
      if (uri != null) launchUrl(uri, mode: LaunchMode.externalApplication);
    },
    openMedia: (postId, seed, index) => Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MediaLightbox(
          mediaList: seed,
          initialIndex: index,
          stackedMode: true,
          postId: postId,
        ),
      ),
    ),
  );

  Future<void> _loadTags() async {
    final libraryId =
        _post?.libraryId ?? AppScope.maybeOf(context)?.activeLibraryId;
    if (libraryId == null) return;
    try {
      final tags = await _api.fetchTags(libraryId);
      if (mounted) setState(() => _availableTags = tags);
    } catch (_) {}
  }

  Future<void> _loadPostDetail() async {
    if (_post == null) {
      setState(() {
        _isLoadingPost = true;
        _errorMessage = null;
      });
    }
    try {
      final detail = await _api.fetchPostDetail(widget.postId);
      PostDetailPage.detailCache[widget.postId] = detail;
      if (!mounted) return;
      setState(() {
        _post = detail;
        _isLoadingPost = false;
        _errorMessage = null;
      });
      if (_availableTags.isEmpty && detail.libraryId != null) {
        unawaited(_loadTags());
      }
    } catch (e) {
      if (!mounted) return;
      if (_post == null) {
        setState(() {
          _errorMessage = e.toString().replaceFirst('Exception: ', '');
          _isLoadingPost = false;
        });
      }
    }
  }

  Future<void> _loadMediaPage({bool resetEdge = true}) async {
    setState(() => _isLoadingMedia = true);
    try {
      final pageResult = await _api.fetchPostMediaPage(
        widget.postId,
        page: _mediaPage,
        limit: 50,
        keyword: _mediaKeyword.isNotEmpty ? _mediaKeyword : null,
        type: _mediaTypeFilter,
      );
      if (!mounted) return;

      final list = pageResult.list;
      var nextIndex = 0;
      String? nextActiveId;

      if (list.isNotEmpty) {
        if (!resetEdge && _landOnEdge != null) {
          nextIndex = _landOnEdge == 'first' ? 0 : list.length - 1;
          nextActiveId = list[nextIndex].id;
        } else if (_activeMediaId != null) {
          final found = list.indexWhere((m) => m.id == _activeMediaId);
          if (found >= 0) {
            nextIndex = found;
            nextActiveId = _activeMediaId;
          } else {
            nextIndex = 0;
            nextActiveId = list.first.id;
          }
        } else {
          nextIndex = 0;
          nextActiveId = list.first.id;
        }
      }
      _landOnEdge = null;

      setState(() {
        _mediaList = list;
        _mediaTotal = pageResult.total;
        _mediaTotalPages = pageResult.totalPages > 0
            ? pageResult.totalPages
            : 1;
        _currentIndex = nextIndex;
        _activeMediaId = nextActiveId;
        _isLoadingMedia = false;
        if (list.isEmpty && _focus == 'media') {
          _focus = 'post';
        }
      });

      if (_pageController.hasClients && list.isNotEmpty) {
        _pageController.jumpToPage(nextIndex);
      }
    } catch (_) {
      if (mounted) setState(() => _isLoadingMedia = false);
    }
  }

  Media? get _currentMedia {
    if (_mediaList.isEmpty) return null;
    if (_activeMediaId != null) {
      final found = _mediaList.where((m) => m.id == _activeMediaId).firstOrNull;
      if (found != null) return found;
    }
    if (_currentIndex >= 0 && _currentIndex < _mediaList.length) {
      return _mediaList[_currentIndex];
    }
    return _mediaList.first;
  }

  void _selectMedia(String mediaId) {
    final idx = _mediaList.indexWhere((m) => m.id == mediaId);
    if (idx < 0) return;
    setState(() {
      _activeMediaId = mediaId;
      _currentIndex = idx;
    });
    if (_pageController.hasClients) {
      _pageController.animateToPage(
        idx,
        duration: const Duration(milliseconds: 240),
        curve: Curves.easeOut,
      );
    }
  }

  void _previousMedia() {
    if (_isLoadingMedia || _mediaTotal <= 1) return;
    if (_currentIndex > 0) {
      _selectMedia(_mediaList[_currentIndex - 1].id);
      return;
    }
    if (_mediaPage > 1) {
      _landOnEdge = 'last';
      _mediaPage -= 1;
      _loadMediaPage(resetEdge: false);
      return;
    }
    if (_mediaTotalPages > 1) {
      _landOnEdge = 'last';
      _mediaPage = _mediaTotalPages;
      _loadMediaPage(resetEdge: false);
    } else if (_mediaList.length > 1) {
      _selectMedia(_mediaList.last.id);
    }
  }

  void _nextMedia() {
    if (_isLoadingMedia || _mediaTotal <= 1) return;
    if (_currentIndex < _mediaList.length - 1) {
      _selectMedia(_mediaList[_currentIndex + 1].id);
      return;
    }
    if (_mediaPage < _mediaTotalPages) {
      _landOnEdge = 'first';
      _mediaPage += 1;
      _loadMediaPage(resetEdge: false);
      return;
    }
    if (_mediaTotalPages > 1) {
      _landOnEdge = 'first';
      _mediaPage = 1;
      _loadMediaPage(resetEdge: false);
    } else if (_mediaList.length > 1) {
      _selectMedia(_mediaList.first.id);
    }
  }

  void _openMediaInspector(String? mediaId, {bool openFiles = false}) {
    if (mediaId != null) {
      _selectMedia(mediaId);
    }
    if (_currentMedia == null && mediaId == null) return;
    setState(() {
      _initialOpenFiles = openFiles;
      _focus = 'media';
    });
  }

  Future<void> _downloadCurrentMedia() async {
    final media = _currentMedia;
    if (media == null || _isDownloading) return;

    final original =
        media.originals
            .where((o) => o.url != null && o.url == media.url)
            .firstOrNull ??
        media.originals.where((o) => o.url != null).firstOrNull;

    setState(() => _isDownloading = true);
    try {
      if (media.type == 'IMAGE' && media.url != null) {
        final raw = await MediaDecoder.fetchBytes(media.url!);
        Uint8List decoded = raw;
        if (MediaDecoder.isJxl(media.url!)) {
          decoded = await MediaDecoder.decodeJxl(raw);
        } else if (MediaDecoder.isHeic(media.url!)) {
          decoded = await MediaDecoder.decodeHeic(raw);
        }
        await Gal.putImageBytes(decoded);
        if (mounted) {
          AppToast.success(context, context.l10n.t('media.saved_to_gallery'));
        }
      } else if (original != null) {
        final dlUrl = await _api.getOriginalDownloadUrl(media.id, original.id);
        final uri = Uri.tryParse(_api.resolveUrl(dlUrl));
        if (uri != null) {
          await launchUrl(uri, mode: LaunchMode.externalApplication);
        }
      } else if (media.url != null) {
        final uri = Uri.tryParse(_api.resolveUrl(media.url!));
        if (uri != null) {
          await launchUrl(uri, mode: LaunchMode.externalApplication);
        }
      }
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isDownloading = false);
    }
  }

  Future<void> _ratePost(int? value) async {
    final p = _post;
    if (p == null) return;
    final target = p.rating == value ? null : value;
    final prev = p.rating;
    setState(() {
      _post = p.copyWith(rating: target, clearRating: target == null);
    });
    try {
      final saved = target == null
          ? await _api.deletePostRating(p.id)
          : await _api.setPostRating(p.id, target);
      if (!mounted) return;
      setState(() {
        _post = _post?.copyWith(rating: saved, clearRating: saved == null);
      });
      AppScope.maybeOf(context)?.notifyDataChanged();
    } catch (e) {
      if (mounted) {
        setState(() {
          _post = _post?.copyWith(rating: prev, clearRating: prev == null);
        });
        AppToast.error(context, e.toString());
      }
    }
  }

  Future<void> _rateCurrentMedia(int? value) async {
    final m = _currentMedia;
    if (m == null) return;
    final target = m.rating == value ? null : value;
    try {
      final saved = target == null
          ? await _api.deleteMediaRating(m.id)
          : await _api.setMediaRating(m.id, target);
      if (!mounted) return;
      setState(() {
        _mediaList = _mediaList
            .map(
              (item) => item.id == m.id
                  ? item.copyWith(rating: saved, clearRating: saved == null)
                  : item,
            )
            .toList();
      });
      AppScope.maybeOf(context)?.notifyDataChanged();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  bool _isTextEditingFocused() {
    final focus = FocusManager.instance.primaryFocus;
    final ctx = focus?.context;
    if (ctx == null) return false;
    if (ctx.widget is EditableText) return true;
    return ctx.findAncestorWidgetOfExactType<EditableText>() != null;
  }

  KeyEventResult _handleKeyEvent(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    if (_isTextEditingFocused()) return KeyEventResult.ignored;

    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.escape) {
      if (_focus == 'media') {
        setState(() => _focus = 'post');
      } else if (_isManagingMedia) {
        setState(() => _isManagingMedia = false);
      } else {
        Navigator.of(context).pop();
      }
      return KeyEventResult.handled;
    }

    if (key == LogicalKeyboardKey.arrowLeft) {
      _previousMedia();
      return KeyEventResult.handled;
    }

    if (key == LogicalKeyboardKey.arrowRight) {
      _nextMedia();
      return KeyEventResult.handled;
    }

    if (key == LogicalKeyboardKey.keyI && _currentMedia != null) {
      setState(() {
        _focus = _focus == 'media' ? 'post' : 'media';
      });
      return KeyEventResult.handled;
    }

    final digitMap = <LogicalKeyboardKey, int?>{
      LogicalKeyboardKey.digit1: 1,
      LogicalKeyboardKey.digit2: 2,
      LogicalKeyboardKey.digit3: 3,
      LogicalKeyboardKey.digit4: 4,
      LogicalKeyboardKey.digit5: 5,
      LogicalKeyboardKey.digit0: null,
    };
    if (digitMap.containsKey(key)) {
      final rating = digitMap[key];
      if (_focus == 'media') {
        _rateCurrentMedia(rating);
      } else {
        _ratePost(rating);
      }
      return KeyEventResult.handled;
    }

    return KeyEventResult.ignored;
  }

  Future<void> _copyLink() async {
    await Clipboard.setData(
      ClipboardData(text: '${_api.baseUrl}/posts/${widget.postId}'),
    );
    if (mounted) {
      AppToast.success(context, context.l10n.t('common.link_copied'));
    }
  }

  Future<void> _trashPost() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        title: Text(context.l10n.t('post.trash_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogCtx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(dialogCtx).colorScheme.error,
              foregroundColor: Theme.of(dialogCtx).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(dialogCtx).pop(true),
            child: Text(context.l10n.t('common.delete')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;

    try {
      await _api.trashPost(widget.postId);
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('post.trashed'));
      AppScope.maybeOf(context)?.notifyDataChanged();
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Widget _buildHeaderMenuButton(BuildContext context) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    return MenuAnchor(
      menuChildren: [
        MenuItemButton(
          leadingIcon: const Icon(LucideIcons.link, size: 16),
          onPressed: _copyLink,
          child: Text(l10n.t('common.copy_link')),
        ),
        if (_currentMedia != null)
          MenuItemButton(
            leadingIcon: const Icon(LucideIcons.download, size: 16),
            onPressed: _isDownloading ? null : _downloadCurrentMedia,
            child: Text(_saveMediaLabel(context)),
          ),
        const Divider(height: 1),
        MenuItemButton(
          leadingIcon: Icon(LucideIcons.trash2, size: 16, color: cs.error),
          onPressed: _trashPost,
          child: Text(
            trFallback(
              context,
              'post.trash_post',
              'Move Post to Trash',
              '移入回收站',
            ),
            style: TextStyle(color: cs.error),
          ),
        ),
      ],
      builder: (context, controller, child) => IconButton(
        onPressed: () {
          if (controller.isOpen) {
            controller.close();
          } else {
            controller.open();
          }
        },
        tooltip: l10n.t('common.more'),
        icon: const Icon(LucideIcons.ellipsis, size: 18),
      ),
    );
  }

  /// Saving an image on a phone puts it in the photo library; anything
  /// else downloads the original file.
  String _saveMediaLabel(BuildContext context) {
    final l10n = context.l10n;
    final savesToGallery =
        _currentMedia?.type == 'IMAGE' && AppLayout.isTouch(context);
    return savesToGallery
        ? l10n.t('media.save_to_gallery')
        : l10n.t('media.download_original');
  }

  void _showStageActions() {
    if (_currentMedia == null) return;
    showCardActionsSheet(
      context: context,
      actions: [
        CardMenuAction(
          label: _saveMediaLabel(context),
          icon: LucideIcons.download,
          onSelected: _downloadCurrentMedia,
        ),
      ],
    );
  }

  void _openLightbox(int index) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MediaLightbox(
          mediaList: _mediaList,
          initialIndex: index,
          stackedMode: true,
          postId: widget.postId,
        ),
      ),
    );
  }

  Future<void> _openUploadMediaSheet() async {
    final libraryId =
        _post?.libraryId ?? AppScope.maybeOf(context)?.activeLibraryId;
    if (libraryId == null) return;
    await CreateMediaSheet.show(
      context,
      libraryId: libraryId,
      attachMode: true,
      onCreated: (createdIds) async {
        if (createdIds.isEmpty) return;
        try {
          await _api.bindPostMedia(widget.postId, createdIds);
          if (!mounted) return;
          AppToast.success(
            context,
            trFallback(
              context,
              'post_detail.attach_success',
              'Media attached to post.',
              '媒体已添加到帖子。',
            ),
          );
          await _refreshAll();
          if (!mounted) return;
          AppScope.maybeOf(context)?.notifyDataChanged();
        } catch (e) {
          if (mounted) AppToast.error(context, e.toString());
        }
      },
    );
  }

  Future<void> _openLinkOrphanPicker() async {
    final libraryId =
        _post?.libraryId ?? AppScope.maybeOf(context)?.activeLibraryId;
    if (libraryId == null) return;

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
        builder: (ctx, scrollController) => _OrphanMediaPickerSheet(
          libraryId: libraryId,
          scrollController: scrollController,
          onAttach: (ids) async {
            try {
              await _api.bindPostMedia(widget.postId, ids);
              if (!mounted) return;
              AppToast.success(
                context,
                trFallback(
                  context,
                  'post_detail.attach_success',
                  'Media attached to post.',
                  '媒体已关联到帖子。',
                ),
              );
              await _refreshAll();
              if (!mounted) return;
              AppScope.maybeOf(context)?.notifyDataChanged();
            } catch (e) {
              if (mounted) AppToast.error(context, e.toString());
            }
          },
        ),
      ),
    );
  }

  Future<void> _shiftMedia(String mediaId, String direction) async {
    try {
      final allMedia = await _api.fetchPostMedia(
        widget.postId,
        limit: _mediaTotal > 0 ? _mediaTotal : 100,
      );
      final idx = allMedia.indexWhere((m) => m.id == mediaId);
      final targetIdx = direction == 'left' ? idx - 1 : idx + 1;
      if (idx < 0 || targetIdx < 0 || targetIdx >= allMedia.length) return;
      final reordered = List<Media>.from(allMedia);
      final moved = reordered[idx];
      reordered[idx] = reordered[targetIdx];
      reordered[targetIdx] = moved;
      await _api.reorderPostMedia(
        widget.postId,
        reordered.map((m) => m.id).toList(),
      );
      if (!mounted) return;
      AppToast.success(
        context,
        trFallback(
          context,
          'post_detail.reorder_success',
          'Order updated.',
          '顺序已调整。',
        ),
      );
      await _refreshAll();
      if (!mounted) return;
      AppScope.maybeOf(context)?.notifyDataChanged();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _unlinkMedia(String mediaId) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        title: Text(context.l10n.t('post_detail.unlink_media')),
        content: Text(context.l10n.t('post_detail.unlink_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogCtx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(dialogCtx).colorScheme.error,
              foregroundColor: Theme.of(dialogCtx).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(dialogCtx).pop(true),
            child: Text(context.l10n.t('common.confirm')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;

    try {
      await _api.removePostMedia(widget.postId, mediaId);
      if (!mounted) return;
      if (_activeMediaId == mediaId) _activeMediaId = null;
      AppToast.success(
        context,
        trFallback(
          context,
          'post_detail.unlinked',
          'Media unlinked.',
          '已取消关联。',
        ),
      );
      await _refreshAll();
      if (!mounted) return;
      AppScope.maybeOf(context)?.notifyDataChanged();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  Future<void> _trashMedia(String mediaId) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        title: Text(context.l10n.t('media.trash_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogCtx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(dialogCtx).colorScheme.error,
              foregroundColor: Theme.of(dialogCtx).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(dialogCtx).pop(true),
            child: Text(context.l10n.t('common.delete')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;

    try {
      await _api.trashMedia(mediaId);
      if (!mounted) return;
      if (_activeMediaId == mediaId) _activeMediaId = null;
      AppToast.success(context, context.l10n.t('media.trashed'));
      await _refreshAll();
      if (!mounted) return;
      AppScope.maybeOf(context)?.notifyDataChanged();
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final isWide = MediaQuery.sizeOf(context).width >= 768;
    final hasMedia = _mediaList.isNotEmpty || _mediaTotal > 0;

    return Focus(
      focusNode: _focusNode,
      autofocus: true,
      onKeyEvent: _handleKeyEvent,
      child: Scaffold(
        backgroundColor: AppColors.background(context),
        body: SafeArea(
          top: false,
          bottom: false,
          child: Column(
            children: [
              _buildTopBar(context),
              Expanded(
                child: _isLoadingPost && _post == null
                    ? const Center(
                        child: SizedBox(
                          width: 24,
                          height: 24,
                          child: CircularProgressIndicator(strokeWidth: 2.2),
                        ),
                      )
                    : _errorMessage != null && _post == null
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                LucideIcons.circleAlert,
                                size: 40,
                                color: AppColors.destructive(context),
                              ),
                              const SizedBox(height: 12),
                              Text(
                                _errorMessage!,
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  fontSize: 14,
                                  color: AppColors.label(context),
                                ),
                              ),
                              const SizedBox(height: 16),
                              FilledButton(
                                onPressed: _refreshAll,
                                child: Text(l10n.t('common.retry')),
                              ),
                            ],
                          ),
                        ),
                      )
                    : _buildBody(context, isWide, hasMedia),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildTopBar(BuildContext context) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final post = _post;
    final byline = post == null
        ? ''
        : [
            if (post.authorName?.trim().isNotEmpty == true) post.authorName!,
            if (post.source?.isNotEmpty == true && post.source != 'UNKNOWN')
              l10n.platform(post.source),
          ].join(' · ');

    return PageHeader(
      leading: const BackButton(),
      titleWidget: post == null
          ? Text(
              l10n.t('common.post_collections'),
              style: AppText.pageTitle(context),
            )
          : Row(
              children: [
                ClipOval(
                  child: Container(
                    width: 26,
                    height: 26,
                    color: AppColors.fill(context),
                    child:
                        (post.authorAvatarUrl != null &&
                            post.authorAvatarUrl!.isNotEmpty)
                        ? Image.network(
                            _api.resolveUrl(post.authorAvatarUrl!),
                            headers: _api.authHeaders,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => Icon(
                              LucideIcons.user,
                              size: 13,
                              color: secondary,
                            ),
                          )
                        : Icon(LucideIcons.user, size: 13, color: secondary),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: IgnorePointer(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          post.title.isNotEmpty
                              ? post.title
                              : l10n.t('post.untitled'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppText.pageTitle(
                            context,
                          ).copyWith(fontSize: 14),
                        ),
                        if (byline.isNotEmpty)
                          Text(
                            byline,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppText.meta(
                              context,
                            ).copyWith(fontSize: 11.5),
                          ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
      actions: [
        if (!AppLayout.isCompact(context))
          ToolbarIconButton(
            icon: LucideIcons.link,
            tooltip: l10n.t('common.copy_link'),
            onPressed: _copyLink,
          ),
        _buildHeaderMenuButton(context),
      ],
    );
  }

  Widget _buildReadingColumn(BuildContext context, Post post) {
    return PostReadingColumn(
      post: post,
      media: _mediaList,
      mediaTotal: _mediaTotal,
      context: _context,
      isContextError: _isConversationError,
      onRetryContext: _retryConversation,
      onOpenOwnMedia: _openLightbox,
      actions: _contextActions,
      tree: _conversationBranches,
      replies: _conversationReplies,
    );
  }

  Widget _buildBody(BuildContext context, bool isWide, bool hasMedia) {
    final post = _post!;
    final layout = _layout;

    if (isWide) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: switch (layout) {
              PostLayout.reading => SingleChildScrollView(
                child: _buildReadingColumn(context, post),
              ),
              PostLayout.stage => _buildMediaStage(context, isWide: true),
              null => const _LayoutPending(),
            },
          ),
          const VerticalDivider(width: 1),
          SizedBox(width: 410, child: _buildInspectorPanel(context, post)),
        ],
      );
    }

    // On a phone the reading column scrolls away above the details, as the
    // stage does.
    if (layout != PostLayout.stage) {
      final currentMedia = _currentMedia;
      return NestedScrollView(
        headerSliverBuilder: (context, _) => [
          SliverToBoxAdapter(
            child: Column(
              children: [
                if (layout == null)
                  const SizedBox(height: 200, child: _LayoutPending())
                else
                  _buildReadingColumn(context, post),
                Container(
                  height: 0.5,
                  color: AppColors.separator(context).withValues(alpha: 0.6),
                ),
              ],
            ),
          ),
          if (currentMedia != null)
            SliverPersistentHeader(
              pinned: true,
              delegate: _PinnedBarDelegate(
                height: _focusSwitcherHeight,
                child: _buildFocusSwitcher(context, currentMedia),
              ),
            ),
        ],
        body: _buildFocusBody(context, post),
      );
    }

    // On a phone the stage takes the first item's shape, from a 3:4
    // portrait to a 1.91:1 landscape, so a wide image gets no black bars
    // above and below it; a tall one is capped at half the screen.
    final screen = MediaQuery.sizeOf(context);
    final first = _mediaList.firstOrNull;
    final ratio =
        (first?.width != null && first?.height != null && first!.height! > 0)
        ? (first.width! / first.height!).clamp(0.75, 1.91)
        : 4 / 3;
    final stageHeight = (screen.width / ratio).clamp(
      200.0,
      screen.height * 0.5,
    );
    // The stage scrolls away with the content so a phone gets the whole
    // screen for reading; the post/media switcher stays pinned at the top.
    final currentMedia = _currentMedia;
    return NestedScrollView(
      headerSliverBuilder: (context, _) => [
        if (hasMedia)
          SliverToBoxAdapter(
            child: Column(
              children: [
                SizedBox(
                  height: stageHeight,
                  child: _buildMediaStage(context, isWide: false),
                ),
                Container(
                  height: 0.5,
                  color: AppColors.separator(context).withValues(alpha: 0.6),
                ),
              ],
            ),
          ),
        if (currentMedia != null)
          SliverPersistentHeader(
            pinned: true,
            delegate: _PinnedBarDelegate(
              height: _focusSwitcherHeight,
              child: _buildFocusSwitcher(context, currentMedia),
            ),
          ),
      ],
      body: _buildFocusBody(context, post),
    );
  }

  Widget _buildMediaStage(BuildContext context, {required bool isWide}) {
    final media = _currentMedia;

    return ColoredBox(
      color: const Color(0xFF0B0B0D),
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (_mediaList.isEmpty)
            const Center(
              child: SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(
                  strokeWidth: 2.2,
                  color: Colors.white,
                ),
              ),
            )
          else
            PageView.builder(
              controller: _pageController,
              itemCount: _mediaList.length,
              onPageChanged: (idx) {
                setState(() {
                  _currentIndex = idx;
                  _activeMediaId = _mediaList[idx].id;
                });
              },
              itemBuilder: (context, idx) {
                final item = _mediaList[idx];
                return _buildStageSlide(context, item, idx);
              },
            ),

          if (_mediaTotal > 1)
            Positioned(
              top: 10,
              right: 12,
              child: IgnorePointer(
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.5),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    '${(media?.position ?? _currentIndex) + 1} / $_mediaTotal',
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      fontFeatures: [FontFeature.tabularFigures()],
                      decoration: TextDecoration.none,
                    ),
                  ),
                ),
              ),
            ),

          // Arrows on desktop; a phone swipes.
          if (_mediaTotal > 1 && !AppLayout.isTouch(context)) ...[
            Positioned(
              left: 12,
              top: 0,
              bottom: 0,
              child: Center(
                child: _StagePillButton(
                  icon: LucideIcons.chevronLeft,
                  onPressed: _previousMedia,
                ),
              ),
            ),
            Positioned(
              right: 12,
              top: 0,
              bottom: 0,
              child: Center(
                child: _StagePillButton(
                  icon: LucideIcons.chevronRight,
                  onPressed: _nextMedia,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildStageSlide(BuildContext context, Media item, int idx) {
    final posterUrl = item.previews.poster?.url;
    final placeholderUrl = (idx == 0 && widget.initialPreviewUrl != null)
        ? widget.initialPreviewUrl
        : posterUrl;

    if (item.type == 'VIDEO' && item.playback != null) {
      return PremiumVideoPlayer(
        posterUrl: posterUrl,
        autoPlay: idx == _currentIndex,
        playback: item.playback!,
        borderRadius: BorderRadius.zero,
        onFullscreen: () => _openLightbox(idx),
      );
    }

    if (item.type == 'AUDIO') {
      return AudioStageCard(
        title: item.title,
        audioUrl: item.playback?.directUrl ?? item.url,
      );
    }

    if (item.type == 'PDF') {
      return Center(
        child: Container(
          constraints: const BoxConstraints(maxWidth: 380),
          margin: const EdgeInsets.symmetric(horizontal: 20),
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(
            color: const Color(0xFF18181B),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: Colors.white.withValues(alpha: 0.12)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 60,
                height: 60,
                decoration: BoxDecoration(
                  color: Theme.of(
                    context,
                  ).colorScheme.error.withValues(alpha: 0.18),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  LucideIcons.fileText,
                  size: 26,
                  color: Theme.of(context).colorScheme.error,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                item.title.isNotEmpty
                    ? item.title
                    : context.l10n.mediaType('PDF'),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  decoration: TextDecoration.none,
                ),
              ),
              const SizedBox(height: 14),
              if (item.url != null && item.url!.isNotEmpty)
                FilledButton(
                  onPressed: () {
                    final uri = Uri.tryParse(_api.resolveUrl(item.url!));
                    if (uri != null) {
                      launchUrl(uri, mode: LaunchMode.externalApplication);
                    }
                  },
                  child: Text(
                    trFallback(
                      context,
                      'post_detail.open_pdf',
                      'Open PDF',
                      '打开 PDF',
                    ),
                  ),
                ),
            ],
          ),
        ),
      );
    }

    final imageSource = item.url ?? placeholderUrl;
    if (item.type == 'LIVE_PHOTO' && imageSource != null) {
      return GestureDetector(
        onDoubleTap: () => _openLightbox(idx),
        onLongPress: _showStageActions,
        child: PremiumLivePhotoPlayer(
          imageUrl: imageSource,
          videoUrl: item.playback?.directUrl,
          fit: BoxFit.contain,
        ),
      );
    }

    if (imageSource != null) {
      // Zooming happens in the lightbox a tap opens.
      final wrapped = GestureDetector(
        onTap: () => _openLightbox(idx),
        onLongPress: _showStageActions,
        child: PremiumImage(
          imageUrl: imageSource,
          placeholderUrl: placeholderUrl,
          fit: BoxFit.contain,
          filterQuality: FilterQuality.high,
        ),
      );

      if (idx == 0) {
        return Hero(tag: 'post_media_${widget.postId}_0', child: wrapped);
      }
      return wrapped;
    }

    return Center(
      child: Icon(
        LucideIcons.image,
        size: 40,
        color: Colors.white.withValues(alpha: 0.4),
      ),
    );
  }

  Widget _buildInspectorPanel(BuildContext context, Post post) {
    final currentMedia = _currentMedia;
    return Column(
      children: [
        if (currentMedia != null) _buildFocusSwitcher(context, currentMedia),
        Expanded(child: _buildFocusBody(context, post)),
      ],
    );
  }

  static const double _focusSwitcherHeight = 48;

  Widget _buildFocusSwitcher(BuildContext context, Media currentMedia) {
    final l10n = context.l10n;
    final separator = AppColors.separator(context).withValues(alpha: 0.45);
    return Container(
      height: _focusSwitcherHeight,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: AppColors.background(context),
        border: Border(bottom: BorderSide(color: separator, width: 0.5)),
      ),
      child: SizedBox(
        width: double.infinity,
        child: SegmentedButton<String>(
          showSelectedIcon: false,
          selected: {_focus},
          style: ButtonStyle(
            visualDensity: VisualDensity.compact,
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          ),
          segments: [
            ButtonSegment<String>(
              value: 'post',
              label: Text(
                l10n.t('post_detail.focus_post'),
                style: const TextStyle(fontSize: 13),
              ),
            ),
            ButtonSegment<String>(
              value: 'media',
              label: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  // The reading layout has no stage, so a position among the media means nothing there: show the count.
                  Text(
                    '${l10n.t('post_detail.focus_media')} '
                    '${_mediaTotal <= 0
                        ? ''
                        : _layout == PostLayout.reading
                        ? '$_mediaTotal'
                        : '${currentMedia.position + 1}/$_mediaTotal'}',
                    style: const TextStyle(
                      fontSize: 13,
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                  if (currentMedia.errorKind != null) ...[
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
                ],
              ),
            ),
          ],
          onSelectionChanged: (next) {
            if (next.isNotEmpty) {
              setState(() {
                _initialOpenFiles = false;
                _focus = next.first;
              });
            }
          },
        ),
      ),
    );
  }

  Widget _buildFocusBody(BuildContext context, Post post) {
    final currentMedia = _currentMedia;
    return (_focus == 'media' && currentMedia != null)
        ? MediaInspector(
            mediaId: currentMedia.id,
            initialOpenFiles: _initialOpenFiles,
            onChanged: () {
              _refreshAll();
              AppScope.maybeOf(context)?.notifyDataChanged();
            },
            onTrashed: () async {
              final appState = AppScope.maybeOf(context);
              _activeMediaId = null;
              setState(() => _focus = 'post');
              await _refreshAll();
              appState?.notifyDataChanged();
            },
            onSearch: (term) {
              Navigator.of(context).pop();
              AppScope.maybeOf(context)?.openMediaSearch(keyword: term);
            },
          )
        : _buildPostFocusBody(context, post);
  }

  Widget _buildPostFocusBody(BuildContext context, Post post) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.4);

    if (_isManagingMedia) {
      return Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              color: AppColors.card(context),
              border: Border(bottom: BorderSide(color: separator, width: 0.7)),
            ),
            child: Row(
              children: [
                Text(
                  l10n.t('post_detail.manage_media'),
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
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
                    '$_mediaTotal',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: AppColors.label(context),
                    ),
                  ),
                ),
                const Spacer(),
                FilledButton(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(0, 32),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                  ),
                  onPressed: () => setState(() => _isManagingMedia = false),
                  child: Text(
                    l10n.t('common.done'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: PostMediaBrowser(
                postId: post.id,
                list: _mediaList,
                activeMediaId: _activeMediaId,
                isLoading: _isLoadingMedia,
                total: _mediaTotal,
                page: _mediaPage,
                totalPages: _mediaTotalPages,
                onSelectMedia: _selectMedia,
                onInspectMedia: (id) =>
                    _openMediaInspector(id, openFiles: false),
                onEditMedia: (id) => _openMediaInspector(id, openFiles: true),
                onPrevPage: () {
                  if (_mediaPage > 1) {
                    _mediaPage -= 1;
                    _loadMediaPage();
                  }
                },
                onNextPage: () {
                  if (_mediaPage < _mediaTotalPages) {
                    _mediaPage += 1;
                    _loadMediaPage();
                  }
                },
                onSearchChange: (kw) {
                  _mediaKeyword = kw;
                  _mediaPage = 1;
                  _loadMediaPage();
                },
                onTypeChange: (type) {
                  _mediaTypeFilter = type;
                  _mediaPage = 1;
                  _loadMediaPage();
                },
                onUploadMedia: _openUploadMediaSheet,
                onLinkOrphan: _openLinkOrphanPicker,
                onShiftMedia: _shiftMedia,
                onUnlinkMedia: _unlinkMedia,
                onTrashMedia: _trashMedia,
              ),
            ),
          ),
        ],
      );
    }

    // The reading layout shows the context, the body and the notes in its
    // column, so the details repeat none of them.
    final isReading = _layout == PostLayout.reading;
    return ListView(
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 18),
      children: [
        if (!isReading)
          PostContextCards(
            context: _context,
            isError: _isConversationError,
            onRetry: _retryConversation,
            actions: _contextActions,
            tree: _conversationBranches,
            replies: _conversationReplies,
          ),
        PostSyncProblems(
          post: post,
          media: _mediaList,
          onEditMedia: (id) => _openMediaInspector(id, openFiles: true),
          onRetried: _refreshAll,
        ),
        if (post.syncStatus != null && post.syncStatus != 'COMPLETED')
          const SizedBox(height: 16),

        // Horizontal media strip or empty attachment box
        if (_mediaList.isNotEmpty) ...[
          Row(
            children: [
              Icon(LucideIcons.layers, size: 14, color: secondary),
              const SizedBox(width: 6),
              Text(
                l10n.t('common.media'),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: secondary,
                ),
              ),
              const SizedBox(width: 6),
              Text(
                isReading
                    ? '$_mediaTotal'
                    : '${(_currentMedia?.position ?? _currentIndex) + 1}/$_mediaTotal',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: secondary,
                ),
              ),
              const Spacer(),
              FilledButton.tonalIcon(
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 32),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                ),
                onPressed: () => setState(() => _isManagingMedia = true),
                icon: const Icon(LucideIcons.slidersHorizontal, size: 13),
                label: Text(
                  l10n.t('post_detail.manage_media'),
                  style: const TextStyle(fontSize: 12),
                ),
              ),
            ],
          ),
          if (!isReading) ...[
            const SizedBox(height: 10),
            SizedBox(
              height: 112,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: _mediaList.length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (context, idx) {
                  final item = _mediaList[idx];
                  final isSelected = _activeMediaId == item.id;
                  final thumbUrl = item.previews.thumbnail?.url;
                  final itemTitle = item.title.isNotEmpty
                      ? item.title
                      : l10n.t('post_detail.media_item', {
                          'number': item.position + 1,
                        });

                  return Material(
                    color: isSelected
                        ? AppColors.primary(context).withValues(alpha: 0.1)
                        : AppColors.fill(context).withValues(alpha: 0.5),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(11),
                      side: BorderSide(
                        color: isSelected
                            ? AppColors.primary(context)
                            : Colors.transparent,
                        width: isSelected ? 1.5 : 0.0,
                      ),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () => _selectMedia(item.id),
                      child: SizedBox(
                        width: 132,
                        child: Padding(
                          padding: const EdgeInsets.all(6),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(
                                child: Container(
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(7),
                                    border: Border.all(
                                      color: AppColors.isDark(context)
                                          ? Colors.white.withValues(alpha: 0.10)
                                          : Colors.black.withValues(
                                              alpha: 0.08,
                                            ),
                                      width: 0.5,
                                    ),
                                  ),
                                  child: ClipRRect(
                                    borderRadius: BorderRadius.circular(6.5),
                                    child: Stack(
                                      fit: StackFit.expand,
                                      children: [
                                        Container(
                                          color: AppColors.fill(context),
                                          child: thumbUrl != null
                                              ? Image.network(
                                                  _api.resolveUrl(thumbUrl),
                                                  headers: _api.authHeaders,
                                                  fit: BoxFit.cover,
                                                  errorBuilder: (_, _, _) =>
                                                      Icon(
                                                        LucideIcons.image,
                                                        size: 16,
                                                        color: secondary,
                                                      ),
                                                )
                                              : Icon(
                                                  item.type == 'VIDEO'
                                                      ? LucideIcons.film
                                                      : item.type == 'AUDIO'
                                                      ? LucideIcons.music
                                                      : LucideIcons.image,
                                                  size: 16,
                                                  color: secondary,
                                                ),
                                        ),
                                        Positioned(
                                          bottom: 4,
                                          right: 4,
                                          child: RatingBadge(
                                            rating: item.rating,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                itemTitle,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.w600,
                                  color: AppColors.label(context),
                                ),
                              ),
                              const SizedBox(height: 2),
                              Row(
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    '#${item.position + 1}',
                                    style: TextStyle(
                                      fontSize: 10.5,
                                      fontFeatures: const [
                                        FontFeature.tabularFigures(),
                                      ],
                                      color: secondary,
                                    ),
                                  ),
                                  Text(
                                    l10n.mediaType(item.type),
                                    style: TextStyle(
                                      fontSize: 10,
                                      color: secondary,
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  );
                },
              ),
            ),
          ],
          const SizedBox(height: 20),
        ] else if (!_isLoadingMedia) ...[
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: separator, width: 0.8),
            ),
            child: Column(
              children: [
                Text(
                  l10n.t('post_detail.no_media'),
                  style: TextStyle(fontSize: 12.5, color: secondary),
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  alignment: WrapAlignment.center,
                  children: [
                    FilledButton.icon(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(0, 34),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 6,
                        ),
                      ),
                      onPressed: _openUploadMediaSheet,
                      icon: const Icon(LucideIcons.plus, size: 14),
                      label: Text(
                        l10n.t('post_detail.upload_create'),
                        style: const TextStyle(fontSize: 12.5),
                      ),
                    ),
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 34),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 6,
                        ),
                      ),
                      onPressed: _openLinkOrphanPicker,
                      icon: const Icon(LucideIcons.link, size: 14),
                      label: Text(
                        l10n.t('post_detail.link_orphan'),
                        style: const TextStyle(fontSize: 12.5),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
        ],

        PostDetailInfo(
          post: post,
          showDescription: !isReading,
          availableTags: _availableTags,
          onPostUpdated: (updated) {
            setState(() => _post = updated);
            PostDetailPage.detailCache[post.id] = updated;
            AppScope.maybeOf(context)?.notifyDataChanged();
          },
        ),

        if (!isReading) ...[
          const SizedBox(height: 20),
          Container(height: 0.7, color: separator),
          const SizedBox(height: 16),
          NotesPanel(targetType: 'post', targetId: post.id),
        ],
      ],
    );
  }
}

/// The left pane while a post with media waits for its context to decide
/// its layout.
class _LayoutPending extends StatelessWidget {
  const _LayoutPending();

  @override
  Widget build(BuildContext context) {
    return const Center(
      child: SizedBox(
        width: 22,
        height: 22,
        child: CircularProgressIndicator(strokeWidth: 2),
      ),
    );
  }
}

/// Pins a fixed-height bar at the top of a [NestedScrollView].
class _PinnedBarDelegate extends SliverPersistentHeaderDelegate {
  final double height;
  final Widget child;

  const _PinnedBarDelegate({required this.height, required this.child});

  @override
  double get minExtent => height;

  @override
  double get maxExtent => height;

  @override
  Widget build(
    BuildContext context,
    double shrinkOffset,
    bool overlapsContent,
  ) => child;

  @override
  bool shouldRebuild(_PinnedBarDelegate oldDelegate) => true;
}

class _StagePillButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onPressed;

  const _StagePillButton({required this.icon, required this.onPressed});

  @override
  Widget build(BuildContext context) {
    return ClipOval(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
        child: Container(
          width: 38,
          height: 38,
          decoration: BoxDecoration(
            color: Colors.black.withValues(alpha: 0.5),
            shape: BoxShape.circle,
            border: Border.all(color: Colors.white.withValues(alpha: 0.16)),
          ),
          child: IconButton(
            padding: EdgeInsets.zero,
            onPressed: onPressed,
            icon: Icon(icon, color: Colors.white, size: 18),
          ),
        ),
      ),
    );
  }
}

class _OrphanMediaPickerSheet extends StatefulWidget {
  final String libraryId;
  final ScrollController scrollController;
  final Future<void> Function(List<String> ids) onAttach;

  const _OrphanMediaPickerSheet({
    required this.libraryId,
    required this.scrollController,
    required this.onAttach,
  });

  @override
  State<_OrphanMediaPickerSheet> createState() =>
      _OrphanMediaPickerSheetState();
}

class _OrphanMediaPickerSheetState extends State<_OrphanMediaPickerSheet> {
  final ApiService _api = ApiService();
  List<MediaListItem> _orphans = const [];
  final Set<String> _selectedIds = {};
  bool _isLoading = true;
  bool _isAttaching = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _isLoading = true);
    try {
      final result = await _api.fetchMediaList(
        widget.libraryId,
        hasNoPost: true,
        count: 100,
      );
      if (mounted) {
        setState(() {
          _orphans = result.list;
          _isLoading = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _attach() async {
    if (_selectedIds.isEmpty || _isAttaching) return;
    setState(() => _isAttaching = true);
    await widget.onAttach(_selectedIds.toList());
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
          child: Row(
            children: [
              TextButton(
                onPressed: _isAttaching
                    ? null
                    : () => Navigator.of(context).pop(),
                child: Text(l10n.t('common.cancel')),
              ),
              Expanded(
                child: Text(
                  l10n.t('post_detail.link_orphan'),
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              FilledButton(
                onPressed: (_selectedIds.isEmpty || _isAttaching)
                    ? null
                    : _attach,
                child: _isAttaching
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
          child: _isLoading
              ? const Center(
                  child: SizedBox(
                    width: 24,
                    height: 24,
                    child: CircularProgressIndicator(strokeWidth: 2.2),
                  ),
                )
              : _orphans.isEmpty
              ? Center(
                  child: Text(
                    trFallback(
                      context,
                      'post_detail.no_orphan',
                      'No unattached media found.',
                      '暂无未关联帖子的媒体。',
                    ),
                    style: TextStyle(fontSize: 13.5, color: secondary),
                  ),
                )
              : ListView.builder(
                  controller: widget.scrollController,
                  padding: const EdgeInsets.all(16),
                  itemCount: _orphans.length,
                  itemBuilder: (context, idx) {
                    final item = _orphans[idx];
                    final checked = _selectedIds.contains(item.id);
                    final thumb = item.previews.thumbnail?.url;
                    return Card.outlined(
                      margin: const EdgeInsets.only(bottom: 8),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                        side: BorderSide(
                          color: checked
                              ? AppColors.primary(context)
                              : AppColors.separator(
                                  context,
                                ).withValues(alpha: 0.6),
                        ),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        onTap: () {
                          setState(() {
                            if (checked) {
                              _selectedIds.remove(item.id);
                            } else {
                              _selectedIds.add(item.id);
                            }
                          });
                        },
                        child: Padding(
                          padding: const EdgeInsets.all(10),
                          child: Row(
                            children: [
                              Checkbox(
                                value: checked,
                                onChanged: (val) {
                                  setState(() {
                                    if (val == true) {
                                      _selectedIds.add(item.id);
                                    } else {
                                      _selectedIds.remove(item.id);
                                    }
                                  });
                                },
                              ),
                              const SizedBox(width: 8),
                              ClipRRect(
                                borderRadius: BorderRadius.circular(6),
                                child: Container(
                                  width: 44,
                                  height: 44,
                                  color: AppColors.fill(context),
                                  child: thumb != null
                                      ? Image.network(
                                          _api.resolveUrl(thumb),
                                          headers: _api.authHeaders,
                                          fit: BoxFit.cover,
                                          errorBuilder: (_, _, _) => Icon(
                                            LucideIcons.image,
                                            size: 16,
                                            color: secondary,
                                          ),
                                        )
                                      : Icon(
                                          LucideIcons.image,
                                          size: 16,
                                          color: secondary,
                                        ),
                                ),
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  (item.title != null && item.title!.isNotEmpty)
                                      ? item.title!
                                      : l10n.t('media.untitled'),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w500,
                                    color: AppColors.label(context),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Text(
                                l10n.mediaType(item.type),
                                style: TextStyle(
                                  fontSize: 11,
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
      ],
    );
  }
}
