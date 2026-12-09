import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/media_inspector.dart';
import 'post_detail_page.dart';

enum _PipelineState { blocked, failed, paused, active, idle }

class JobsPage extends StatefulWidget {
  const JobsPage({super.key});

  @override
  State<JobsPage> createState() => _JobsPageState();
}

class _JobsPageState extends State<JobsPage> {
  static const List<String> _mediaPipelines = ['download', 'preview', 'avatar'];
  static const List<String> _aiPipelines = [
    'ai.describe',
    'ai.index',
    'ai.text',
    'ai.image',
  ];

  final _api = ApiService();
  Timer? _pollTimer;

  LibraryPipelines? _data;
  bool _isLoading = true;
  bool _isPausing = false;
  String? _error;
  String? _selectedPipeline;

  String? _lastLibraryId;
  int _lastDataVersion = -1;

  @override
  void initState() {
    super.initState();
    _pollTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      unawaited(_fetchPipelines(silent: true));
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    if (appState.activeLibraryId != _lastLibraryId ||
        appState.dataVersion != _lastDataVersion) {
      _lastLibraryId = appState.activeLibraryId;
      _lastDataVersion = appState.dataVersion;
      _selectedPipeline = null;
      unawaited(_fetchPipelines());
    }
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _fetchPipelines({bool silent = false}) async {
    final libId = AppScope.read(context).activeLibraryId;
    if (libId == null) {
      if (mounted) {
        setState(() {
          _data = null;
          _isLoading = false;
          _error = null;
        });
      }
      return;
    }

    if (!silent && mounted) {
      setState(() {
        _isLoading = _data == null;
        _error = null;
      });
    }

    try {
      final result = await _api.fetchLibraryPipelines(libId);
      if (!mounted) return;
      if (AppScope.read(context).activeLibraryId != libId) return;
      setState(() {
        _data = result;
        _isLoading = false;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _isLoading = false;
        if (_data == null) {
          _error = e.toString().replaceFirst('Exception: ', '');
        }
      });
    }
  }

  Future<void> _togglePaused() async {
    final appState = AppScope.read(context);
    final libId = appState.activeLibraryId;
    final data = _data;
    if (libId == null || data == null || _isPausing) return;

    setState(() => _isPausing = true);
    try {
      final nextPaused = await _api.setLibraryPipelinesPaused(
        libId,
        !data.paused,
      );
      if (!mounted) return;
      setState(() {
        _data = LibraryPipelines(
          paused: nextPaused,
          pipelines: data.pipelines,
        );
      });
      unawaited(_fetchPipelines(silent: true));
      unawaited(appState.refreshBlockedPipelines());
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isPausing = false);
    }
  }

  _PipelineState _computeState(PipelineStatus status, bool paused) {
    if (status.blockedSeconds > 0) return _PipelineState.blocked;
    if (status.failed > 0) return _PipelineState.failed;
    if (status.isActive) {
      return paused ? _PipelineState.paused : _PipelineState.active;
    }
    return _PipelineState.idle;
  }

  Color _dotColor(BuildContext context, _PipelineState state) {
    switch (state) {
      case _PipelineState.blocked:
        return AppColors.warning(context);
      case _PipelineState.failed:
        return AppColors.destructive(context);
      case _PipelineState.paused:
        return AppColors.secondaryLabel(context);
      case _PipelineState.active:
        return AppColors.info(context);
      case _PipelineState.idle:
        return AppColors.tertiaryLabel(context);
    }
  }

  String _pipelineTitle(String pipeline) {
    switch (pipeline) {
      case 'download':
        return _tr('Media Download', '媒体下载');
      case 'preview':
        return _tr('Preview Generation', '预览图生成');
      case 'avatar':
        return _tr('Author Avatars', '作者头像');
      case 'ai.describe':
        return _tr('AI Description', 'AI 描述生成');
      case 'ai.index':
        return _tr('AI Keyword Index', 'AI 关键词索引');
      case 'ai.text':
        return _tr('AI Text Embedding', 'AI 文本向量');
      case 'ai.image':
        return _tr('AI Image Embedding', 'AI 图像向量');
      default:
        return pipeline;
    }
  }

