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
import '../widgets/media_inspector.dart';
import '../widgets/post_detail_info.dart';
import '../widgets/post_media_browser.dart';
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
  final TransformationController _zoomController = TransformationController();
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
  bool _isMediaOnly = false;
  bool _initialOpenFiles = false;

  double _zoomLevel = 1.0;
  int _quarterTurns = 0;
  bool _isDownloading = false;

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
    _zoomController.dispose();
    _pageController.dispose();
    super.dispose();
  }

  Future<void> _refreshAll() async {
    await Future.wait([
      _loadPostDetail(),
      _loadMediaPage(resetEdge: false),
      _loadTags(),
    ]);
  }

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
        _mediaTotalPages = pageResult.totalPages > 0 ? pageResult.totalPages : 1;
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

  void _resetZoomRotate() {
    _zoomController.value = Matrix4.identity();
    _zoomLevel = 1.0;
    _quarterTurns = 0;
  }

  void _selectMedia(String mediaId) {
    final idx = _mediaList.indexWhere((m) => m.id == mediaId);
    if (idx < 0) return;
    setState(() {
      _activeMediaId = mediaId;
      _currentIndex = idx;
      _resetZoomRotate();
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

  void _applyZoom(double targetZoom) {
    final clamped = targetZoom.clamp(0.5, 5.0);
    setState(() {
      _zoomLevel = clamped;
      _zoomController.value = Matrix4.diagonal3Values(clamped, clamped, 1.0);
    });
  }

  Future<void> _downloadCurrentMedia() async {
    final media = _currentMedia;
    if (media == null || _isDownloading) return;

    final original = media.originals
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

  Future<void> _openOriginal() async {
    final media = _currentMedia;
    if (media == null) return;
    final url = media.url ?? media.originals.firstOrNull?.url;
    if (url == null || url.isEmpty) return;
    final uri = Uri.tryParse(_api.resolveUrl(url));
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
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
      if (_isMediaOnly) {
        setState(() => _isMediaOnly = false);
      } else if (_focus == 'media') {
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

    if (key == LogicalKeyboardKey.keyI && !_isMediaOnly && _currentMedia != null) {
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
      if (_isMediaOnly || _focus == 'media') {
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
    if (mounted) AppToast.success(context, context.l10n.t('common.link_copied'));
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
            leadingIcon: Icon(
              _isMediaOnly ? LucideIcons.minimize2 : LucideIcons.maximize2,
              size: 16,
            ),
            onPressed: () => setState(() => _isMediaOnly = !_isMediaOnly),
            child: Text(
              _isMediaOnly
                  ? trFallback(
                      context,
                      'post_detail.exit_fullscreen',
                      'Exit Fullscreen',
                      '退出全屏',
                    )
                  : trFallback(
                      context,
                      'post_detail.fullscreen',
                      'Fullscreen Stage',
                      '全屏查看媒体',
                    ),
            ),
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
        icon: const Icon(LucideIcons.ellipsis, size: 18),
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
        appBar: (_isMediaOnly || isWide)
            ? null
            : AppBar(
                leading: const BackButton(),
                title: _post != null
                    ? Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _post!.title.isNotEmpty
                                ? _post!.title
                                : l10n.t('post.untitled'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          if (_post!.authorName != null)
                            Text(
                              '${_post!.authorName} · ${l10n.platform(_post!.source)}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.normal,
                                color: AppColors.secondaryLabel(context),
                              ),
                            ),
                        ],
                      )
                    : Text(l10n.t('common.post_collections')),
                actions: [
                  if (hasMedia)
                    IconButton(
                      onPressed: () => setState(() => _isMediaOnly = true),
                      icon: const Icon(LucideIcons.maximize2, size: 17),
                    ),
                  _buildHeaderMenuButton(context),
                ],
                bottom: PreferredSize(
                  preferredSize: const Size.fromHeight(1),
                  child: Container(
                    height: 0.5,
                    color: AppColors.separator(context).withValues(alpha: 0.6),
                  ),
                ),
              ),
        body: SafeArea(
          top: _isMediaOnly || isWide,
          bottom: false,
          child: Column(
            children: [
              if (isWide && !_isMediaOnly)
                _buildDesktopTopBar(context, hasMedia),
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

  Widget _buildDesktopTopBar(BuildContext context, bool hasMedia) {
    final l10n = context.l10n;
    final separator = AppColors.separator(context).withValues(alpha: 0.6);
    final secondary = AppColors.secondaryLabel(context);
    final post = _post;

    return Container(
      height: AppLayout.topBarHeight,
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(
        color: AppColors.background(context),
        border: Border(bottom: BorderSide(color: separator, width: 0.5)),
      ),
      child: Row(
        children: [
          const BackButton(),
          const SizedBox(width: 4),
          if (post != null) ...[
            ClipOval(
              child: Container(
                width: 28,
                height: 28,
                color: AppColors.fill(context),
                child: (post.authorAvatarUrl != null &&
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
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                    ),
                  ),
                  if (post.authorName != null || post.source != null)
                    Text(
                      [
                        if (post.authorName != null) post.authorName!,
                        l10n.platform(post.source),
                      ].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 11.5, color: secondary),
                    ),
                ],
              ),
            ),
          ] else
            Expanded(
              child: Text(
                l10n.t('common.post_collections'),
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
            ),
          IconButton(
            onPressed: _copyLink,
            tooltip: l10n.t('common.copy_link'),
            icon: Icon(LucideIcons.link, size: 16, color: secondary),
          ),
          if (hasMedia)
            IconButton(
              onPressed: () => setState(() => _isMediaOnly = true),
              icon: Icon(LucideIcons.maximize2, size: 16, color: secondary),
            ),
          _buildHeaderMenuButton(context),
        ],
      ),
    );
  }

  Widget _buildBody(BuildContext context, bool isWide, bool hasMedia) {
    final post = _post!;

    if (_isMediaOnly && hasMedia) {
      return _buildMediaStage(context, isWide: isWide);
    }

    if (isWide) {
      if (!hasMedia) {
        return Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 700),
            child: _buildInspectorPanel(context, post),
          ),
        );
      }

      return Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(child: _buildMediaStage(context, isWide: true)),
          const VerticalDivider(width: 1),
          SizedBox(
            width: 410,
            child: _buildInspectorPanel(context, post),
          ),
        ],
      );
    }

    // Mobile stacked view
    final stageHeight =
        (MediaQuery.sizeOf(context).height * 0.40).clamp(240.0, 380.0);
    return Column(
      children: [
        if (hasMedia) ...[
          SizedBox(
            height: stageHeight,
            child: _buildMediaStage(context, isWide: false),
          ),
          Container(
            height: 0.5,
            color: AppColors.separator(context).withValues(alpha: 0.6),
          ),
        ],
        Expanded(child: _buildInspectorPanel(context, post)),
      ],
    );
  }

  Widget _buildMediaStage(BuildContext context, {required bool isWide}) {
    final l10n = context.l10n;
    final media = _currentMedia;
    final isZoomable =
        media != null && (media.type == 'IMAGE' || media.type == 'LIVE_PHOTO');
    final hasOriginalUrl =
        media?.url != null || (media?.originals.isNotEmpty ?? false);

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
                  _resetZoomRotate();
                });
              },
              itemBuilder: (context, idx) {
                final item = _mediaList[idx];
                return _buildStageSlide(context, item, idx);
              },
            ),

          // Top bar inside stage
          Positioned(
            top: 10,
            left: 12,
            right: 12,
            child: Row(
              children: [
                if (_isMediaOnly) ...[
                  _StagePillButton(
                    icon: LucideIcons.minimize2,
                    onPressed: () => setState(() => _isMediaOnly = false),
                  ),
                  const SizedBox(width: 8),
                  if (media != null)
                    Flexible(
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 7,
                        ),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.55),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(
                          '${media.title.isNotEmpty ? media.title : l10n.t('post_detail.media_item', {'number': media.position + 1})} · ${l10n.mediaType(media.type)}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 12,
                            fontWeight: FontWeight.w500,
                            decoration: TextDecoration.none,
                          ),
                        ),
                      ),
                    ),
                ],
                const Spacer(),
                if (_mediaTotal > 1 || hasOriginalUrl)
                  ClipRRect(
                    borderRadius: BorderRadius.circular(999),
                    child: BackdropFilter(
                      filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 6,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.55),
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(
                            color: Colors.white.withValues(alpha: 0.14),
                          ),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (_mediaTotal > 1)
                              Padding(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 8,
                                ),
                                child: Text(
                                  '${(media?.position ?? _currentIndex) + 1} / $_mediaTotal',
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    fontFeatures: [
                                      FontFeature.tabularFigures(),
                                    ],
                                    decoration: TextDecoration.none,
                                  ),
                                ),
                              ),
                            if (hasOriginalUrl) ...[
                              IconButton(
                                padding: const EdgeInsets.all(6),
                                constraints: const BoxConstraints.tightFor(
                                  width: 28,
                                  height: 28,
                                ),
                                onPressed: _openOriginal,
                                icon: const Icon(
                                  LucideIcons.externalLink,
                                  color: Colors.white,
                                  size: 15,
                                ),
                              ),
                              _isDownloading
                                  ? const Padding(
                                      padding: EdgeInsets.all(6),
                                      child: SizedBox(
                                        width: 14,
                                        height: 14,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                          color: Colors.white,
                                        ),
                                      ),
                                    )
                                  : IconButton(
                                      padding: const EdgeInsets.all(6),
                                      constraints:
                                          const BoxConstraints.tightFor(
                                        width: 28,
                                        height: 28,
                                      ),
                                      onPressed: _downloadCurrentMedia,
                                      icon: const Icon(
                                        LucideIcons.download,
                                        color: Colors.white,
                                        size: 15,
                                      ),
                                    ),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),

          // Left / Right nav arrows
          if (_mediaTotal > 1) ...[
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

          // Bottom Zoom & Rotate toolbar for zoomable media
          if (isZoomable)
            Positioned(
              bottom: 14,
              left: 0,
              right: 0,
              child: Center(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(999),
                  child: BackdropFilter(
                    filter: ImageFilter.blur(sigmaX: 12, sigmaY: 12),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.62),
                        borderRadius: BorderRadius.circular(999),
                        border: Border.all(
                          color: Colors.white.withValues(alpha: 0.14),
                        ),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          IconButton(
                            padding: const EdgeInsets.all(6),
                            constraints: const BoxConstraints.tightFor(
                              width: 30,
                              height: 30,
                            ),
                            onPressed: () => _applyZoom(_zoomLevel / 1.25),
                            icon: const Icon(
                              LucideIcons.zoomOut,
                              color: Colors.white,
                              size: 16,
                            ),
                          ),
                          TextButton(
                            style: TextButton.styleFrom(
                              minimumSize: const Size(48, 30),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                              ),
                              foregroundColor: Colors.white,
                            ),
                            onPressed: () => _applyZoom(1.0),
                            child: Text(
                              '${(_zoomLevel * 100).round()}%',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                fontFeatures: [FontFeature.tabularFigures()],
                              ),
                            ),
                          ),
                          IconButton(
                            padding: const EdgeInsets.all(6),
                            constraints: const BoxConstraints.tightFor(
                              width: 30,
                              height: 30,
                            ),
                            onPressed: () => _applyZoom(_zoomLevel * 1.25),
                            icon: const Icon(
                              LucideIcons.zoomIn,
                              color: Colors.white,
                              size: 16,
                            ),
                          ),
                          Container(
                            width: 1,
                            height: 16,
                            margin: const EdgeInsets.symmetric(horizontal: 4),
                            color: Colors.white.withValues(alpha: 0.2),
                          ),
                          IconButton(
                            padding: const EdgeInsets.all(6),
                            constraints: const BoxConstraints.tightFor(
                              width: 30,
                              height: 30,
                            ),
                            onPressed: () {
                              setState(() {
                                _quarterTurns = (_quarterTurns + 1) % 4;
                              });
                            },
                            icon: const Icon(
                              LucideIcons.rotateCw,
                              color: Colors.white,
                              size: 16,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildStageSlide(BuildContext context, Media item, int idx) {
    final posterUrl = item.previews.poster?.url;
    final placeholderUrl =
        (idx == 0 && widget.initialPreviewUrl != null)
            ? widget.initialPreviewUrl
            : posterUrl;

    if (item.type == 'VIDEO' && item.playback != null) {
      return PremiumVideoPlayer(
        posterUrl: posterUrl,
        autoPlay: idx == _currentIndex,
        playback: item.playback!,
        borderRadius: BorderRadius.zero,
        onFullscreen: () => setState(() => _isMediaOnly = !_isMediaOnly),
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
            border: Border.all(
              color: Colors.white.withValues(alpha: 0.12),
            ),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 60,
                height: 60,
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.error.withValues(alpha: 0.18),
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
        onDoubleTap: () {
          Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => MediaLightbox(
                mediaList: _mediaList,
                initialIndex: idx,
                stackedMode: true,
                postId: widget.postId,
              ),
            ),
          );
        },
        child: InteractiveViewer(
          transformationController:
              idx == _currentIndex ? _zoomController : null,
          minScale: 0.5,
          maxScale: 5.0,
          child: RotatedBox(
            quarterTurns: idx == _currentIndex ? _quarterTurns : 0,
            child: PremiumLivePhotoPlayer(
              imageUrl: imageSource,
              videoUrl: item.playback?.directUrl,
              fit: BoxFit.contain,
            ),
          ),
        ),
      );
    }

    if (imageSource != null) {
      final image = InteractiveViewer(
        transformationController: idx == _currentIndex ? _zoomController : null,
        minScale: 0.5,
        maxScale: 5.0,
        child: RotatedBox(
          quarterTurns: idx == _currentIndex ? _quarterTurns : 0,
          child: PremiumImage(
            imageUrl: imageSource,
            placeholderUrl: placeholderUrl,
            fit: BoxFit.contain,
            filterQuality: FilterQuality.high,
          ),
        ),
      );

      final wrapped = GestureDetector(
        onTap: () {
          Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => MediaLightbox(
                mediaList: _mediaList,
                initialIndex: idx,
                stackedMode: true,
                postId: widget.postId,
              ),
            ),
          );
        },
        child: image,
      );

      if (idx == 0) {
        return Hero(
          tag: 'post_media_${widget.postId}_0',
          child: wrapped,
        );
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
    final l10n = context.l10n;
    final currentMedia = _currentMedia;
    final separator = AppColors.separator(context).withValues(alpha: 0.45);

    return Column(
      children: [
        if (currentMedia != null)
          Container(
            height: 48.0,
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
                        Text(
                          '${l10n.t('post_detail.focus_media')} '
                          '${_mediaTotal > 0 ? '${currentMedia.position + 1}/$_mediaTotal' : ''}',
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
          ),

        Expanded(
          child: (_focus == 'media' && currentMedia != null)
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
              : _buildPostFocusBody(context, post),
        ),
      ],
    );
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

    return ListView(
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 18),
      children: [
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
                l10n.t('common.media_assets'),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: secondary,
                ),
              ),
              const SizedBox(width: 6),
              Text(
                '${(_currentMedia?.position ?? _currentIndex) + 1}/$_mediaTotal',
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
                                        : Colors.black.withValues(alpha: 0.08),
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
                                                errorBuilder: (_, _, _) => Icon(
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
                                        child: RatingBadge(rating: item.rating),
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
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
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
          availableTags: _availableTags,
          onPostUpdated: (updated) {
            setState(() => _post = updated);
            PostDetailPage.detailCache[post.id] = updated;
            AppScope.maybeOf(context)?.notifyDataChanged();
          },
        ),

        const SizedBox(height: 20),
        Container(height: 0.7, color: separator),
        const SizedBox(height: 16),

        NotesPanel(targetType: 'post', targetId: post.id),
      ],
    );
  }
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
            border: Border.all(
              color: Colors.white.withValues(alpha: 0.16),
            ),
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
                onPressed: _isAttaching ? null : () => Navigator.of(context).pop(),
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
                onPressed:
                    (_selectedIds.isEmpty || _isAttaching) ? null : _attach,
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
                                  : AppColors.separator(context)
                                      .withValues(alpha: 0.6),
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
                                      (item.title != null &&
                                              item.title!.isNotEmpty)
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
