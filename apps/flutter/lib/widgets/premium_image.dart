import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../services/api_service.dart';
import '../services/media_decoder.dart';
import '../theme/app_theme.dart';

/// A high-performance, seamless media image viewer widget.
class PremiumImage extends StatefulWidget {
  final String imageUrl;
  final String? placeholderUrl;
  final BoxFit fit;
  final double? width;
  final double? height;
  final BorderRadiusGeometry? borderRadius;
  final FilterQuality filterQuality;

  const PremiumImage({
    super.key,
    required this.imageUrl,
    this.placeholderUrl,
    this.fit = BoxFit.cover,
    this.width,
    this.height,
    this.borderRadius,
    this.filterQuality = FilterQuality.medium,
  });

  @override
  State<PremiumImage> createState() => _PremiumImageState();
}

class _PremiumImageState extends State<PremiumImage> {
  Uint8List? _decodedBytes;
  Uint8List? _previousDecodedBytes;
  String? _previousImageUrl;
  bool _isLoading = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadImage();
  }

  @override
  void didUpdateWidget(PremiumImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageUrl != widget.imageUrl) {
      _previousImageUrl = oldWidget.imageUrl;
      _previousDecodedBytes = _decodedBytes;
      _loadImage();
    }
  }

  Future<void> _loadImage() async {
    final isJxl = MediaDecoder.isJxl(widget.imageUrl);
    final needManualHeic = MediaDecoder.shouldDecodeHeicManually(
      widget.imageUrl,
    );

    if (!isJxl && !needManualHeic) {
      setState(() {
        _decodedBytes = null;
        _isLoading = false;
        _error = null;
      });
      return;
    }

    setState(() {
      _isLoading = true;
      _error = null;
    });

    try {
      final rawBytes = await MediaDecoder.fetchBytes(widget.imageUrl);
      final Uint8List decoded = isJxl
          ? await MediaDecoder.decodeJxl(rawBytes)
          : await MediaDecoder.decodeHeic(rawBytes);
      if (mounted) {
        setState(() {
          _decodedBytes = decoded;
          _previousDecodedBytes = null;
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

  String _resolveUrl(String url) => ApiService().resolveUrl(url);

  Map<String, String>? _getHeaders() {
    final headers = ApiService().authHeaders;
    return headers.isEmpty ? null : headers;
  }

  @override
  Widget build(BuildContext context) {
    final surfaceBg = AppColors.fill(context);
    final muted = AppColors.secondaryLabel(context);
    final destructive = AppColors.destructive(context);

    Widget imageWidget;

    if (_isLoading) {
      final fallbackBytes = _previousDecodedBytes ?? _decodedBytes;
      final fallbackUrl = _previousImageUrl ?? widget.placeholderUrl;

      if (fallbackBytes != null) {
        imageWidget = Stack(
          fit: StackFit.expand,
          children: [
            Image.memory(
              fallbackBytes,
              fit: widget.fit,
              width: widget.width,
              height: widget.height,
              filterQuality: widget.filterQuality,
            ),
            ColoredBox(
              color: Colors.black.withValues(alpha: 0.26),
              child: const Center(
                child: SizedBox(
                  width: 24,
                  height: 24,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.2,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
          ],
        );
      } else if (fallbackUrl != null && fallbackUrl.isNotEmpty) {
        imageWidget = Stack(
          fit: StackFit.expand,
          children: [
            Image.network(
              _resolveUrl(fallbackUrl),
              headers: _getHeaders(),
              fit: widget.fit,
              width: widget.width,
              height: widget.height,
              filterQuality: widget.filterQuality,
              errorBuilder: (context, error, stackTrace) => Container(
                width: widget.width,
                height: widget.height,
                color: surfaceBg,
              ),
            ),
            ColoredBox(
              color: Colors.black.withValues(alpha: 0.26),
              child: const Center(
                child: SizedBox(
                  width: 24,
                  height: 24,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.2,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
          ],
        );
      } else {
        imageWidget = Container(
          width: widget.width,
          height: widget.height,
          color: surfaceBg,
          child: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox(
                  width: 22,
                  height: 22,
                  child: CircularProgressIndicator(strokeWidth: 2.2),
                ),
                const SizedBox(height: 8),
                Text(
                  'Decoding image...',
                  style: TextStyle(
                    fontSize: 12,
                    color: muted,
                    decoration: TextDecoration.none,
                  ),
                ),
              ],
            ),
          ),
        );
      }
    } else if (_error != null) {
      imageWidget = Container(
        width: widget.width,
        height: widget.height,
        color: surfaceBg,
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(LucideIcons.imageOff, color: destructive, size: 24),
              const SizedBox(height: 4),
              Text(
                'Failed to load image',
                style: TextStyle(
                  fontSize: 12,
                  color: muted,
                  decoration: TextDecoration.none,
                ),
              ),
            ],
          ),
        ),
      );
    } else if (_decodedBytes != null) {
      imageWidget = Image.memory(
        _decodedBytes!,
        fit: widget.fit,
        width: widget.width,
        height: widget.height,
        filterQuality: widget.filterQuality,
      );
    } else {
      final activeFallbackUrl = _previousImageUrl ?? widget.placeholderUrl;

      final mainImage = Image.network(
        _resolveUrl(widget.imageUrl),
        headers: _getHeaders(),
        fit: widget.fit,
        width: widget.width,
        height: widget.height,
        filterQuality: widget.filterQuality,
        frameBuilder: (context, child, frame, wasSynchronouslyLoaded) {
          if (wasSynchronouslyLoaded) return child;
          return AnimatedOpacity(
            opacity: frame != null ? 1.0 : 0.0,
            duration: const Duration(milliseconds: 250),
            curve: Curves.easeOut,
            child: child,
          );
        },
        errorBuilder: (context, error, stackTrace) {
          if (activeFallbackUrl != null && activeFallbackUrl.isNotEmpty) {
            return Image.network(
              _resolveUrl(activeFallbackUrl),
              headers: _getHeaders(),
              fit: widget.fit,
              width: widget.width,
              height: widget.height,
              filterQuality: widget.filterQuality,
              errorBuilder: (context, error, stackTrace) => Container(
                width: widget.width,
                height: widget.height,
                color: surfaceBg,
                child: Center(child: Icon(LucideIcons.image, color: muted)),
              ),
            );
          }
          return Container(
            width: widget.width,
            height: widget.height,
            color: surfaceBg,
            child: Center(child: Icon(LucideIcons.image, color: muted)),
          );
        },
      );

      if (activeFallbackUrl != null && activeFallbackUrl.isNotEmpty) {
        imageWidget = Stack(
          fit: StackFit.expand,
          children: [
            Image.network(
              _resolveUrl(activeFallbackUrl),
              headers: _getHeaders(),
              fit: widget.fit,
              width: widget.width,
              height: widget.height,
              filterQuality: widget.filterQuality,
              errorBuilder: (context, error, stackTrace) =>
                  const SizedBox.shrink(),
            ),
            mainImage,
          ],
        );
      } else {
        imageWidget = mainImage;
      }
    }

    if (widget.borderRadius != null) {
      return ClipRRect(
        borderRadius: widget.borderRadius!,
        child: imageWidget,
      );
    }

    return imageWidget;
  }
}
