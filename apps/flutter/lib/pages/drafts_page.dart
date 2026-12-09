import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:video_player/video_player.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/premium_image.dart';

enum _DraftCategory { all, image, video, audio, subtitle }

enum _DraftViewMode { grid, list }

String formatBytes(int bytes) {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var value = bytes.toDouble();
  var unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  final formatted = unitIndex == 0
      ? value.toInt().toString()
      : value.toStringAsFixed(value < 10 ? 2 : 1);
  return '$formatted ${units[unitIndex]}';
}

class DraftsPage extends StatefulWidget {
  const DraftsPage({super.key});

  @override
  State<DraftsPage> createState() => _DraftsPageState();
}

class _DraftsPageState extends State<DraftsPage> {
  final _api = ApiService();
  final _searchController = TextEditingController();

  List<DraftFileItem> _files = const [];
  bool _isLoading = true;
  bool _isRefreshing = false;
  bool _isSubmitting = false;
  String? _error;

  String _searchQuery = '';
  _DraftCategory _category = _DraftCategory.all;
  _DraftViewMode _viewMode = _DraftViewMode.grid;
  final Set<String> _selectedIds = {};

  String? _hoveredId;

  String? _lastLibraryId;
  int _lastDataVersion = -1;
  int _lastUploadSuccessCount = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    final libId = appState.activeLibraryId;
    final successCount = appState.uploadQueue
        .where((e) => e.status == UploadTaskStatus.success)
        .length;

    if (libId != _lastLibraryId || appState.dataVersion != _lastDataVersion) {
      _lastLibraryId = libId;
      _lastDataVersion = appState.dataVersion;
      _lastUploadSuccessCount = successCount;
      _selectedIds.clear();
      unawaited(_loadDrafts());
    } else if (successCount != _lastUploadSuccessCount) {
      _lastUploadSuccessCount = successCount;
      unawaited(_loadDrafts(silent: true));
    }
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _loadDrafts({bool silent = false}) async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    if (libId == null) {
      if (mounted) {
        setState(() {
          _files = const [];
          _isLoading = false;
          _error = null;
        });
      }
      return;
    }

    if (!silent && mounted) {
      setState(() {
        _isLoading = _files.isEmpty;
        _isRefreshing = _files.isNotEmpty;
        _error = null;
      });
    }

