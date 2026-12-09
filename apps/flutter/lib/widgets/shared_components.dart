import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:video_player/video_player.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';
import 'app_toast.dart';

String trFallback(
  BuildContext context,
  String key,
  String en,
  String zh, [
  Map<String, Object?> params = const {},
]) {
  final l10n = context.l10n;
  final value = l10n.t(key, params);
  if (value != key) return value;
  var text = l10n.isZh ? zh : en;
  params.forEach((k, v) {
    text = text.replaceAll('{$k}', v?.toString() ?? '');
  });
  return text;
}

String formatLocalTimestamp(String? iso, {bool dateOnly = false}) {
  if (iso == null || iso.trim().isEmpty) return '—';
  final parsed = DateTime.tryParse(iso.trim())?.toLocal();
  if (parsed == null) return iso;
  String two(int n) => n.toString().padLeft(2, '0');
  final date = '${parsed.year}-${two(parsed.month)}-${two(parsed.day)}';
  if (dateOnly) return date;
  return '$date ${two(parsed.hour)}:${two(parsed.minute)}';
}

String formatByteSize(int? bytes) {
  if (bytes == null || bytes < 0) return '';
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  if (bytes < 1024 * 1024 * 1024) {
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }
  return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
}

String formatMediaDuration(double? seconds) {
  if (seconds == null || !seconds.isFinite || seconds <= 0) return '';
  final totalSeconds = seconds.round();
  final hours = totalSeconds ~/ 3600;
  final mins = (totalSeconds % 3600) ~/ 60;
  final secs = totalSeconds % 60;
  String two(int n) => n.toString().padLeft(2, '0');
  if (hours > 0) return '$hours:${two(mins)}:${two(secs)}';
  return '${two(mins)}:${two(secs)}';
}

bool canRetrySync(String? status, String? errorKind) {
  return status == 'FAILED' &&
      (errorKind == 'NETWORK' || errorKind == 'INTERNAL');
}

bool canManualRetrySync(String? status, String? errorKind) {
  return status == 'FAILED' &&
      (errorKind == 'NETWORK' ||
          errorKind == 'INTERNAL' ||
          errorKind == 'SOURCE_UNAVAILABLE');
}

class RatingBadge extends StatelessWidget {
  final int? rating;

  const RatingBadge({super.key, required this.rating});

  @override
  Widget build(BuildContext context) {
    final value = rating;
    if (value == null || value <= 0) return const SizedBox.shrink();

    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.65),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(
          color: Colors.white.withValues(alpha: 0.16),
          width: 0.6,
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.star_rounded, size: 12, color: Color(0xFFFBBF24)),
            const SizedBox(width: 3),
            Text(
              '$value',
              style: const TextStyle(
                color: Colors.white,
                fontSize: 11,
                fontWeight: FontWeight.w600,
                fontFeatures: [FontFeature.tabularFigures()],
                decoration: TextDecoration.none,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class RatingControl extends StatelessWidget {
  final int? value;
  final ValueChanged<int?> onChanged;
  final bool enabled;

  const RatingControl({
    super.key,
    required this.value,
    required this.onChanged,
    this.enabled = true,
  });

  @override
  Widget build(BuildContext context) {
    final activeColor = AppColors.warning(context);
    final inactiveColor = AppColors.tertiaryLabel(context);

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var star = 1; star <= 5; star++)
          IconButton(
            onPressed: enabled
                ? () => onChanged(value == star ? null : star)
                : null,
            padding: const EdgeInsets.all(4),
            constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
            visualDensity: VisualDensity.compact,
            icon: Icon(
              value != null && star <= value!
                  ? Icons.star_rounded
                  : Icons.star_outline_rounded,
              size: 20,
              color: value != null && star <= value!
                  ? activeColor
                  : inactiveColor,
            ),
          ),
      ],
    );
  }
}

class TagBadge extends StatelessWidget {
  final String name;
  final String? color;
  final VoidCallback? onTap;
  final VoidCallback? onRemove;
  final bool selected;

