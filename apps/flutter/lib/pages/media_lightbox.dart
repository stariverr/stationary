import 'dart:ui';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:gal/gal.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:photo_view/photo_view.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../services/media_decoder.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/media_inspector.dart';
import '../widgets/premium_live_photo_player.dart';
import '../widgets/premium_video_player.dart';
import '../widgets/shared_components.dart';

class MediaLightbox extends StatefulWidget {
  final List<Media> mediaList;
  final int initialIndex;
  final bool stackedMode;
  final String? postId;
  final Map<String, MatchedDetails>? matchedDetailsById;
  final ValueChanged<String>? onSearchTerm;

  const MediaLightbox({
    super.key,
    required this.mediaList,
    required this.initialIndex,
    this.stackedMode = false,
    this.postId,
    this.matchedDetailsById,
    this.onSearchTerm,
  });

  @override
  State<MediaLightbox> createState() => _MediaLightboxState();
}

class _MediaLightboxState extends State<MediaLightbox> {
  final ApiService _api = ApiService();
  final FocusNode _focusNode = FocusNode();
  late PageController _pageController;
  late List<Media> _items;
  late int _currentIndex;
  bool _isSaving = false;
  bool _showOverlays = true;
  bool _isSidebarOpen = false;
  bool _loadingSiblings = false;
  final Map<int, PhotoViewController> _photoViewControllers = {};
  final Map<int, int> _quarterTurns = {};

  @override
  void initState() {
    super.initState();
    _items = List<Media>.from(widget.mediaList);
    _currentIndex = _items.isEmpty
        ? 0
        : widget.initialIndex.clamp(0, _items.length - 1);
    _pageController = PageController(initialPage: _currentIndex);
    _updateSystemUI();

    if (widget.stackedMode &&
        widget.postId != null &&
        widget.postId!.isNotEmpty) {
      _loadPostSiblings();
    }
  }

  Future<void> _loadPostSiblings() async {
    final targetId = _items.isNotEmpty ? _items[_currentIndex].id : null;
    setState(() => _loadingSiblings = true);
    try {
      final siblings = await _api.fetchPostMedia(widget.postId!, limit: 100);
      if (!mounted || siblings.isEmpty) return;
      final idx = targetId != null
          ? siblings.indexWhere((m) => m.id == targetId)
          : 0;
      final resolvedIndex = idx >= 0 ? idx : 0;
      setState(() {
        _items = siblings;
        _currentIndex = resolvedIndex;
        _loadingSiblings = false;
      });
      if (_pageController.hasClients) {
        _pageController.jumpToPage(resolvedIndex);
      }
    } catch (_) {
      if (mounted) setState(() => _loadingSiblings = false);
    }
  }

  PhotoViewController _getControllerForIndex(int index) {
    return _photoViewControllers.putIfAbsent(
      index,
      () => PhotoViewController(),
    );
  }

  void _updateSystemUI() {
    if (_showOverlays) {
      SystemChrome.setEnabledSystemUIMode(
        SystemUiMode.manual,
        overlays: SystemUiOverlay.values,
      );
    } else {
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    }
  }

  @override
  void dispose() {
    _focusNode.dispose();
    _pageController.dispose();
    for (final controller in _photoViewControllers.values) {
      controller.dispose();
    }
    _photoViewControllers.clear();
    SystemChrome.setEnabledSystemUIMode(
      SystemUiMode.manual,
      overlays: SystemUiOverlay.values,
    );
    super.dispose();
  }

  Media? get _currentMedia =>
      (_currentIndex >= 0 && _currentIndex < _items.length)
          ? _items[_currentIndex]
          : null;

  void _goToPage(int index) {
    if (index < 0 || index >= _items.length) return;
    if (_pageController.hasClients) {
      _pageController.animateToPage(
        index,
        duration: const Duration(milliseconds: 280),
        curve: Curves.easeInOut,
      );
    } else {
      setState(() => _currentIndex = index);
    }
  }