  String _formatWait(int seconds) {
    if (seconds <= 0) return '—';
    if (seconds >= 3600) {
      final h = (seconds / 3600).floor();
      return _tr('${h}h', '$h 小时');
    }
    final m = (seconds / 60).ceil().clamp(1, 59);
    return _tr('${m}m', '$m 分钟');
  }

  ({Color dot, String text})? _summaryInfo(BuildContext context) {
    final data = _data;
    if (data == null) return null;
    final remaining = data.pipelines.fold<int>(0, (s, p) => s + p.queued);
    final failed = data.pipelines.fold<int>(0, (s, p) => s + p.failed);
    final hasScanning = data.pipelines.any((p) => p.scanning);
    final hasActive = data.pipelines.any((p) => p.isActive);

    if (data.paused) {
      return (
        dot: AppColors.secondaryLabel(context),
        text: _tr('Paused ($remaining queued)', '已暂停（$remaining 个排队）'),
      );
    }
    if (hasActive) {
      return (
        dot: AppColors.info(context),
        text: remaining > 0
            ? _tr('Processing ($remaining queued)', '处理中（$remaining 个排队）')
            : (hasScanning ? _tr('Scanning…', '扫描中…') : _tr('Active', '运行中')),
      );
    }
    if (failed > 0) {
      return (
        dot: AppColors.destructive(context),
        text: _tr('$failed failed', '$failed 项失败'),
      );
    }
    return (
      dot: AppColors.tertiaryLabel(context),
      text: context.l10n.t('jobs.idle'),
    );
  }