  const TagBadge({
    super.key,
    required this.name,
    this.color,
    this.onTap,
    this.onRemove,
    this.selected = false,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = AppColors.isDark(context);
    final baseColor = TagColorUtils.parseCssColor(color);

    final Color bgColor;
    final Color borderColor;
    final Color textColor;

    if (baseColor != null) {
      bgColor = baseColor.withValues(alpha: selected ? 0.20 : 0.12);
      borderColor = baseColor.withValues(alpha: selected ? 0.44 : 0.22);
      textColor = TagColorUtils.readableTextColor(baseColor, isDark);
    } else {
      bgColor = selected
          ? AppColors.primary(context).withValues(alpha: 0.14)
          : AppColors.fill(context);
      borderColor = selected
          ? AppColors.primary(context).withValues(alpha: 0.40)
          : Colors.transparent;
      textColor = selected
          ? AppColors.primary(context)
          : AppColors.label(context);
    }

    final shape = StadiumBorder(
      side: borderColor == Colors.transparent
          ? BorderSide.none
          : BorderSide(color: borderColor, width: 0.6),
    );

    return Material(
      color: bgColor,
      shape: shape,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: EdgeInsets.only(
            left: 10,
            right: onRemove != null ? 6 : 10,
            top: 4.5,
            bottom: 4.5,
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Flexible(
                child: Text(
                  '#$name',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w500,
                    color: textColor,
                    decoration: TextDecoration.none,
                  ),
                ),
              ),
              if (onRemove != null) ...[
                const SizedBox(width: 4),
                InkWell(
                  borderRadius: BorderRadius.circular(999),
                  onTap: onRemove,
                  child: Padding(
                    padding: const EdgeInsets.all(2),
                    child: Icon(
                      LucideIcons.x,
                      size: 12,
                      color: textColor.withValues(alpha: 0.75),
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

class TagEditor extends StatelessWidget {
  final List<String> tags;
  final List<TagItem> availableTags;
  final ValueChanged<String> onAddTag;
  final ValueChanged<String> onRemoveTag;

  const TagEditor({
    super.key,
    required this.tags,
    required this.availableTags,
    required this.onAddTag,
    required this.onRemoveTag,
  });

  String? _colorFor(String name) {
    final lower = name.toLowerCase();
    for (final t in availableTags) {
      if (t.name.toLowerCase() == lower) return t.color;
    }
    return null;
  }

  Future<void> _openTagPicker(BuildContext context) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetContext) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.78,
        minChildSize: 0.45,
        maxChildSize: 0.94,
        builder: (ctx, scrollController) => _TagPickerSheet(
          scrollController: scrollController,
          initialSelectedTags: tags,
          availableTags: availableTags,
          onAddTag: onAddTag,
          onRemoveTag: onRemoveTag,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 6,
      runSpacing: 6,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        for (final tag in tags)
          TagBadge(
            name: tag,
            color: _colorFor(tag),
            onRemove: () => onRemoveTag(tag),
          ),
        ActionChip(
          onPressed: () => _openTagPicker(context),
          visualDensity: VisualDensity.compact,
          padding: const EdgeInsets.symmetric(horizontal: 4),
          shape: const StadiumBorder(),
          side: BorderSide(color: AppColors.separator(context), width: 0.5),
          backgroundColor: AppColors.fill(context),
          avatar: Icon(
            LucideIcons.plus,
            size: 13,
            color: AppColors.secondaryLabel(context),
          ),
          label: Text(
            context.l10n.t('tags.add_tag'),
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w500,
              color: AppColors.secondaryLabel(context),
            ),
          ),
        ),
      ],
    );
  }
}

class _TagPickerSheet extends StatefulWidget {
  final ScrollController scrollController;
  final List<String> initialSelectedTags;
  final List<TagItem> availableTags;
  final ValueChanged<String> onAddTag;
  final ValueChanged<String> onRemoveTag;

  const _TagPickerSheet({
    required this.scrollController,
    required this.initialSelectedTags,
    required this.availableTags,
    required this.onAddTag,
    required this.onRemoveTag,
  });

  @override
  State<_TagPickerSheet> createState() => _TagPickerSheetState();
}

class _TagPickerSheetState extends State<_TagPickerSheet> {
  final TextEditingController _searchController = TextEditingController();
  late List<String> _selectedTags;
  String _query = '';

  @override
  void initState() {
    super.initState();
    _selectedTags = List<String>.from(widget.initialSelectedTags);
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  List<TagItem> get _activeLibraryTags {
    final active = widget.availableTags
        .where((t) => t.status == 'ACTIVE')
        .toList();
    return active.isNotEmpty ? active : widget.availableTags;
  }

  bool _isSelected(String name) {
    final lower = name.toLowerCase();
    return _selectedTags.any((t) => t.toLowerCase() == lower);
  }

  void _toggleTag(String name) {
    final lower = name.toLowerCase();
    setState(() {
      if (_isSelected(name)) {
        _selectedTags.removeWhere((t) => t.toLowerCase() == lower);
        widget.onRemoveTag(name);
      } else {
        _selectedTags.add(name);
        widget.onAddTag(name);
      }
    });
  }

  void _createTag(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return;
    if (!_isSelected(trimmed)) {
      setState(() {
        _selectedTags.add(trimmed);
      });
      widget.onAddTag(trimmed);
    }
    _searchController.clear();
    setState(() => _query = '');
  }

  @override
  Widget build(BuildContext context) {
    final q = _query.trim();
    final qLower = q.toLowerCase();
    final active = _activeLibraryTags;
    final hasExactMatch = active.any((t) => t.name.toLowerCase() == qLower);
    final isAlreadySelected = _isSelected(q);
    final showCreate = q.isNotEmpty && !hasExactMatch && !isAlreadySelected;

    final filtered =
        active
            .where((t) => q.isEmpty || t.name.toLowerCase().contains(qLower))
            .toList()
          ..sort((a, b) {
            if (q.isNotEmpty) {
              final aStarts = a.name.toLowerCase().startsWith(qLower);
              final bStarts = b.name.toLowerCase().startsWith(qLower);
              if (aStarts && !bStarts) return -1;
              if (!aStarts && bStarts) return 1;
            }
            return a.name.toLowerCase().compareTo(b.name.toLowerCase());
          });

    final theme = Theme.of(context);
    final cs = theme.colorScheme;

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 12, 8),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  context.l10n.t('tags.add_tag'),
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              TextButton(
                onPressed: () => Navigator.of(context).pop(),
                child: Text(context.l10n.t('common.done')),
              ),
            ],
          ),
        ),
        const Divider(height: 1),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          child: TextField(
            controller: _searchController,
            autofocus: true,
            decoration: InputDecoration(
              hintText: context.l10n.t('tags.search_or_create'),
              prefixIcon: const Icon(LucideIcons.search, size: 16),
              suffixIcon: _query.isNotEmpty
                  ? IconButton(
                      onPressed: () {
                        _searchController.clear();
                        setState(() => _query = '');
                      },
                      icon: const Icon(LucideIcons.x, size: 15),
                    )
                  : null,
              isDense: true,
            ),
            onChanged: (val) => setState(() => _query = val),
            onSubmitted: (val) {
              if (showCreate) {
                _createTag(val);
              } else if (filtered.isNotEmpty) {
                _toggleTag(filtered.first.name);
              }
            },
          ),
        ),
        if (_selectedTags.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: SizedBox(
              width: double.infinity,
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final tag in _selectedTags)
                    TagBadge(
                      name: tag,
                      selected: true,
                      color: widget.availableTags
                          .where(
                            (t) => t.name.toLowerCase() == tag.toLowerCase(),
                          )
                          .firstOrNull
                          ?.color,
                      onRemove: () => _toggleTag(tag),
                    ),
                ],
              ),
            ),
          ),
        Expanded(
          child: ListView(
            controller: widget.scrollController,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            children: [
              if (showCreate)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Card.outlined(
                    margin: EdgeInsets.zero,
                    child: ListTile(
                      leading: Icon(
                        LucideIcons.plus,
                        size: 18,
                        color: cs.primary,
                      ),
                      title: Text(
                        '${context.l10n.t('tags.create_tag')}: #$q',
                        style: TextStyle(
                          color: cs.primary,
                          fontWeight: FontWeight.w600,
                          fontSize: 14,
                        ),
                      ),
                      onTap: () => _createTag(q),
                    ),
                  ),
                ),
              if (filtered.isEmpty && !showCreate)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 32),
                  child: Center(
                    child: Text(
                      trFallback(
                        context,
                        'tags.none_found',
                        'No tags found',
                        '未找到匹配标签',
                      ),
                      style: TextStyle(
                        color: AppColors.secondaryLabel(context),
                        fontSize: 13,
                      ),
                    ),
                  ),
                )
              else if (filtered.isNotEmpty)
                Card.outlined(
                  margin: EdgeInsets.zero,
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    children: [
                      for (var i = 0; i < filtered.length; i++) ...[
                        if (i > 0) const Divider(height: 1),
                        ListTile(
                          dense: true,
                          leading: Icon(
                            LucideIcons.tag,
                            size: 16,
                            color:
                                TagColorUtils.parseCssColor(
                                  filtered[i].color,
                                ) ??
                                AppColors.secondaryLabel(context),
                          ),
                          title: Text(
                            '#${filtered[i].name}',
                            style: TextStyle(
                              fontSize: 14,
                              color: AppColors.label(context),
                            ),
                          ),
                          trailing: _isSelected(filtered[i].name)
                              ? Icon(
                                  LucideIcons.check,
                                  size: 18,
                                  color: cs.primary,
                                )
                              : null,
                          onTap: () => _toggleTag(filtered[i].name),
                        ),
                      ],
                    ],
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class NotesPanel extends StatefulWidget {
  final String targetType; // 'post' | 'media'
  final String targetId;

  const NotesPanel({
    super.key,
    required this.targetType,
    required this.targetId,
  });

  @override
  State<NotesPanel> createState() => _NotesPanelState();
}

class _NotesPanelState extends State<NotesPanel> {
  static const int maxNoteLength = 2000;

  final ApiService _api = ApiService();
  final TextEditingController _draftController = TextEditingController();
  final TextEditingController _editController = TextEditingController();

  List<NoteItem> _notes = const [];
  bool _isLoading = true;
  String? _error;
  bool _isCreating = false;
  String? _editingNoteId;
  bool _isUpdating = false;
  String? _deletingNoteId;

  @override
  void initState() {
    super.initState();
    _loadNotes();
  }

  @override
  void didUpdateWidget(covariant NotesPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.targetType != widget.targetType ||
        oldWidget.targetId != widget.targetId) {
      _draftController.clear();
      _editController.clear();
      _editingNoteId = null;
      _loadNotes();
    }
  }

  @override
  void dispose() {
    _draftController.dispose();
    _editController.dispose();
    super.dispose();
  }

  Future<void> _loadNotes() async {
    setState(() {
      _isLoading = true;
      _error = null;
    });
    try {
      final list = await _api.fetchNotes(widget.targetType, widget.targetId);
      if (!mounted) return;
      setState(() {
        _notes = list;
        _isLoading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _isLoading = false;
      });
    }
  }

  Future<void> _addNote() async {
    final body = _draftController.text.trim();
    if (body.isEmpty || _isCreating) return;
    setState(() => _isCreating = true);
    try {
      final created = await _api.createNote(
        widget.targetType,
        widget.targetId,
        body,
      );
      if (!mounted) return;
      _draftController.clear();
      setState(() {
        _notes = [..._notes, created];
      });
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString());
      }
    } finally {
      if (mounted) setState(() => _isCreating = false);
    }
  }

  void _startEdit(NoteItem note) {
    setState(() {
      _editingNoteId = note.id;
      _editController.text = note.body;
    });
  }

  Future<void> _saveEdit(NoteItem note) async {
    final body = _editController.text.trim();
    if (body.isEmpty || _isUpdating) return;
    if (body == note.body) {
      setState(() => _editingNoteId = null);
      return;
    }
    setState(() => _isUpdating = true);
    try {
      final updated = await _api.updateNote(
        widget.targetType,
        widget.targetId,
        note.id,
        body,
      );
      if (!mounted) return;
      setState(() {
        _notes = _notes.map((n) => n.id == note.id ? updated : n).toList();
        _editingNoteId = null;
      });
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _isUpdating = false);
    }
  }

  Future<void> _confirmDelete(NoteItem note) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(context.l10n.t('note.delete_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(dialogContext).colorScheme.error,
              foregroundColor: Theme.of(dialogContext).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(context.l10n.t('common.delete')),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _deletingNoteId = note.id);
    try {
      await _api.deleteNote(widget.targetType, widget.targetId, note.id);
      if (!mounted) return;
      setState(() {
        _notes = _notes.where((n) => n.id != note.id).toList();
      });
    } catch (e) {
      if (mounted) AppToast.error(context, e.toString());
    } finally {
      if (mounted) setState(() => _deletingNoteId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final separator = AppColors.separator(context).withValues(alpha: 0.45);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Icon(LucideIcons.notebookPen, size: 14, color: secondary),
            const SizedBox(width: 6),
            Text(
              l10n.t('note.label'),
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: secondary,
              ),
            ),
            if (_notes.isNotEmpty) ...[
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
                decoration: BoxDecoration(
                  color: AppColors.fill(context),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  '${_notes.length}',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    fontFeatures: const [FontFeature.tabularFigures()],
                    color: AppColors.label(context),
                  ),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: 10),
        if (_isLoading)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 16),
            child: Center(
              child: SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          )
        else if (_error != null)
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppColors.destructive(context).withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: AppColors.destructive(context).withValues(alpha: 0.25),
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _error!,
                    style: TextStyle(
                      fontSize: 12,
                      color: AppColors.destructive(context),
                    ),
                  ),
                ),
                TextButton(
                  onPressed: _loadNotes,
                  child: Text(
                    l10n.t('common.retry'),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ),
          )
        else if (_notes.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Text(
              l10n.t('note.empty'),
              style: TextStyle(fontSize: 12.5, color: secondary),
            ),
          )
        else
          Container(
            decoration: BoxDecoration(
              border: Border(
                top: BorderSide(color: separator, width: 0.5),
                bottom: BorderSide(color: separator, width: 0.5),
              ),
            ),
            child: Column(
              children: [
                for (var i = 0; i < _notes.length; i++) ...[
                  if (i > 0) Container(height: 0.5, color: separator),
                  _buildNoteRow(context, _notes[i]),
                ],
              ],
            ),
          ),
        const SizedBox(height: 12),
        TextField(
          controller: _draftController,
          maxLines: 4,
          minLines: 2,
          maxLength: maxNoteLength,
          style: TextStyle(fontSize: 13.5, color: AppColors.label(context)),
          decoration: InputDecoration(
            hintText: l10n.t('note.placeholder'),
            counterText: '',
            contentPadding: const EdgeInsets.all(12),
          ),
          onChanged: (_) => setState(() {}),
        ),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              '${_draftController.text.length} / $maxNoteLength',
              style: TextStyle(
                fontSize: 11,
                fontFeatures: const [FontFeature.tabularFigures()],
                color: _draftController.text.length >= maxNoteLength * 0.9
                    ? AppColors.warning(context)
                    : secondary,
              ),
            ),
            FilledButton(
              style: FilledButton.styleFrom(
                minimumSize: const Size(0, 34),
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 8,
                ),
              ),
              onPressed: (_isCreating || _draftController.text.trim().isEmpty)
                  ? null
                  : _addNote,
              child: _isCreating
                  ? SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Theme.of(context).colorScheme.onPrimary,
                      ),
                    )
                  : Text(
                      l10n.t('note.add'),
                      style: const TextStyle(fontSize: 12.5),
                    ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildNoteRow(BuildContext context, NoteItem note) {
    final l10n = context.l10n;
    final secondary = AppColors.secondaryLabel(context);
    final isEditing = _editingNoteId == note.id;
    final isDeleting = _deletingNoteId == note.id;
    final authorName = (note.createdBy?.name.isNotEmpty ?? false)
        ? note.createdBy!.name
        : l10n.t('common.unknown');

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '$authorName · ${formatLocalTimestamp(note.createTime)}'
                  '${note.isEdited ? ' · ${l10n.t('note.edited')}' : ''}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 11.5, color: secondary),
                ),
              ),
              if (!isEditing) ...[
                IconButton(
                  padding: const EdgeInsets.all(4),
                  constraints: const BoxConstraints(
                    minWidth: 28,
                    minHeight: 28,
                  ),
                  visualDensity: VisualDensity.compact,
                  onPressed: isDeleting ? null : () => _startEdit(note),
                  icon: Icon(LucideIcons.pencil, size: 14, color: secondary),
                ),
                IconButton(
                  padding: const EdgeInsets.all(4),
                  constraints: const BoxConstraints(
                    minWidth: 28,
                    minHeight: 28,
                  ),
                  visualDensity: VisualDensity.compact,
                  onPressed: isDeleting ? null : () => _confirmDelete(note),
                  icon: isDeleting
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Icon(
                          LucideIcons.trash2,
                          size: 14,
                          color: AppColors.destructive(context),
                        ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 4),
          if (isEditing) ...[
            TextField(
              controller: _editController,
              maxLines: 5,
              minLines: 2,
              maxLength: maxNoteLength,
              style: TextStyle(fontSize: 13.5, color: AppColors.label(context)),
              decoration: const InputDecoration(
                counterText: '',
                contentPadding: EdgeInsets.all(10),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                Text(
                  '${_editController.text.length} / $maxNoteLength',
                  style: TextStyle(
                    fontSize: 11,
                    fontFeatures: const [FontFeature.tabularFigures()],
                    color: _editController.text.length >= maxNoteLength * 0.9
                        ? AppColors.warning(context)
                        : secondary,
                  ),
                ),
                const Spacer(),
                TextButton(
                  onPressed: _isUpdating
                      ? null
                      : () => setState(() => _editingNoteId = null),
                  child: Text(
                    l10n.t('common.cancel'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
                const SizedBox(width: 6),
                FilledButton(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(0, 32),
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                  ),
                  onPressed:
                      (_isUpdating || _editController.text.trim().isEmpty)
                      ? null
                      : () => _saveEdit(note),
                  child: _isUpdating
                      ? SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Theme.of(context).colorScheme.onPrimary,
                          ),
                        )
                      : Text(
                          l10n.t('common.save'),
                          style: const TextStyle(fontSize: 12.5),
                        ),
                ),
              ],
            ),
          ] else
            Text(
              note.body,
              style: TextStyle(
                fontSize: 13.5,
                height: 1.45,
                color: AppColors.label(context),
              ),
            ),
        ],
      ),
    );
  }
}

