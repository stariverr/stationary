import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/page_header.dart';
import '../widgets/app_toast.dart';
import '../widgets/premium_image.dart';
import '../widgets/server_settings_dialog.dart';

const List<({String code, String name})> _aiDescriptionLanguages = [
  (code: 'en-US', name: 'English (US)'),
  (code: 'en-GB', name: 'English (UK)'),
  (code: 'zh-Hans', name: '简体中文'),
  (code: 'zh-Hant', name: '繁體中文'),
  (code: 'ja-JP', name: '日本語'),
  (code: 'de-DE', name: 'Deutsch'),
  (code: 'de-CH', name: 'Deutsch (Schweiz)'),
  (code: 'fr-FR', name: 'Français'),
  (code: 'ko-KR', name: '한국어'),
  (code: 'pt-PT', name: 'Português'),
  (code: 'es-ES', name: 'Español'),
  (code: 'nl-NL', name: 'Nederlands'),
];

const List<int> _embeddingDimensions = [
  256,
  384,
  512,
  768,
  1024,
  1536,
  2048,
  2560,
  3072,
];

const List<String> _reasoningLevels = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
];

String _describeModelSpec(Map<String, dynamic> cap, bool isZh) {
  String fmtTokens(int? tokens) {
    if (tokens == null || tokens <= 0) return '—';
    if (tokens >= 1000000) {
      return '${(tokens / 1000000).toStringAsFixed(1)}M';
    }
    return '${(tokens / 1000).round()}K';
  }

  if (cap.containsKey('dimension')) {
    final dim = (cap['dimension'] as num?)?.toInt() ?? 0;
    final mrl = (cap['mrl'] as bool?) ?? false;
    final multimodal = (cap['multimodal'] as bool?) ?? false;
    return [
      '${dim}d',
      if (mrl) 'MRL',
      multimodal ? (isZh ? '多模态' : 'Multimodal') : (isZh ? '纯文本' : 'Text only'),
    ].join(' · ');
  }

  if (!cap.containsKey('contextWindow')) {
    final maxIn = (cap['maxInputTokens'] as num?)?.toInt();
    return isZh ? '上下文 ${fmtTokens(maxIn)}' : 'Context ${fmtTokens(maxIn)}';
  }

  final ctx = (cap['contextWindow'] as num?)?.toInt();
  final modalities =
      (cap['inputModalities'] as List?)?.map((e) => e.toString()).toList() ??
      const <String>[];
  final structured = (cap['structuredOutput'] as bool?) ?? false;
  final reasoning = cap['reasoning'] as String?;
  return [
    isZh ? '上下文 ${fmtTokens(ctx)}' : 'Context ${fmtTokens(ctx)}',
    if (modalities.contains('image')) (isZh ? '图像' : 'Image'),
    if (structured) (isZh ? '结构化输出' : 'Structured output'),
    if (reasoning != null && reasoning.isNotEmpty)
      (isZh ? '推理: $reasoning' : 'Reasoning: $reasoning'),
  ].join(' · ');
}

