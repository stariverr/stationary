import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import 'app_toast.dart';
import 'premium_image.dart';
import 'shared_components.dart';

class CreateMediaSheet {
  static Future<void> show(
    BuildContext context, {
    required String libraryId,
    bool attachMode = false,
    ValueChanged<List<String>>? onCreated,
  }) {
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 680),
      builder: (ctx) => _CreateMediaBody(
        libraryId: libraryId,
        attachMode: attachMode,
        onCommitted: (mediaIds) {
          Navigator.pop(ctx);
          onCreated?.call(mediaIds);
        },
        onCancel: () => Navigator.pop(ctx),
      ),
    );
  }

  static Future<StagedDraftGroup?> showForPostDraft(
    BuildContext context, {
    required String libraryId,
  }) {
    return showModalBottomSheet<StagedDraftGroup>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 680),
      builder: (ctx) => _CreateMediaBody(
        libraryId: libraryId,
        stageOnly: true,
        onStaged: (group) => Navigator.pop(ctx, group),
        onCancel: () => Navigator.pop(ctx),
      ),
    );
  }
}

class CreatePostSheet {
  static Future<void> show(
    BuildContext context, {
    VoidCallback? onCreated,
  }) {
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 740),
      builder: (ctx) => _CreatePostBody(
        onCreated: () {
          Navigator.pop(ctx);
          onCreated?.call();
        },
        onCancel: () => Navigator.pop(ctx),
      ),
    );
  }
}

class StagedDraftGroup {
  final String tempId;
  final String title;
  final String mediaType;
  final List<DraftFileItem> files;
  final Set<String> newlyUploadedIds;

  const StagedDraftGroup({
    required this.tempId,
    required this.title,
    required this.mediaType,
    required this.files,
    required this.newlyUploadedIds,
  });

  MediaDraftPayload toPayload() => DraftMediaRules.buildMediaDraft(
        title: title,
        mediaType: mediaType,
        files: files,
      );
}

class _CreateMediaBody extends StatefulWidget {
  final String libraryId;
  final bool attachMode;
  final bool stageOnly;
  final ValueChanged<List<String>>? onCommitted;
  final ValueChanged<StagedDraftGroup>? onStaged;
  final VoidCallback onCancel;

  const _CreateMediaBody({
    required this.libraryId,
    this.attachMode = false,
    this.stageOnly = false,
    this.onCommitted,
    this.onStaged,
    required this.onCancel,
  });

  @override
  State<_CreateMediaBody> createState() => _CreateMediaBodyState();
}

class _CreateMediaBodyState extends State<_CreateMediaBody> {
  final TextEditingController _titleCtrl = TextEditingController();
  final List<DraftFileItem> _sessionFiles = [];
  final Set<String> _newlyUploadedIds = {};
  final Set<String> _preExistingDraftIds = {};

  String _mediaType = 'IMAGE';
  bool _isUploading = false;
  bool _isSubmitting = false;
  bool _committed = false;

  @override
  void dispose() {
    if (!_committed && _newlyUploadedIds.isNotEmpty) {
      for (final id in _newlyUploadedIds) {
        unawaited(ApiService().deleteDraftFile(id).catchError((_) {}));
      }
    }
    _titleCtrl.dispose();
    super.dispose();
  }

  List<String> get _compatibleTypes =>
      DraftMediaRules.getCompatibleMediaTypes(_sessionFiles);

  bool get _isValidComposition =>
      _sessionFiles.isNotEmpty &&
      DraftMediaRules.isValidComposition(_mediaType, _sessionFiles);

  void _syncTypeAndTitle() {
    if (_sessionFiles.isEmpty) return;
    final compatible = _compatibleTypes;
    if (!compatible.contains(_mediaType)) {
      _mediaType = DraftMediaRules.guessMediaType(_sessionFiles) ?? 'IMAGE';
    }
    if (_titleCtrl.text.trim().isEmpty) {
      final firstName = _sessionFiles.first.name;
      final dot = firstName.lastIndexOf('.');
      _titleCtrl.text = dot > 0 ? firstName.substring(0, dot) : firstName;
    }
  }