class SourceErrorNote extends StatelessWidget {
  final String? status;
  final String? errorKind;
  final bool compact;
  final String? declaredKind;
  final VoidCallback? onTap;

  const SourceErrorNote({
    super.key,
    required this.status,
    required this.errorKind,
    this.compact = false,
    this.declaredKind,
    this.onTap,
  });

  String _syncDisplay() {
    if (status == 'FAILED') return 'failed';
    if (status == 'PENDING' || status == 'IN_PROGRESS') {
      if (errorKind != null && errorKind!.isNotEmpty) return 'retrying';
      return status == 'PENDING' ? 'pending' : 'syncing';
    }
    return 'completed';
  }

  String _statusLabel(BuildContext context, String display) {
    return context.l10n.t('sync.status_$display');
  }

  String? _reasonText(BuildContext context) {
    if (errorKind == null || errorKind!.isEmpty) return null;
    final base = context.l10n.t('sync.reason_$errorKind');
    if (errorKind == 'KIND_MISMATCH' &&
        declaredKind != null &&
        declaredKind!.isNotEmpty) {
      final kindLabel = context.l10n.mediaType(declaredKind);
      final declared = trFallback(
        context,
        'sync.declared_kind',
        'declared {kind}',
        '声明为 {kind}',
        {'kind': kindLabel},
      );
      return '$base ($declared)';
    }
    return base;
  }