class SettingsPage extends StatefulWidget {
  const SettingsPage({super.key});

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  late SettingsSection _section;
  SettingsSection? _lastAppStateSection;
  SettingsSection? _hoveredSection;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    if (_lastAppStateSection != appState.activeSettingsSection) {
      final isFirst = _lastAppStateSection == null;
      _lastAppStateSection = appState.activeSettingsSection;
      _section = appState.activeSettingsSection;
      if (!isFirst &&
          MediaQuery.sizeOf(context).width < 840 &&
          appState.activeTab == WorkspaceTab.settings) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _openMobileSection(_section);
        });
      }
    }
  }

  String _sectionTitle(BuildContext context, SettingsSection section) {
    switch (section) {
      case SettingsSection.general:
        return context.l10n.t('settings.general');
      case SettingsSection.appearance:
        return context.l10n.t('settings.appearance');
      case SettingsSection.server:
        return context.l10n.t('settings.server');
      case SettingsSection.account:
        return context.l10n.t('settings.account');
      case SettingsSection.apiKeys:
        return context.l10n.t('settings.api_keys');
      case SettingsSection.library:
        return context.l10n.t('settings.library_config');
      case SettingsSection.ai:
        return context.l10n.t('settings.ai_services');
    }
  }

  IconData _sectionIcon(SettingsSection section) {
    switch (section) {
      case SettingsSection.general:
        return LucideIcons.globe;
      case SettingsSection.appearance:
        return LucideIcons.sunMoon;
      case SettingsSection.server:
        return LucideIcons.server;
      case SettingsSection.account:
        return LucideIcons.user;
      case SettingsSection.apiKeys:
        return LucideIcons.key;
      case SettingsSection.library:
        return LucideIcons.library;
      case SettingsSection.ai:
        return LucideIcons.sparkles;
    }
  }

  void _openMobileSection(SettingsSection section) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (ctx) => Scaffold(
          backgroundColor: AppColors.groupedBackground(ctx),
          appBar: AppBar(title: Text(_sectionTitle(ctx, section))),
          body: SafeArea(child: _buildSectionBody(section)),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final isWide = width >= 840;

    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      body: SafeArea(
        top: false,
        bottom: false,
        child: Column(
          children: [
            PageHeader(title: context.l10n.t('settings.title')),
            Expanded(
              child: isWide
                  ? Row(
                      children: [
                        Container(
                          width: 230,
                          color: AppColors.background(context),
                          child: ListView(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 14,
                            ),
                            children: [
                              _navGroup(
                                context,
                                context.l10n.t('settings.group_preferences'),
                                const [
                                  SettingsSection.general,
                                  SettingsSection.appearance,
                                  SettingsSection.server,
                                ],
                              ),
                              const SizedBox(height: 16),
                              _navGroup(
                                context,
                                context.l10n.t('settings.group_account'),
                                const [
                                  SettingsSection.account,
                                  SettingsSection.apiKeys,
                                ],
                              ),
                              const SizedBox(height: 16),
                              _navGroup(
                                context,
                                context.l10n.t('settings.group_workspace'),
                                const [
                                  SettingsSection.library,
                                  SettingsSection.ai,
                                ],
                              ),
                            ],
                          ),
                        ),
                        VerticalDivider(
                          width: 1,
                          color: Theme.of(context).colorScheme.outlineVariant,
                        ),
                        Expanded(
                          child: Align(
                            alignment: Alignment.topCenter,
                            child: ConstrainedBox(
                              constraints: BoxConstraints(
                                maxWidth: _section == SettingsSection.ai
                                    ? 960
                                    : 680,
                              ),
                              child: _buildSectionBody(_section),
                            ),
                          ),
                        ),
                      ],
                    )
                  : ListView(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      children: [
                        _SettingsGroupCard(
                          header: context.l10n.t('settings.group_preferences'),
                          children: [
                            for (final s in const [
                              SettingsSection.general,
                              SettingsSection.appearance,
                              SettingsSection.server,
                            ])
                              _mobileTile(context, s),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SettingsGroupCard(
                          header: context.l10n.t('settings.group_account'),
                          children: [
                            for (final s in const [
                              SettingsSection.account,
                              SettingsSection.apiKeys,
                            ])
                              _mobileTile(context, s),
                          ],
                        ),
                        const SizedBox(height: 16),
                        _SettingsGroupCard(
                          header: context.l10n.t('settings.group_workspace'),
                          children: [
                            for (final s in const [
                              SettingsSection.library,
                              SettingsSection.ai,
                            ])
                              _mobileTile(context, s),
                          ],
                        ),
                        const SizedBox(height: 24),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _navGroup(
    BuildContext context,
    String title,
    List<SettingsSection> items,
  ) {
    final cs = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          child: Text(
            title,
            style: TextStyle(
              fontSize: 11.5,
              fontWeight: FontWeight.w600,
              color: cs.onSurfaceVariant,
            ),
          ),
        ),
        for (final s in items)
          Padding(
            padding: const EdgeInsets.only(bottom: 2),
            child: Material(
              color: _section == s
                  ? cs.secondaryContainer
                  : (_hoveredSection == s
                        ? cs.surfaceContainerLow
                        : Colors.transparent),
              borderRadius: BorderRadius.circular(10),
              child: InkWell(
                borderRadius: BorderRadius.circular(10),
                onHover: (hovering) {
                  if (hovering) {
                    setState(() => _hoveredSection = s);
                  } else if (_hoveredSection == s) {
                    setState(() => _hoveredSection = null);
                  }
                },
                onTap: () {
                  setState(() => _section = s);
                  AppScope.read(context).openSettings(s);
                },
                child: SizedBox(
                  height: 38,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: Row(
                      children: [
                        Icon(
                          _sectionIcon(s),
                          size: 16,
                          color: _section == s
                              ? cs.onSecondaryContainer
                              : cs.onSurfaceVariant,
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            _sectionTitle(context, s),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: _section == s
                                  ? FontWeight.w600
                                  : FontWeight.w500,
                              color: _section == s
                                  ? cs.onSecondaryContainer
                                  : cs.onSurface,
                            ),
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
    );
  }

  Widget _mobileTile(BuildContext context, SettingsSection s) {
    return ListTile(
      onTap: () => _openMobileSection(s),
      leading: Icon(
        _sectionIcon(s),
        size: 18,
        color: Theme.of(context).colorScheme.primary,
      ),
      title: Text(_sectionTitle(context, s)),
      trailing: Icon(
        LucideIcons.chevronRight,
        size: 16,
        color: AppColors.tertiaryLabel(context),
      ),
    );
  }

  Widget _buildSectionBody(SettingsSection section) {
    switch (section) {
      case SettingsSection.general:
        return const _GeneralSettingsSection();
      case SettingsSection.appearance:
        return const _AppearanceSettingsSection();
      case SettingsSection.server:
        return const _ServerSettingsSection();
      case SettingsSection.account:
        return const _AccountSettingsSection();
      case SettingsSection.apiKeys:
        return const _ApiKeysSettingsSection();
      case SettingsSection.library:
        return const _LibraryConfigSection();
      case SettingsSection.ai:
        return const _AiServicesSection();
    }
  }
}

class _SettingsGroupCard extends StatelessWidget {
  final String? header;
  final Widget? headerTrailing;
  final List<Widget> children;

  const _SettingsGroupCard({
    this.header,
    this.headerTrailing,
    required this.children,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (header != null || headerTrailing != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                if (header != null)
                  Text(
                    header!,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: AppColors.secondaryLabel(context),
                    ),
                  )
                else
                  const SizedBox.shrink(),
                ?headerTrailing,
              ],
            ),
          ),
        Card.outlined(
          color: AppColors.card(context),
          margin: EdgeInsets.zero,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
            side: BorderSide(color: AppColors.separator(context), width: 0.5),
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            children: [
              for (var i = 0; i < children.length; i++) ...[
                children[i],
                if (i < children.length - 1) const Divider(height: 1),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

class _GeneralSettingsSection extends StatelessWidget {
  const _GeneralSettingsSection();

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        _SettingsGroupCard(
          header: context.l10n.t('settings.language'),
          children: [
            RadioGroup<AppLocaleMode>(
              groupValue: appState.localeMode,
              onChanged: (v) {
                if (v != null) appState.setLocaleMode(v);
              },
              child: Column(
                children: [
                  RadioListTile<AppLocaleMode>(
                    value: AppLocaleMode.system,
                    title: Text(context.l10n.t('settings.language_system')),
                  ),
                  const Divider(height: 1),
                  const RadioListTile<AppLocaleMode>(
                    value: AppLocaleMode.en,
                    title: Text('English'),
                  ),
                  const Divider(height: 1),
                  const RadioListTile<AppLocaleMode>(
                    value: AppLocaleMode.zh,
                    title: Text('简体中文'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _AppearanceSettingsSection extends StatelessWidget {
  const _AppearanceSettingsSection();

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        _SettingsGroupCard(
          header: context.l10n.t('settings.theme'),
          children: [
            RadioGroup<AppThemeMode>(
              groupValue: appState.themeMode,
              onChanged: (v) {
                if (v != null) appState.setThemeMode(v);
              },
              child: Column(
                children: [
                  RadioListTile<AppThemeMode>(
                    value: AppThemeMode.light,
                    secondary: Icon(
                      LucideIcons.sun,
                      size: 17,
                      color: AppColors.label(context),
                    ),
                    title: Text(context.l10n.t('settings.theme_light')),
                  ),
                  const Divider(height: 1),
                  RadioListTile<AppThemeMode>(
                    value: AppThemeMode.dark,
                    secondary: Icon(
                      LucideIcons.moon,
                      size: 17,
                      color: AppColors.label(context),
                    ),
                    title: Text(context.l10n.t('settings.theme_dark')),
                  ),
                  const Divider(height: 1),
                  RadioListTile<AppThemeMode>(
                    value: AppThemeMode.system,
                    secondary: Icon(
                      LucideIcons.monitor,
                      size: 17,
                      color: AppColors.label(context),
                    ),
                    title: Text(context.l10n.t('settings.theme_system')),
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 20),
        _SettingsGroupCard(
          header: context.l10n.t('settings.list_browsing'),
          children: [
            RadioGroup<ListBrowsing>(
              groupValue: appState.listBrowsing,
              onChanged: (v) {
                if (v != null) appState.setListBrowsing(v);
              },
              child: Column(
                children: [
                  RadioListTile<ListBrowsing>(
                    value: ListBrowsing.scroll,
                    title: Text(
                      context.l10n.t('settings.list_browsing_scroll'),
                    ),
                    subtitle: Text(
                      context.l10n.t('settings.list_browsing_scroll_hint'),
                    ),
                  ),
                  const Divider(height: 1),
                  RadioListTile<ListBrowsing>(
                    value: ListBrowsing.pages,
                    title: Text(context.l10n.t('settings.list_browsing_pages')),
                    subtitle: Text(
                      context.l10n.t('settings.list_browsing_pages_hint'),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _ServerSettingsSection extends StatelessWidget {
  const _ServerSettingsSection();

  @override
  Widget build(BuildContext context) {
    final api = ApiService();
    final appState = AppScope.of(context);
    final isZh = context.l10n.isZh;

    return ValueListenableBuilder<String>(
      valueListenable: api.baseUrlNotifier,
      builder: (context, baseUrl, _) {
        final isCustom = api.isCustomBaseUrl;
        return ListView(
          padding: const EdgeInsets.all(20),
          children: [
            _SettingsGroupCard(
              header: context.l10n.t('settings.server'),
              children: [
                ListTile(
                  title: Text(
                    baseUrl,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 13.5,
                    ),
                  ),
                  subtitle: Text(
                    isCustom
                        ? (isZh ? '自定义地址' : 'Custom')
                        : (isZh ? '默认地址' : 'Default'),
                  ),
                  trailing: FilledButton.tonal(
                    onPressed: () {
                      ServerSettingsDialog.show(
                        context,
                        isLoggedIn: appState.isAuthenticated,
                        onServerChanged: (_) {
                          if (appState.isAuthenticated) {
                            unawaited(appState.signOut());
                          }
                        },
                      );
                    },
                    style: FilledButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                    ),
                    child: Text(isZh ? '更改' : 'Change'),
                  ),
                ),
              ],
            ),
          ],
        );
      },
    );
  }
}

class _AccountSettingsSection extends StatelessWidget {
  const _AccountSettingsSection();

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final user = appState.currentUser;
    final isZh = context.l10n.isZh;
    final name = (user?.name.isNotEmpty ?? false) ? user!.name : 'User';
    final cs = Theme.of(context).colorScheme;

    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        _SettingsGroupCard(
          header: context.l10n.t('settings.account'),
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  Container(
                    width: 52,
                    height: 52,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: cs.primary.withValues(alpha: 0.14),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: (user?.image != null && user!.image!.isNotEmpty)
                        ? PremiumImage(
                            imageUrl: ApiService().resolveUrl(user.image!),
                            fit: BoxFit.cover,
                          )
                        : Center(
                            child: Text(
                              name[0].toUpperCase(),
                              style: TextStyle(
                                fontSize: 20,
                                fontWeight: FontWeight.w700,
                                color: cs.primary,
                              ),
                            ),
                          ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          name,
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                            color: AppColors.label(context),
                          ),
                        ),
                        if (user?.email.isNotEmpty ?? false) ...[
                          const SizedBox(height: 2),
                          Text(
                            user!.email,
                            style: TextStyle(
                              fontSize: 13,
                              color: AppColors.secondaryLabel(context),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
            ListTile(
              title: Text(context.l10n.t('settings.user_id')),
              trailing: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 180),
                child: Text(
                  user?.id ?? 'N/A',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: 'monospace',
                    fontSize: 12,
                    color: AppColors.secondaryLabel(context),
                  ),
                ),
              ),
              onTap: user?.id != null
                  ? () async {
                      await Clipboard.setData(ClipboardData(text: user!.id));
                      if (context.mounted) {
                        AppToast.success(
                          context,
                          isZh ? '已复制用户 ID。' : 'User ID copied.',
                        );
                      }
                    }
                  : null,
            ),
          ],
        ),
        const SizedBox(height: 16),
        OutlinedButton(
          style: OutlinedButton.styleFrom(
            foregroundColor: cs.error,
            side: BorderSide(color: cs.error.withValues(alpha: 0.45)),
          ),
          onPressed: () async {
            final ok = await showDialog<bool>(
              context: context,
              builder: (ctx) => AlertDialog(
                title: Text(context.l10n.t('common.log_out')),
                content: Text(
                  isZh ? '确定退出当前账号吗？' : 'Sign out of this account?',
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
                    child: Text(context.l10n.t('common.log_out')),
                  ),
                ],
              ),
            );
            if (ok == true) {
              await appState.signOut();
            }
          },
          child: Text(context.l10n.t('common.log_out')),
        ),
      ],
    );
  }
}

class _ApiKeysSettingsSection extends StatefulWidget {
  const _ApiKeysSettingsSection();

  @override
  State<_ApiKeysSettingsSection> createState() =>
      _ApiKeysSettingsSectionState();
}

class _ApiKeysSettingsSectionState extends State<_ApiKeysSettingsSection> {
  final _api = ApiService();
  List<ApiToken> _tokens = const [];
  bool _isLoading = true;
  String? _error;
  String? _generatedSecretToken;

  @override
  void initState() {
    super.initState();
    unawaited(_loadTokens());
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _loadTokens() async {
    setState(() {
      _isLoading = _tokens.isEmpty;
      _error = null;
    });
    try {
      final list = await _api.fetchApiTokens();
      if (mounted) {
        setState(() {
          _tokens = list;
          _isLoading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _error = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  Future<void> _openCreateModal() async {
    final libraries = AppScope.read(context).libraries;
    final token = await showModalBottomSheet<ApiToken>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.85,
        child: _CreateApiKeySheet(libraries: libraries),
      ),
    );
    if (token != null && mounted) {
      setState(() => _generatedSecretToken = token.token);
      await _loadTokens();
    }
  }

  Future<void> _revokeToken(ApiToken token) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('settings.api_keys_revoke')),
        content: Text(
          _tr(
            'Revoke "${token.name}"? Any client using this key will immediately lose access.',
            '确定吊销“${token.name}”吗？使用此密钥的客户端将立即失去访问权限。',
          ),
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
            child: Text(context.l10n.t('settings.api_keys_revoke')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await _api.revokeApiToken(token.id);
      if (mounted) {
        AppToast.success(context, _tr('API key revoked.', 'API 密钥已吊销。'));
        await _loadTokens();
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  String _scopeLabel(String? libId, List<LibraryItem> libs) {
    if (libId == null) return context.l10n.t('settings.api_keys_all_libs');
    final found = libs.where((l) => l.id == libId).firstOrNull;
    return found?.name ?? _tr('Unknown Library', '未知媒体库');
  }

  String _formatDate(String? raw) {
    if (raw == null || raw.isEmpty) {
      return context.l10n.t('settings.api_keys_never');
    }
    final dt = DateTime.tryParse(raw)?.toLocal();
    if (dt == null) return raw;
    String two(int n) => n.toString().padLeft(2, '0');
    return '${dt.year}-${two(dt.month)}-${two(dt.day)}';
  }

  @override
  Widget build(BuildContext context) {
    final libs = AppScope.of(context).libraries;

    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        if (_generatedSecretToken != null)
          Container(
            margin: const EdgeInsets.only(bottom: 16),
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.warning(context).withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: AppColors.warning(context).withValues(alpha: 0.4),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  context.l10n.t('settings.api_keys_copy_once'),
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppColors.warning(context),
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 8,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.background(context),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          _generatedSecretToken!,
                          style: const TextStyle(
                            fontFamily: 'monospace',
                            fontSize: 12.5,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: () async {
                        await Clipboard.setData(
                          ClipboardData(text: _generatedSecretToken!),
                        );
                        if (context.mounted) {
                          AppToast.success(
                            context,
                            _tr('Token copied.', '密钥已复制。'),
                          );
                        }
                      },
                      child: Text(context.l10n.t('common.copy')),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                TextButton(
                  onPressed: () => setState(() => _generatedSecretToken = null),
                  child: Text(context.l10n.t('common.done')),
                ),
              ],
            ),
          ),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              context.l10n.t('settings.api_keys'),
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w600,
                color: AppColors.label(context),
              ),
            ),
            FilledButton.icon(
              onPressed: _openCreateModal,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
                textStyle: const TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                ),
              ),
              icon: const Icon(LucideIcons.plus, size: 14),
              label: Text(context.l10n.t('settings.api_keys_create')),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (_isLoading)
          const Padding(
            padding: EdgeInsets.all(32),
            child: Center(child: CircularProgressIndicator()),
          )
        else if (_error != null)
          Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              children: [
                Text(
                  _error!,
                  style: TextStyle(color: AppColors.destructive(context)),
                ),
                const SizedBox(height: 8),
                OutlinedButton(
                  onPressed: _loadTokens,
                  child: Text(context.l10n.t('common.retry')),
                ),
              ],
            ),
          )
        else if (_tokens.isEmpty)
          Padding(
            padding: const EdgeInsets.all(32),
            child: Center(
              child: Text(
                _tr('No API keys yet.', '暂无 API 密钥。'),
                style: TextStyle(color: AppColors.secondaryLabel(context)),
              ),
            ),
          )
        else
          _SettingsGroupCard(
            children: [
              for (final t in _tokens)
                ListTile(
                  title: Row(
                    children: [
                      Flexible(
                        child: Text(
                          t.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 6,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.secondaryBackground(context),
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          t.masked,
                          style: TextStyle(
                            fontFamily: 'monospace',
                            fontSize: 11,
                            color: AppColors.secondaryLabel(context),
                          ),
                        ),
                      ),
                    ],
                  ),
                  subtitle: Text(
                    '${_scopeLabel(t.libraryId, libs)} · ${_tr('Expires', '过期')}: ${_formatDate(t.expiresAt)}',
                  ),
                  trailing: IconButton(
                    tooltip: context.l10n.t('settings.api_keys_revoke'),
                    onPressed: () => _revokeToken(t),
                    icon: Icon(
                      LucideIcons.trash2,
                      size: 16,
                      color: AppColors.destructive(context),
                    ),
                  ),
                ),
            ],
          ),
      ],
    );
  }
}

class _CreateApiKeySheet extends StatefulWidget {
  final List<LibraryItem> libraries;

  const _CreateApiKeySheet({required this.libraries});

  @override
  State<_CreateApiKeySheet> createState() => _CreateApiKeySheetState();
}

class _CreateApiKeySheetState extends State<_CreateApiKeySheet> {
  final _api = ApiService();
  final _nameController = TextEditingController();
  String? _libraryId; // null = all libraries
  int? _expiresInSeconds; // null = never
  bool _isSaving = false;

  @override
  void dispose() {
    _nameController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _submit() async {
    final name = _nameController.text.trim();
    if (name.isEmpty || _isSaving) return;
    setState(() => _isSaving = true);
    try {
      final token = await _api.createApiToken(
        name: name,
        libraryId: _libraryId,
        expiresInSeconds: _expiresInSeconds,
      );
      if (mounted) Navigator.of(context).pop(token);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(context.l10n.t('settings.api_keys_create')),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: FilledButton(
              onPressed: (_isSaving || _nameController.text.trim().isEmpty)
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
                  : Text(context.l10n.t('common.create')),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            _SettingsGroupCard(
              children: [
                Padding(
                  padding: const EdgeInsets.all(14),
                  child: TextField(
                    controller: _nameController,
                    autofocus: true,
                    onChanged: (_) => setState(() {}),
                    decoration: InputDecoration(
                      labelText: context.l10n.t('settings.api_keys_name'),
                      hintText: _tr('e.g. Browser Extension', '如：浏览器插件'),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            _SettingsGroupCard(
              header: context.l10n.t('settings.api_keys_scope'),
              children: [
                RadioGroup<String?>(
                  groupValue: _libraryId,
                  onChanged: (v) => setState(() => _libraryId = v),
                  child: Column(
                    children: [
                      RadioListTile<String?>(
                        value: null,
                        title: Text(
                          context.l10n.t('settings.api_keys_all_libs'),
                        ),
                      ),
                      for (final lib in widget.libraries) ...[
                        const Divider(height: 1),
                        RadioListTile<String?>(
                          value: lib.id,
                          title: Text(lib.name),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            _SettingsGroupCard(
              header: context.l10n.t('settings.api_keys_expires'),
              children: [
                RadioGroup<int?>(
                  groupValue: _expiresInSeconds,
                  onChanged: (v) => setState(() => _expiresInSeconds = v),
                  child: Column(
                    children: [
                      for (var i = 0; i < 4; i++) ...[
                        if (i > 0) const Divider(height: 1),
                        RadioListTile<int?>(
                          value: [null, 604800, 2592000, 7776000][i],
                          title: Text(
                            [
                              context.l10n.t('settings.api_keys_never'),
                              _tr('7 days', '7 天'),
                              _tr('30 days', '30 天'),
                              _tr('90 days', '90 天'),
                            ][i],
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _LibraryConfigSection extends StatefulWidget {
  const _LibraryConfigSection();

  @override
  State<_LibraryConfigSection> createState() => _LibraryConfigSectionState();
}

class _LibraryConfigSectionState extends State<_LibraryConfigSection> {
  final _api = ApiService();
  String? _selectedLibraryId;

  PipelineStatus? _previewStatus;
  bool _libraryPaused = false;
  bool _isRegenerating = false;
  bool _isRetryingPreviews = false;
  Timer? _previewTimer;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final appState = AppScope.of(context);
    final nextId =
        _selectedLibraryId ??
        appState.activeLibraryId ??
        appState.libraries.firstOrNull?.id;
    if (nextId != null && nextId != _selectedLibraryId) {
      _selectedLibraryId = nextId;
      unawaited(_fetchPreviewStatus(nextId));
    }
  }

  @override
  void dispose() {
    _previewTimer?.cancel();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  bool get _isPreviewBusy =>
      _previewStatus != null &&
      (_previewStatus!.scanning || _previewStatus!.queued > 0);

  void _startPreviewPolling(String libId) {
    _previewTimer?.cancel();
    _previewTimer = Timer.periodic(const Duration(seconds: 2), (_) {
      unawaited(_fetchPreviewStatus(libId));
    });
  }

  Future<void> _fetchPreviewStatus(String libId) async {
    try {
      final result = await _api.fetchLibraryPipelines(libId);
      if (!mounted || libId != _selectedLibraryId) return;
      final preview = result.pipelines
          .where((p) => p.pipeline == 'preview')
          .firstOrNull;
      setState(() {
        _previewStatus = preview;
        _libraryPaused = result.paused;
      });
      if (_isPreviewBusy) {
        if (_previewTimer == null || !_previewTimer!.isActive) {
          _startPreviewPolling(libId);
        }
      } else {
        _previewTimer?.cancel();
      }
    } catch (_) {
      _previewTimer?.cancel();
    }
  }

  Future<void> _regeneratePreviews(String libId) async {
    setState(() => _isRegenerating = true);
    try {
      await _api.triggerLibraryPreviewJobs(libId);
      if (!mounted) return;
      AppToast.success(context, context.l10n.t('media.previews_queued'));
      await _fetchPreviewStatus(libId);
      _startPreviewPolling(libId);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isRegenerating = false);
    }
  }

  Future<void> _retryFailedPreviews(String libId) async {
    setState(() => _isRetryingPreviews = true);
    try {
      final count = await _api.retryPipelineFailures(libId, 'preview');
      if (!mounted) return;
      AppToast.success(
        context,
        context.l10n.t('sync.retry_queued', {'count': count}),
      );
      await _fetchPreviewStatus(libId);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isRetryingPreviews = false);
    }
  }

  Future<void> _renameLibrary(LibraryItem lib) async {
    final nameCtrl = TextEditingController(text: lib.name);
    final descCtrl = TextEditingController(text: lib.description);
    final saved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_tr('Rename Library', '重命名媒体库')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: nameCtrl,
              decoration: InputDecoration(
                labelText: context.l10n.t('common.library_name'),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: descCtrl,
              decoration: InputDecoration(
                labelText: context.l10n.t('common.library_desc'),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(context.l10n.t('common.save')),
          ),
        ],
      ),
    );
    final nextName = nameCtrl.text.trim();
    final nextDesc = descCtrl.text.trim();
    nameCtrl.dispose();
    descCtrl.dispose();

    if (saved == true && nextName.isNotEmpty && mounted) {
      try {
        await AppScope.read(
          context,
        ).updateLibrary(lib.id, name: nextName, description: nextDesc);
        if (mounted) {
          AppToast.success(context, _tr('Library updated.', '媒体库已更新。'));
        }
      } catch (e) {
        if (mounted) {
          AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
        }
      }
    }
  }

  Future<void> _deleteLibrary(LibraryItem lib) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_tr('Delete Library', '删除媒体库')),
        content: Text(
          _tr(
            'Delete "${lib.name}" permanently? All posts and media inside will be lost.',
            '确定永久删除“${lib.name}”吗？其中的所有帖子和媒体将被清除。',
          ),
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
    if (ok != true || !mounted) return;
    try {
      await AppScope.read(context).deleteLibrary(lib.id);
      if (mounted) {
        setState(() {
          _selectedLibraryId = AppScope.read(context).activeLibraryId;
        });
        AppToast.success(context, _tr('Library deleted.', '媒体库已删除。'));
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  Future<void> _pickLibrary(List<LibraryItem> libs) async {
    final chosen = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(
                context.l10n.t('common.library_switch'),
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(ctx),
                ),
              ),
            ),
            const Divider(height: 1),
            for (final lib in libs)
              ListTile(
                onTap: () => Navigator.of(ctx).pop(lib.id),
                title: Text(lib.name),
                trailing: lib.id == _selectedLibraryId
                    ? Icon(
                        LucideIcons.check,
                        size: 17,
                        color: Theme.of(ctx).colorScheme.primary,
                      )
                    : null,
              ),
          ],
        ),
      ),
    );
    if (chosen != null && mounted && chosen != _selectedLibraryId) {
      _previewTimer?.cancel();
      setState(() {
        _selectedLibraryId = chosen;
        _previewStatus = null;
      });
      await _fetchPreviewStatus(chosen);
    }
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final libs = appState.libraries;
    final selectedLib =
        libs.where((l) => l.id == _selectedLibraryId).firstOrNull ??
        libs.firstOrNull;
    final cs = Theme.of(context).colorScheme;

    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        _SettingsGroupCard(
          header: context.l10n.t('settings.library_config'),
          children: [
            ListTile(
              onTap: libs.isEmpty ? null : () => _pickLibrary(libs),
              title: Text(_tr('Target Library', '目标媒体库')),
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    selectedLib?.name ?? '—',
                    style: TextStyle(
                      fontSize: 13.5,
                      color: AppColors.secondaryLabel(context),
                    ),
                  ),
                  const SizedBox(width: 4),
                  Icon(
                    LucideIcons.chevronRight,
                    size: 16,
                    color: AppColors.tertiaryLabel(context),
                  ),
                ],
              ),
            ),
            if (selectedLib != null) ...[
              ListTile(
                onTap: () => _renameLibrary(selectedLib),
                title: Text(_tr('Rename / Edit Info', '重命名 / 编辑信息')),
                trailing: Icon(
                  LucideIcons.chevronRight,
                  size: 16,
                  color: AppColors.tertiaryLabel(context),
                ),
              ),
              if (libs.length > 1)
                ListTile(
                  onTap: () => _deleteLibrary(selectedLib),
                  title: Text(
                    _tr('Delete Library', '删除媒体库'),
                    style: TextStyle(color: cs.error),
                  ),
                ),
            ],
          ],
        ),
        if (selectedLib != null) ...[
          const SizedBox(height: 18),
          _SettingsGroupCard(
            header: _tr('Preview Generation', '预览图生成'),
            children: [
              Padding(
                padding: const EdgeInsets.all(14),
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
                                context.l10n.t('media.regenerate_previews'),
                                style: TextStyle(
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                  color: AppColors.label(context),
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                _tr(
                                  'Scan library and generate missing AVIF preview tiers.',
                                  '扫描媒体库并补全缺失的 AVIF 多档位预览图。',
                                ),
                                style: TextStyle(
                                  fontSize: 12,
                                  color: AppColors.secondaryLabel(context),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 10),
                        FilledButton.tonal(
                          onPressed: (_isRegenerating || _isPreviewBusy)
                              ? null
                              : () => _regeneratePreviews(selectedLib.id),
                          style: FilledButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                            textStyle: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          child: (_isRegenerating || _isPreviewBusy)
                              ? const SizedBox(
                                  width: 15,
                                  height: 15,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : Text(_tr('Regenerate', '重新生成')),
                        ),
                      ],
                    ),
                    if (_previewStatus != null &&
                        (_isPreviewBusy || _previewStatus!.failed > 0)) ...[
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: cs.surfaceContainerLow,
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: Wrap(
                          spacing: 12,
                          runSpacing: 6,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            if (_isPreviewBusy)
                              Text(
                                _libraryPaused
                                    ? context.l10n.t('jobs.paused_notice')
                                    : (_previewStatus!.queued > 0
                                          ? _tr(
                                              'Queued: ${_previewStatus!.queued}, Running: ${_previewStatus!.running}',
                                              '排队: ${_previewStatus!.queued}，运行中: ${_previewStatus!.running}',
                                            )
                                          : _tr('Counting items…', '正在统计项目…')),
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w500,
                                  color: AppColors.label(context),
                                ),
                              ),
                            if (_previewStatus!.failed > 0)
                              Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    _tr(
                                      '${_previewStatus!.failed} failed',
                                      '${_previewStatus!.failed} 个失败',
                                    ),
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: cs.error,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  OutlinedButton(
                                    onPressed: _isRetryingPreviews
                                        ? null
                                        : () => _retryFailedPreviews(
                                            selectedLib.id,
                                          ),
                                    style: OutlinedButton.styleFrom(
                                      visualDensity: VisualDensity.compact,
                                      textStyle: const TextStyle(
                                        fontSize: 11.5,
                                      ),
                                    ),
                                    child: Text(context.l10n.t('common.retry')),
                                  ),
                                ],
                              ),
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 18),
          _LibraryAiBindingsPanel(
            key: ValueKey(selectedLib.id),
            libraryId: selectedLib.id,
          ),
          const SizedBox(height: 24),
        ],
      ],
    );
  }
}

class _LibraryAiBindingsPanel extends StatefulWidget {
  final String libraryId;

  const _LibraryAiBindingsPanel({super.key, required this.libraryId});

  @override
  State<_LibraryAiBindingsPanel> createState() =>
      _LibraryAiBindingsPanelState();
}

class _LibraryAiBindingsPanelState extends State<_LibraryAiBindingsPanel> {
  final _api = ApiService();
  static const String _none = '__NONE__';

  List<AiModel> _models = const [];
  List<AiProvider> _providers = const [];
  LibraryAiStatus? _status;
  LibraryAiProgress? _progress;

  String _language = 'en-US';
  String _savedLanguage = 'en-US';
  final Map<String, String> _selection = {
    'describe': _none,
    'textEmbedding': _none,
    'imageEmbedding': _none,
    'rerank': _none,
  };
  Map<String, String> _savedSelection = const {};
  String _savedDescribe = _none;

  bool _isLoading = true;
  bool _isSaving = false;
  bool _isStarting = false;
  String? _error;
  Timer? _pollTimer;

  @override
  void initState() {
    super.initState();
    unawaited(_loadAll());
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  bool get _isProcessing => _progress?.isWorking ?? false;

  bool get _isDirty {
    if (_savedSelection.isEmpty) return false;
    if (_language != _savedLanguage) return true;
    for (final k in _selection.keys) {
      if (_selection[k] != _savedSelection[k]) return true;
    }
    return false;
  }

  Future<void> _loadAll() async {
    setState(() {
      _isLoading = true;
      _error = null;
    });
    try {
      final results = await Future.wait([
        _api.fetchAiModels(),
        _api.fetchAiProviders(),
        _api.fetchLibraryAiBindings(widget.libraryId),
      ]);
      if (!mounted) return;
      final models = results[0] as List<AiModel>;
      final providers = results[1] as List<AiProvider>;
      final bindings = results[2] as LibraryAiBindings;

      setState(() {
        _models = models;
        _providers = providers;
        _language = bindings.language ?? 'en-US';
        _savedLanguage = _language;
        _selection['describe'] = bindings.describe?.modelId ?? _none;
        _selection['textEmbedding'] = bindings.textEmbedding?.modelId ?? _none;
        _selection['imageEmbedding'] =
            bindings.imageEmbedding?.modelId ?? _none;
        _selection['rerank'] = bindings.rerank?.modelId ?? _none;
        _savedSelection = Map<String, String>.from(_selection);
        _savedDescribe = _selection['describe']!;
        _isLoading = false;
      });
      await _loadStatus();
    } catch (e) {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _error = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  Future<void> _loadStatus() async {
    _pollTimer?.cancel();
    try {
      final status = await _api.fetchLibraryAiStatus(widget.libraryId);
      if (!mounted) return;
      setState(() {
        _status = status;
        _progress = status.progress;
      });
      _schedulePoll();
    } catch (_) {}
  }

  Future<void> _pollProgress() async {
    try {
      final progress = await _api.fetchLibraryAiProgress(widget.libraryId);
      if (!mounted) return;
      setState(() => _progress = progress);
      if (progress.isWorking) {
        _schedulePoll();
      } else {
        await _loadStatus();
      }
    } catch (_) {
      await _loadStatus();
    }
  }

  void _schedulePoll() {
    _pollTimer?.cancel();
    if (_isProcessing) {
      _pollTimer = Timer(const Duration(seconds: 5), () {
        unawaited(_pollProgress());
      });
    } else if (_status?.spaces.any(
          (s) => s.status == 'BUILDING' && s.blocked == null,
        ) ??
        false) {
      _pollTimer = Timer(const Duration(seconds: 15), () {
        unawaited(_loadStatus());
      });
    }
  }

  Future<void> _saveBindings() async {
    final describeBound = _selection['describe'] != _none;
    if (_language != _savedLanguage && describeBound) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(_tr('Change Description Language', '更改描述语言')),
          content: Text(
            _tr(
              'Changing the language will re-describe ${_status?.describe?.described ?? 0} existing item(s). Continue?',
              '更改描述语言将重新生成 ${_status?.describe?.described ?? 0} 项已有描述，确定继续吗？',
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: Text(context.l10n.t('common.cancel')),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: Text(context.l10n.t('common.confirm')),
            ),
          ],
        ),
      );
      if (ok != true || !mounted) return;
      await _commitBindings();
      return;
    }

    if (_selection['describe'] != _savedDescribe &&
        describeBound &&
        (_status?.describe?.described ?? 0) > 0) {
      final action = await showDialog<String>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(_tr('Description Model Changed', '描述模型已更改')),
          content: Text(
            _tr(
              'Re-describe existing ${_status?.describe?.described ?? 0} item(s) with the new model?',
              '是否使用新模型重新描述已有的 ${_status?.describe?.described ?? 0} 项媒体？',
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop('cancel'),
              child: Text(context.l10n.t('common.cancel')),
            ),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop('new_only'),
              child: Text(_tr('New Items Only', '仅用于新媒体')),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop('all'),
              child: Text(_tr('Re-describe All', '全部重新描述')),
            ),
          ],
        ),
      );
      if (!mounted || action == null || action == 'cancel') return;
      await _commitBindings(redescribe: action == 'all');
      return;
    }

    await _commitBindings();
  }

  Future<void> _commitBindings({bool redescribe = false}) async {
    setState(() => _isSaving = true);
    try {
      AiRoleBinding? bindingFor(String role) {
        final id = _selection[role];
        return (id == null || id == _none) ? null : AiRoleBinding(modelId: id);
      }

      await _api.updateLibraryAiBindings(
        widget.libraryId,
        describe: bindingFor('describe'),
        clearDescribe: _selection['describe'] == _none,
        textEmbedding: bindingFor('textEmbedding'),
        clearTextEmbedding: _selection['textEmbedding'] == _none,
        imageEmbedding: bindingFor('imageEmbedding'),
        clearImageEmbedding: _selection['imageEmbedding'] == _none,
        rerank: bindingFor('rerank'),
        clearRerank: _selection['rerank'] == _none,
        language: _language,
        redescribe: redescribe,
      );
      if (!mounted) return;
      setState(() {
        _savedSelection = Map<String, String>.from(_selection);
        _savedDescribe = _selection['describe']!;
        _savedLanguage = _language;
      });
      AppToast.success(context, _tr('AI bindings saved.', 'AI 配置已保存。'));
      await _loadStatus();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _startProcessing() async {
    setState(() => _isStarting = true);
    try {
      await _api.processLibraryAi(widget.libraryId);
      if (!mounted) return;
      AppToast.success(context, _tr('AI processing started.', 'AI 处理已启动。'));
      await _loadStatus();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isStarting = false);
    }
  }

  Future<void> _startRedescribe() async {
    final updatable = _status?.describe?.updatable ?? 0;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.t('settings.ai_redescribe')),
        content: Text(
          _tr(
            'Update $updatable outdated description(s)?',
            '确定更新 $updatable 项过期的 AI 描述吗？',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(context.l10n.t('common.cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(context.l10n.t('common.confirm')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;

    setState(() => _isStarting = true);
    try {
      await _api.redescribeLibraryAi(widget.libraryId);
      if (!mounted) return;
      AppToast.success(
        context,
        _tr('Description update queued.', '描述更新任务已加入队列。'),
      );
      await _loadStatus();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isStarting = false);
    }
  }

  Future<void> _pickLanguage() async {
    final chosen = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(
                _tr('AI Description Language', 'AI 描述语言'),
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(ctx),
                ),
              ),
            ),
            const Divider(height: 1),
            for (final lang in _aiDescriptionLanguages)
              ListTile(
                onTap: () => Navigator.of(ctx).pop(lang.code),
                title: Text(lang.name),
                trailing: lang.code == _language
                    ? Icon(
                        LucideIcons.check,
                        size: 17,
                        color: Theme.of(ctx).colorScheme.primary,
                      )
                    : null,
              ),
          ],
        ),
      ),
    );
    if (chosen != null && mounted) {
      setState(() => _language = chosen);
    }
  }

  Future<void> _pickRoleModel(String role, String roleLabel) async {
    final options = _models.where((m) => m.supportsRole(role)).toList();
    String providerOf(AiModel m) =>
        _providers.where((p) => p.id == m.providerId).firstOrNull?.name ?? '';

    final chosen = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(
                roleLabel,
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w600,
                  color: AppColors.secondaryLabel(ctx),
                ),
              ),
            ),
            const Divider(height: 1),
            ListTile(
              onTap: () => Navigator.of(ctx).pop(_none),
              title: Text(_tr('Not bound', '未绑定')),
              trailing: _selection[role] == _none
                  ? Icon(
                      LucideIcons.check,
                      size: 17,
                      color: Theme.of(ctx).colorScheme.primary,
                    )
                  : null,
            ),
            for (final m in options)
              ListTile(
                onTap: () => Navigator.of(ctx).pop(m.id),
                title: Text('${m.displayName} (${providerOf(m)})'),
                trailing: _selection[role] == m.id
                    ? Icon(
                        LucideIcons.check,
                        size: 17,
                        color: Theme.of(ctx).colorScheme.primary,
                      )
                    : null,
              ),
          ],
        ),
      ),
    );
    if (chosen != null && mounted) {
      setState(() => _selection[role] = chosen);
    }
  }

  String _modelDisplayLabel(String? modelId) {
    if (modelId == null || modelId == _none) return _tr('Not bound', '未绑定');
    final model = _models.where((m) => m.id == modelId).firstOrNull;
    if (model == null) return modelId;
    final p = _providers
        .where((pr) => pr.id == model.providerId)
        .firstOrNull
        ?.name;
    return p != null ? '${model.displayName} · $p' : model.displayName;
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.read(context);
    final coverage = _status?.coverage;
    final incomplete = coverage != null
        ? (coverage.missing + coverage.failed)
        : 0;
    final updatable = _status?.describe?.updatable ?? 0;

    final roleDefs = [
      (
        key: 'describe',
        label: _tr('Image Description', '图像描述 (Describe)'),
        hint: _tr(
          'Multimodal generation model with structured output.',
          '支持图像输入与结构化输出的生成模型。',
        ),
      ),
      (
        key: 'textEmbedding',
        label: _tr('Text Embedding', '文本向量 (Text Embedding)'),
        hint: _tr(
          'Indexes captions, tags, and search queries.',
          '用于索引描述、标签和语义文本搜索。',
        ),
      ),
      (
        key: 'imageEmbedding',
        label: _tr('Image Embedding', '图像向量 (Image Embedding)'),
        hint: _tr(
          'Multimodal embedding model for visual similarity search.',
          '用于视觉语义搜索的多模态向量模型。',
        ),
      ),
      (
        key: 'rerank',
        label: _tr('Reranker', '重排模型 (Rerank)'),
        hint: _tr('Refines hybrid search ranking.', '优化混合搜索的结果排序。'),
      ),
    ];

    return Column(
      children: [
        if (coverage != null || _isProcessing)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
            child: Card.outlined(
              margin: EdgeInsets.zero,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (_isProcessing && _progress != null)
                      Row(
                        children: [
                          const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              _progress!.paused
                                  ? context.l10n.t('jobs.paused_notice')
                                  : (_progress!.queued > 0
                                        ? _tr(
                                            'Processing AI queue (${_progress!.queued} remaining)',
                                            'AI 处理中（剩余 ${_progress!.queued} 项）',
                                          )
                                        : _tr('Scanning library…', '正在扫描媒体库…')),
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: AppColors.label(context),
                              ),
                            ),
                          ),
                        ],
                      )
                    else if (coverage != null) ...[
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              coverage.eligible == 0
                                  ? _tr(
                                      'No eligible media items yet.',
                                      '暂无可处理的媒体资产。',
                                    )
                                  : (incomplete == 0 &&
                                        coverage.unprocessable == 0)
                                  ? _tr(
                                      'All ${coverage.eligible} eligible items covered.',
                                      '全部 ${coverage.eligible} 项媒体已完成 AI 覆盖。',
                                    )
                                  : _tr(
                                      'Covered ${coverage.covered} of ${coverage.eligible} items.',
                                      '已覆盖 ${coverage.covered} / ${coverage.eligible} 项媒体。',
                                    ),
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: AppColors.label(context),
                              ),
                            ),
                          ),
                          if (incomplete > 0)
                            FilledButton(
                              style: FilledButton.styleFrom(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 12,
                                  vertical: 6,
                                ),
                                minimumSize: const Size(28, 30),
                              ),
                              onPressed: (_isStarting || _isDirty)
                                  ? null
                                  : _startProcessing,
                              child: Text(
                                coverage.covered > 0
                                    ? _tr('Continue', '继续处理')
                                    : _tr('Start', '开始处理'),
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                        ],
                      ),
                      if (incomplete > 0 || coverage.unprocessable > 0) ...[
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 12,
                          runSpacing: 4,
                          children: [
                            if (incomplete > 0)
                              TextButton(
                                style: TextButton.styleFrom(
                                  padding: EdgeInsets.zero,
                                  minimumSize: const Size(24, 24),
                                  tapTargetSize:
                                      MaterialTapTargetSize.shrinkWrap,
                                ),
                                onPressed: () {
                                  appState.selectLibrary(widget.libraryId);
                                  appState.openMediaSearch(
                                    aiCoverage: 'incomplete',
                                  );
                                },
                                child: Text(
                                  _tr(
                                    'View $incomplete incomplete item(s)',
                                    '查看 $incomplete 项未覆盖媒体',
                                  ),
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    color: AppColors.primary(context),
                                  ),
                                ),
                              ),
                            if (coverage.unprocessable > 0)
                              TextButton(
                                style: TextButton.styleFrom(
                                  padding: EdgeInsets.zero,
                                  minimumSize: const Size(24, 24),
                                  tapTargetSize:
                                      MaterialTapTargetSize.shrinkWrap,
                                ),
                                onPressed: () {
                                  appState.selectLibrary(widget.libraryId);
                                  appState.openMediaSearch(
                                    aiCoverage: 'unprocessable',
                                  );
                                },
                                child: Text(
                                  _tr(
                                    '${coverage.unprocessable} unprocessable item(s)',
                                    '${coverage.unprocessable} 项无法处理',
                                  ),
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    color: AppColors.secondaryLabel(context),
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ],
                      if (updatable > 0) ...[
                        const SizedBox(height: 10),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Expanded(
                              child: Text(
                                _tr(
                                  '$updatable item(s) have outdated descriptions.',
                                  '$updatable 项媒体的描述可更新。',
                                ),
                                style: TextStyle(
                                  fontSize: 12.5,
                                  color: AppColors.secondaryLabel(context),
                                ),
                              ),
                            ),
                            FilledButton.tonal(
                              style: FilledButton.styleFrom(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 10,
                                  vertical: 5,
                                ),
                                minimumSize: const Size(28, 30),
                              ),
                              onPressed: (_isStarting || _isDirty)
                                  ? null
                                  : _startRedescribe,
                              child: Text(
                                context.l10n.t('settings.ai_redescribe'),
                                style: const TextStyle(fontSize: 12),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ],
                ),
              ),
            ),
          ),
        if (_isLoading)
          const Padding(
            padding: EdgeInsets.all(24),
            child: Center(
              child: SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(strokeWidth: 2.5),
              ),
            ),
          )
        else if (_error != null)
          Padding(
            padding: const EdgeInsets.all(16),
            child: Text(
              _error!,
              style: TextStyle(color: AppColors.destructive(context)),
            ),
          )
        else
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
            child: _SettingsGroupCard(
              header: context.l10n.t('settings.ai_bindings'),
              headerTrailing: (_isDirty || _isSaving)
                  ? TextButton(
                      style: TextButton.styleFrom(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(24, 24),
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                      onPressed: _isSaving ? null : _saveBindings,
                      child: _isSaving
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : Text(
                              context.l10n.t('common.save'),
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: AppColors.primary(context),
                              ),
                            ),
                    )
                  : null,
              children: [
                ListTile(
                  onTap: _pickLanguage,
                  title: Text(_tr('Description Language', '描述语言')),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        _aiDescriptionLanguages
                                .where((l) => l.code == _language)
                                .firstOrNull
                                ?.name ??
                            _language,
                        style: TextStyle(
                          fontSize: 13,
                          color: AppColors.secondaryLabel(context),
                        ),
                      ),
                      const SizedBox(width: 4),
                      Icon(
                        LucideIcons.chevronRight,
                        size: 16,
                        color: AppColors.tertiaryLabel(context),
                      ),
                    ],
                  ),
                ),
                for (final role in roleDefs)
                  ListTile(
                    onTap: () => _pickRoleModel(role.key, role.label),
                    title: Text(role.label),
                    subtitle: Text(
                      role.hint,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 150),
                          child: Text(
                            _modelDisplayLabel(_selection[role.key]),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              color: AppColors.secondaryLabel(context),
                            ),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Icon(
                          LucideIcons.chevronRight,
                          size: 16,
                          color: AppColors.tertiaryLabel(context),
                        ),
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

class _AiServicesSection extends StatefulWidget {
  const _AiServicesSection();

  @override
  State<_AiServicesSection> createState() => _AiServicesSectionState();
}

class _AiServicesSectionState extends State<_AiServicesSection> {
  final _api = ApiService();

  List<AiProviderTemplate> _templates = const [];
  List<AiProvider> _providers = const [];
  List<AiModel> _models = const [];
  final Map<String, AiConnectionTestResult> _checks = {};
  final Set<String> _checkingIds = {};

  bool _isLoading = true;
  String? _error;
  String? _selectedProviderId;

  @override
  void initState() {
    super.initState();
    unawaited(_loadAll());
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _loadAll({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _isLoading = true;
        _error = null;
      });
    }
    try {
      final results = await Future.wait([
        _api.fetchAiProviderTemplates(),
        _api.fetchAiProviders(),
        _api.fetchAiModels(),
      ]);
      if (!mounted) return;
      final templates = results[0] as List<AiProviderTemplate>;
      final providers = results[1] as List<AiProvider>;
      final models = results[2] as List<AiModel>;
      setState(() {
        _templates = templates;
        _providers = providers;
        _models = models;
        if (_selectedProviderId == null ||
            !providers.any((p) => p.id == _selectedProviderId)) {
          _selectedProviderId = providers.firstOrNull?.id;
        }
        _isLoading = false;
      });
      if (_selectedProviderId != null &&
          !_checks.containsKey(_selectedProviderId!)) {
        unawaited(_runCheck(_selectedProviderId!));
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _error = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  Future<void> _runCheck(String providerId) async {
    if (_checkingIds.contains(providerId)) return;
    setState(() => _checkingIds.add(providerId));
    try {
      final res = await _api.testAiProviderConnection(providerId);
      if (mounted) {
        setState(() {
          _checks[providerId] = res;
          _checkingIds.remove(providerId);
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _checks[providerId] = AiConnectionTestResult(
            ok: false,
            message: e.toString().replaceFirst('Exception: ', ''),
          );
          _checkingIds.remove(providerId);
        });
      }
    }
  }

  Future<void> _openCreateProvider() async {
    final created = await showModalBottomSheet<AiProvider>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.88,
        child: _CreateAiProviderSheet(templates: _templates),
      ),
    );
    if (created != null && mounted) {
      _selectedProviderId = created.id;
      await _loadAll(silent: true);
      unawaited(_runCheck(created.id));
    }
  }

  List<AiModel> _modelsOf(String providerId) =>
      _models.where((m) => m.providerId == providerId).toList();

  Color _dotColor(BuildContext context, String providerId) {
    if (_checkingIds.contains(providerId)) {
      return AppColors.secondaryLabel(context);
    }
    final c = _checks[providerId];
    if (c == null) return AppColors.tertiaryLabel(context);
    return c.ok ? AppColors.success(context) : AppColors.destructive(context);
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    if (_isLoading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_error != null) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              _error!,
              style: TextStyle(color: AppColors.destructive(context)),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: _loadAll,
              child: Text(context.l10n.t('common.retry')),
            ),
          ],
        ),
      );
    }

    if (_providers.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                LucideIcons.sparkles,
                size: 36,
                color: AppColors.secondaryLabel(context),
              ),
              const SizedBox(height: 12),
              Text(
                _tr('No AI providers configured.', '暂未配置 AI 服务商。'),
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: AppColors.label(context),
                ),
              ),
              const SizedBox(height: 14),
              FilledButton(
                onPressed: _openCreateProvider,
                child: Text(context.l10n.t('settings.add_provider')),
              ),
            ],
          ),
        ),
      );
    }

    final isWide = MediaQuery.sizeOf(context).width >= 1080;
    final selected = _providers
        .where((p) => p.id == _selectedProviderId)
        .firstOrNull;

    if (!isWide) {
      return ListView(
        padding: const EdgeInsets.all(20),
        children: [
          _SettingsGroupCard(
            header: context.l10n.t('settings.ai_providers'),
            headerTrailing: IconButton(
              tooltip: context.l10n.t('settings.add_provider'),
              onPressed: _openCreateProvider,
              visualDensity: VisualDensity.compact,
              icon: const Icon(LucideIcons.plus, size: 17),
            ),
            children: [
              for (final p in _providers)
                ListTile(
                  onTap: () {
                    setState(() => _selectedProviderId = p.id);
                    if (!_checks.containsKey(p.id)) unawaited(_runCheck(p.id));
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (ctx) => Scaffold(
                          backgroundColor: AppColors.groupedBackground(ctx),
                          appBar: AppBar(title: Text(p.name)),
                          body: SafeArea(
                            child: _AiProviderDetailView(
                              provider: p,
                              templates: _templates,
                              models: _modelsOf(p.id),
                              check: _checks[p.id],
                              checking: _checkingIds.contains(p.id),
                              onCheck: () => _runCheck(p.id),
                              onChanged: () => _loadAll(silent: true),
                              onDeleted: () {
                                Navigator.of(ctx).pop();
                                unawaited(_loadAll(silent: true));
                              },
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                  leading: Container(
                    width: 10,
                    height: 10,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: _dotColor(context, p.id),
                    ),
                  ),
                  title: Text(p.name),
                  subtitle: Text(
                    '${_modelsOf(p.id).length} ${_tr('models', '个模型')}',
                  ),
                  trailing: Icon(
                    LucideIcons.chevronRight,
                    size: 16,
                    color: AppColors.tertiaryLabel(context),
                  ),
                ),
            ],
          ),
        ],
      );
    }

    return Row(
      children: [
        Container(
          width: 220,
          decoration: BoxDecoration(
            border: Border(
              right: BorderSide(
                color: AppColors.separator(context).withValues(alpha: 0.4),
                width: 0.5,
              ),
            ),
          ),
          child: ListView(
            padding: const EdgeInsets.all(12),
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    context.l10n.t('settings.ai_providers'),
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: AppColors.secondaryLabel(context),
                    ),
                  ),
                  IconButton(
                    tooltip: context.l10n.t('settings.add_provider'),
                    onPressed: _openCreateProvider,
                    visualDensity: VisualDensity.compact,
                    icon: const Icon(LucideIcons.plus, size: 15),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              for (final p in _providers)
                Padding(
                  padding: const EdgeInsets.only(bottom: 3),
                  child: Material(
                    color: selected?.id == p.id
                        ? cs.secondaryContainer
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(8),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(8),
                      onTap: () {
                        setState(() => _selectedProviderId = p.id);
                        if (!_checks.containsKey(p.id)) {
                          unawaited(_runCheck(p.id));
                        }
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 8,
                        ),
                        child: Row(
                          children: [
                            Container(
                              width: 8,
                              height: 8,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                color: _dotColor(context, p.id),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    p.name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 13.5,
                                      fontWeight: selected?.id == p.id
                                          ? FontWeight.w600
                                          : FontWeight.w500,
                                      color: AppColors.label(context),
                                    ),
                                  ),
                                  Text(
                                    '${_modelsOf(p.id).length} ${_tr('models', '个模型')}',
                                    style: TextStyle(
                                      fontSize: 11.5,
                                      color: AppColors.secondaryLabel(context),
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
                ),
            ],
          ),
        ),
        if (selected != null)
          Expanded(
            child: _AiProviderDetailView(
              key: ValueKey(selected.id),
              provider: selected,
              templates: _templates,
              models: _modelsOf(selected.id),
              check: _checks[selected.id],
              checking: _checkingIds.contains(selected.id),
              onCheck: () => _runCheck(selected.id),
              onChanged: () => _loadAll(silent: true),
              onDeleted: () {
                setState(() => _selectedProviderId = null);
                unawaited(_loadAll(silent: true));
              },
            ),
          ),
      ],
    );
  }
}

class _CreateAiProviderSheet extends StatefulWidget {
  final List<AiProviderTemplate> templates;

  const _CreateAiProviderSheet({required this.templates});

  @override
  State<_CreateAiProviderSheet> createState() => _CreateAiProviderSheetState();
}

class _CreateAiProviderSheetState extends State<_CreateAiProviderSheet> {
  final _api = ApiService();
  AiProviderTemplate? _template;
  final _nameController = TextEditingController();
  final _urlController = TextEditingController();
  final _keyController = TextEditingController();
  bool _isSaving = false;

  @override
  void dispose() {
    _nameController.dispose();
    _urlController.dispose();
    _keyController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final tmpl = _template;
    if (tmpl == null || _isSaving) return;
    final name = _nameController.text.trim();
    final url = _urlController.text.trim();
    if (name.isEmpty || url.isEmpty) return;

    setState(() => _isSaving = true);
    try {
      final created = await _api.createAiProvider(
        templateId: tmpl.id,
        name: name,
        baseUrl: url,
        apiKey: _keyController.text.trim().isEmpty
            ? null
            : _keyController.text.trim(),
      );
      if (mounted) Navigator.of(context).pop(created);
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isZh = context.l10n.isZh;
    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(_template?.name ?? context.l10n.t('settings.add_provider')),
        leading: IconButton(
          onPressed: () {
            if (_template != null) {
              setState(() => _template = null);
            } else {
              Navigator.of(context).pop();
            }
          },
          icon: Icon(
            _template != null ? LucideIcons.arrowLeft : LucideIcons.x,
            size: 18,
          ),
        ),
        actions: [
          if (_template != null)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: FilledButton(
                onPressed: _isSaving ? null : _submit,
                style: FilledButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                ),
                child: _isSaving
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(context.l10n.t('common.create')),
              ),
            ),
        ],
      ),
      body: SafeArea(
        child: _template == null
            ? ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  _SettingsGroupCard(
                    header: isZh ? '选择服务商模板' : 'Choose Provider Template',
                    children: [
                      for (final tmpl in widget.templates)
                        ListTile(
                          onTap: () {
                            setState(() {
                              _template = tmpl;
                              _nameController.text = tmpl.name;
                              _urlController.text = tmpl.defaultBaseUrl;
                              _keyController.clear();
                            });
                          },
                          title: Text(tmpl.name),
                          subtitle: Text(
                            tmpl.description,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                          trailing: Icon(
                            LucideIcons.chevronRight,
                            size: 16,
                            color: AppColors.tertiaryLabel(context),
                          ),
                        ),
                    ],
                  ),
                ],
              )
            : ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  _SettingsGroupCard(
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(14),
                        child: Column(
                          children: [
                            TextField(
                              controller: _keyController,
                              obscureText: true,
                              decoration: const InputDecoration(
                                labelText: 'API Key',
                                hintText: 'sk-...',
                              ),
                            ),
                            const SizedBox(height: 12),
                            TextField(
                              controller: _urlController,
                              decoration: const InputDecoration(
                                labelText: 'Base URL',
                                hintText: 'https://',
                              ),
                            ),
                            const SizedBox(height: 12),
                            TextField(
                              controller: _nameController,
                              decoration: InputDecoration(
                                labelText: isZh ? '名称' : 'Name',
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ],
              ),
      ),
    );
  }
}

class _AiProviderDetailView extends StatefulWidget {
  final AiProvider provider;
  final List<AiProviderTemplate> templates;
  final List<AiModel> models;
  final AiConnectionTestResult? check;
  final bool checking;
  final VoidCallback onCheck;
  final VoidCallback onChanged;
  final VoidCallback onDeleted;

  const _AiProviderDetailView({
    super.key,
    required this.provider,
    required this.templates,
    required this.models,
    this.check,
    required this.checking,
    required this.onCheck,
    required this.onChanged,
    required this.onDeleted,
  });

  @override
  State<_AiProviderDetailView> createState() => _AiProviderDetailViewState();
}

class _AiProviderDetailViewState extends State<_AiProviderDetailView> {
  final _api = ApiService();
  late final TextEditingController _nameController;
  late final TextEditingController _urlController;
  late final TextEditingController _keyController;
  late final TextEditingController _concurrencyController;
  late final TextEditingController _rpmController;

  bool _showKey = false;
  bool _isSaving = false;

  @override
  void initState() {
    super.initState();
    _nameController = TextEditingController(text: widget.provider.name);
    _urlController = TextEditingController(text: widget.provider.baseUrl);
    _keyController = TextEditingController();
    _concurrencyController = TextEditingController(
      text: '${widget.provider.maxConcurrency}',
    );
    _rpmController = TextEditingController(
      text: widget.provider.requestsPerMinute?.toString() ?? '',
    );
  }

  @override
  void dispose() {
    _nameController.dispose();
    _urlController.dispose();
    _keyController.dispose();
    _concurrencyController.dispose();
    _rpmController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _saveConnection() async {
    final name = _nameController.text.trim();
    final url = _urlController.text.trim();
    if (name.isEmpty || url.isEmpty || _isSaving) return;

    final concurrency =
        int.tryParse(_concurrencyController.text.trim())?.clamp(1, 256) ?? 1;
    final rpmText = _rpmController.text.trim();
    final rpm = rpmText.isEmpty ? null : int.tryParse(rpmText);

    setState(() => _isSaving = true);
    try {
      await _api.updateAiProvider(
        widget.provider.id,
        name: name,
        baseUrl: url,
        apiKey: _keyController.text.trim().isEmpty
            ? null
            : _keyController.text.trim(),
        maxConcurrency: concurrency,
        requestsPerMinute: rpm,
        clearRequestsPerMinute: rpm == null,
      );
      if (!mounted) return;
      _keyController.clear();
      AppToast.success(context, _tr('Provider saved.', '服务商配置已保存。'));
      widget.onChanged();
      widget.onCheck();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Future<void> _deleteProvider() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_tr('Delete Provider', '删除服务商')),
        content: Text(
          _tr(
            'Delete "${widget.provider.name}" and its ${widget.models.length} model(s)?',
            '确定删除“${widget.provider.name}”及其 ${widget.models.length} 个模型吗？',
          ),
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
    if (ok != true || !mounted) return;
    try {
      await _api.deleteAiProvider(widget.provider.id);
      if (mounted) {
        AppToast.success(context, _tr('Provider deleted.', '服务商已删除。'));
        widget.onDeleted();
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  Future<void> _deleteModel(AiModel model) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_tr('Delete Model', '删除模型')),
        content: Text(
          _tr(
            'Delete "${model.displayName}"?',
            '确定删除模型“${model.displayName}”吗？',
          ),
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
    if (ok != true || !mounted) return;
    try {
      await _api.deleteAiModel(model.id);
      if (mounted) {
        AppToast.success(context, _tr('Model deleted.', '模型已删除。'));
        widget.onChanged();
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  Future<void> _openCatalogPicker() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.9,
        child: _AiCatalogPickerSheet(
          provider: widget.provider,
          adapter: _adapter,
          existingModels: widget.models,
          listedIds: widget.check?.ok == true ? widget.check!.models : null,
          onAdded: widget.onChanged,
        ),
      ),
    );
  }

  Future<void> _openModelForm({AiModel? model}) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.9,
        child: _AiModelFormSheet(
          provider: widget.provider,
          adapter: _adapter,
          model: model,
        ),
      ),
    );
    if (saved == true && mounted) {
      widget.onChanged();
    }
  }

  String get _adapter =>
      widget.templates
          .where((t) => t.id == widget.provider.templateId)
          .firstOrNull
          ?.adapter ??
      'openai-compatible';

  @override
  Widget build(BuildContext context) {
    final isZh = context.l10n.isZh;
    final check = widget.check;

    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    widget.provider.name,
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      color: AppColors.label(context),
                    ),
                  ),
                  Text(
                    _adapter,
                    style: TextStyle(
                      fontSize: 12,
                      color: AppColors.secondaryLabel(context),
                    ),
                  ),
                ],
              ),
            ),
            FilledButton.tonal(
              onPressed: widget.checking ? null : widget.onCheck,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
                textStyle: const TextStyle(fontSize: 12.5),
              ),
              child: widget.checking
                  ? const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(_tr('Test', '测试连接')),
            ),
            const SizedBox(width: 4),
            IconButton(
              tooltip: _tr('Delete Provider', '删除服务商'),
              onPressed: _deleteProvider,
              icon: Icon(
                LucideIcons.trash2,
                size: 16,
                color: AppColors.destructive(context),
              ),
            ),
          ],
        ),
        if (check != null)
          Container(
            margin: const EdgeInsets.only(top: 10),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color:
                  (check.ok
                          ? AppColors.success(context)
                          : AppColors.destructive(context))
                      .withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Text(
              check.ok
                  ? _tr(
                      'Connected · ${check.models.length} model(s) listed',
                      '连接正常 · 发现 ${check.models.length} 个可用模型',
                    )
                  : (check.message ?? _tr('Connection failed', '连接失败')),
              style: TextStyle(
                fontSize: 12.5,
                color: check.ok
                    ? AppColors.success(context)
                    : AppColors.destructive(context),
              ),
            ),
          ),
        const SizedBox(height: 16),
        _SettingsGroupCard(
          header: _tr('Connection', '连接设置'),
          headerTrailing: FilledButton.tonal(
            onPressed: _isSaving ? null : _saveConnection,
            style: FilledButton.styleFrom(
              visualDensity: VisualDensity.compact,
              textStyle: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
            child: _isSaving
                ? const SizedBox(
                    width: 14,
                    height: 14,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Text(context.l10n.t('common.save')),
          ),
          children: [
            Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                children: [
                  TextField(
                    controller: _nameController,
                    decoration: InputDecoration(
                      labelText: isZh ? '名称' : 'Name',
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _urlController,
                    style: const TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 13,
                    ),
                    decoration: const InputDecoration(labelText: 'Base URL'),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _keyController,
                    obscureText: !_showKey,
                    decoration: InputDecoration(
                      labelText: 'API Key',
                      hintText: widget.provider.apiKeyHint != null
                          ? _tr(
                              'Keep stored (${widget.provider.apiKeyHint})',
                              '留空保持现有密钥 (${widget.provider.apiKeyHint})',
                            )
                          : 'sk-...',
                      suffixIcon: IconButton(
                        onPressed: () => setState(() => _showKey = !_showKey),
                        icon: Icon(
                          _showKey ? LucideIcons.eyeOff : LucideIcons.eye,
                          size: 16,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _concurrencyController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: _tr('Concurrency', '最大并发'),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TextField(
                          controller: _rpmController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: _tr('RPM Limit', '每分钟请求限制'),
                            hintText: _tr('Unlimited', '不限制'),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 18),
        _SettingsGroupCard(
          header:
              '${context.l10n.t('settings.ai_models')} (${widget.models.length})',
          headerTrailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextButton(
                onPressed: () => _openModelForm(),
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  foregroundColor: AppColors.secondaryLabel(context),
                ),
                child: Text(_tr('Custom', '自定义')),
              ),
              TextButton(
                onPressed: _openCatalogPicker,
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                ),
                child: Text(context.l10n.t('settings.add_model')),
              ),
            ],
          ),
          children: [
            if (widget.models.isEmpty)
              ListTile(
                title: Text(
                  _tr('No models added yet.', '暂未添加模型。'),
                  style: TextStyle(color: AppColors.secondaryLabel(context)),
                ),
                onTap: _openCatalogPicker,
                trailing: Icon(
                  LucideIcons.chevronRight,
                  size: 16,
                  color: AppColors.tertiaryLabel(context),
                ),
              )
            else
              for (final model in widget.models)
                ListTile(
                  onTap: () => _openModelForm(model: model),
                  title: Text(model.displayName),
                  subtitle: Text(
                    '${model.category} · ${_describeModelSpec(model.capabilities, isZh)}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: IconButton(
                    tooltip: context.l10n.t('common.delete'),
                    onPressed: () => _deleteModel(model),
                    icon: Icon(
                      LucideIcons.trash2,
                      size: 15,
                      color: AppColors.destructive(context),
                    ),
                  ),
                ),
          ],
        ),
        const SizedBox(height: 24),
      ],
    );
  }
}

class _AiCatalogPickerSheet extends StatefulWidget {
  final AiProvider provider;
  final String adapter;
  final List<AiModel> existingModels;
  final List<String>? listedIds;
  final VoidCallback onAdded;

  const _AiCatalogPickerSheet({
    required this.provider,
    required this.adapter,
    required this.existingModels,
    required this.listedIds,
    required this.onAdded,
  });

  @override
  State<_AiCatalogPickerSheet> createState() => _AiCatalogPickerSheetState();
}

class _AiCatalogPickerSheetState extends State<_AiCatalogPickerSheet> {
  final _api = ApiService();
  List<AiCatalogGroup> _catalog = const [];
  Map<String, AiCatalogModel> _listedDefs = const {};
  bool _isLoading = true;
  String _search = '';
  String? _addingName;

  @override
  void initState() {
    super.initState();
    unawaited(_loadCatalog());
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Future<void> _loadCatalog() async {
    setState(() => _isLoading = true);
    try {
      final catalogFuture = _api.fetchAiProviderCatalog(widget.provider.id);
      final ids = widget.listedIds ?? const <String>[];
      final matchFuture = ids.isNotEmpty
          ? _api.matchAiProviderCatalog(widget.provider.id, ids)
          : Future.value(const <AiCatalogModel>[]);
      final results = await Future.wait([catalogFuture, matchFuture]);
      if (!mounted) return;
      final groups = results[0] as List<AiCatalogGroup>;
      final matched = results[1] as List<AiCatalogModel>;
      setState(() {
        _catalog = groups;
        _listedDefs = {for (final m in matched) m.name: m};
        _isLoading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _quickAdd(String name, AiCatalogModel def) async {
    if (_addingName != null) return;
    setState(() => _addingName = name);
    try {
      await _api.createAiModel(
        providerId: widget.provider.id,
        name: name,
        displayName: def.displayName,
        category: def.category,
        capabilities: def.capabilities,
      );
      if (!mounted) return;
      AppToast.success(
        context,
        _tr('Added ${def.displayName}.', '已添加 ${def.displayName}。'),
      );
      widget.onAdded();
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _addingName = null);
    }
  }

  Future<void> _openConfigure({
    required String name,
    AiCatalogModel? definition,
  }) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.9,
        child: _AiModelFormSheet(
          provider: widget.provider,
          adapter: widget.adapter,
          initialName: name,
          initialDefinition: definition,
        ),
      ),
    );
    if (saved == true && mounted) {
      widget.onAdded();
      Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final addedNames = widget.existingModels.map((m) => m.name).toSet();
    final q = _search.trim().toLowerCase();
    final isZh = context.l10n.isZh;

    final listedRows = (widget.listedIds ?? const <String>[])
        .where(
          (id) =>
              q.isEmpty ||
              id.toLowerCase().contains(q) ||
              (_listedDefs[id]?.displayName.toLowerCase().contains(q) ?? false),
        )
        .toList();

    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(context.l10n.t('settings.add_model')),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          TextButton(
            onPressed: () => _openConfigure(name: _search.trim()),
            child: Text(_tr('Custom', '自定义')),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(12),
              child: SizedBox(
                height: 36,
                child: TextField(
                  onChanged: (v) => setState(() => _search = v),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: _tr('Search catalog or model ID…', '搜索目录或模型 ID…'),
                    prefixIcon: const Icon(LucideIcons.search, size: 15),
                    prefixIconConstraints: const BoxConstraints(
                      minWidth: 34,
                      minHeight: 34,
                    ),
                  ),
                ),
              ),
            ),
            Expanded(
              child: _isLoading
                  ? const Center(child: CircularProgressIndicator())
                  : ListView(
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                      children: [
                        if (listedRows.isNotEmpty) ...[
                          _SettingsGroupCard(
                            header: _tr('Listed by Provider', '服务商接口返回'),
                            children: [
                              for (final id in listedRows)
                                _catalogTile(
                                  context,
                                  name: id,
                                  def: _listedDefs[id],
                                  alreadyAdded: addedNames.contains(id),
                                  isZh: isZh,
                                ),
                            ],
                          ),
                          const SizedBox(height: 16),
                        ],
                        for (final group in _catalog)
                          Builder(
                            builder: (ctx) {
                              final items = group.models.where((m) {
                                if (q.isEmpty) return true;
                                return m.name.toLowerCase().contains(q) ||
                                    m.displayName.toLowerCase().contains(q);
                              }).toList();
                              if (items.isEmpty) return const SizedBox.shrink();
                              return Padding(
                                padding: const EdgeInsets.only(bottom: 16),
                                child: _SettingsGroupCard(
                                  header: '${group.name} · ${items.length}',
                                  children: [
                                    for (final m in items)
                                      _catalogTile(
                                        ctx,
                                        name: m.name,
                                        def: m,
                                        alreadyAdded: addedNames.contains(
                                          m.name,
                                        ),
                                        isZh: isZh,
                                      ),
                                  ],
                                ),
                              );
                            },
                          ),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _catalogTile(
    BuildContext context, {
    required String name,
    required AiCatalogModel? def,
    required bool alreadyAdded,
    required bool isZh,
  }) {
    return ListTile(
      title: Text(def?.displayName ?? name),
      subtitle: Text(
        def != null
            ? '$name · ${_describeModelSpec(def.capabilities, isZh)}'
            : _tr('Custom setup required', '需手动配置能力参数'),
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: alreadyAdded
          ? Text(
              _tr('Added', '已添加'),
              style: TextStyle(
                fontSize: 12,
                color: AppColors.secondaryLabel(context),
              ),
            )
          : Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                IconButton(
                  tooltip: _tr('Configure', '配置'),
                  onPressed: () => _openConfigure(name: name, definition: def),
                  visualDensity: VisualDensity.compact,
                  icon: Icon(
                    LucideIcons.settings2,
                    size: 16,
                    color: AppColors.secondaryLabel(context),
                  ),
                ),
                if (def != null)
                  FilledButton(
                    onPressed: _addingName != null
                        ? null
                        : () => _quickAdd(name, def),
                    style: FilledButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      textStyle: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    child: _addingName == name
                        ? const SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(_tr('Add', '添加')),
                  ),
              ],
            ),
    );
  }
}

class _AiModelFormSheet extends StatefulWidget {
  final AiProvider provider;
  final String adapter;
  final AiModel? model;
  final String? initialName;
  final AiCatalogModel? initialDefinition;

  const _AiModelFormSheet({
    required this.provider,
    required this.adapter,
    this.model,
    this.initialName,
    this.initialDefinition,
  });

  @override
  State<_AiModelFormSheet> createState() => _AiModelFormSheetState();
}

class _AiModelFormSheetState extends State<_AiModelFormSheet> {
  final _api = ApiService();

  late final TextEditingController _nameController;
  late final TextEditingController _displayNameController;
  late final TextEditingController _contextController;
  late final TextEditingController _outputController;
  late final TextEditingController _optionsController;

  String _category = 'generation';
  List<String> _inputModalities = ['text', 'image'];
  List<String> _imageFormats = ['image/jpeg', 'image/png', 'image/webp'];
  bool _structuredOutput = true;
  String _reasoning = '';
  int _dimension = 1024;
  bool _mrl = false;
  bool _taskPrefix = false;

  bool _isSaving = false;
  bool _isProbing = false;
  List<AiModelProbeResult>? _probeResults;

  @override
  void initState() {
    super.initState();
    _nameController = TextEditingController(
      text: widget.model?.name ?? widget.initialName ?? '',
    );
    _displayNameController = TextEditingController(
      text:
          widget.model?.displayName ??
          widget.initialDefinition?.displayName ??
          '',
    );
    _contextController = TextEditingController(text: '128000');
    _outputController = TextEditingController(text: '8192');
    _optionsController = TextEditingController();

    if (widget.model != null) {
      _applyCapabilities(widget.model!.category, widget.model!.capabilities);
    } else if (widget.initialDefinition != null) {
      _applyCapabilities(
        widget.initialDefinition!.category,
        widget.initialDefinition!.capabilities,
      );
    }
  }

  void _applyCapabilities(String category, Map<String, dynamic> cap) {
    _category = category;
    if (category == 'embedding') {
      _dimension = (cap['dimension'] as num?)?.toInt() ?? 1024;
      _mrl = (cap['mrl'] as bool?) ?? false;
      _taskPrefix = cap['taskPrefixType'] == 'gemini-asymmetric';
      _contextController.text =
          ((cap['maxInputTokens'] as num?)?.toInt() ?? 8192).toString();
      final multimodal = (cap['multimodal'] as bool?) ?? false;
      _inputModalities = multimodal ? ['text', 'image'] : ['text'];
      if (cap['imageFormats'] is List) {
        _imageFormats = (cap['imageFormats'] as List)
            .map((e) => e.toString())
            .toList();
      }
    } else if (category == 'rerank') {
      _contextController.text =
          ((cap['maxInputTokens'] as num?)?.toInt() ?? 8192).toString();
      _inputModalities = ['text'];
    } else {
      _contextController.text =
          ((cap['contextWindow'] as num?)?.toInt() ?? 128000).toString();
      _outputController.text =
          ((cap['maxOutputTokens'] as num?)?.toInt() ?? 8192).toString();
      if (cap['inputModalities'] is List) {
        _inputModalities = (cap['inputModalities'] as List)
            .map((e) => e.toString())
            .toList();
      }
      if (cap['imageFormats'] is List) {
        _imageFormats = (cap['imageFormats'] as List)
            .map((e) => e.toString())
            .toList();
      }
      _structuredOutput = (cap['structuredOutput'] as bool?) ?? true;
      _reasoning = (cap['reasoning'] as String?) ?? '';
      if (cap['options'] is Map) {
        _optionsController.text = jsonEncode(cap['options']);
      }
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    _displayNameController.dispose();
    _contextController.dispose();
    _outputController.dispose();
    _optionsController.dispose();
    super.dispose();
  }

  String _tr(String en, String zh) => context.l10n.isZh ? zh : en;

  Map<String, dynamic>? _buildCapabilities() {
    final contextVal = int.tryParse(_contextController.text.trim()) ?? 8192;
    if (_category == 'rerank') {
      return {'maxInputTokens': contextVal};
    }
    if (_category == 'embedding') {
      final hasImage = _inputModalities.contains('image');
      return {
        'dimension': _dimension,
        'mrl': _mrl,
        'maxInputTokens': contextVal,
        'multimodal': hasImage,
        if (hasImage) 'imageFormats': _imageFormats,
        if (_taskPrefix) 'taskPrefixType': 'gemini-asymmetric',
      };
    }

    Map<String, dynamic>? options;
    final optText = _optionsController.text.trim();
    if (optText.isNotEmpty) {
      try {
        final decoded = jsonDecode(optText);
        if (decoded is Map) {
          options = Map<String, dynamic>.from(decoded);
        }
      } catch (_) {
        AppToast.error(
          context,
          _tr('Options must be valid JSON object.', '附加选项必须是合法的 JSON 对象。'),
        );
        return null;
      }
    }

    final outputVal = int.tryParse(_outputController.text.trim()) ?? 0;
    final hasImage = _inputModalities.contains('image');
    return {
      'contextWindow': contextVal,
      if (outputVal > 0) 'maxOutputTokens': outputVal,
      'inputModalities': _inputModalities,
      if (hasImage) 'imageFormats': _imageFormats,
      'structuredOutput': _structuredOutput,
      if (_reasoning.isNotEmpty) 'reasoning': _reasoning,
      'options': ?options,
    };
  }

  Future<void> _lookupCatalog() async {
    final id = _nameController.text.trim();
    if (id.isEmpty || widget.model != null) return;
    try {
      final list = await _api.matchAiProviderCatalog(widget.provider.id, [id]);
      if (!mounted || list.isEmpty) return;
      final def = list.first;
      setState(() {
        if (_displayNameController.text.trim().isEmpty) {
          _displayNameController.text = def.displayName;
        }
        _applyCapabilities(def.category, def.capabilities);
      });
      AppToast.success(
        context,
        _tr(
          'Matched ${def.displayName} from catalog.',
          '已从目录匹配 ${def.displayName}。',
        ),
      );
    } catch (_) {}
  }

  Future<void> _probe() async {
    final name = _nameController.text.trim();
    if (name.isEmpty) return;
    final cap = _buildCapabilities();
    if (cap == null) return;

    setState(() {
      _isProbing = true;
      _probeResults = null;
    });
    try {
      final results = await _api.probeAiModel(
        widget.provider.id,
        name: name,
        category: _category,
        capabilities: cap,
      );
      if (mounted) {
        setState(() {
          _probeResults = results;
          _isProbing = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() => _isProbing = false);
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    }
  }

  Future<void> _save() async {
    final name = _nameController.text.trim();
    if (name.isEmpty || _isSaving) return;
    final cap = _buildCapabilities();
    if (cap == null) return;

    final displayName = _displayNameController.text.trim().isEmpty
        ? name
        : _displayNameController.text.trim();

    setState(() => _isSaving = true);
    try {
      if (widget.model != null) {
        await _api.updateAiModel(
          widget.model!.id,
          displayName: displayName,
          capabilities: cap,
        );
      } else {
        await _api.createAiModel(
          providerId: widget.provider.id,
          name: name,
          displayName: displayName,
          category: _category,
          capabilities: cap,
        );
      }
      if (mounted) {
        AppToast.success(context, _tr('Model saved.', '模型已保存。'));
        Navigator.of(context).pop(true);
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(context, e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final editing = widget.model != null;

    return Scaffold(
      backgroundColor: AppColors.groupedBackground(context),
      appBar: AppBar(
        title: Text(
          editing ? widget.model!.displayName : _tr('Configure Model', '配置模型'),
        ),
        leading: IconButton(
          onPressed: () => Navigator.of(context).pop(false),
          icon: const Icon(LucideIcons.x, size: 18),
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: FilledButton(
              onPressed: (_isSaving || _nameController.text.trim().isEmpty)
                  ? null
                  : _save,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
              ),
              child: _isSaving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(context.l10n.t('common.save')),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            _SettingsGroupCard(
              children: [
                Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: _nameController,
                              enabled: !editing,
                              style: const TextStyle(
                                fontFamily: 'monospace',
                                fontSize: 13,
                              ),
                              onChanged: (_) => setState(() {}),
                              decoration: InputDecoration(
                                labelText: _tr('Model ID', '模型 ID'),
                                hintText: 'gpt-4o',
                              ),
                            ),
                          ),
                          if (!editing) ...[
                            const SizedBox(width: 8),
                            FilledButton.tonal(
                              onPressed: _lookupCatalog,
                              style: FilledButton.styleFrom(
                                visualDensity: VisualDensity.compact,
                              ),
                              child: Text(_tr('Match', '匹配')),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 12),
                      TextField(
                        controller: _displayNameController,
                        decoration: InputDecoration(
                          labelText: _tr('Display Name', '显示名称'),
                          hintText: _nameController.text.trim().isEmpty
                              ? _tr('Display name', '显示名称')
                              : _nameController.text.trim(),
                        ),
                      ),
                      if (!editing) ...[
                        const SizedBox(height: 12),
                        SizedBox(
                          width: double.infinity,
                          child: SegmentedButton<String>(
                            showSelectedIcon: false,
                            style: const ButtonStyle(
                              visualDensity: VisualDensity.compact,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            selected: {_category},
                            onSelectionChanged: (sel) {
                              if (sel.isEmpty) return;
                              final v = sel.first;
                              setState(() {
                                _category = v;
                                _contextController.text = v == 'generation'
                                    ? '128000'
                                    : '8192';
                                _inputModalities = v == 'generation'
                                    ? ['text', 'image']
                                    : ['text'];
                              });
                            },
                            segments: [
                              ButtonSegment(
                                value: 'generation',
                                label: Text(_tr('Generation', '生成')),
                              ),
                              ButtonSegment(
                                value: 'embedding',
                                label: Text(_tr('Embedding', '向量')),
                              ),
                              if (widget.adapter == 'openai-compatible')
                                ButtonSegment(
                                  value: 'rerank',
                                  label: Text(_tr('Rerank', '重排')),
                                ),
                            ],
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            _SettingsGroupCard(
              header: _tr('Capabilities', '能力参数'),
              children: [
                Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    children: [
                      TextField(
                        controller: _contextController,
                        keyboardType: TextInputType.number,
                        decoration: InputDecoration(
                          labelText: _category == 'generation'
                              ? _tr('Context Window', '上下文窗口')
                              : _tr('Max Input Tokens', '最大输入 Token'),
                        ),
                      ),
                      if (_category == 'generation') ...[
                        const SizedBox(height: 12),
                        TextField(
                          controller: _outputController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: _tr('Max Output', '最大输出'),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                if (_category == 'generation') ...[
                  SwitchListTile(
                    title: Text(_tr('Image Input', '图像输入')),
                    value: _inputModalities.contains('image'),
                    onChanged: (v) {
                      setState(() {
                        if (v) {
                          if (!_inputModalities.contains('image')) {
                            _inputModalities = [..._inputModalities, 'image'];
                          }
                        } else {
                          _inputModalities = _inputModalities
                              .where((m) => m != 'image')
                              .toList();
                        }
                      });
                    },
                  ),
                  SwitchListTile(
                    title: Text(_tr('Structured Output', '结构化输出')),
                    value: _structuredOutput,
                    onChanged: (v) => setState(() => _structuredOutput = v),
                  ),
                  ListTile(
                    title: Text(_tr('Reasoning', '推理强度')),
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          _reasoning.isEmpty
                              ? _tr('Default', '默认')
                              : _reasoning,
                          style: TextStyle(
                            fontSize: 13,
                            color: AppColors.secondaryLabel(context),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Icon(
                          LucideIcons.chevronRight,
                          size: 16,
                          color: AppColors.tertiaryLabel(context),
                        ),
                      ],
                    ),
                    onTap: () async {
                      final picked = await showModalBottomSheet<String>(
                        context: context,
                        showDragHandle: true,
                        builder: (ctx) => SafeArea(
                          child: ListView(
                            shrinkWrap: true,
                            children: [
                              Padding(
                                padding: const EdgeInsets.fromLTRB(
                                  16,
                                  0,
                                  16,
                                  8,
                                ),
                                child: Text(
                                  _tr('Reasoning', '推理强度'),
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    fontWeight: FontWeight.w600,
                                    color: AppColors.secondaryLabel(ctx),
                                  ),
                                ),
                              ),
                              const Divider(height: 1),
                              ListTile(
                                onTap: () => Navigator.of(ctx).pop(''),
                                title: Text(_tr('Default', '默认')),
                              ),
                              for (final lvl in _reasoningLevels)
                                ListTile(
                                  onTap: () => Navigator.of(ctx).pop(lvl),
                                  title: Text(lvl),
                                ),
                            ],
                          ),
                        ),
                      );
                      if (picked != null && mounted) {
                        setState(() => _reasoning = picked);
                      }
                    },
                  ),
                ],
                if (_category == 'embedding') ...[
                  ListTile(
                    title: Text(_tr('Dimension', '向量维度')),
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          '$_dimension',
                          style: TextStyle(
                            fontSize: 13,
                            color: AppColors.secondaryLabel(context),
                          ),
                        ),
                        if (!editing) ...[
                          const SizedBox(width: 4),
                          Icon(
                            LucideIcons.chevronRight,
                            size: 16,
                            color: AppColors.tertiaryLabel(context),
                          ),
                        ],
                      ],
                    ),
                    onTap: editing
                        ? null
                        : () async {
                            final picked = await showModalBottomSheet<int>(
                              context: context,
                              showDragHandle: true,
                              builder: (ctx) => SafeArea(
                                child: ListView(
                                  shrinkWrap: true,
                                  children: [
                                    Padding(
                                      padding: const EdgeInsets.fromLTRB(
                                        16,
                                        0,
                                        16,
                                        8,
                                      ),
                                      child: Text(
                                        _tr('Dimension', '向量维度'),
                                        style: TextStyle(
                                          fontSize: 13.5,
                                          fontWeight: FontWeight.w600,
                                          color: AppColors.secondaryLabel(ctx),
                                        ),
                                      ),
                                    ),
                                    const Divider(height: 1),
                                    for (final d in _embeddingDimensions)
                                      ListTile(
                                        onTap: () => Navigator.of(ctx).pop(d),
                                        title: Text('$d'),
                                      ),
                                  ],
                                ),
                              ),
                            );
                            if (picked != null && mounted) {
                              setState(() => _dimension = picked);
                            }
                          },
                  ),
                  SwitchListTile(
                    title: Text(_tr('Multimodal (Image)', '多模态 (图像)')),
                    value: _inputModalities.contains('image'),
                    onChanged: (v) {
                      setState(() {
                        _inputModalities = v ? ['text', 'image'] : ['text'];
                      });
                    },
                  ),
                  SwitchListTile(
                    title: const Text('MRL'),
                    value: _mrl,
                    onChanged: (v) => setState(() => _mrl = v),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 16),
            FilledButton.tonal(
              onPressed: _isProbing ? null : _probe,
              child: _isProbing
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(_tr('Probe Model Capabilities', '在线探测模型能力')),
            ),
            if (_probeResults != null) ...[
              const SizedBox(height: 16),
              _SettingsGroupCard(
                header: _tr('Probe Results', '探测结果'),
                children: [
                  if (_probeResults!.isEmpty)
                    ListTile(title: Text(_tr('No checks run.', '无探测项。')))
                  else
                    for (final res in _probeResults!)
                      ListTile(
                        leading: Icon(
                          res.ok
                              ? LucideIcons.circleCheck
                              : LucideIcons.circleX,
                          color: res.ok
                              ? AppColors.success(context)
                              : AppColors.destructive(context),
                          size: 18,
                        ),
                        title: Text(res.check),
                        subtitle: res.message != null
                            ? Text(res.message!)
                            : null,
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