    try {
      final list = await _api.fetchDraftFiles(libId);
      if (!mounted) return;
      final existingIds = list.map((e) => e.id).toSet();
      setState(() {
        _files = list;
        _selectedIds.removeWhere((id) => !existingIds.contains(id));
        _isLoading = false;
        _isRefreshing = false;
        _error = null;
      });
      appState.setDraftCount(list.length);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isLoading = false;
        _isRefreshing = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  _DraftCategory _classifyFile(DraftFileItem file) {
    final cats = DraftMediaRules.getFileCategories(file.name, file.mimeType);
    if (cats.contains('SUBTITLE')) return _DraftCategory.subtitle;
    if (cats.contains('IMAGE')) return _DraftCategory.image;
    if (cats.contains('VIDEO')) return _DraftCategory.video;
    if (cats.contains('AUDIO')) return _DraftCategory.audio;
    return _DraftCategory.all;
  }

  Map<_DraftCategory, int> get _categoryCounts {
    var images = 0;
    var videos = 0;
    var audio = 0;
    var subtitles = 0;
    for (final f in _files) {
      switch (_classifyFile(f)) {
        case _DraftCategory.image:
          images++;
        case _DraftCategory.video:
          videos++;
        case _DraftCategory.audio:
          audio++;
        case _DraftCategory.subtitle:
          subtitles++;
        case _DraftCategory.all:
          break;
      }
    }
    return {
      _DraftCategory.all: _files.length,
      _DraftCategory.image: images,
      _DraftCategory.video: videos,
      _DraftCategory.audio: audio,
      _DraftCategory.subtitle: subtitles,
    };
  }

  List<DraftFileItem> get _filteredFiles {
    final query = _searchQuery.trim().toLowerCase();
    return _files.where((f) {
      if (_category != _DraftCategory.all && _classifyFile(f) != _category) {
        return false;
      }
      if (query.isNotEmpty) {
        return f.name.toLowerCase().contains(query) ||
            f.mimeType.toLowerCase().contains(query);
      }
      return true;
    }).toList();
  }

  int get _totalStorageBytes => _files.fold<int>(0, (sum, f) => sum + f.size);

  List<DraftFileItem> get _selectedFiles =>
      _files.where((f) => _selectedIds.contains(f.id)).toList();

  int get _selectedBytes =>
      _selectedFiles.fold<int>(0, (sum, f) => sum + f.size);

  bool get _isAllFilteredSelected {
    final filtered = _filteredFiles;
    return filtered.isNotEmpty &&
        filtered.every((f) => _selectedIds.contains(f.id));
  }

  void _toggleSelect(String id) {
    setState(() {
      if (_selectedIds.contains(id)) {
        _selectedIds.remove(id);
      } else {
        _selectedIds.add(id);
      }
    });
  }

  void _toggleSelectAll() {
    final filtered = _filteredFiles;
    setState(() {
      if (_isAllFilteredSelected) {
        for (final f in filtered) {
          _selectedIds.remove(f.id);
        }
      } else {
        for (final f in filtered) {
          _selectedIds.add(f.id);
        }
      }
    });
  }

  Future<void> _pickAndUploadFiles() async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    if (libId == null) {
      AppToast.warning(context, context.l10n.t('common.no_library'));
      return;
    }

    try {
      final result = await FilePicker.platform.pickFiles(
        allowMultiple: true,
        withData: kIsWeb,
        withReadStream: false,
      );
      if (result == null || result.files.isEmpty) return;

      final inputs = <UploadFileInput>[];
      for (final file in result.files) {
        if (file.bytes != null) {
          inputs.add(
            UploadFileInput(
              name: file.name,
              size: file.size,
              bytes: file.bytes,
            ),
          );
        } else if (file.readStream != null) {
          inputs.add(
            UploadFileInput(
              name: file.name,
              size: file.size,
              streamFactory: () => file.readStream!,
            ),
          );
        } else if (file.path != null) {
          final path = file.path!;
          inputs.add(
            UploadFileInput(
              name: file.name,
              size: file.size,
              streamFactory: () => File(path).openRead(),
            ),
          );
        }
      }

      if (inputs.isEmpty) return;
      await appState.enqueueDraftUploads(inputs, libraryId: libId);
      if (mounted) {
        await _loadDrafts(silent: true);
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  String? _validateSingleFileProblem(DraftFileItem draft) {
    final categories = DraftMediaRules.getFileCategories(
      draft.name,
      draft.mimeType,
    );
    if (categories.isEmpty) {
      return _tr(
        'Unsupported file type: ${draft.name}',
        '不支持的文件格式：${draft.name}',
      );
    }
    if (categories.contains('SUBTITLE')) {
      return _tr(
        'Subtitle files cannot be imported standalone. Merge with a video or audio file.',
        '字幕文件不能单独导入，请与视频或音频文件合并导入。',
      );
    }
    return null;
  }

  String _baseTitle(String fileName) {
    final dot = fileName.lastIndexOf('.');
    return dot > 0 ? fileName.substring(0, dot) : fileName;
  }

  Future<void> _commitSingle(DraftFileItem file) async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    if (libId == null || _isSubmitting) return;

    final problem = _validateSingleFileProblem(file);
    if (problem != null) {
      AppToast.warning(context, problem);
      return;
    }

    final mediaType = DraftMediaRules.guessMediaType([file]);
    if (mediaType == null) {
      AppToast.warning(
        context,
        _tr('Cannot determine media type.', '无法识别媒体类型。'),
      );
      return;
    }

    setState(() => _isSubmitting = true);
    try {
      final payload = DraftMediaRules.buildMediaDraft(
        title: _baseTitle(file.name),
        mediaType: mediaType,
        files: [file],
      );
      await _api.commitMediaDrafts(libId, [payload]);
      if (!mounted) return;
      _selectedIds.remove(file.id);
      AppToast.success(context, context.l10n.t('draft_box.committed'));
      appState.notifyDataChanged();
      await _loadDrafts(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  Future<void> _commitSeparately() async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    final selected = _selectedFiles;
    if (libId == null || selected.isEmpty || _isSubmitting) return;

    for (final f in selected) {
      final problem = _validateSingleFileProblem(f);
      if (problem != null) {
        AppToast.warning(context, problem);
        return;
      }
      if (DraftMediaRules.getCompatibleMediaTypes([f]).length > 1) {
        AppToast.warning(
          context,
          _tr(
            'Choose a media type for "${f.name}" via Merge as One Media.',
            '文件“${f.name}”有多种匹配类型，请使用“合并为一个媒体”手动指定类型。',
          ),
        );
        return;
      }
    }

    setState(() => _isSubmitting = true);
    try {
      final payloads = selected.map((f) {
        final type = DraftMediaRules.guessMediaType([f]) ?? 'IMAGE';
        return DraftMediaRules.buildMediaDraft(
          title: _baseTitle(f.name),
          mediaType: type,
          files: [f],
        );
      }).toList();

      await _api.commitMediaDrafts(libId, payloads);
      if (!mounted) return;
      _selectedIds.clear();
      AppToast.success(context, context.l10n.t('draft_box.committed'));
      appState.notifyDataChanged();
      await _loadDrafts(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  Future<void> _openMergeSheet() async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    final selected = _selectedFiles;
    if (libId == null) return;
    if (selected.isEmpty) return;

    final committed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.9,
        child: _DraftMergeSheet(
          libraryId: libId,
          files: selected,
          baseTitle: _baseTitle(selected.first.name),
        ),
      ),
    );

    if (committed == true && mounted) {
      _selectedIds.clear();
      appState.notifyDataChanged();
      await _loadDrafts(silent: true);
    }
  }

  Future<void> _confirmDelete(List<DraftFileItem> targets) async {
    if (targets.isEmpty || _isSubmitting) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('common.delete')),
        content: Text(
          targets.length == 1
              ? _tr(
                  'Delete draft file "${targets.first.name}"?',
                  '确定删除草稿文件“${targets.first.name}”吗？',
                )
              : context.l10n.t('draft_box.delete_confirm'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(ctx).colorScheme.error,
              foregroundColor: Theme.of(ctx).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(context.l10n.t('common.delete')),
          ),
        ],
      ),
    );

    if (confirmed != true || !mounted) return;
    setState(() => _isSubmitting = true);
    try {
      await Future.wait(targets.map((f) => _api.deleteDraftFile(f.id)));
      if (!mounted) return;
      for (final f in targets) {
        _selectedIds.remove(f.id);
      }
      AppToast.success(
        context,
        _tr('Deleted ${targets.length} file(s).', '已删除 ${targets.length} 个文件。'),
      );
      await _loadDrafts(silent: true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  Future<void> _openPreview(DraftFileItem file) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.88,
        child: _DraftPreviewSheet(
          file: file,
          category: _classifyFile(file),
          onImport: () {
            Navigator.of(ctx).pop();
            unawaited(_commitSingle(file));
          },
          onDelete: () {
            Navigator.of(ctx).pop();
            unawaited(_confirmDelete([file]));
          },
        ),
      ),
    );
  }

  String _formatDate(String raw) {
    if (raw.isEmpty) return '';
    final dt = DateTime.tryParse(raw)?.toLocal();
    if (dt == null) return raw;
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(dt.month)}/${two(dt.day)} ${two(dt.hour)}:${two(dt.minute)}';
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final isWide = MediaQuery.sizeOf(context).width >= 768;
    final filtered = _filteredFiles;
    final counts = _categoryCounts;

    return Scaffold(
      backgroundColor: AppColors.background(context),
      body: SafeArea(
        top: isWide,
        bottom: false,
        child: Column(
          children: [
            _buildHeader(context, appState, isWide),
            _buildToolbar(context, counts, filtered, isWide),
            Expanded(
              child: _buildBody(context, appState, filtered, isWide),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSearchField(BuildContext context) {
    return SizedBox(
      height: 36,
      child: TextField(
        controller: _searchController,
        onChanged: (v) => setState(() => _searchQuery = v),
        style: TextStyle(fontSize: 13.5, color: AppColors.label(context)),
        decoration: InputDecoration(
          hintText: context.l10n.t('common.search'),
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 10,
            vertical: 8,
          ),
          prefixIcon: Icon(
            LucideIcons.search,
            size: 15,
            color: AppColors.secondaryLabel(context),
          ),
          prefixIconConstraints: const BoxConstraints(
            minWidth: 34,
            minHeight: 34,
          ),
          suffixIcon: _searchQuery.isNotEmpty
              ? IconButton(
                  onPressed: () {
                    _searchController.clear();
                    setState(() => _searchQuery = '');
                  },
                  icon: Icon(
                    LucideIcons.x,
                    size: 14,
                    color: AppColors.secondaryLabel(context),
                  ),
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints.tightFor(
                    width: 28,
                    height: 28,
                  ),
                )
              : null,
        ),
      ),
    );
  }

  Widget _buildHeader(
    BuildContext context,
    AppState appState,
    bool isWide,
  ) {
    final subtitleParts = <String>[
      if (appState.activeLibrary != null) appState.activeLibrary!.name,
      if (_files.isNotEmpty)
        '${_files.length} · ${formatBytes(_totalStorageBytes)}',
    ];

    if (!isWide) {
      return Container(
        height: 48,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: AppColors.background(context),
          border: Border(
            bottom: BorderSide(
              color: AppColors.separator(context).withValues(alpha: 0.45),
              width: 0.5,
            ),
          ),
        ),
        child: Row(
          children: [
            Expanded(child: _buildSearchField(context)),
            const SizedBox(width: 4),
            IconButton(
              tooltip: _tr('Refresh', '刷新'),
              onPressed: _isRefreshing ? null : () => _loadDrafts(),
              visualDensity: VisualDensity.compact,
              icon: _isRefreshing
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Icon(
                      LucideIcons.rotateCcw,
                      size: 16,
                      color: AppColors.secondaryLabel(context),
                    ),
            ),
            IconButton(
              tooltip: context.l10n.t('draft_box.upload'),
              onPressed: _pickAndUploadFiles,
              visualDensity: VisualDensity.compact,
              icon: Icon(
                LucideIcons.upload,
                size: 17,
                color: Theme.of(context).colorScheme.primary,
              ),
            ),
          ],
        ),
      );
    }

    return Container(
      height: 56,
      padding: const EdgeInsets.symmetric(horizontal: 24),
      decoration: BoxDecoration(
        color: AppColors.background(context),
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.45),
            width: 0.5,
          ),
        ),
      ),
      child: Row(
        children: [
          Flexible(
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Flexible(
                  child: Text(
                    context.l10n.t('draft_box.title'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                      letterSpacing: -0.2,
                    ),
                  ),
                ),
                if (subtitleParts.isNotEmpty) ...[
                  const SizedBox(width: 10),
                  Flexible(
                    child: Text(
                      subtitleParts.join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12,
                        color: AppColors.secondaryLabel(context),
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Align(
              alignment: Alignment.centerRight,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 240),
                child: _buildSearchField(context),
              ),
            ),
          ),
          const SizedBox(width: 6),
          IconButton(
            tooltip: _tr('Refresh', '刷新'),
            onPressed: _isRefreshing ? null : () => _loadDrafts(),
            visualDensity: VisualDensity.compact,
            icon: _isRefreshing
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Icon(
                    LucideIcons.rotateCcw,
                    size: 16,
                    color: AppColors.secondaryLabel(context),
                  ),
          ),
          const SizedBox(width: 6),
          FilledButton.icon(
            onPressed: _pickAndUploadFiles,
            style: FilledButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              minimumSize: const Size(0, 34),
              textStyle: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
            icon: const Icon(LucideIcons.upload, size: 14),
            label: Text(context.l10n.t('draft_box.upload')),
          ),
        ],
      ),
    );
  }

  Widget _buildToolbar(
    BuildContext context,
    Map<_DraftCategory, int> counts,
    List<DraftFileItem> filtered,
    bool isWide,
  ) {
    if (_selectedIds.isNotEmpty) {
      return _buildSelectionBar(context, filtered);
    }

    return Container(
      constraints: const BoxConstraints(minHeight: 46),
      padding: EdgeInsets.symmetric(
        horizontal: isWide ? 24 : 12,
        vertical: 6,
      ),
      decoration: BoxDecoration(
        color: AppColors.background(context),
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.4),
            width: 0.5,
          ),
        ),
      ),
      child: Wrap(
        spacing: 12,
        runSpacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        alignment: WrapAlignment.spaceBetween,
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SegmentedButton<_DraftCategory>(
              showSelectedIcon: false,
              style: const ButtonStyle(
                visualDensity: VisualDensity.compact,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              selected: {_category},
              onSelectionChanged: (sel) {
                if (sel.isNotEmpty) setState(() => _category = sel.first);
              },
              segments: [
                ButtonSegment(
                  value: _DraftCategory.all,
                  label: _SegmentLabel(
                    label: context.l10n.t('draft_box.cat_all'),
                    count: counts[_DraftCategory.all] ?? 0,
                  ),
                ),
                ButtonSegment(
                  value: _DraftCategory.image,
                  label: _SegmentLabel(
                    label: context.l10n.t('draft_box.cat_image'),
                    count: counts[_DraftCategory.image] ?? 0,
                  ),
                ),
                ButtonSegment(
                  value: _DraftCategory.video,
                  label: _SegmentLabel(
                    label: context.l10n.t('draft_box.cat_video'),
                    count: counts[_DraftCategory.video] ?? 0,
                  ),
                ),
                ButtonSegment(
                  value: _DraftCategory.audio,
                  label: _SegmentLabel(
                    label: context.l10n.t('draft_box.cat_audio'),
                    count: counts[_DraftCategory.audio] ?? 0,
                  ),
                ),
                ButtonSegment(
                  value: _DraftCategory.subtitle,
                  label: _SegmentLabel(
                    label: context.l10n.t('draft_box.cat_subtitle'),
                    count: counts[_DraftCategory.subtitle] ?? 0,
                  ),
                ),
              ],
            ),
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (filtered.isNotEmpty) ...[
                TextButton.icon(
                  onPressed: _toggleSelectAll,
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 6,
                    ),
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  icon: Icon(
                    LucideIcons.checkSquare,
                    size: 14,
                    color: AppColors.secondaryLabel(context),
                  ),
                  label: Text(
                    context.l10n.t('common.select_all'),
                    style: TextStyle(color: AppColors.label(context)),
                  ),
                ),
                const SizedBox(width: 6),
              ],
              _ViewModeToggle(
                viewMode: _viewMode,
                onChanged: (mode) => setState(() => _viewMode = mode),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildSelectionBar(
    BuildContext context,
    List<DraftFileItem> filtered,
  ) {
    final selected = _selectedFiles;
    final cs = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(
        color: cs.surfaceContainerLow,
        border: Border(
          bottom: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.45),
            width: 0.5,
          ),
        ),
      ),
      child: Wrap(
        spacing: 8,
        runSpacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        alignment: WrapAlignment.spaceBetween,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                tooltip: context.l10n.t('common.cancel'),
                onPressed: () => setState(() => _selectedIds.clear()),
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.x,
                  size: 16,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
              Checkbox(
                value: _isAllFilteredSelected,
                onChanged: (_) => _toggleSelectAll(),
                visualDensity: VisualDensity.compact,
              ),
              const SizedBox(width: 4),
              Text(
                context.l10n.t('common.selected_count', {
                  'count': selected.length,
                }),
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
              if (_selectedBytes > 0) ...[
                const SizedBox(width: 6),
                Text(
                  '(${formatBytes(_selectedBytes)})',
                  style: TextStyle(
                    fontSize: 12,
                    color: AppColors.secondaryLabel(context),
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ],
          ),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (selected.length == 1) ...[
                OutlinedButton.icon(
                  onPressed: () => _openPreview(selected.first),
                  style: OutlinedButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  icon: const Icon(LucideIcons.eye, size: 14),
                  label: Text(_tr('Preview', '预览')),
                ),
                FilledButton.icon(
                  onPressed: _isSubmitting
                      ? null
                      : () => _commitSingle(selected.first),
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  icon: const Icon(LucideIcons.fileDown, size: 14),
                  label: Text(_tr('Quick Import', '快速导入')),
                ),
                FilledButton.tonalIcon(
                  onPressed: _isSubmitting ? null : _openMergeSheet,
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  icon: const Icon(LucideIcons.layers, size: 14),
                  label: Text(context.l10n.t('draft_box.merge_media')),
                ),
              ] else ...[
                FilledButton.tonalIcon(
                  onPressed: _isSubmitting ? null : _openMergeSheet,
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  icon: const Icon(LucideIcons.layers, size: 14),
                  label: Text(context.l10n.t('draft_box.merge_media')),
                ),
                FilledButton.icon(
                  onPressed: _isSubmitting ? null : _commitSeparately,
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  icon: const Icon(LucideIcons.fileDown, size: 14),
                  label: Text(context.l10n.t('draft_box.import_separately')),
                ),
              ],
              OutlinedButton.icon(
                onPressed: _isSubmitting ? null : () => _confirmDelete(selected),
                style: OutlinedButton.styleFrom(
                  foregroundColor: cs.error,
                  side: BorderSide(color: cs.error.withValues(alpha: 0.4)),
                  visualDensity: VisualDensity.compact,
                  textStyle: const TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                icon: const Icon(LucideIcons.trash2, size: 14),
                label: Text(context.l10n.t('common.delete')),
              ),
              _ViewModeToggle(
                viewMode: _viewMode,
                onChanged: (mode) => setState(() => _viewMode = mode),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _showDraftActionSheet(DraftFileItem file) async {
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(
                file.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(ctx),
                ),
              ),
            ),
            const Divider(height: 1),
            ListTile(
              leading: const Icon(LucideIcons.eye, size: 18),
              title: Text(_tr('Preview', '预览')),
              onTap: () {
                Navigator.of(ctx).pop();
                _openPreview(file);
              },
            ),
            ListTile(
              leading: const Icon(LucideIcons.fileDown, size: 18),
              title: Text(_tr('Quick Import', '快速导入')),
              onTap: () {
                Navigator.of(ctx).pop();
                _commitSingle(file);
              },
            ),
            ListTile(
              leading: Icon(
                LucideIcons.trash2,
                size: 18,
                color: Theme.of(ctx).colorScheme.error,
              ),
              title: Text(
                context.l10n.t('common.delete'),
                style: TextStyle(color: Theme.of(ctx).colorScheme.error),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                _confirmDelete([file]);
              },
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  Widget _buildBody(
    BuildContext context,
    AppState appState,
    List<DraftFileItem> filtered,
    bool isWide,
  ) {
    if (appState.activeLibraryId == null) {
      return Center(
        child: Text(
          context.l10n.t('common.no_library'),
          style: TextStyle(color: AppColors.secondaryLabel(context)),
        ),
      );
    }

    if (_isLoading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                LucideIcons.triangleAlert,
                size: 36,
                color: AppColors.destructive(context),
              ),
              const SizedBox(height: 10),
              Text(
                _error!,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 14,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
              const SizedBox(height: 14),
              FilledButton(
                onPressed: _loadDrafts,
                child: Text(context.l10n.t('common.retry')),
              ),
            ],
          ),
        ),
      );
    }

    if (filtered.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 380),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 32),
              decoration: BoxDecoration(
                color: AppColors.secondaryBackground(context).withValues(
                  alpha: 0.55,
                ),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(
                  color: AppColors.separator(context).withValues(alpha: 0.35),
                  width: 0.7,
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 52,
                    height: 52,
                    decoration: BoxDecoration(
                      color: AppColors.background(context),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(
                        color: AppColors.separator(context).withValues(
                          alpha: 0.3,
                        ),
                        width: 0.5,
                      ),
                    ),
                    child: Icon(
                      LucideIcons.folderPlus,
                      size: 24,
                      color: AppColors.secondaryLabel(context),
                    ),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    _searchQuery.trim().isNotEmpty
                        ? _tr(
                            'No matching draft files.',
                            '没有匹配的草稿文件。',
                          )
                        : context.l10n.t('draft_box.empty'),
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w500,
                      color: AppColors.secondaryLabel(context),
                      height: 1.4,
                    ),
                  ),
                  const SizedBox(height: 16),
                  if (_searchQuery.trim().isNotEmpty)
                    FilledButton.tonal(
                      onPressed: () {
                        _searchController.clear();
                        setState(() => _searchQuery = '');
                      },
                      child: Text(_tr('Clear Search', '清除搜索')),
                    )
                  else
                    FilledButton.icon(
                      onPressed: _pickAndUploadFiles,
                      icon: const Icon(LucideIcons.upload, size: 15),
                      label: Text(context.l10n.t('draft_box.upload')),
                    ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    final horizPad = isWide ? 24.0 : 12.0;

    return LayoutBuilder(
      builder: (context, constraints) {
        final avail = (constraints.maxWidth - horizPad * 2).clamp(200.0, 4000.0);
        final cols = isWide
            ? (avail / 210).floor().clamp(2, 6)
            : (avail / 165).floor().clamp(2, 3);
        const spacing = 14.0;
        final cellWidth = (avail - spacing * (cols - 1)) / cols;
        final thumbHeight = (cellWidth - 8) * 0.75;
        final tileHeight = thumbHeight + 52;

        return RefreshIndicator.adaptive(
          onRefresh: () => _loadDrafts(silent: true),
          child: CustomScrollView(
            slivers: [
              if (_viewMode == _DraftViewMode.grid)
                SliverPadding(
                  padding: EdgeInsets.fromLTRB(horizPad, 16, horizPad, 24),
                  sliver: SliverGrid(
                    gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                      crossAxisCount: cols,
                      mainAxisSpacing: 16,
                      crossAxisSpacing: spacing,
                      mainAxisExtent: tileHeight,
                    ),
                    delegate: SliverChildBuilderDelegate(
                      (context, index) => _buildGridCard(context, filtered[index]),
                      childCount: filtered.length,
                    ),
                  ),
                )
              else
                SliverPadding(
                  padding: EdgeInsets.fromLTRB(horizPad, 8, horizPad, 24),
                  sliver: SliverList(
                    delegate: SliverChildBuilderDelegate(
                      (context, index) => _buildListRow(context, filtered[index]),
                      childCount: filtered.length,
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildGridCard(BuildContext context, DraftFileItem file) {
    final isSelected = _selectedIds.contains(file.id);
    final isHovered = _hoveredId == file.id;
    final showCheck = isSelected || _selectedIds.isNotEmpty || isHovered;
    final category = _classifyFile(file);
    final ext = DraftMediaRules.getFileExtension(file.name).toUpperCase();

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hoveredId = file.id),
      onExit: (_) {
        if (_hoveredId == file.id) setState(() => _hoveredId = null);
      },
      child: Material(
        color: isSelected
            ? AppColors.primary(context).withValues(alpha: 0.08)
            : (isHovered
                  ? AppColors.fill(context).withValues(alpha: 0.45)
                  : Colors.transparent),
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () {
            if (_selectedIds.isNotEmpty) {
              _toggleSelect(file.id);
            } else {
              _openPreview(file);
            }
          },
          onLongPress: () => _showDraftActionSheet(file),
          onSecondaryTapUp: (_) => _showDraftActionSheet(file),
          child: Padding(
            padding: const EdgeInsets.all(4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: isSelected
                                ? AppColors.primary(context)
                                : AppColors.separator(context).withValues(
                                    alpha: 0.35,
                                  ),
                            width: isSelected ? 2 : 0.6,
                          ),
                        ),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(9.5),
                          child: _DraftThumbnail(file: file, category: category),
                        ),
                      ),
                      if (showCheck)
                        Positioned(
                          top: 6,
                          left: 6,
                          child: Container(
                            width: 24,
                            height: 24,
                            decoration: BoxDecoration(
                              color: AppColors.background(context).withValues(
                                alpha: 0.92,
                              ),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Checkbox(
                              value: isSelected,
                              onChanged: (_) => _toggleSelect(file.id),
                              visualDensity: VisualDensity.compact,
                              materialTapTargetSize:
                                  MaterialTapTargetSize.shrinkWrap,
                            ),
                          ),
                        ),
                      if (ext.isNotEmpty)
                        Positioned(
                          top: 6,
                          right: 6,
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 5,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.black.withValues(alpha: 0.6),
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: Text(
                              ext,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 9.5,
                                fontWeight: FontWeight.w600,
                                letterSpacing: 0.4,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
                const SizedBox(height: 6),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Text(
                    file.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                      color: AppColors.label(context),
                    ),
                  ),
                ),
                const SizedBox(height: 2),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        formatBytes(file.size),
                        style: TextStyle(
                          fontSize: 11,
                          color: AppColors.secondaryLabel(context),
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                      Text(
                        _formatDate(file.createTime),
                        style: TextStyle(
                          fontSize: 11,
                          color: AppColors.secondaryLabel(context),
                          fontFeatures: const [FontFeature.tabularFigures()],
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

  Widget _buildListRow(BuildContext context, DraftFileItem file) {
    final isSelected = _selectedIds.contains(file.id);
    final category = _classifyFile(file);

    return Material(
      color: isSelected
          ? AppColors.primary(context).withValues(alpha: 0.08)
          : Colors.transparent,
      child: InkWell(
        onTap: () {
          if (_selectedIds.isNotEmpty) {
            _toggleSelect(file.id);
          } else {
            _openPreview(file);
          }
        },
        onLongPress: () => _showDraftActionSheet(file),
        onSecondaryTapUp: (_) => _showDraftActionSheet(file),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
          decoration: BoxDecoration(
            border: Border(
              bottom: BorderSide(
                color: AppColors.separator(context).withValues(alpha: 0.35),
                width: 0.5,
              ),
            ),
          ),
          child: Row(
            children: [
              Checkbox(
                value: isSelected,
                onChanged: (_) => _toggleSelect(file.id),
                visualDensity: VisualDensity.compact,
              ),
              const SizedBox(width: 8),
              SizedBox(
                width: 36,
                height: 36,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: _DraftThumbnail(file: file, category: category),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      file.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w500,
                        color: AppColors.label(context),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${file.mimeType} · ${formatBytes(file.size)} · ${_formatDate(file.createTime)}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 11.5,
                        color: AppColors.secondaryLabel(context),
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: _tr('Quick Import', '快速导入'),
                onPressed: _isSubmitting ? null : () => _commitSingle(file),
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.fileDown,
                  size: 16,
                  color: Theme.of(context).colorScheme.primary,
                ),
              ),
              IconButton(
                tooltip: context.l10n.t('common.delete'),
                onPressed:
                    _isSubmitting ? null : () => _confirmDelete([file]),
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.trash2,
                  size: 16,
                  color: AppColors.destructive(context),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SegmentLabel extends StatelessWidget {
  final String label;
  final int count;

  const _SegmentLabel({required this.label, required this.count});

  @override
  Widget build(BuildContext context) {
    return FittedBox(
      fit: BoxFit.scaleDown,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            label,
            style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500),
          ),
          const SizedBox(width: 4),
          Text(
            '$count',
            style: TextStyle(
              fontSize: 11,
              color: AppColors.secondaryLabel(context),
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}

class _ViewModeToggle extends StatelessWidget {
  final _DraftViewMode viewMode;
  final ValueChanged<_DraftViewMode> onChanged;

  const _ViewModeToggle({required this.viewMode, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return SegmentedButton<_DraftViewMode>(
      showSelectedIcon: false,
      style: const ButtonStyle(
        visualDensity: VisualDensity.compact,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      selected: {viewMode},
      onSelectionChanged: (sel) {
        if (sel.isNotEmpty) onChanged(sel.first);
      },
      segments: const [
        ButtonSegment(
          value: _DraftViewMode.grid,
          icon: Icon(LucideIcons.layoutGrid, size: 15),
        ),
        ButtonSegment(
          value: _DraftViewMode.list,
          icon: Icon(LucideIcons.list, size: 15),
        ),
      ],
    );
  }
}

class _DraftThumbnail extends StatelessWidget {
  final DraftFileItem file;
  final _DraftCategory category;

  const _DraftThumbnail({required this.file, required this.category});

  @override
  Widget build(BuildContext context) {
    if (category == _DraftCategory.image && file.url.isNotEmpty) {
      return PremiumImage(
        imageUrl: ApiService().resolveUrl(file.url),
        fit: BoxFit.cover,
      );
    }

    final IconData icon;
    final Color tint;
    switch (category) {
      case _DraftCategory.video:
        icon = LucideIcons.video;
        tint = AppColors.purple(context);
      case _DraftCategory.audio:
        icon = LucideIcons.music;
        tint = AppColors.indigo(context);
      case _DraftCategory.subtitle:
        icon = LucideIcons.fileText;
        tint = AppColors.warning(context);
      case _DraftCategory.image:
      case _DraftCategory.all:
        icon = LucideIcons.file;
        tint = AppColors.secondaryLabel(context);
    }

    return Container(
      color: tint.withValues(alpha: 0.1),
      child: Center(
        child: Icon(icon, size: 28, color: tint),
      ),
    );
  }
}

class _EditableDraftFile {
  final DraftFileItem file;
  final TextEditingController labelController;
  final TextEditingController languageController;
  bool isDefault = false;

  _EditableDraftFile({
    required this.file,
    required this.labelController,
    required this.languageController,
  });

  void dispose() {
    labelController.dispose();
    languageController.dispose();
  }
}

class _DraftMergeSheet extends StatefulWidget {
  final String libraryId;
  final List<DraftFileItem> files;
  final String baseTitle;

  const _DraftMergeSheet({
    required this.libraryId,
    required this.files,
    required this.baseTitle,
  });

  @override
  State<_DraftMergeSheet> createState() => _DraftMergeSheetState();
}

class _DraftMergeSheetState extends State<_DraftMergeSheet> {
  final _api = ApiService();
  late final TextEditingController _titleController;
  late final List<_EditableDraftFile> _items;
  late String _mediaType;
  bool _isSaving = false;

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.baseTitle);
    _items = widget.files
        .map(
          (f) => _EditableDraftFile(
            file: f,
            labelController: TextEditingController(),
            languageController: TextEditingController(),
          ),
        )
        .toList();
    _mediaType = DraftMediaRules.guessMediaType(widget.files) ?? 'VIDEO';
  }

  @override
  void dispose() {
    _titleController.dispose();
    for (final item in _items) {
      item.dispose();
    }
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  String? _compositionError() {
    final files = _items.map((e) => e.file).toList();
    if (!DraftMediaRules.isValidComposition(_mediaType, files)) {
      return _tr(
        'Selected files do not satisfy $_mediaType composition rules.',
        '所选文件组合不符合 $_mediaType 的媒体构成规则。',
      );
    }
    var defaultCaptions = 0;
    for (final item in _items) {
      final role = DraftMediaRules.getDraftFileRole(
        _mediaType,
        item.file.name,
        item.file.mimeType,
      );
      if (role == 'CAPTION' && item.isDefault) {
        defaultCaptions++;
      }
    }
    if (defaultCaptions > 1) {
      return _tr(
        'Only one caption can be marked as default.',
        '最多只能将一个字幕设为默认。',
      );
    }
    return null;
  }

  Future<void> _submit() async {
    final title = _titleController.text.trim();
    if (title.isEmpty || _isSaving) return;

    final err = _compositionError();
    if (err != null) {
      AppToast.warning(context, err);
      return;
    }

    final originals = <String>[];
    String? cover;
    final captions = <DraftCaptionPayload>[];

    for (final item in _items) {
      final role = DraftMediaRules.getDraftFileRole(
        _mediaType,
        item.file.name,
        item.file.mimeType,
      );
      if (role == 'ORIGINAL') {
        originals.add(item.file.id);
      } else if (role == 'COVER' && cover == null) {
        cover = item.file.id;
      } else if (role == 'CAPTION') {
        final lang = item.languageController.text.trim();
        final label = item.labelController.text.trim();
        captions.add(
          DraftCaptionPayload(
            draftFileId: item.file.id,
            language: lang.isEmpty ? null : lang,
            label: label.isEmpty ? null : label,
            isDefault: item.isDefault,
          ),
        );
      }
    }

    setState(() => _isSaving = true);
    try {
      await _api.commitMediaDrafts(widget.libraryId, [
        MediaDraftPayload(
          title: title,
          type: _mediaType,
          originals: originals,
          cover: cover,
          captions: captions,
        ),
      ]);
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('draft_box.committed'));
      Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  String _roleLabel(String? role) {
    switch (role) {
      case 'ORIGINAL':
        return _tr('Original', '源文件');
      case 'COVER':
        return _tr('Cover', '封面');
      case 'CAPTION':
        return _tr('Caption', '字幕');
      default:
        return _tr('Not Allowed', '不适用');
    }
  }

  @override
  Widget build(BuildContext context) {
    final compError = _compositionError();
    final compatibleTypes = DraftMediaRules.getCompatibleMediaTypes(
      widget.files,
    );

    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(context.l10n.t('draft_box.merge_media')),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(false),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: FilledButton(
              onPressed:
                  (_isSaving || compError != null || _titleController.text.trim().isEmpty)
                      ? null
                      : _submit,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
              ),
              child: _isSaving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(context.l10n.t('common.confirm')),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 8),
              child: Text(
                _tr('Media Metadata', '媒体信息'),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
            ),
            Card.outlined(
              color: AppColors.card(context),
              margin: EdgeInsets.zero,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: BorderSide(color: AppColors.separator(context), width: 0.5),
              ),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    TextField(
                      controller: _titleController,
                      onChanged: (_) => setState(() {}),
                      decoration: InputDecoration(
                        labelText: context.l10n.t('post.title_label'),
                        hintText: _tr('Media title', '媒体标题'),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Text(
                      context.l10n.t('media.type_label'),
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w500,
                        color: AppColors.secondaryLabel(context),
                      ),
                    ),
                    const SizedBox(height: 8),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: SegmentedButton<String>(
                        showSelectedIcon: false,
                        style: const ButtonStyle(
                          visualDensity: VisualDensity.compact,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        selected: {_mediaType},
                        onSelectionChanged: (sel) {
                          if (sel.isNotEmpty) {
                            setState(() => _mediaType = sel.first);
                          }
                        },
                        segments: [
                          for (final type in DraftMediaRules.mediaTypes)
                            ButtonSegment(
                              value: type,
                              label: Text(
                                context.l10n.mediaType(type),
                                style: TextStyle(
                                  fontSize: 12.5,
                                  color: compatibleTypes.contains(type)
                                      ? null
                                      : AppColors.tertiaryLabel(context),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (compError != null)
              Container(
                margin: const EdgeInsets.symmetric(vertical: 10),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.destructive(context).withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: AppColors.destructive(context).withValues(alpha: 0.35),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      LucideIcons.circleAlert,
                      size: 16,
                      color: AppColors.destructive(context),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        compError,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: AppColors.destructive(context),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            const SizedBox(height: 16),
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 8),
              child: Text(
                _tr('File Roles', '文件角色分配'),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
            ),
            Card.outlined(
              color: AppColors.card(context),
              margin: EdgeInsets.zero,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: BorderSide(color: AppColors.separator(context), width: 0.5),
              ),
              child: Column(
                children: [
                  for (var i = 0; i < _items.length; i++) ...[
                    _buildFileRoleTile(context, _items[i]),
                    if (i < _items.length - 1) const Divider(height: 1),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildFileRoleTile(BuildContext context, _EditableDraftFile item) {
    final role = DraftMediaRules.getDraftFileRole(
      _mediaType,
      item.file.name,
      item.file.mimeType,
    );
    final isCaption = role == 'CAPTION';

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item.file.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w500,
                        color: AppColors.label(context),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${item.file.mimeType} · ${formatBytes(item.file.size)}',
                      style: TextStyle(
                        fontSize: 12,
                        color: AppColors.secondaryLabel(context),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 8,
                  vertical: 4,
                ),
                decoration: BoxDecoration(
                  color: role != null
                      ? AppColors.primary(context).withValues(alpha: 0.12)
                      : AppColors.destructive(context).withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  _roleLabel(role),
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: role != null
                        ? AppColors.primary(context)
                        : AppColors.destructive(context),
                  ),
                ),
              ),
            ],
          ),
          if (isCaption) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  flex: 2,
                  child: TextField(
                    controller: item.labelController,
                    style: const TextStyle(fontSize: 13),
                    decoration: InputDecoration(
                      isDense: true,
                      hintText: _tr('Label (e.g. English)', '标签（如 中文）'),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: item.languageController,
                    style: const TextStyle(fontSize: 13),
                    decoration: const InputDecoration(
                      isDense: true,
                      hintText: 'en',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Switch(
                      value: item.isDefault,
                      onChanged: (checked) {
                        setState(() {
                          if (checked) {
                            for (final other in _items) {
                              if (other != item) other.isDefault = false;
                            }
                          }
                          item.isDefault = checked;
                        });
                      },
                    ),
                    const SizedBox(width: 4),
                    Text(
                      _tr('Default', '默认'),
                      style: TextStyle(
                        fontSize: 12,
                        color: AppColors.secondaryLabel(context),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _DraftPreviewSheet extends StatefulWidget {
  final DraftFileItem file;
  final _DraftCategory category;
  final VoidCallback onImport;
  final VoidCallback onDelete;

  const _DraftPreviewSheet({
    required this.file,
    required this.category,
    required this.onImport,
    required this.onDelete,
  });

  @override
  State<_DraftPreviewSheet> createState() => _DraftPreviewSheetState();
}

class _DraftPreviewSheetState extends State<_DraftPreviewSheet> {
  final _api = ApiService();
  VideoPlayerController? _player;
  bool _playerLoading = false;
  String? _playerError;
  String? _textContent;
  bool _textLoading = false;

  @override
  void initState() {
    super.initState();
    if (widget.category == _DraftCategory.video ||
        widget.category == _DraftCategory.audio) {
      unawaited(_initPlayer());
    } else if (widget.category == _DraftCategory.subtitle ||
        widget.file.mimeType.startsWith('text/')) {
      unawaited(_loadText());
    }
  }

  Future<void> _initPlayer() async {
    if (widget.file.url.isEmpty) return;
    setState(() => _playerLoading = true);
    try {
      final controller = VideoPlayerController.networkUrl(
        Uri.parse(_api.resolveUrl(widget.file.url)),
        httpHeaders: _api.authHeaders,
      );
      await controller.initialize();
      controller.addListener(_onPlayerUpdate);
      if (!mounted) {
        await controller.dispose();
        return;
      }
      setState(() {
        _player = controller;
        _playerLoading = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _playerLoading = false;
          _playerError = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  void _onPlayerUpdate() {
    if (mounted) setState(() {});
  }

  Future<void> _loadText() async {
    if (widget.file.url.isEmpty) return;
    setState(() => _textLoading = true);
    try {
      final res = await _api.client.get(
        Uri.parse(_api.resolveUrl(widget.file.url)),
        headers: _api.authHeaders,
      );
      if (mounted) {
        setState(() {
          _textLoading = false;
          _textContent = res.body;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _textLoading = false);
    }
  }

  @override
  void dispose() {
    _player?.removeListener(_onPlayerUpdate);
    _player?.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  String _formatDuration(Duration d) {
    final mins = d.inMinutes.remainder(60).toString().padLeft(2, '0');
    final secs = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '${d.inHours > 0 ? '${d.inHours}:' : ''}$mins:$secs';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background(context),
      appBar: AppBar(
        title: Text(
          widget.file.name,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          IconButton(
            tooltip: context.l10n.t('common.delete'),
            onPressed: widget.onDelete,
            icon: Icon(
              LucideIcons.trash2,
              size: 18,
              color: AppColors.destructive(context),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: FilledButton(
              onPressed: widget.onImport,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
              ),
              child: Text(_tr('Import', '导入')),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            children: [
              Text(
                '${widget.file.mimeType} · ${formatBytes(widget.file.size)}',
                style: TextStyle(
                  fontSize: 12,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
              const SizedBox(height: 12),
              Expanded(child: _buildPreviewContent(context)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildPreviewContent(BuildContext context) {
    if (widget.category == _DraftCategory.image && widget.file.url.isNotEmpty) {
      return Center(
        child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: PremiumImage(
            imageUrl: _api.resolveUrl(widget.file.url),
            fit: BoxFit.contain,
          ),
        ),
      );
    }

    if (widget.category == _DraftCategory.video ||
        widget.category == _DraftCategory.audio) {
      if (_playerLoading) {
        return const Center(child: CircularProgressIndicator());
      }
      if (_playerError != null || _player == null) {
        return Center(
          child: Text(
            _playerError ?? _tr('Unable to load media.', '无法加载媒体预览。'),
            style: TextStyle(color: AppColors.secondaryLabel(context)),
          ),
        );
      }

      final controller = _player!;
      final pos = controller.value.position;
      final dur = controller.value.duration;
      final maxMs = dur.inMilliseconds > 0 ? dur.inMilliseconds.toDouble() : 1.0;

      return Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (widget.category == _DraftCategory.video)
            Expanded(
              child: Center(
                child: AspectRatio(
                  aspectRatio: controller.value.aspectRatio > 0
                      ? controller.value.aspectRatio
                      : 16 / 9,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(12),
                    child: VideoPlayer(controller),
                  ),
                ),
              ),
            )
          else
            Container(
              width: 96,
              height: 96,
              decoration: BoxDecoration(
                color: AppColors.indigo(context).withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(24),
              ),
              child: Icon(
                LucideIcons.music,
                size: 42,
                color: AppColors.indigo(context),
              ),
            ),
          const SizedBox(height: 16),
          Row(
            children: [
              IconButton(
                onPressed: () {
                  if (controller.value.isPlaying) {
                    controller.pause();
                  } else {
                    controller.play();
                  }
                },
                icon: Icon(
                  controller.value.isPlaying
                      ? LucideIcons.pause
                      : LucideIcons.play,
                  size: 22,
                ),
              ),
              Expanded(
                child: Slider(
                  value: pos.inMilliseconds.toDouble().clamp(0.0, maxMs),
                  min: 0.0,
                  max: maxMs,
                  onChanged: (v) {
                    controller.seekTo(Duration(milliseconds: v.round()));
                  },
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '${_formatDuration(pos)} / ${_formatDuration(dur)}',
                style: TextStyle(
                  fontSize: 12,
                  color: AppColors.secondaryLabel(context),
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
        ],
      );
    }

    if (_textLoading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_textContent != null) {
      return Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.secondaryBackground(context),
          borderRadius: BorderRadius.circular(12),
        ),
        child: SingleChildScrollView(
          child: Text(
            _textContent!,
            style: TextStyle(
              fontSize: 12.5,
              fontFamily: 'monospace',
              color: AppColors.label(context),
            ),
          ),
        ),
      );
    }

    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            LucideIcons.fileText,
            size: 42,
            color: AppColors.secondaryLabel(context),
          ),
          const SizedBox(height: 10),
          Text(
            widget.file.name,
            style: TextStyle(color: AppColors.secondaryLabel(context)),
          ),
        ],
      ),
    );
  }
}