  String? _hintText(BuildContext context, String display) {
    if (errorKind == null || errorKind!.isEmpty) return null;
    if (display == 'retrying') {
      return trFallback(
        context,
        'sync.action_retrying',
        'Automatic retry is scheduled.',
        '系统将自动重试。',
      );
    }
    switch (errorKind) {
      case 'NETWORK':
      case 'INTERNAL':
        return trFallback(
          context,
          'sync.action_retry',
          'Retry sync to download this source again.',
          '可点击重试同步以重新下载。',
        );
      case 'SOURCE_UNAVAILABLE':
        return trFallback(
          context,
          'sync.action_reshare',
          'Open the original post and share it again if still available.',
          '请打开原帖检查资源是否存在，必要时重新分享导入。',
        );
      case 'UNREADABLE':
        return trFallback(
          context,
          'sync.action_replace',
          'Replace this file in the media editor.',
          '请在媒体文件编辑器中替换此文件。',
        );
      case 'KIND_MISMATCH':
        return trFallback(
          context,
          'sync.action_change_kind',
          'Change the media type or replace this file.',
          '请更改媒体类型或替换匹配的文件。',
        );
      default:
        return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final display = _syncDisplay();
    if (display == 'completed') return const SizedBox.shrink();

    final Color toneColor;
    final IconData iconData;
    switch (display) {
      case 'failed':
        toneColor = AppColors.destructive(context);
        iconData = LucideIcons.circleAlert;
      case 'retrying':
        toneColor = AppColors.warning(context);
        iconData = LucideIcons.rotateCcw;
      case 'syncing':
        toneColor = AppColors.info(context);
        iconData = LucideIcons.loaderCircle;
      default:
        toneColor = AppColors.secondaryLabel(context);
        iconData = LucideIcons.clock;
    }

    final statusText = _statusLabel(context, display);
    final reason = _reasonText(context);
    final line = reason != null ? '$statusText · $reason' : statusText;
    final hint = compact ? null : _hintText(context, display);

    final content = compact
        ? Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(iconData, size: 13, color: toneColor),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  line,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w500,
                    color: toneColor,
                    decoration: TextDecoration.none,
                  ),
                ),
              ),
            ],
          )
        : Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 1.5),
                child: Icon(iconData, size: 14, color: toneColor),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      line,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: toneColor,
                        decoration: TextDecoration.none,
                      ),
                    ),
                    if (hint != null) ...[
                      const SizedBox(height: 2),
                      Text(
                        hint,
                        style: TextStyle(
                          fontSize: 12,
                          height: 1.4,
                          color: AppColors.secondaryLabel(context),
                          decoration: TextDecoration.none,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          );

    if (onTap == null) return content;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: content,
    );
  }
}

