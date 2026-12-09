import 'package:flutter/gestures.dart';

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
import '../platform/window_chrome.dart';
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
  final ScrollController _filmstripController = ScrollController();
  late List<Media> _items;
  late int _currentIndex;
  bool _isSaving = false;
  bool _showOverlays = true;
  bool _isSidebarOpen = false;
  bool _loadingSiblings = false;
  final Set<String> _fetchingMediaIds = {};
  final Set<String> _failedMediaIds = {};
  final Map<int, PhotoViewController> _photoViewControllers = {};

  @override
  void initState() {
    super.initState();
    _items = List<Media>.from(widget.mediaList);
    _currentIndex = _items.isEmpty
        ? 0
        : widget.initialIndex.clamp(0, _items.length - 1);
    _pageController = PageController(initialPage: _currentIndex);
    _updateSystemUI();

    if (_items.isNotEmpty) {
      _ensureMediaDetail(_currentIndex);
    }

    if (widget.stackedMode &&
        widget.postId != null &&
        widget.postId!.isNotEmpty) {
      _loadPostSiblings();
    }
  }

  bool _needsMediaDetail(Media item) =>
      (item.type == 'VIDEO' ||
          item.type == 'LIVE_PHOTO' ||
          item.type == 'AUDIO') &&
      item.playback == null;

  Future<void> _ensureMediaDetail(int index, {bool forceRetry = false}) async {
    if (index < 0 || index >= _items.length) return;
    final item = _items[index];
    if (!_needsMediaDetail(item)) return;
    if (_fetchingMediaIds.contains(item.id)) return;
    if (!forceRetry && _failedMediaIds.contains(item.id)) return;

    _failedMediaIds.remove(item.id);
    _fetchingMediaIds.add(item.id);
    try {
      final detail = await _api.fetchMediaDetail(item.id);
      if (!mounted) return;
      setState(() {
        _fetchingMediaIds.remove(item.id);
        final matchIdx = _items.indexWhere((m) => m.id == item.id);
        if (matchIdx >= 0) {
          _items[matchIdx] = detail;
        }
        if (detail.playback == null && detail.type == 'VIDEO') {
          _failedMediaIds.add(item.id);
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _fetchingMediaIds.remove(item.id);
        _failedMediaIds.add(item.id);
      });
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
      _ensureMediaDetail(resolvedIndex);
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => _revealThumbnail(resolvedIndex),
      );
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

  /// Keeps the current thumbnail centred in the filmstrip, as Photos does.
  void _revealThumbnail(int index) {
    if (!_filmstripController.hasClients) return;
    final position = _filmstripController.position;
    final target = index * 36.0 - (position.viewportDimension - 44) / 2;
    _filmstripController.animateTo(
      target.clamp(0.0, position.maxScrollExtent),
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOut,
    );
  }

  void _toggleOverlays() {
    setState(() => _showOverlays = !_showOverlays);
    _updateSystemUI();
  }

  void _zoomBy(double factor) {
    final c = _getControllerForIndex(_currentIndex);
    final scale = c.scale;
    if (scale == null) return;
    c.scale = (scale * factor).clamp(0.05, 20.0);
  }

  @override
  void dispose() {
    _focusNode.dispose();
    _pageController.dispose();
    _filmstripController.dispose();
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
    if (key == LogicalKeyboardKey.equal || key == LogicalKeyboardKey.add) {
      _zoomBy(1.25);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.minus) {
      _zoomBy(0.8);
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
    final compact = AppLayout.isCompact(context);
    final media = _currentMedia;
    final darkTheme = buildMaterialTheme(AppThemeMode.dark, Brightness.dark);

    final stage = Stack(
      children: [
        Positioned.fill(
          child: _items.isEmpty
              ? const SizedBox.shrink()
              : PageView.builder(
                  controller: _pageController,
                  itemCount: _items.length,
                  onPageChanged: (index) {
                    // A new page starts with the chrome shown, so a video
                    // that never loads still leaves a way out.
                    setState(() {
                      _currentIndex = index;
                      _showOverlays = true;
                    });
                    _ensureMediaDetail(index);
                    _updateSystemUI();
                    _revealThumbnail(index);
                  },
                  itemBuilder: (context, index) =>
                      _buildStageItem(context, _items[index], index, compact),
                ),
        ),
        _buildTopBar(context, media, compact, isWide),
        if (_hasFilmstrip) _buildBottomBar(context),
        if (!compact && _showOverlays && _items.length > 1) ...[
          if (_currentIndex > 0)
            Positioned(
              left: 16,
              top: 0,
              bottom: 0,
              child: Center(
                child: _NavArrowButton(
                  icon: LucideIcons.chevronLeft,
                  onPressed: () => _goToPage(_currentIndex - 1),
                ),
              ),
            ),
          if (_currentIndex < _items.length - 1)
            Positioned(
              right: 16,
              top: 0,
              bottom: 0,
              child: Center(
                child: _NavArrowButton(
                  icon: LucideIcons.chevronRight,
                  onPressed: () => _goToPage(_currentIndex + 1),
                ),
              ),
            ),
        ],
      ],
    );

    return Theme(
      data: darkTheme,
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: Focus(
          focusNode: _focusNode,
          autofocus: true,
          onKeyEvent: _handleKeyEvent,
          child: Scaffold(
            backgroundColor: Colors.black,
            body: Row(
              children: [
                Expanded(child: stage),
                if (isWide && _isSidebarOpen && media != null)
                  _buildSidebar(context, media, darkTheme),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// Fades chrome in and out with the overlay toggle.
  Widget _fade(Widget child) {
    return IgnorePointer(
      ignoring: !_showOverlays,
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 200),
        opacity: _showOverlays ? 1 : 0,
        child: child,
      ),
    );
  }

  static const _scrimTop = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [Color(0x99000000), Color(0x00000000)],
  );

  static const _scrimBottom = LinearGradient(
    begin: Alignment.bottomCenter,
    end: Alignment.topCenter,
    colors: [Color(0xB3000000), Color(0x00000000)],
  );

  Widget _chromeIcon({
    required IconData icon,
    required String tooltip,
    required VoidCallback? onPressed,
    Color color = Colors.white,
  }) {
    return IconButton(
      tooltip: tooltip,
      onPressed: onPressed,
      icon: Icon(icon, size: 22, color: color),
    );
  }

  Widget _buildTopBar(
    BuildContext context,
    Media? media,
    bool compact,
    bool isWide,
  ) {
    final l10n = context.l10n;
    final topInset = MediaQuery.paddingOf(context).top;
    final counter = _items.length > 1
        ? Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                '${_currentIndex + 1} / ${_items.length}',
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
              if (_loadingSiblings) ...[
                const SizedBox(width: 8),
                const SizedBox(
                  width: 12,
                  height: 12,
                  child: CircularProgressIndicator(
                    strokeWidth: 1.6,
                    color: Colors.white,
                  ),
                ),
              ],
            ],
          )
        : const SizedBox.shrink();

    return Positioned(
      top: 0,
      left: 0,
      right: 0,
      child: _fade(
        Container(
          decoration: const BoxDecoration(gradient: _scrimTop),
          padding: EdgeInsets.fromLTRB(
            // Clears the macOS traffic lights at the window edge.
            4 + WindowEdge.leadingInsetOf(context),
            topInset + 4,
            4,
            compact ? 20 : 28,
          ),
          child: SizedBox(
            height: 48,
            child: NavigationToolbar(
              centerMiddle: true,
              leading: _chromeIcon(
                icon: LucideIcons.x,
                tooltip: l10n.t('common.close'),
                onPressed: () => Navigator.of(context).pop(),
              ),
              middle: counter,
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (_canSave(media)) _saveButton(context, media!),
                  _chromeIcon(
                    icon: LucideIcons.info,
                    tooltip: l10n.t('media.details'),
                    onPressed: _toggleInspector,
                    color: isWide && _isSidebarOpen
                        ? Theme.of(context).colorScheme.tertiary
                        : Colors.white,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  bool get _hasFilmstrip => widget.stackedMode && _items.length > 1;

  static const double _filmstripHeight = 44;

  /// Space under the filmstrip: the home indicator on phones, a margin on
  /// desktop.
  double _filmstripBottom(BuildContext context) {
    final bottomInset = MediaQuery.paddingOf(context).bottom;
    return bottomInset > 0 ? bottomInset : 16;
  }

  /// Actions live in the top bar, so the bottom holds only the post's other
  /// media, and a video's own controls sit above it rather than under it.
  Widget _buildBottomBar(BuildContext context) {
    return Positioned(
      left: 0,
      right: 0,
      bottom: 0,
      child: _fade(
        Container(
          decoration: const BoxDecoration(gradient: _scrimBottom),
          padding: EdgeInsets.fromLTRB(12, 24, 12, _filmstripBottom(context)),
          child: _buildFilmstrip(context),
        ),
      ),
    );
  }

  bool _canSave(Media? media) =>
      media != null && (media.url != null || media.previews.largest != null);

  Widget _saveButton(BuildContext context, Media media) {
    if (_isSaving) {
      return const SizedBox(
        width: 48,
        height: 48,
        child: Center(
          child: SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: Colors.white,
            ),
          ),
        ),
      );
    }
    final toGallery =
        AppLayout.isTouch(context) &&
        (media.type == 'IMAGE' || media.type == 'LIVE_PHOTO');
    return _chromeIcon(
      icon: LucideIcons.download,
      tooltip: context.l10n.t(
        toGallery ? 'media.save_to_gallery' : 'media.download_original',
      ),
      onPressed: _saveCurrentMedia,
    );
  }

  Widget _buildFilmstrip(BuildContext context) {
    return Center(
      child: SizedBox(
        height: _filmstripHeight,
        child: ListView.separated(
          controller: _filmstripController,
          scrollDirection: Axis.horizontal,
          shrinkWrap: true,
          itemCount: _items.length,
          separatorBuilder: (_, _) => const SizedBox(width: 4),
          itemBuilder: (context, idx) {
            final selected = idx == _currentIndex;
            final thumb = _items[idx].previews.thumbnail?.url;
            return GestureDetector(
              onTap: () => _goToPage(idx),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                width: selected ? 44 : 32,
                height: 44,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(4),
                  color: Colors.white.withValues(alpha: 0.08),
                ),
                clipBehavior: Clip.antiAlias,
                child: Opacity(
                  opacity: selected ? 1 : 0.6,
                  child: thumb != null
                      ? Image.network(
                          _api.resolveUrl(thumb),
                          headers: _api.authHeaders,
                          fit: BoxFit.cover,
                          errorBuilder: (_, _, _) => const SizedBox.shrink(),
                        )
                      : const Icon(
                          LucideIcons.image,
                          size: 14,
                          color: Colors.white,
                        ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  Widget _buildSidebar(BuildContext context, Media media, ThemeData darkTheme) {
    final divider = BorderSide(
      color: Colors.white.withValues(alpha: 0.14),
      width: 0.5,
    );
    return Container(
      width: 380,
      decoration: BoxDecoration(
        color: darkTheme.colorScheme.surface,
        border: Border(left: divider),
      ),
      child: Column(
        children: [
          Container(
            height: AppLayout.topBarHeight,
            padding: const EdgeInsets.only(left: 16, right: 6),
            decoration: BoxDecoration(border: Border(bottom: divider)),
            child: Row(
              children: [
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
                  tooltip: context.l10n.t('common.close'),
                  onPressed: () => setState(() => _isSidebarOpen = false),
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
              matchedDetails: widget.matchedDetailsById?[media.id],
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
                  AppScope.maybeOf(context)?.openMediaSearch(keyword: term);
                }
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStageItem(
    BuildContext context,
    Media item,
    int index,
    bool compact,
  ) {
    final posterUrl = item.previews.poster?.url;
    final imageUrl = item.url ?? item.previews.largest?.url ?? posterUrl;

    if (item.type == 'VIDEO') {
      // Video keeps its own controls, so it sits between the bars instead of
      // under them: below the top bar on phones, above the filmstrip always.
      final insets = MediaQuery.paddingOf(context);
      final bottom = _hasFilmstrip
          ? _filmstripHeight + 8 + _filmstripBottom(context)
          : (compact ? insets.bottom : 0.0);
      if (item.playback != null) {
        return Padding(
          padding: EdgeInsets.only(
            top: compact ? insets.top + 56 : 0,
            bottom: bottom,
          ),
          child: Center(
            child: PremiumVideoPlayer(
              posterUrl: posterUrl,
              autoPlay: index == _currentIndex,
              playback: item.playback!,
              showInfoButton: false,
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
          ),
        );
      }

      final isLoadingDetail =
          _fetchingMediaIds.contains(item.id) ||
          !_failedMediaIds.contains(item.id);
      if (!_fetchingMediaIds.contains(item.id) &&
          !_failedMediaIds.contains(item.id)) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _ensureMediaDetail(index);
        });
      }

      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _toggleOverlays,
        child: Padding(
          padding: EdgeInsets.only(
            top: compact ? insets.top + 56 : 0,
            bottom: bottom,
          ),
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (posterUrl != null && posterUrl.isNotEmpty)
                Center(
                  child: Image.network(
                    _api.resolveUrl(posterUrl),
                    headers: _api.authHeaders,
                    fit: BoxFit.contain,
                    errorBuilder: (_, _, _) => const SizedBox.shrink(),
                  ),
                ),
              Center(
                child: isLoadingDetail
                    ? Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.55),
                          shape: BoxShape.circle,
                        ),
                        child: const SizedBox(
                          width: 24,
                          height: 24,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.2,
                            color: Colors.white,
                          ),
                        ),
                      )
                    : FilledButton.tonalIcon(
                        onPressed: () {
                          setState(() {});
                          _ensureMediaDetail(index, forceRetry: true);
                        },
                        icon: const Icon(LucideIcons.rotateCcw, size: 16),
                        label: Text(context.l10n.t('common.retry')),
                      ),
              ),
            ],
          ),
        ),
      );
    }

    if (item.type == 'LIVE_PHOTO' && imageUrl != null) {
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _toggleOverlays,
        child: Center(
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
            border: Border.all(color: Colors.white.withValues(alpha: 0.12)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  color: Theme.of(
                    context,
                  ).colorScheme.error.withValues(alpha: 0.18),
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
      return LightboxImage(
        url: imageUrl,
        controller: _getControllerForIndex(index),
        onTap: _toggleOverlays,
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
    return IconButton(
      onPressed: onPressed,
      style: IconButton.styleFrom(
        backgroundColor: Colors.white.withValues(alpha: 0.12),
        hoverColor: Colors.white.withValues(alpha: 0.22),
        fixedSize: const Size(40, 40),
      ),
      icon: Icon(icon, color: Colors.white, size: 22),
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
              backgroundDecoration: const BoxDecoration(color: Colors.black),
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

    // A mouse wheel zooms, as in Preview; trackpad pinch reaches PhotoView
    // as a scale gesture.
    return Listener(
      onPointerSignal: (event) {
        if (event is! PointerScrollEvent) return;
        final scale = widget.controller.scale;
        if (scale == null) return;
        final factor = event.scrollDelta.dy < 0 ? 1.1 : 1 / 1.1;
        widget.controller.scale = (scale * factor).clamp(0.05, 20.0);
      },
      child: PhotoView(
        controller: widget.controller,
        imageProvider: MemoryImage(_bytes!),
        initialScale: PhotoViewComputedScale.contained,
        minScale: PhotoViewComputedScale.contained,
        maxScale: PhotoViewComputedScale.covered * 4.0,
        filterQuality: FilterQuality.high,
        backgroundDecoration: const BoxDecoration(color: Colors.black),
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
      ),
    );
  }
}