  Future<void> _saveCurrentMedia() async {
    final media = _currentMedia;
    if (media == null) return;
    final url = media.url ?? media.previews.largest?.url;
    if (url == null || url.isEmpty) return;

    if (media.type == 'IMAGE' || media.type == 'LIVE_PHOTO') {
      setState(() => _isSaving = true);
      try {
        final isJxl = MediaDecoder.isJxl(url);
        final isHeic = MediaDecoder.isHeic(url);
        final rawBytes = await MediaDecoder.fetchBytes(url);
        Uint8List finalBytes = rawBytes;
        if (isJxl) {
          finalBytes = await MediaDecoder.decodeJxl(rawBytes);
        } else if (isHeic) {
          finalBytes = await MediaDecoder.decodeHeic(rawBytes);
        }
        await Gal.putImageBytes(finalBytes);
        if (mounted) {
          AppToast.success(context, context.l10n.t('media.saved_to_gallery'));
        }
      } catch (e) {
        if (mounted) AppToast.error(context, e.toString());
      } finally {
        if (mounted) setState(() => _isSaving = false);
      }
      return;
    }

    final uri = Uri.tryParse(_api.resolveUrl(url));
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  Future<void> _rateCurrentMedia(int? rating) async {
    final media = _currentMedia;
    if (media == null) return;
    final nextRating = media.rating == rating ? null : rating;
    try {
      final saved = nextRating == null
          ? await _api.deleteMediaRating(media.id)
          : await _api.setMediaRating(media.id, nextRating);
      if (!mounted) return;
      setState(() {
        _items[_currentIndex] = media.copyWith(
          rating: saved,
          clearRating: saved == null,
        );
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
      Navigator.of(context).pop();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowLeft) {
      if (_currentIndex > 0) _goToPage(_currentIndex - 1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowRight) {
      if (_currentIndex < _items.length - 1) _goToPage(_currentIndex + 1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.keyI) {
      _toggleInspector();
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
      _rateCurrentMedia(digitMap[key]);
      return KeyEventResult.handled;
    }

    return KeyEventResult.ignored;
  }

  void _toggleInspector() {
    final isWide = MediaQuery.sizeOf(context).width >= 768;
    if (isWide) {
      setState(() => _isSidebarOpen = !_isSidebarOpen);
    } else {
      _openMobileInspectorSheet();
    }
  }

  Future<void> _openMobileInspectorSheet() async {
    final media = _currentMedia;
    if (media == null) return;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetCtx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.85,
        minChildSize: 0.5,
        maxChildSize: 0.95,
        builder: (ctx, scrollController) => Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 0, 12, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      ctx.l10n.t('media.details'),
                      style: Theme.of(ctx).textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: () => Navigator.of(sheetCtx).pop(),
                    child: Text(ctx.l10n.t('common.done')),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Expanded(
              child: MediaInspector(
                mediaId: media.id,
                matchedDetails: widget.matchedDetailsById?[media.id],
                showPost: true,
                scrollController: scrollController,
                onChanged: () {
                  AppScope.maybeOf(context)?.notifyDataChanged();
                  if (widget.stackedMode && widget.postId != null) {
                    _loadPostSiblings();
                  }
                },
                onTrashed: () {
                  Navigator.of(sheetCtx).pop();
                  AppScope.maybeOf(context)?.notifyDataChanged();
                  if (mounted) Navigator.of(context).pop();
                },
                onSearch: (term) {
                  Navigator.of(sheetCtx).pop();
                  Navigator.of(context).pop();
                  if (widget.onSearchTerm != null) {
                    widget.onSearchTerm!(term);
                  } else {
                    AppScope.maybeOf(context)?.openMediaSearch(keyword: term);
                  }
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isWide = MediaQuery.sizeOf(context).width >= 768;
    final media = _currentMedia;
    final isZoomableImage =
        media != null && media.type != 'VIDEO' && media.type != 'AUDIO' && media.type != 'PDF';
    final hasBottomFilmstrip = widget.stackedMode && _items.length > 1;

    final darkTheme = buildMaterialTheme(AppThemeMode.dark, Brightness.dark);
    final accentBlue = darkTheme.colorScheme.tertiary;

    return Theme(
      data: darkTheme,
      child: Focus(
        focusNode: _focusNode,
        autofocus: true,
        onKeyEvent: _handleKeyEvent,
        child: Scaffold(
          backgroundColor: const Color(0xFF0B0B0D),
          body: SafeArea(
            child: Row(
              children: [
                // Stage Area
                Expanded(
                  child: Stack(
                    children: [
                      Positioned.fill(
                        child: _items.isEmpty
                            ? const Center(
                                child: Text(
                                  'No media',
                                  style: TextStyle(color: Colors.white),
                                ),
                              )
                            : PageView.builder(
                                controller: _pageController,
                                itemCount: _items.length,
                                onPageChanged: (index) {
                                  setState(() {
                                    _currentIndex = index;
                                    _showOverlays = true;
                                  });
                                  _updateSystemUI();
                                },
                                itemBuilder: (context, index) {
                                  final item = _items[index];
                                  return _buildStageItem(context, item, index);
                                },
                              ),
                      ),

                      // Top Action Bar (Frosted HUD)
                      AnimatedPositioned(
                        duration: const Duration(milliseconds: 240),
                        curve: Curves.easeOut,
                        top: _showOverlays ? 10 : -80,
                        left: 12,
                        right: 12,
                        child: AnimatedOpacity(
                          duration: const Duration(milliseconds: 240),
                          opacity: _showOverlays ? 1.0 : 0.0,
                          child: IgnorePointer(
                            ignoring: !_showOverlays,
                            child: ClipRRect(
                              borderRadius: BorderRadius.circular(14),
                              child: BackdropFilter(
                                filter: ImageFilter.blur(
                                  sigmaX: 14,
                                  sigmaY: 14,
                                ),
                                child: Container(
                                  height: 46,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 6,
                                  ),
                                  decoration: BoxDecoration(
                                    color: const Color(0x99141418),
                                    borderRadius: BorderRadius.circular(14),
                                    border: Border.all(
                                      color: Colors.white.withValues(
                                        alpha: 0.14,
                                      ),
                                      width: 0.5,
                                    ),
                                  ),
                                  child: Row(
                                    children: [
                                      IconButton(
                                        padding: const EdgeInsets.all(6),
                                        constraints: const BoxConstraints.tightFor(
                                          width: 34,
                                          height: 34,
                                        ),
                                        onPressed: () =>
                                            Navigator.of(context).pop(),
                                        icon: const Icon(
                                          LucideIcons.x,
                                          color: Colors.white,
                                          size: 18,
                                        ),
                                      ),
                                      const SizedBox(width: 6),
                                      if (_items.length > 1)
                                        Text(
                                          '${_currentIndex + 1} / ${_items.length}',
                                          style: const TextStyle(
                                            color: Colors.white,
                                            fontSize: 13.5,
                                            fontWeight: FontWeight.w600,
                                            fontFeatures: [
                                              FontFeature.tabularFigures(),
                                            ],
                                            decoration: TextDecoration.none,
                                          ),
                                        ),
                                      if (_loadingSiblings) ...[
                                        const SizedBox(width: 10),
                                        const SizedBox(
                                          width: 15,
                                          height: 15,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                            color: Colors.white,
                                          ),
                                        ),
                                      ],
                                      const Spacer(),
                                      if (isZoomableImage)
                                        IconButton(
                                          padding: const EdgeInsets.all(6),
                                          constraints:
                                              const BoxConstraints.tightFor(
                                            width: 34,
                                            height: 34,
                                          ),
                                          onPressed: () {
                                            setState(() {
                                              _quarterTurns[_currentIndex] =
                                                  ((_quarterTurns[
                                                                  _currentIndex] ??
                                                              0) +
                                                          1) %
                                                      4;
                                            });
                                          },
                                          icon: const Icon(
                                            LucideIcons.rotateCw,
                                            color: Colors.white,
                                            size: 17,
                                          ),
                                        ),
                                      if (media != null &&
                                          (media.url != null ||
                                              media.previews.largest != null))
                                        _isSaving
                                            ? const Padding(
                                                padding: EdgeInsets.symmetric(
                                                  horizontal: 10,
                                                ),
                                                child: SizedBox(
                                                  width: 16,
                                                  height: 16,
                                                  child:
                                                      CircularProgressIndicator(
                                                    strokeWidth: 2,
                                                    color: Colors.white,
                                                  ),
                                                ),
                                              )
                                            : IconButton(
                                                padding:
                                                    const EdgeInsets.all(6),
                                                constraints:
                                                    const BoxConstraints.tightFor(
                                                  width: 34,
                                                  height: 34,
                                                ),
                                                onPressed: _saveCurrentMedia,
                                                icon: const Icon(
                                                  LucideIcons.download,
                                                  color: Colors.white,
                                                  size: 17,
                                                ),
                                              ),
                                      IconButton(
                                        padding: const EdgeInsets.all(6),
                                        constraints:
                                            const BoxConstraints.tightFor(
                                          width: 34,
                                          height: 34,
                                        ),
                                        onPressed: _toggleInspector,
                                        icon: Icon(
                                          LucideIcons.info,
                                          color: (isWide && _isSidebarOpen)
                                              ? accentBlue
                                              : Colors.white,
                                          size: 18,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),

                      // Left / Right Arrows
                      if (_showOverlays &&
                          _items.length > 1 &&
                          _currentIndex > 0)
                        Positioned(
                          left: 14,
                          top: 0,
                          bottom: 0,
                          child: Center(
                            child: _NavArrowButton(
                              icon: LucideIcons.chevronLeft,
                              onPressed: () => _goToPage(_currentIndex - 1),
                            ),
                          ),
                        ),
                      if (_showOverlays &&
                          _items.length > 1 &&
                          _currentIndex < _items.length - 1)
                        Positioned(
                          right: 14,
                          top: 0,
                          bottom: 0,
                          child: Center(
                            child: _NavArrowButton(
                              icon: LucideIcons.chevronRight,
                              onPressed: () => _goToPage(_currentIndex + 1),
                            ),
                          ),
                        ),

                      // Image Zoom Toolbar (Bottom Right when zoomable)
                      if (isZoomableImage && _showOverlays)
                        Positioned(
                          right: 14,
                          bottom: hasBottomFilmstrip ? 90 : 28,
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(20),
                            child: BackdropFilter(
                              filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                  vertical: 6,
                                  horizontal: 4,
                                ),
                                decoration: BoxDecoration(
                                  color: const Color(0x99141418),
                                  borderRadius: BorderRadius.circular(20),
                                  border: Border.all(
                                    color: Colors.white.withValues(alpha: 0.15),
                                    width: 0.5,
                                  ),
                                ),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    IconButton(
                                      padding: const EdgeInsets.all(6),
                                      constraints:
                                          const BoxConstraints.tightFor(
                                        width: 32,
                                        height: 32,
                                      ),
                                      onPressed: () {
                                        final c = _getControllerForIndex(
                                          _currentIndex,
                                        );
                                        final cur = c.scale ?? 1.0;
                                        c.scale = (cur * 1.4).clamp(0.2, 8.0);
                                      },
                                      icon: const Icon(
                                        LucideIcons.zoomIn,
                                        color: Colors.white,
                                        size: 18,
                                      ),
                                    ),
                                    IconButton(
                                      padding: const EdgeInsets.all(6),
                                      constraints:
                                          const BoxConstraints.tightFor(
                                        width: 32,
                                        height: 32,
                                      ),
                                      onPressed: () {
                                        final c = _getControllerForIndex(
                                          _currentIndex,
                                        );
                                        final cur = c.scale ?? 1.0;
                                        c.scale = (cur / 1.4).clamp(0.2, 8.0);
                                      },
                                      icon: const Icon(
                                        LucideIcons.zoomOut,
                                        color: Colors.white,
                                        size: 18,
                                      ),
                                    ),
                                    IconButton(
                                      padding: const EdgeInsets.all(6),
                                      constraints:
                                          const BoxConstraints.tightFor(
                                        width: 32,
                                        height: 32,
                                      ),
                                      onPressed: () {
                                        final c = _getControllerForIndex(
                                          _currentIndex,
                                        );
                                        c.scale = null;
                                        c.position = Offset.zero;
                                        setState(() {
                                          _quarterTurns[_currentIndex] = 0;
                                        });
                                      },
                                      icon: const Icon(
                                        LucideIcons.refreshCw,
                                        color: Colors.white,
                                        size: 15,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),

                      // Stacked Mode Bottom Filmstrip
                      if (hasBottomFilmstrip && _showOverlays)
                        Positioned(
                          left: 0,
                          right: 0,
                          bottom: 16,
                          child: Center(
                            child: ClipRRect(
                              borderRadius: BorderRadius.circular(14),
                              child: BackdropFilter(
                                filter: ImageFilter.blur(
                                  sigmaX: 12,
                                  sigmaY: 12,
                                ),
                                child: Container(
                                  constraints: BoxConstraints(
                                    maxWidth:
                                        MediaQuery.sizeOf(context).width * 0.78,
                                  ),
                                  height: 64,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 8,
                                  ),
                                  decoration: BoxDecoration(
                                    color: const Color(0x99141418),
                                    borderRadius: BorderRadius.circular(14),
                                    border: Border.all(
                                      color: Colors.white.withValues(
                                        alpha: 0.15,
                                      ),
                                      width: 0.5,
                                    ),
                                  ),
                                  child: ListView.separated(
                                    scrollDirection: Axis.horizontal,
                                    shrinkWrap: true,
                                    itemCount: _items.length,
                                    separatorBuilder: (_, _) =>
                                        const SizedBox(width: 8),
                                    itemBuilder: (context, idx) {
                                      final item = _items[idx];
                                      final selected = idx == _currentIndex;
                                      final thumb =
                                          item.previews.thumbnail?.url;
                                      return GestureDetector(
                                        onTap: () => _goToPage(idx),
                                        child: Container(
                                          width: 48,
                                          height: 48,
                                          decoration: BoxDecoration(
                                            borderRadius:
                                                BorderRadius.circular(7),
                                            border: Border.all(
                                              color: selected
                                                  ? Colors.white
                                                  : Colors.transparent,
                                              width: 2,
                                            ),
                                          ),
                                          child: ClipRRect(
                                            borderRadius:
                                                BorderRadius.circular(5),
                                            child: Opacity(
                                              opacity: selected ? 1.0 : 0.45,
                                              child: thumb != null
                                                  ? Image.network(
                                                      _api.resolveUrl(thumb),
                                                      headers: _api.authHeaders,
                                                      fit: BoxFit.cover,
                                                      errorBuilder:
                                                          (_, _, _) =>
                                                              const Icon(
                                                                LucideIcons
                                                                    .image,
                                                                size: 16,
                                                                color: Colors
                                                                    .white,
                                                              ),
                                                    )
                                                  : const Icon(
                                                      LucideIcons.image,
                                                      size: 16,
                                                      color: Colors.white,
                                                    ),
                                            ),
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),

                // Desktop Right Inspector Sidebar
                if (isWide && _isSidebarOpen && media != null)
                  Container(
                    width: 380,
                    decoration: BoxDecoration(
                      color: darkTheme.colorScheme.surface,
                      border: Border(
                        left: BorderSide(
                          color: Colors.white.withValues(alpha: 0.14),
                          width: 0.5,
                        ),
                      ),
                    ),
                    child: Column(
                      children: [
                        Container(
                          height: AppLayout.topBarHeight,
                          padding: const EdgeInsets.symmetric(horizontal: 16),
                          decoration: BoxDecoration(
                            color: darkTheme.colorScheme.surfaceContainerLow,
                            border: Border(
                              bottom: BorderSide(
                                color: Colors.white.withValues(alpha: 0.14),
                                width: 0.5,
                              ),
                            ),
                          ),
                          child: Row(
                            children: [
                              Icon(
                                LucideIcons.info,
                                size: 16,
                                color: accentBlue,
                              ),
                              const SizedBox(width: 8),
                              Text(
                                context.l10n.t('media.details'),
                                style: const TextStyle(
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                  color: Colors.white,
                                ),
                              ),
                              const Spacer(),
                              IconButton(
                                padding: const EdgeInsets.all(6),
                                constraints: const BoxConstraints.tightFor(
                                  width: 30,
                                  height: 30,
                                ),
                                onPressed: () =>
                                    setState(() => _isSidebarOpen = false),
                                icon: Icon(
                                  LucideIcons.x,
                                  size: 16,
                                  color: darkTheme.colorScheme.onSurfaceVariant,
                                ),
                              ),
                            ],
                          ),
                        ),
                        Expanded(
                          child: MediaInspector(
                            mediaId: media.id,
                            matchedDetails:
                                widget.matchedDetailsById?[media.id],
                            showPost: true,
                            onChanged: () {
                              AppScope.maybeOf(context)?.notifyDataChanged();
                              if (widget.stackedMode && widget.postId != null) {
                                _loadPostSiblings();
                              }
                            },
                            onTrashed: () {
                              AppScope.maybeOf(context)?.notifyDataChanged();
                              if (mounted) Navigator.of(context).pop();
                            },
                            onSearch: (term) {
                              Navigator.of(context).pop();
                              if (widget.onSearchTerm != null) {
                                widget.onSearchTerm!(term);
                              } else {
                                AppScope.maybeOf(context)
                                    ?.openMediaSearch(keyword: term);
                              }
                            },
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildStageItem(BuildContext context, Media item, int index) {
    final posterUrl = item.previews.poster?.url;
    final imageUrl = item.url ?? item.previews.largest?.url ?? posterUrl;

    if (item.type == 'VIDEO' && item.playback != null) {
      return Center(
        child: PremiumVideoPlayer(
          posterUrl: posterUrl,
          autoPlay: index == _currentIndex,
          playback: item.playback!,
          borderRadius: BorderRadius.zero,
          onFullscreen: () {
            setState(() => _showOverlays = !_showOverlays);
            _updateSystemUI();
          },
          onControlsVisibilityChanged: (visible) {
            setState(() => _showOverlays = visible);
            _updateSystemUI();
          },
        ),
      );
    }

    if (item.type == 'LIVE_PHOTO' && imageUrl != null) {
      return Center(
        child: RotatedBox(
          quarterTurns: _quarterTurns[index] ?? 0,
          child: PremiumLivePhotoPlayer(
            imageUrl: imageUrl,
            videoUrl: item.playback?.directUrl,
            fit: BoxFit.contain,
          ),
        ),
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
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.error.withValues(alpha: 0.18),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  LucideIcons.fileText,
                  size: 28,
                  color: Theme.of(context).colorScheme.error,
                ),
              ),
              const SizedBox(height: 14),
              Text(
                item.title.isNotEmpty
                    ? item.title
                    : context.l10n.mediaType('PDF'),
                textAlign: TextAlign.center,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  decoration: TextDecoration.none,
                ),
              ),
              const SizedBox(height: 16),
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

    if (imageUrl != null) {
      return RotatedBox(
        quarterTurns: _quarterTurns[index] ?? 0,
        child: LightboxImage(
          url: imageUrl,
          controller: _getControllerForIndex(index),
          onTap: () {
            setState(() => _showOverlays = !_showOverlays);
            _updateSystemUI();
          },
        ),
      );
    }

    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            LucideIcons.image,
            color: Colors.white.withValues(alpha: 0.5),
            size: 40,
          ),
          const SizedBox(height: 8),
          Text(
            context.l10n.mediaType(item.type),
            style: const TextStyle(
              color: Colors.white,
              fontSize: 13,
              decoration: TextDecoration.none,
            ),
          ),
        ],
      ),
    );
  }
}

class _NavArrowButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onPressed;

  const _NavArrowButton({required this.icon, required this.onPressed});

  @override
  Widget build(BuildContext context) {
    return ClipOval(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
        child: Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(
            color: Colors.black.withValues(alpha: 0.45),
            shape: BoxShape.circle,
            border: Border.all(
              color: Colors.white.withValues(alpha: 0.16),
            ),
          ),
          child: IconButton(
            padding: EdgeInsets.zero,
            onPressed: onPressed,
            icon: Icon(icon, color: Colors.white, size: 22),
          ),
        ),
      ),
    );
  }
}

class LightboxImage extends StatefulWidget {
  final String url;
  final PhotoViewController controller;
  final VoidCallback? onTap;

  const LightboxImage({
    super.key,
    required this.url,
    required this.controller,
    this.onTap,
  });

  @override
  State<LightboxImage> createState() => _LightboxImageState();
}

class _LightboxImageState extends State<LightboxImage> {
  Uint8List? _bytes;
  Uint8List? _previousBytes;
  bool _isLoading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadImage();
  }

  @override
  void didUpdateWidget(LightboxImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) {
      _previousBytes = _bytes;
      _loadImage();
    }
  }

  Future<void> _loadImage() async {
    setState(() {
      _isLoading = true;
      _error = null;
    });

    try {
      final isJxl = MediaDecoder.isJxl(widget.url);
      final isHeic = MediaDecoder.isHeic(widget.url);

      final rawBytes = await MediaDecoder.fetchBytes(widget.url);
      Uint8List finalBytes = rawBytes;
      if (isJxl) {
        finalBytes = await MediaDecoder.decodeJxl(rawBytes);
      } else if (isHeic) {
        finalBytes = await MediaDecoder.decodeHeic(rawBytes);
      }

      if (mounted) {
        setState(() {
          _bytes = finalBytes;
          _previousBytes = null;
          _isLoading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _isLoading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_isLoading) {
      final fallback = _previousBytes ?? _bytes;
      if (fallback != null) {
        return Stack(
          fit: StackFit.expand,
          children: [
            PhotoView(
              controller: widget.controller,
              imageProvider: MemoryImage(fallback),
              initialScale: PhotoViewComputedScale.contained,
              minScale: PhotoViewComputedScale.contained,
              maxScale: PhotoViewComputedScale.covered * 4.0,
              filterQuality: FilterQuality.high,
              backgroundDecoration: const BoxDecoration(
                color: Color(0xFF0B0B0D),
              ),
              onTapUp: (_, _, _) => widget.onTap?.call(),
            ),
            const Center(
              child: SizedBox(
                width: 28,
                height: 28,
                child: CircularProgressIndicator(
                  strokeWidth: 2.5,
                  color: Colors.white,
                ),
              ),
            ),
          ],
        );
      }
      return const Center(
        child: SizedBox(
          width: 28,
          height: 28,
          child: CircularProgressIndicator(
            strokeWidth: 2.5,
            color: Colors.white,
          ),
        ),
      );
    }

    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                LucideIcons.imageOff,
                color: Colors.white.withValues(alpha: 0.5),
                size: 44,
              ),
              const SizedBox(height: 12),
              Text(
                'Failed to load image: $_error',
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 12,
                  decoration: TextDecoration.none,
                ),
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      );
    }

    return PhotoView(
      controller: widget.controller,
      imageProvider: MemoryImage(_bytes!),
      initialScale: PhotoViewComputedScale.contained,
      minScale: PhotoViewComputedScale.contained,
      maxScale: PhotoViewComputedScale.covered * 4.0,
      filterQuality: FilterQuality.high,
      backgroundDecoration: const BoxDecoration(color: Color(0xFF0B0B0D)),
      onTapUp: (_, _, _) => widget.onTap?.call(),
      loadingBuilder: (_, _) => const Center(
        child: SizedBox(
          width: 28,
          height: 28,
          child: CircularProgressIndicator(
            strokeWidth: 2.5,
            color: Colors.white,
          ),
        ),
      ),
    );
  }
}