class AudioStageCard extends StatefulWidget {
  final String title;
  final String? audioUrl;

  const AudioStageCard({
    super.key,
    required this.title,
    required this.audioUrl,
  });

  @override
  State<AudioStageCard> createState() => _AudioStageCardState();
}

class _AudioStageCardState extends State<AudioStageCard> {
  VideoPlayerController? _controller;
  bool _isInitializing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _initAudio();
  }

  @override
  void didUpdateWidget(covariant AudioStageCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.audioUrl != widget.audioUrl) {
      _disposeController();
      _initAudio();
    }
  }

  @override
  void dispose() {
    _disposeController();
    super.dispose();
  }

  void _disposeController() {
    _controller?.removeListener(_onUpdate);
    _controller?.dispose();
    _controller = null;
  }

  void _onUpdate() {
    if (mounted) setState(() {});
  }

  Future<void> _initAudio() async {
    final raw = widget.audioUrl;
    if (raw == null || raw.isEmpty) return;
    setState(() {
      _isInitializing = true;
      _error = null;
    });
    try {
      final ctrl = VideoPlayerController.networkUrl(
        Uri.parse(ApiService().resolveUrl(raw)),
        httpHeaders: ApiService().authHeaders,
      );
      await ctrl.initialize();
      ctrl.addListener(_onUpdate);
      if (!mounted) {
        ctrl.dispose();
        return;
      }
      setState(() {
        _controller = ctrl;
        _isInitializing = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString().replaceFirst('Exception: ', '');
          _isInitializing = false;
        });
      }
    }
  }

  void _togglePlay() {
    final ctrl = _controller;
    if (ctrl == null) return;
    if (ctrl.value.isPlaying) {
      ctrl.pause();
    } else {
      if (ctrl.value.isCompleted) {
        ctrl.seekTo(Duration.zero);
      }
      ctrl.play();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final ctrl = _controller;
    final initialized = ctrl != null && ctrl.value.isInitialized;
    final durationSec = initialized
        ? ctrl.value.duration.inMilliseconds / 1000.0
        : 0.0;
    final positionSec = initialized
        ? ctrl.value.position.inMilliseconds / 1000.0
        : 0.0;

    return Center(
      child: Container(
        constraints: const BoxConstraints(maxWidth: 400),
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
                color: const Color(0xFF6366F1).withValues(alpha: 0.18),
                shape: BoxShape.circle,
              ),
              child: const Icon(
                LucideIcons.music,
                size: 28,
                color: Color(0xFF818CF8),
              ),
            ),
            const SizedBox(height: 14),
            Text(
              widget.title.isNotEmpty
                  ? widget.title
                  : trFallback(
                      context,
                      'post_detail.untitled_audio',
                      'Untitled Audio',
                      '未命名音频',
                    ),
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
            const SizedBox(height: 4),
            Text(
              l10n.mediaType('AUDIO'),
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.55),
                fontSize: 12,
                decoration: TextDecoration.none,
              ),
            ),
            const SizedBox(height: 18),
            if (_error != null)
              Text(
                _error!,
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: Theme.of(context).colorScheme.error,
                  fontSize: 12,
                  decoration: TextDecoration.none,
                ),
              )
            else if (_isInitializing || !initialized)
              const SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(
                  strokeWidth: 2.2,
                  color: Colors.white,
                ),
              )
            else ...[
              Row(
                children: [
                  IconButton.filled(
                    onPressed: _togglePlay,
                    style: IconButton.styleFrom(
                      backgroundColor: const Color(0xFF2563EB),
                      foregroundColor: Colors.white,
                      minimumSize: const Size(40, 40),
                    ),
                    icon: Icon(
                      ctrl.value.isPlaying
                          ? LucideIcons.pause
                          : LucideIcons.play,
                      size: 18,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: SliderTheme(
                      data: SliderTheme.of(context).copyWith(
                        activeTrackColor: Colors.white,
                        inactiveTrackColor: Colors.white.withValues(
                          alpha: 0.24,
                        ),
                        thumbColor: Colors.white,
                      ),
                      child: Slider(
                        value: durationSec > 0
                            ? positionSec.clamp(0.0, durationSec)
                            : 0.0,
                        min: 0.0,
                        max: durationSec > 0 ? durationSec : 1.0,
                        onChanged: (val) {
                          ctrl.seekTo(
                            Duration(milliseconds: (val * 1000).round()),
                          );
                        },
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    formatMediaDuration(positionSec).isEmpty
                        ? '00:00'
                        : formatMediaDuration(positionSec),
                    style: TextStyle(
                      fontSize: 11.5,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: Colors.white.withValues(alpha: 0.65),
                      decoration: TextDecoration.none,
                    ),
                  ),
                  Text(
                    formatMediaDuration(durationSec).isEmpty
                        ? '00:00'
                        : formatMediaDuration(durationSec),
                    style: TextStyle(
                      fontSize: 11.5,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: Colors.white.withValues(alpha: 0.65),
                      decoration: TextDecoration.none,
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