  void _selectPipeline(PipelineStatus status) {
    final isWide = MediaQuery.sizeOf(context).width >= 960;
    if (isWide) {
      setState(() {
        _selectedPipeline =
            _selectedPipeline == status.pipeline ? null : status.pipeline;
      });
    } else {
      final libId = AppScope.read(context).activeLibraryId;
      if (libId == null) return;
      unawaited(
        showModalBottomSheet<void>(
          context: context,
          isScrollControlled: true,
          useSafeArea: true,
          showDragHandle: false,
          builder: (ctx) => FractionallySizedBox(
            heightFactor: 0.9,
            child: Scaffold(
              backgroundColor: AppColors.background(ctx),
              body: SafeArea(
                child: _PipelineInspector(
                  libraryId: libId,
                  status: status,
                  paused: _data?.paused ?? false,
                  pipelineTitle: _pipelineTitle(status.pipeline),
                  onClose: () => Navigator.of(ctx).pop(),
                  onChanged: () => unawaited(_fetchPipelines(silent: true)),
                  onOpenAiSettings: () {
                    Navigator.of(ctx).pop();
                    AppScope.read(context).openSettings(SettingsSection.ai);
                  },
                ),
              ),
            ),
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final width = MediaQuery.sizeOf(context).width;
    final isWideHeader = width >= 768;
    final isWide = width >= 960;
    final paused = _data?.paused ?? false;
    final pipelines = _data?.pipelines ?? const <PipelineStatus>[];
    final byName = {for (final p in pipelines) p.pipeline: p};
    final selectedStatus =
        _selectedPipeline != null ? byName[_selectedPipeline!] : null;

    return Scaffold(
      backgroundColor: AppColors.background(context),
      body: SafeArea(
        top: isWideHeader,
        bottom: false,
        child: Column(
          children: [
            _buildHeader(context, appState, isWideHeader),
            if (paused)
              Container(
                width: double.infinity,
                padding: EdgeInsets.symmetric(
                  horizontal: isWideHeader ? 24 : 16,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  color: AppColors.warning(context).withValues(alpha: 0.08),
                  border: Border(
                    bottom: BorderSide(
                      color: AppColors.warning(context).withValues(alpha: 0.22),
                      width: 0.5,
                    ),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      LucideIcons.pauseCircle,
                      size: 14,
                      color: AppColors.warning(context),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        context.l10n.t('jobs.paused_notice'),
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w500,
                          color: AppColors.warning(context),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            Expanded(
              child: Row(
                children: [
                  Expanded(
                    child: _buildBody(
                      context,
                      appState,
                      byName,
                      paused,
                      selectedStatus?.pipeline,
                      isWideHeader,
                    ),
                  ),
                  if (isWide && selectedStatus != null && appState.activeLibraryId != null)
                    Container(
                      width: 440,
                      decoration: BoxDecoration(
                        color: AppColors.background(context),
                        border: Border(
                          left: BorderSide(
                            color: AppColors.separator(context).withValues(
                              alpha: 0.3,
                            ),
                            width: 0.5,
                          ),
                        ),
                      ),
                      child: _PipelineInspector(
                        key: ValueKey(selectedStatus.pipeline),
                        libraryId: appState.activeLibraryId!,
                        status: selectedStatus,
                        paused: paused,
                        pipelineTitle: _pipelineTitle(selectedStatus.pipeline),
                        onClose: () => setState(() => _selectedPipeline = null),
                        onChanged: () =>
                            unawaited(_fetchPipelines(silent: true)),
                        onOpenAiSettings: () =>
                            appState.openSettings(SettingsSection.ai),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHeader(BuildContext context, AppState appState, bool isWide) {
    final summary = _summaryInfo(context);
    final paused = _data?.paused ?? false;

    final pauseButton = appState.activeLibraryId == null
        ? null
        : FilledButton.tonalIcon(
            onPressed: (_isPausing || _data == null) ? null : _togglePaused,
            style: FilledButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              minimumSize: const Size(0, 32),
              textStyle: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w500,
              ),
            ),
            icon: Icon(
              paused ? LucideIcons.play : LucideIcons.pause,
              size: 14,
            ),
            label: Text(
              paused
                  ? context.l10n.t('jobs.resume')
                  : context.l10n.t('jobs.pause'),
            ),
          );

    if (!isWide) {
      return Container(
        height: 48,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        decoration: BoxDecoration(
          color: AppColors.background(context),
          border: Border(
            bottom: BorderSide(
              color: AppColors.separator(context).withValues(alpha: 0.35),
              width: 0.5,
            ),
          ),
        ),
        child: Row(
          children: [
            if (summary != null) ...[
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: summary.dot,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  summary.text,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    color: AppColors.secondaryLabel(context),
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ),
            ] else
              const Spacer(),
            if (pauseButton != null) ...[
              const SizedBox(width: 10),
              pauseButton,
            ],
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
            color: AppColors.separator(context).withValues(alpha: 0.35),
            width: 0.5,
          ),
        ),
      ),
      child: Row(
        children: [
          Text(
            context.l10n.t('jobs.title'),
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w600,
              color: AppColors.label(context),
              letterSpacing: -0.2,
            ),
          ),
          if (appState.activeLibrary != null) ...[
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: AppColors.fill(context),
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                appState.activeLibrary!.name,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
            ),
          ],
          const Spacer(),
          if (summary != null) ...[
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: summary.dot,
                  ),
                ),
                const SizedBox(width: 6),
                Text(
                  summary.text,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w500,
                    color: AppColors.secondaryLabel(context),
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
            const SizedBox(width: 14),
          ],
          ?pauseButton,
        ],
      ),
    );
  }

  Widget _buildBody(
    BuildContext context,
    AppState appState,
    Map<String, PipelineStatus> byName,
    bool paused,
    String? selectedPipeline,
    bool isWideHeader,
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

    if (_error != null && _data == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                _error!,
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.secondaryLabel(context)),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _fetchPipelines,
                child: Text(context.l10n.t('common.retry')),
              ),
            ],
          ),
        ),
      );
    }

    final mediaRows = _mediaPipelines
        .map((id) => byName[id])
        .whereType<PipelineStatus>()
        .toList();
    final aiRows = _aiPipelines
        .map((id) => byName[id])
        .whereType<PipelineStatus>()
        .toList();
    final horizontalPad = isWideHeader ? 24.0 : 16.0;

    return RefreshIndicator.adaptive(
      onRefresh: () => _fetchPipelines(silent: true),
      child: CustomScrollView(
        slivers: [
          SliverPadding(
            padding: EdgeInsets.fromLTRB(horizontalPad, 20, horizontalPad, 32),
            sliver: SliverToBoxAdapter(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (mediaRows.isNotEmpty) ...[
                  _buildSectionLabel(
                    context,
                    _tr('Media Pipelines', '媒体流水线'),
                  ),
                  const SizedBox(height: 8),
                  for (var i = 0; i < mediaRows.length; i++) ...[
                    _buildPipelineCard(
                      context,
                      mediaRows[i],
                      paused,
                      selected: selectedPipeline == mediaRows[i].pipeline,
                    ),
                    if (i < mediaRows.length - 1) const SizedBox(height: 8),
                  ],
                  const SizedBox(height: 24),
                ],
                if (aiRows.isNotEmpty) ...[
                  _buildSectionLabel(
                    context,
                    _tr('AI Pipelines', 'AI 流水线'),
                  ),
                  const SizedBox(height: 8),
                  for (var i = 0; i < aiRows.length; i++) ...[
                    _buildPipelineCard(
                      context,
                      aiRows[i],
                      paused,
                      selected: selectedPipeline == aiRows[i].pipeline,
                    ),
                    if (i < aiRows.length - 1) const SizedBox(height: 8),
                  ],
                  const SizedBox(height: 18),
                ],
                Wrap(
                  spacing: 16,
                  runSpacing: 6,
                  children: [
                    _LegendItem(
                      color: AppColors.info(context),
                      label: _tr('Active', '运行中'),
                    ),
                    _LegendItem(
                      color: AppColors.warning(context),
                      label: _tr('Blocked', '受阻'),
                    ),
                    _LegendItem(
                      color: AppColors.destructive(context),
                      label: context.l10n.t('jobs.failed'),
                    ),
                    _LegendItem(
                      color: AppColors.tertiaryLabel(context),
                      label: _tr('Idle', '空闲'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        ],
      ),
    );
  }

  Widget _buildSectionLabel(BuildContext context, String label) {
    return Padding(
      padding: const EdgeInsets.only(left: 2),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w600,
          color: AppColors.secondaryLabel(context),
          letterSpacing: 0.1,
        ),
      ),
    );
  }

  Widget _buildPipelineCard(
    BuildContext context,
    PipelineStatus status,
    bool paused, {
    required bool selected,
  }) {
    final cs = Theme.of(context).colorScheme;
    final state = _computeState(status, paused);
    final waiting = (status.queued - status.running).clamp(0, 999999);
    final dotColor = _dotColor(context, state);
    final showProgress =
        status.isActive || status.queued > 0 || status.retrying > 0;
    final totalUnits = (waiting + status.running).clamp(1, 999999);
    final progressValue = status.running > 0
        ? (status.running / totalUnits).clamp(0.14, 1.0)
        : 0.08;

    return Card.outlined(
      color: selected
          ? cs.primary.withValues(alpha: 0.06)
          : cs.surfaceContainerLowest,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(
          color: selected
              ? cs.primary.withValues(alpha: 0.6)
              : cs.outlineVariant.withValues(alpha: 0.8),
          width: selected ? 1.2 : 0.6,
        ),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _selectPipeline(status),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 8,
                    height: 8,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: dotColor,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Row(
                      children: [
                        Flexible(
                          child: Text(
                            _pipelineTitle(status.pipeline),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w600,
                              color: AppColors.label(context),
                            ),
                          ),
                        ),
                        if (status.scanning) ...[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: AppColors.info(
                                context,
                              ).withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              _tr('Scanning', '扫描中'),
                              style: TextStyle(
                                fontSize: 10.5,
                                fontWeight: FontWeight.w600,
                                color: AppColors.info(context),
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  if (status.failed > 0) ...[
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: cs.error.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        '${status.failed} ${context.l10n.t('jobs.failed')}',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: cs.error,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                  ],
                  Icon(
                    LucideIcons.chevronRight,
                    size: 15,
                    color: AppColors.tertiaryLabel(context),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Padding(
                padding: const EdgeInsets.only(left: 18),
                child: Wrap(
                  spacing: 14,
                  runSpacing: 4,
                  children: [
                    _MetricChip(
                      label: context.l10n.t('jobs.queued'),
                      value: '$waiting',
                    ),
                    _MetricChip(
                      label: context.l10n.t('jobs.running'),
                      value: '${status.running}',
                      highlightColor: status.running > 0
                          ? AppColors.info(context)
                          : null,
                    ),
                    if (status.retrying > 0)
                      _MetricChip(
                        label: context.l10n.t('jobs.retrying'),
                        value: '${status.retrying}',
                        highlightColor: AppColors.warning(context),
                      ),
                    if (status.isActive)
                      _MetricChip(
                        label: _tr('Oldest', '最长等待'),
                        value: _formatWait(status.oldestSeconds),
                      ),
                  ],
                ),
              ),
              if (showProgress) ...[
                const SizedBox(height: 10),
                Padding(
                  padding: const EdgeInsets.only(left: 18),
                  child: LinearProgressIndicator(
                    value: progressValue,
                    minHeight: 4,
                    borderRadius: BorderRadius.circular(99),
                    color: dotColor,
                    backgroundColor: cs.surfaceContainerHigh,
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

class _MetricChip extends StatelessWidget {
  final String label;
  final String value;
  final Color? highlightColor;

  const _MetricChip({
    required this.label,
    required this.value,
    this.highlightColor,
  });

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          '$label ',
          style: TextStyle(
            fontSize: 12,
            color: AppColors.tertiaryLabel(context),
          ),
        ),
        Text(
          value,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: highlightColor ?? AppColors.secondaryLabel(context),
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
      ],
    );
  }
}

class _LegendItem extends StatelessWidget {
  final Color color;
  final String label;

  const _LegendItem({required this.color, required this.label});

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 7,
          height: 7,
          decoration: BoxDecoration(shape: BoxShape.circle, color: color),
        ),
        const SizedBox(width: 5),
        Text(
          label,
          style: TextStyle(
            fontSize: 11.5,
            color: AppColors.secondaryLabel(context),
          ),
        ),
      ],
    );
  }
}

class _PipelineInspector extends StatefulWidget {
  final String libraryId;
  final PipelineStatus status;
  final bool paused;
  final String pipelineTitle;
  final VoidCallback onClose;
  final VoidCallback onChanged;
  final VoidCallback onOpenAiSettings;

  const _PipelineInspector({
    super.key,
    required this.libraryId,
    required this.status,
    required this.paused,
    required this.pipelineTitle,
    required this.onClose,
    required this.onChanged,
    required this.onOpenAiSettings,
  });

  @override
  State<_PipelineInspector> createState() => _PipelineInspectorState();
}

class _PipelineInspectorState extends State<_PipelineInspector> {
  final _api = ApiService();

  List<PipelineFailureGroup> _groups = const [];
  final Map<String, List<PipelineFailureItem>> _extraByGroup = {};
  bool _loadingFailures = false;
  String? _failuresError;
  String? _loadingMoreKey;
  String? _retryingKey;
  final Set<String> _expandedErrors = {};

  @override
  void initState() {
    super.initState();
    if (widget.status.failed > 0) {
      unawaited(_loadFailures());
    }
  }

  @override
  void didUpdateWidget(_PipelineInspector oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.status.pipeline != widget.status.pipeline ||
        oldWidget.status.failed != widget.status.failed) {
      _extraByGroup.clear();
      if (widget.status.failed > 0) {
        unawaited(_loadFailures());
      } else {
        setState(() {
          _groups = const [];
          _failuresError = null;
        });
      }
    }
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  String _groupKey(String? kind) => kind ?? '__unclassified__';

  Future<void> _loadFailures() async {
    setState(() {
      _loadingFailures = _groups.isEmpty;
      _failuresError = null;
    });
    try {
      final list = await _api.fetchPipelineFailures(
        widget.libraryId,
        widget.status.pipeline,
      );
      if (!mounted) return;
      setState(() {
        _groups = list;
        _extraByGroup.clear();
        _loadingFailures = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _loadingFailures = false;
          _failuresError = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  List<PipelineFailureItem> _mergedItems(PipelineFailureGroup group) {
    final extra = _extraByGroup[_groupKey(group.kind)] ?? const [];
    if (extra.isEmpty) return group.items;
    final seen = group.items.map((e) => e.subjectId).toSet();
    return [
      ...group.items,
      ...extra.where((e) => !seen.contains(e.subjectId)),
    ];
  }

  Future<void> _loadMore(PipelineFailureGroup group) async {
    final key = _groupKey(group.kind);
    if (_loadingMoreKey != null) return;
    setState(() => _loadingMoreKey = key);
    try {
      final current = _mergedItems(group);
      final pages = await _api.fetchPipelineFailures(
        widget.libraryId,
        widget.status.pipeline,
        limit: 50,
        offset: current.length,
        kind: group.kind,
        filterUnclassified: group.kind == null,
      );
      if (!mounted) return;
      final extraItems = pages.isNotEmpty ? pages.first.items : <PipelineFailureItem>[];
      setState(() {
        _extraByGroup[key] = [
          ...(_extraByGroup[key] ?? const []),
          ...extraItems,
        ];
        _loadingMoreKey = null;
      });
    } catch (e) {
      if (mounted) {
        setState(() => _loadingMoreKey = null);
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  Future<void> _retry({
    String? kind,
    bool includeNullKind = false,
    List<String>? subjectIds,
    required String key,
  }) async {
    if (_retryingKey != null) return;
    setState(() => _retryingKey = key);
    try {
      final count = await _api.retryPipelineFailures(
        widget.libraryId,
        widget.status.pipeline,
        kind: kind,
        includeNullKind: includeNullKind,
        subjectIds: subjectIds,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        context.l10n.t('sync.retry_queued', {'count': count}),
      );
      widget.onChanged();
      await _loadFailures();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _retryingKey = null);
    }
  }

  String _groupTitle(PipelineFailureGroup group) {
    final kind = group.kind;
    if (kind == null) return _tr('Unclassified', '未分类');
    final syncKey = 'sync.reason.$kind';
    final translated = context.l10n.t(syncKey);
    if (translated != syncKey) return translated;
    return switch (kind) {
      'AUTHENTICATION' => _tr('Authentication failed', '认证失败'),
      'RATE_LIMIT' => _tr('Rate limited', '请求频率受限'),
      'QUOTA_EXCEEDED' => _tr('Quota exceeded', '配额已耗尽'),
      'PROVIDER_UNAVAILABLE' => _tr('Provider unavailable', '服务商不可用'),
      'MODEL_CONFIG' => _tr('Model configuration error', '模型配置错误'),
      'CONTENT_FILTERED' => _tr('Content filtered', '内容被安全策略拦截'),
      _ => kind,
    };
  }

  String _failureTitle(PipelineFailureItem item) {
    final label = item.label?.trim();
    if (label != null && label.isNotEmpty) return label;
    if (item.media != null) {
      final m = '#${item.media!.position} ${context.l10n.mediaType(item.media!.type)}';
      if (item.post?.title != null && item.post!.title!.isNotEmpty) {
        return '${item.post!.title!} · $m';
      }
      return m;
    }
    return _tr('Untitled item', '未命名项目');
  }

  String _relativeTime(String? iso) {
    if (iso == null || iso.isEmpty) return '';
    final dt = DateTime.tryParse(iso)?.toLocal();
    if (dt == null) return iso;
    final diff = DateTime.now().difference(dt);
    if (diff.inMinutes < 1) return _tr('just now', '刚刚');
    if (diff.inHours < 1) return _tr('${diff.inMinutes}m ago', '${diff.inMinutes} 分钟前');
    if (diff.inDays < 1) return _tr('${diff.inHours}h ago', '${diff.inHours} 小时前');
    return _tr('${diff.inDays}d ago', '${diff.inDays} 天前');
  }

  @override
  Widget build(BuildContext context) {
    final status = widget.status;
    final waiting = (status.queued - status.running).clamp(0, 999999);
    final isAi = status.pipeline.startsWith('ai.');
    final canRetryAny = _groups.any((g) => g.retryable);
    final canEditMedia = status.pipeline != 'avatar';

    return Column(
      children: [
        Container(
          height: 46,
          padding: const EdgeInsets.symmetric(horizontal: 16),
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
              Expanded(
                child: Text(
                  widget.pipelineTitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ),
              IconButton(
                tooltip: context.l10n.t('common.close'),
                onPressed: widget.onClose,
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  LucideIcons.x,
                  size: 16,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (status.blockedSeconds > 0) ...[
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppColors.warning(context).withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: AppColors.warning(context).withValues(alpha: 0.35),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(
                            LucideIcons.triangleAlert,
                            size: 16,
                            color: AppColors.warning(context),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              _tr(
                                'Blocked for ${(status.blockedSeconds / 60).ceil()} min due to provider errors.',
                                '因服务商错误已受阻 ${(status.blockedSeconds / 60).ceil()} 分钟。',
                              ),
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w500,
                                color: AppColors.warning(context),
                              ),
                            ),
                          ),
                        ],
                      ),
                      if (isAi) ...[
                        const SizedBox(height: 8),
                        FilledButton.tonal(
                          onPressed: widget.onOpenAiSettings,
                          style: FilledButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                            textStyle: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          child: Text(_tr('Open AI Settings', '打开 AI 设置')),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 12),
              ],
              Container(
                padding: const EdgeInsets.symmetric(vertical: 12),
                decoration: BoxDecoration(
                  color: AppColors.secondaryBackground(context),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Row(
                  children: [
                    _StatCell(
                      label: context.l10n.t('jobs.queued'),
                      value: waiting,
                    ),
                    _StatCell(
                      label: context.l10n.t('jobs.running'),
                      value: status.running,
                    ),
                    _StatCell(
                      label: context.l10n.t('jobs.retrying'),
                      value: status.retrying,
                    ),
                    _StatCell(
                      label: context.l10n.t('jobs.failed'),
                      value: status.failed,
                      isDestructive: status.failed > 0,
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    _tr('Failures', '失败记录'),
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                    ),
                  ),
                  if (status.failed > 0 && canRetryAny)
                    FilledButton.tonalIcon(
                      onPressed: _retryingKey != null
                          ? null
                          : () => _retry(key: 'all'),
                      style: FilledButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        textStyle: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      icon: _retryingKey == 'all'
                          ? const SizedBox(
                              width: 12,
                              height: 12,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(LucideIcons.rotateCcw, size: 13),
                      label: Text(context.l10n.t('jobs.retry_all')),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              if (status.failed == 0)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 28),
                  child: Center(
                    child: Text(
                      context.l10n.t('jobs.no_failures'),
                      style: TextStyle(
                        fontSize: 13,
                        color: AppColors.secondaryLabel(context),
                      ),
                    ),
                  ),
                )
              else if (_loadingFailures)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 28),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (_failuresError != null)
                Text(
                  _failuresError!,
                  style: TextStyle(color: AppColors.destructive(context)),
                )
              else
                for (final group in _groups) ...[
                  _buildFailureGroup(
                    context,
                    group,
                    isAi: isAi,
                    canEditMedia: canEditMedia,
                  ),
                  const SizedBox(height: 14),
                ],
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildFailureGroup(
    BuildContext context,
    PipelineFailureGroup group, {
    required bool isAi,
    required bool canEditMedia,
  }) {
    final gKey = _groupKey(group.kind);
    final items = _mergedItems(group);

    return Container(
      decoration: BoxDecoration(
        color: AppColors.card(context),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: AppColors.separator(context).withValues(alpha: 0.4),
          width: 0.6,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: AppColors.secondaryBackground(context),
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(12),
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '${_groupTitle(group)} (${group.count})',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: AppColors.label(context),
                    ),
                  ),
                ),
                if (isAi &&
                    (group.kind == 'AUTHENTICATION' ||
                        group.kind == 'MODEL_CONFIG')) ...[
                  TextButton(
                    onPressed: widget.onOpenAiSettings,
                    style: TextButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      textStyle: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    child: Text(_tr('Open AI Settings', '打开 AI 设置')),
                  ),
                  const SizedBox(width: 4),
                ],
                if (group.retryable && _groups.length > 1)
                  OutlinedButton(
                    onPressed: _retryingKey != null
                        ? null
                        : () => _retry(
                              kind: group.kind,
                              includeNullKind: group.kind == null,
                              key: 'group:$gKey',
                            ),
                    style: OutlinedButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      textStyle: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    child: Text(context.l10n.t('jobs.retry_group')),
                  ),
              ],
            ),
          ),
          for (final item in items)
            _buildFailureItem(
              context,
              item,
              itemRetryable: group.itemRetryable,
              canEditMedia: canEditMedia,
            ),
          if (items.length < group.count)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    '${items.length} / ${group.count}',
                    style: TextStyle(
                      fontSize: 11.5,
                      color: AppColors.secondaryLabel(context),
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                  TextButton(
                    onPressed:
                        _loadingMoreKey == gKey ? null : () => _loadMore(group),
                    style: TextButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      textStyle: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    child: _loadingMoreKey == gKey
                        ? const SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(_tr('Load more', '加载更多')),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildFailureItem(
    BuildContext context,
    PipelineFailureItem item, {
    required bool itemRetryable,
    required bool canEditMedia,
  }) {
    final expanded = _expandedErrors.contains(item.subjectId);
    final retryingThis = _retryingKey == 'item:${item.subjectId}';

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        border: Border(
          top: BorderSide(
            color: AppColors.separator(context).withValues(alpha: 0.35),
            width: 0.5,
          ),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  _failureTitle(item),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppColors.label(context),
                  ),
                ),
              ),
              if (item.time != null) ...[
                const SizedBox(width: 8),
                Text(
                  _relativeTime(item.time),
                  style: TextStyle(
                    fontSize: 11,
                    color: AppColors.secondaryLabel(context),
                  ),
                ),
              ],
            ],
          ),
          if (item.error.isNotEmpty) ...[
            const SizedBox(height: 4),
            GestureDetector(
              onTap: () => setState(() {
                if (expanded) {
                  _expandedErrors.remove(item.subjectId);
                } else {
                  _expandedErrors.add(item.subjectId);
                }
              }),
              child: Text(
                item.error,
                maxLines: expanded ? 12 : 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 11.5,
                  color: AppColors.secondaryLabel(context),
                ),
              ),
            ),
          ],
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              if (itemRetryable)
                FilledButton.tonalIcon(
                  onPressed: _retryingKey != null
                      ? null
                      : () => _retry(
                            subjectIds: [item.subjectId],
                            key: 'item:${item.subjectId}',
                          ),
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                  icon: retryingThis
                      ? const SizedBox(
                          width: 12,
                          height: 12,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(LucideIcons.rotateCcw, size: 12.5),
                  label: Text(context.l10n.t('common.retry')),
                ),
              if (canEditMedia)
                FilledButton.tonalIcon(
                  onPressed: () {
                    MediaEditorSheet.show(
                      context,
                      mediaId: item.subjectId,
                      onChanged: () {
                        widget.onChanged();
                        unawaited(_loadFailures());
                      },
                    );
                  },
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                  icon: const Icon(LucideIcons.pencil, size: 12.5),
                  label: Text(context.l10n.t('common.edit')),
                ),
              if (item.post != null)
                TextButton(
                  onPressed: () {
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => PostDetailPage(postId: item.post!.id),
                      ),
                    );
                  },
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                  child: Text(context.l10n.t('media.view_post')),
                ),
              if (item.post?.url != null && item.post!.url!.isNotEmpty)
                IconButton(
                  tooltip: _tr('Open Link', '打开链接'),
                  onPressed: () {
                    final uri = Uri.tryParse(item.post!.url!);
                    if (uri != null) {
                      unawaited(
                        launchUrl(uri, mode: LaunchMode.externalApplication),
                      );
                    }
                  },
                  visualDensity: VisualDensity.compact,
                  icon: Icon(
                    LucideIcons.externalLink,
                    size: 13,
                    color: AppColors.secondaryLabel(context),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _StatCell extends StatelessWidget {
  final String label;
  final int value;
  final bool isDestructive;

  const _StatCell({
    required this.label,
    required this.value,
    this.isDestructive = false,
  });

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11,
              color: AppColors.secondaryLabel(context),
            ),
          ),
          const SizedBox(height: 3),
          Text(
            '$value',
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w700,
              color: isDestructive
                  ? AppColors.destructive(context)
                  : (value == 0
                      ? AppColors.secondaryLabel(context)
                      : AppColors.label(context)),
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}