  Future<void> _pickAndUploadFiles() async {
    try {
      final result = await FilePicker.platform.pickFiles(
        allowMultiple: true,
        withData: true,
      );
      if (result == null || result.files.isEmpty || !mounted) return;

      final inputs = <UploadFileInput>[];
      for (final file in result.files) {
        if (file.bytes != null) {
          inputs.add(
            UploadFileInput(
              name: file.name,
              size: file.bytes!.length,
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
        }
      }
      if (inputs.isEmpty) return;

      setState(() => _isUploading = true);
      final appState = AppScope.read(context);
      final uploaded = await appState.enqueueDraftUploads(
        inputs,
        libraryId: widget.libraryId,
      );
      if (!mounted) return;
      setState(() {
        for (final draft in uploaded) {
          if (!_sessionFiles.any((f) => f.id == draft.id)) {
            _sessionFiles.add(draft);
            _newlyUploadedIds.add(draft.id);
          }
        }
        _syncTypeAndTitle();
        _isUploading = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() => _isUploading = false);
        AppToast.error(context, e.toString());
      }
    }
  }

  Future<void> _openDraftPicker() async {
    final selected = await showModalBottomSheet<List<DraftFileItem>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 560),
      builder: (ctx) => _DraftBoxPickerSheet(
        libraryId: widget.libraryId,
        initialSelectedIds: _sessionFiles.map((f) => f.id).toSet(),
      ),
    );
    if (selected == null || !mounted) return;
    setState(() {
      final selectedIds = selected.map((e) => e.id).toSet();
      _sessionFiles.removeWhere((f) {
        if (selectedIds.contains(f.id)) return false;
        if (_newlyUploadedIds.remove(f.id)) {
          unawaited(ApiService().deleteDraftFile(f.id).catchError((_) {}));
        }
        _preExistingDraftIds.remove(f.id);
        return true;
      });
      for (final item in selected) {
        if (!_sessionFiles.any((f) => f.id == item.id)) {
          _sessionFiles.add(item);
          _preExistingDraftIds.add(item.id);
        }
      }
      _syncTypeAndTitle();
    });
  }

  Future<void> _removeFile(DraftFileItem file) async {
    final isNew = _newlyUploadedIds.remove(file.id);
    _preExistingDraftIds.remove(file.id);
    setState(() {
      _sessionFiles.removeWhere((f) => f.id == file.id);
      _syncTypeAndTitle();
    });
    if (isNew) {
      unawaited(ApiService().deleteDraftFile(file.id).catchError((_) {}));
    }
  }

  Future<void> _submit() async {
    final title = _titleCtrl.text.trim();
    if (title.isEmpty || !_isValidComposition || _isSubmitting) return;

    if (widget.stageOnly) {
      _committed = true;
      widget.onStaged?.call(
        StagedDraftGroup(
          tempId: 'draft_${DateTime.now().microsecondsSinceEpoch}',
          title: title,
          mediaType: _mediaType,
          files: List<DraftFileItem>.from(_sessionFiles),
          newlyUploadedIds: Set<String>.from(_newlyUploadedIds),
        ),
      );
      return;
    }

    setState(() => _isSubmitting = true);
    try {
      final payload = DraftMediaRules.buildMediaDraft(
        title: title,
        mediaType: _mediaType,
        files: _sessionFiles,
      );
      final mediaIds = await ApiService().commitMediaDrafts(
        widget.libraryId,
        [payload],
      );
      _committed = true;
      if (!mounted) return;
      final appState = AppScope.read(context);
      appState.notifyDataChanged();
      unawaited(appState.refreshDraftCount());
      AppToast.success(context, context.l10n.t('draft_box.committed'));
      widget.onCommitted?.call(mediaIds);
    } catch (e) {
      if (mounted) {
        setState(() => _isSubmitting = false);
        AppToast.error(context, e.toString());
      }
    }
  }

  String _formatBytes(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colorScheme = theme.colorScheme;
    final title = widget.attachMode
        ? l10n.t('post_detail.upload_create')
        : l10n.t('media.create_btn');
    final canSubmit =
        _titleCtrl.text.trim().isNotEmpty &&
        _isValidComposition &&
        !_isUploading &&
        !_isSubmitting;
    final maxHeight = MediaQuery.sizeOf(context).height * 0.85;
    final typeOptions = _compatibleTypes.isEmpty
        ? DraftMediaRules.mediaTypes
        : _compatibleTypes;

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: maxHeight),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: Row(
                children: [
                  TextButton(
                    onPressed: _isSubmitting ? null : widget.onCancel,
                    child: Text(l10n.t('common.cancel')),
                  ),
                  Expanded(
                    child: Text(
                      title,
                      textAlign: TextAlign.center,
                      style: theme.textTheme.titleMedium,
                    ),
                  ),
                  FilledButton(
                    onPressed: canSubmit ? _submit : null,
                    child: _isSubmitting
                        ? SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: colorScheme.onPrimary,
                            ),
                          )
                        : Text(
                            widget.stageOnly
                                ? (l10n.isZh ? '添加到帖子' : 'Stage')
                                : l10n.t('common.create'),
                          ),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Card.outlined(
                      color: colorScheme.surfaceContainerLow,
                      child: Padding(
                        padding: const EdgeInsets.all(18),
                        child: Column(
                          children: [
                            Icon(
                              LucideIcons.upload,
                              size: 28,
                              color: colorScheme.primary,
                            ),
                            const SizedBox(height: 8),
                            Text(
                              l10n.isZh
                                  ? '选择本地文件上传，或从草稿箱选取已暂存文件'
                                  : 'Upload local files or pick staged files from Draft Box',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 13,
                                color: colorScheme.onSurfaceVariant,
                              ),
                            ),
                            const SizedBox(height: 14),
                            Wrap(
                              spacing: 10,
                              runSpacing: 8,
                              alignment: WrapAlignment.center,
                              children: [
                                FilledButton.icon(
                                  onPressed: _isUploading
                                      ? null
                                      : _pickAndUploadFiles,
                                  icon: _isUploading
                                      ? SizedBox(
                                          width: 14,
                                          height: 14,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                            color: colorScheme.onPrimary,
                                          ),
                                        )
                                      : const Icon(LucideIcons.plus, size: 16),
                                  label: Text(l10n.t('draft_box.upload')),
                                ),
                                OutlinedButton.icon(
                                  onPressed: _isUploading
                                      ? null
                                      : _openDraftPicker,
                                  icon: const Icon(
                                    LucideIcons.folderOpen,
                                    size: 16,
                                  ),
                                  label: Text(l10n.t('draft_box.title')),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                    if (_sessionFiles.isNotEmpty) ...[
                      const SizedBox(height: 16),
                      TextField(
                        controller: _titleCtrl,
                        decoration: InputDecoration(
                          labelText: l10n.t('post.title_label'),
                          hintText: l10n.t('media.untitled'),
                        ),
                        onChanged: (_) => setState(() {}),
                      ),
                      const SizedBox(height: 14),
                      Text(
                        l10n.t('media.type_label'),
                        style: theme.textTheme.labelMedium?.copyWith(
                          color: colorScheme.onSurfaceVariant,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          for (final type in typeOptions)
                            ChoiceChip(
                              label: Text(l10n.mediaType(type)),
                              selected: _mediaType == type,
                              onSelected: (_) =>
                                  setState(() => _mediaType = type),
                            ),
                        ],
                      ),
                      const SizedBox(height: 14),
                      Card.outlined(
                        clipBehavior: Clip.antiAlias,
                        child: Column(
                          children: [
                            for (var i = 0; i < _sessionFiles.length; i++) ...[
                              if (i > 0) const Divider(height: 1),
                              _DraftFileRoleRow(
                                file: _sessionFiles[i],
                                role: DraftMediaRules.getDraftFileRole(
                                  _mediaType,
                                  _sessionFiles[i].name,
                                  _sessionFiles[i].mimeType,
                                ),
                                sizeText: _formatBytes(_sessionFiles[i].size),
                                onRemove: () => _removeFile(_sessionFiles[i]),
                              ),
                            ],
                          ],
                        ),
                      ),
                      if (!_isValidComposition) ...[
                        const SizedBox(height: 12),
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: colorScheme.errorContainer,
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Row(
                            children: [
                              Icon(
                                LucideIcons.circleAlert,
                                size: 16,
                                color: colorScheme.onErrorContainer,
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  l10n.isZh
                                      ? '当前文件组合与所选媒体类型不兼容，请调整文件或切换媒体类型。'
                                      : 'Selected files do not form a valid ${l10n.mediaType(_mediaType)} composition.',
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    color: colorScheme.onErrorContainer,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ],
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DraftFileRoleRow extends StatelessWidget {
  final DraftFileItem file;
  final String? role;
  final String sizeText;
  final VoidCallback onRemove;

  const _DraftFileRoleRow({
    required this.file,
    required this.role,
    required this.sizeText,
    required this.onRemove,
  });

  @override
  Widget build(BuildContext context) {
    final colorScheme = Theme.of(context).colorScheme;
    final isImage = file.mimeType.startsWith('image/');
    return ListTile(
      leading: ClipRRect(
        borderRadius: BorderRadius.circular(7),
        child: SizedBox(
          width: 36,
          height: 36,
          child: isImage && file.url.isNotEmpty
              ? PremiumImage(
                  imageUrl: ApiService().resolveUrl(file.url),
                  fit: BoxFit.cover,
                )
              : ColoredBox(
                  color: colorScheme.surfaceContainer,
                  child: Icon(
                    file.mimeType.startsWith('video/')
                        ? LucideIcons.video
                        : file.mimeType.startsWith('audio/')
                        ? LucideIcons.music
                        : LucideIcons.file,
                    size: 16,
                    color: colorScheme.onSurfaceVariant,
                  ),
                ),
        ),
      ),
      title: Text(
        file.name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontSize: 13.5),
      ),
      subtitle: Text(
        sizeText,
        style: TextStyle(
          fontSize: 11.5,
          fontFeatures: const [FontFeature.tabularFigures()],
          color: colorScheme.onSurfaceVariant,
        ),
      ),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: role == null
                  ? colorScheme.errorContainer
                  : colorScheme.secondaryContainer,
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              role ?? (context.l10n.isZh ? '不兼容' : 'Invalid'),
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w600,
                color: role == null
                    ? colorScheme.onErrorContainer
                    : colorScheme.onSecondaryContainer,
              ),
            ),
          ),
          IconButton(
            onPressed: onRemove,
            visualDensity: VisualDensity.compact,
            icon: const Icon(LucideIcons.x, size: 16),
          ),
        ],
      ),
    );
  }
}

class _DraftBoxPickerSheet extends StatefulWidget {
  final String libraryId;
  final Set<String> initialSelectedIds;

  const _DraftBoxPickerSheet({
    required this.libraryId,
    required this.initialSelectedIds,
  });

  @override
  State<_DraftBoxPickerSheet> createState() => _DraftBoxPickerSheetState();
}

class _DraftBoxPickerSheetState extends State<_DraftBoxPickerSheet> {
  final TextEditingController _searchCtrl = TextEditingController();
  List<DraftFileItem> _files = const [];
  late Set<String> _selectedIds;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _selectedIds = Set<String>.from(widget.initialSelectedIds);
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final list = await ApiService().fetchDraftFiles(widget.libraryId);
      if (mounted) {
        setState(() {
          _files = list;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() => _loading = false);
        AppToast.error(context, e.toString());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final query = _searchCtrl.text.trim().toLowerCase();
    final filtered = query.isEmpty
        ? _files
        : _files.where((f) => f.name.toLowerCase().contains(query)).toList();

    return SizedBox(
      height: MediaQuery.sizeOf(context).height * 0.72,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Row(
              children: [
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: Text(l10n.t('common.cancel')),
                ),
                Expanded(
                  child: Text(
                    l10n.t('draft_box.title'),
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
                FilledButton(
                  onPressed: () {
                    final selected = _files
                        .where((f) => _selectedIds.contains(f.id))
                        .toList();
                    Navigator.pop(context, selected);
                  },
                  child: Text(l10n.t('common.done')),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
            child: TextField(
              controller: _searchCtrl,
              decoration: InputDecoration(
                hintText: l10n.t('common.search'),
                prefixIcon: const Icon(LucideIcons.search, size: 16),
                isDense: true,
              ),
              onChanged: (_) => setState(() {}),
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : filtered.isEmpty
                ? Center(
                    child: Text(
                      l10n.t('draft_box.empty'),
                      style: TextStyle(color: colorScheme.onSurfaceVariant),
                    ),
                  )
                : ListView.separated(
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (ctx, i) {
                      final f = filtered[i];
                      final checked = _selectedIds.contains(f.id);
                      return CheckboxListTile(
                        value: checked,
                        controlAffinity: ListTileControlAffinity.leading,
                        title: Text(
                          f.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        onChanged: (val) {
                          setState(() {
                            if (val == true) {
                              _selectedIds.add(f.id);
                            } else {
                              _selectedIds.remove(f.id);
                            }
                          });
                        },
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

class _StagedPostMediaItem {
  final String key;
  final String title;
  final String type;
  final bool isExisting;
  final MediaListItem? existingMedia;
  final StagedDraftGroup? draftGroup;

  const _StagedPostMediaItem({
    required this.key,
    required this.title,
    required this.type,
    required this.isExisting,
    this.existingMedia,
    this.draftGroup,
  });

  Map<String, dynamic> toMediaItemJson() {
    if (isExisting && existingMedia != null) {
      return {'kind': 'existing', 'media_id': existingMedia!.id};
    }
    return {
      'kind': 'draft',
      'draft': draftGroup!.toPayload().toJson(),
    };
  }
}

class _CreatePostBody extends StatefulWidget {
  final VoidCallback onCreated;
  final VoidCallback onCancel;

  const _CreatePostBody({
    required this.onCreated,
    required this.onCancel,
  });

  @override
  State<_CreatePostBody> createState() => _CreatePostBodyState();
}

class _CreatePostBodyState extends State<_CreatePostBody> {
  final TextEditingController _titleCtrl = TextEditingController();
  final TextEditingController _descCtrl = TextEditingController();

  List<TagItem> _availableTags = const [];
  final List<String> _selectedTagIds = [];
  final List<_StagedPostMediaItem> _stagedItems = [];
  bool _submitting = false;
  bool _submitted = false;
  String? _loadedLibraryId;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final libId = AppScope.of(context).activeLibraryId;
    if (libId != null && libId != _loadedLibraryId) {
      _loadedLibraryId = libId;
      _loadTags(libId);
    }
  }

  @override
  void dispose() {
    if (!_submitted) {
      for (final item in _stagedItems) {
        final draft = item.draftGroup;
        if (draft != null) {
          for (final id in draft.newlyUploadedIds) {
            unawaited(ApiService().deleteDraftFile(id).catchError((_) {}));
          }
        }
      }
    }
    _titleCtrl.dispose();
    _descCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadTags(String libraryId) async {
    try {
      final list = await ApiService().fetchTags(libraryId);
      if (mounted) {
        setState(() => _availableTags = list);
      }
    } catch (_) {}
  }

  List<String> get _selectedTagNames {
    return _selectedTagIds
        .map(
          (id) =>
              _availableTags.where((t) => t.id == id).firstOrNull?.name ?? '',
        )
        .where((name) => name.isNotEmpty)
        .toList();
  }

  Future<void> _handleAddTag(String name) async {
    final libraryId = AppScope.read(context).activeLibraryId;
    if (libraryId == null) return;
    final existing = _availableTags
        .where((t) => t.name.toLowerCase() == name.toLowerCase())
        .firstOrNull;
    String? tagId = existing?.id;
    if (tagId == null) {
      try {
        final created = await ApiService().createTag(libraryId, name: name);
        if (!mounted) return;
        setState(() {
          _availableTags = [..._availableTags, created];
        });
        tagId = created.id;
      } catch (e) {
        if (mounted) AppToast.error(context, e.toString());
        return;
      }
    }
    if (!_selectedTagIds.contains(tagId)) {
      setState(() => _selectedTagIds.add(tagId!));
    }
  }

  void _handleRemoveTag(String name) {
    final existing = _availableTags
        .where((t) => t.name.toLowerCase() == name.toLowerCase())
        .firstOrNull;
    if (existing != null) {
      setState(() => _selectedTagIds.remove(existing.id));
    }
  }

  Future<void> _pickOrphanMedia() async {
    final libraryId = AppScope.read(context).activeLibraryId;
    if (libraryId == null) return;
    final currentExistingIds = _stagedItems
        .where((i) => i.isExisting && i.existingMedia != null)
        .map((i) => i.existingMedia!.id)
        .toSet();

    final picked = await showModalBottomSheet<List<MediaListItem>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 560),
      builder: (ctx) => _OrphanMediaPickerSheet(
        libraryId: libraryId,
        initialSelectedIds: currentExistingIds,
      ),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _stagedItems.removeWhere((i) => i.isExisting);
      for (final m in picked) {
        _stagedItems.add(
          _StagedPostMediaItem(
            key: 'existing_${m.id}',
            title: (m.title?.isNotEmpty == true)
                ? m.title!
                : context.l10n.t('media.untitled'),
            type: m.type,
            isExisting: true,
            existingMedia: m,
          ),
        );
      }
    });
  }

  Future<void> _stageNewDraftMedia() async {
    final libraryId = AppScope.read(context).activeLibraryId;
    if (libraryId == null) return;
    final staged = await CreateMediaSheet.showForPostDraft(
      context,
      libraryId: libraryId,
    );
    if (staged == null || !mounted) return;
    setState(() {
      _stagedItems.add(
        _StagedPostMediaItem(
          key: staged.tempId,
          title: staged.title,
          type: staged.mediaType,
          isExisting: false,
          draftGroup: staged,
        ),
      );
    });
  }

  void _moveItem(int index, int delta) {
    final target = index + delta;
    if (target < 0 || target >= _stagedItems.length) return;
    setState(() {
      final item = _stagedItems.removeAt(index);
      _stagedItems.insert(target, item);
    });
  }

  void _removeItem(int index) {
    final removed = _stagedItems[index];
    final draft = removed.draftGroup;
    if (draft != null) {
      for (final id in draft.newlyUploadedIds) {
        unawaited(ApiService().deleteDraftFile(id).catchError((_) {}));
      }
    }
    setState(() => _stagedItems.removeAt(index));
  }

  Future<void> _submit() async {
    final libraryId = AppScope.read(context).activeLibraryId;
    final title = _titleCtrl.text.trim();
    if (libraryId == null || title.isEmpty || _submitting) return;

    setState(() => _submitting = true);
    try {
      await ApiService().createPost(
        libraryId: libraryId,
        title: title,
        description: _descCtrl.text.trim(),
        tagIds: _selectedTagIds,
        mediaItems: _stagedItems.map((i) => i.toMediaItemJson()).toList(),
      );
      _submitted = true;
      if (!mounted) return;
      final appState = AppScope.read(context);
      appState.notifyDataChanged();
      unawaited(appState.refreshDraftCount());
      AppToast.success(
        context,
        context.l10n.isZh ? '帖子创建成功。' : 'Post created.',
      );
      widget.onCreated();
    } catch (e) {
      if (mounted) {
        setState(() => _submitting = false);
        AppToast.error(context, e.toString());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colorScheme = theme.colorScheme;
    final canSubmit = _titleCtrl.text.trim().isNotEmpty && !_submitting;
    final maxHeight = MediaQuery.sizeOf(context).height * 0.88;

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: maxHeight),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: Row(
                children: [
                  TextButton(
                    onPressed: _submitting ? null : widget.onCancel,
                    child: Text(l10n.t('common.cancel')),
                  ),
                  Expanded(
                    child: Text(
                      l10n.t('post.create_btn'),
                      textAlign: TextAlign.center,
                      style: theme.textTheme.titleMedium,
                    ),
                  ),
                  FilledButton(
                    onPressed: canSubmit ? _submit : null,
                    child: _submitting
                        ? SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: colorScheme.onPrimary,
                            ),
                          )
                        : Text(l10n.t('common.create')),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    TextField(
                      controller: _titleCtrl,
                      decoration: InputDecoration(
                        labelText: l10n.t('post.title_label'),
                        hintText: l10n.t('post.untitled'),
                      ),
                      onChanged: (_) => setState(() {}),
                    ),
                    const SizedBox(height: 14),
                    TextField(
                      controller: _descCtrl,
                      minLines: 2,
                      maxLines: 5,
                      decoration: InputDecoration(
                        labelText: l10n.t('common.description'),
                        hintText: l10n.t('common.no_description'),
                        alignLabelWithHint: true,
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      l10n.t('common.tags'),
                      style: theme.textTheme.labelMedium?.copyWith(
                        color: colorScheme.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(height: 8),
                    TagEditor(
                      tags: _selectedTagNames,
                      availableTags: _availableTags,
                      onAddTag: _handleAddTag,
                      onRemoveTag: _handleRemoveTag,
                    ),
                    const SizedBox(height: 18),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      alignment: WrapAlignment.spaceBetween,
                      children: [
                        Text(
                          l10n.isZh ? '关联媒体' : 'Attached Media',
                          style: theme.textTheme.labelMedium?.copyWith(
                            color: colorScheme.onSurfaceVariant,
                          ),
                        ),
                        Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          children: [
                            OutlinedButton.icon(
                              onPressed: _pickOrphanMedia,
                              icon: const Icon(LucideIcons.link, size: 14),
                              label: Text(l10n.t('post_detail.link_orphan')),
                            ),
                            FilledButton.tonalIcon(
                              onPressed: _stageNewDraftMedia,
                              icon: const Icon(LucideIcons.upload, size: 14),
                              label: Text(l10n.t('post_detail.upload_create')),
                            ),
                          ],
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    if (_stagedItems.isEmpty)
                      Card.outlined(
                        color: colorScheme.surfaceContainerLow,
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Text(
                            l10n.t('post_detail.no_media'),
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              fontSize: 13,
                              color: colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ),
                      )
                    else
                      Card.outlined(
                        clipBehavior: Clip.antiAlias,
                        child: Column(
                          children: [
                            for (var i = 0; i < _stagedItems.length; i++) ...[
                              if (i > 0) const Divider(height: 1),
                              _StagedPostMediaRow(
                                item: _stagedItems[i],
                                canMoveUp: i > 0,
                                canMoveDown: i < _stagedItems.length - 1,
                                onMoveUp: () => _moveItem(i, -1),
                                onMoveDown: () => _moveItem(i, 1),
                                onRemove: () => _removeItem(i),
                              ),
                            ],
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StagedPostMediaRow extends StatelessWidget {
  final _StagedPostMediaItem item;
  final bool canMoveUp;
  final bool canMoveDown;
  final VoidCallback onMoveUp;
  final VoidCallback onMoveDown;
  final VoidCallback onRemove;

  const _StagedPostMediaRow({
    required this.item,
    required this.canMoveUp,
    required this.canMoveDown,
    required this.onMoveUp,
    required this.onMoveDown,
    required this.onRemove,
  });

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final thumbUrl = item.existingMedia?.previews.thumbnail?.url ??
        item.draftGroup?.files
            .where((f) => f.mimeType.startsWith('image/') && f.url.isNotEmpty)
            .firstOrNull
            ?.url;

    return ListTile(
      leading: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: SizedBox(
          width: 40,
          height: 40,
          child: thumbUrl != null
              ? PremiumImage(
                  imageUrl: ApiService().resolveUrl(thumbUrl),
                  fit: BoxFit.cover,
                )
              : ColoredBox(
                  color: colorScheme.surfaceContainer,
                  child: Icon(
                    item.type == 'VIDEO'
                        ? LucideIcons.video
                        : item.type == 'AUDIO'
                        ? LucideIcons.music
                        : LucideIcons.image,
                    size: 16,
                    color: colorScheme.onSurfaceVariant,
                  ),
                ),
        ),
      ),
      title: Text(
        item.title,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontSize: 13.5),
      ),
      subtitle: Text(
        '${l10n.mediaType(item.type)} · ${item.isExisting ? (l10n.isZh ? '现有媒体' : 'Library') : (l10n.isZh ? '新上传' : 'New')}',
        style: TextStyle(fontSize: 11.5, color: colorScheme.onSurfaceVariant),
      ),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            onPressed: canMoveUp ? onMoveUp : null,
            visualDensity: VisualDensity.compact,
            icon: const Icon(LucideIcons.arrowUp, size: 15),
          ),
          IconButton(
            onPressed: canMoveDown ? onMoveDown : null,
            visualDensity: VisualDensity.compact,
            icon: const Icon(LucideIcons.arrowDown, size: 15),
          ),
          IconButton(
            onPressed: onRemove,
            visualDensity: VisualDensity.compact,
            icon: Icon(
              LucideIcons.trash2,
              size: 15,
              color: colorScheme.error,
            ),
          ),
        ],
      ),
    );
  }
}

class _OrphanMediaPickerSheet extends StatefulWidget {
  final String libraryId;
  final Set<String> initialSelectedIds;

  const _OrphanMediaPickerSheet({
    required this.libraryId,
    required this.initialSelectedIds,
  });

  @override
  State<_OrphanMediaPickerSheet> createState() =>
      _OrphanMediaPickerSheetState();
}

class _OrphanMediaPickerSheetState extends State<_OrphanMediaPickerSheet> {
  final TextEditingController _searchCtrl = TextEditingController();
  List<MediaListItem> _orphans = const [];
  late Set<String> _selectedIds;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _selectedIds = Set<String>.from(widget.initialSelectedIds);
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final result = await ApiService().fetchMediaList(
        widget.libraryId,
        hasNoPost: true,
        count: 100,
      );
      if (mounted) {
        setState(() {
          _orphans = result.list;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() => _loading = false);
        AppToast.error(context, e.toString());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colorScheme = Theme.of(context).colorScheme;
    final query = _searchCtrl.text.trim().toLowerCase();
    final filtered = query.isEmpty
        ? _orphans
        : _orphans
            .where((m) => (m.title ?? '').toLowerCase().contains(query))
            .toList();

    return SizedBox(
      height: MediaQuery.sizeOf(context).height * 0.72,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Row(
              children: [
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: Text(l10n.t('common.cancel')),
                ),
                Expanded(
                  child: Text(
                    l10n.t('post_detail.link_orphan'),
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
                FilledButton(
                  onPressed: () {
                    final selected = _orphans
                        .where((m) => _selectedIds.contains(m.id))
                        .toList();
                    Navigator.pop(context, selected);
                  },
                  child: Text(l10n.t('common.done')),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
            child: TextField(
              controller: _searchCtrl,
              decoration: InputDecoration(
                hintText: l10n.t('common.search'),
                prefixIcon: const Icon(LucideIcons.search, size: 16),
                isDense: true,
              ),
              onChanged: (_) => setState(() {}),
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : filtered.isEmpty
                ? Center(
                    child: Text(
                      l10n.t('grid.empty_media'),
                      style: TextStyle(color: colorScheme.onSurfaceVariant),
                    ),
                  )
                : ListView.separated(
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (ctx, i) {
                      final m = filtered[i];
                      final checked = _selectedIds.contains(m.id);
                      final thumb = m.previews.thumbnail?.url;
                      return CheckboxListTile(
                        value: checked,
                        controlAffinity: ListTileControlAffinity.leading,
                        secondary: ClipRRect(
                          borderRadius: BorderRadius.circular(6),
                          child: SizedBox(
                            width: 36,
                            height: 36,
                            child: thumb != null
                                ? PremiumImage(
                                    imageUrl: ApiService().resolveUrl(thumb),
                                    fit: BoxFit.cover,
                                  )
                                : ColoredBox(
                                    color: colorScheme.surfaceContainer,
                                    child: Icon(
                                      LucideIcons.image,
                                      size: 16,
                                      color: colorScheme.onSurfaceVariant,
                                    ),
                                  ),
                          ),
                        ),
                        title: Text(
                          (m.title?.isNotEmpty == true)
                              ? m.title!
                              : l10n.t('media.untitled'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(
                          l10n.mediaType(m.type),
                          style: TextStyle(
                            fontSize: 11.5,
                            color: colorScheme.onSurfaceVariant,
                          ),
                        ),
                        onChanged: (val) {
                          setState(() {
                            if (val == true) {
                              _selectedIds.add(m.id);
                            } else {
                              _selectedIds.remove(m.id);
                            }
                          });
                        },
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
