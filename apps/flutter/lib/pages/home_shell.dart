import 'dart:ui' show ImageFilter;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../platform/window_chrome.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/create_sheets.dart';
import '../widgets/page_header.dart';
import 'drafts_page.dart';
import 'jobs_page.dart';
import 'media_grid_page.dart';
import 'post_grid_page.dart';
import 'settings_page.dart';
import 'tags_page.dart';
import 'trash_page.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  bool _isSidebarCollapsed = false;

  void _toggleSidebar() {
    setState(() => _isSidebarCollapsed = !_isSidebarCollapsed);
  }

  Future<void> _openCreatePost(BuildContext context, AppState appState) async {
    if (appState.activeLibrary == null) {
      AppToast.warning(context, context.l10n.t('common.no_library'));
      return;
    }
    await CreatePostSheet.show(
      context,
      onCreated: () => appState.notifyDataChanged(),
    );
  }

  Future<void> _openCreateMedia(BuildContext context, AppState appState) async {
    final lib = appState.activeLibrary;
    if (lib == null) {
      AppToast.warning(context, context.l10n.t('common.no_library'));
      return;
    }
    await CreateMediaSheet.show(
      context,
      libraryId: lib.id,
      onCreated: (_) => appState.notifyDataChanged(),
    );
  }

  Future<void> _showCreateLibraryDialog(
    BuildContext context,
    AppState appState,
  ) async {
    final nameController = TextEditingController();
    final descController = TextEditingController();
    final l10n = context.l10n;
    var submitting = false;

    await showDialog<void>(
      context: context,
      barrierDismissible: true,
      builder: (dialogCtx) {
        return StatefulBuilder(
          builder: (ctx, setDialogState) {
            return AlertDialog(
              title: Text(l10n.t('common.create_library')),
              content: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 380),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    TextField(
                      controller: nameController,
                      autofocus: true,
                      decoration: InputDecoration(
                        labelText: l10n.t('common.library_name'),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: descController,
                      maxLines: 2,
                      decoration: InputDecoration(
                        labelText: l10n.t('common.library_desc'),
                      ),
                    ),
                  ],
                ),
              ),
              actions: [
                TextButton(
                  onPressed: submitting ? null : () => Navigator.pop(dialogCtx),
                  child: Text(l10n.t('common.cancel')),
                ),
                FilledButton(
                  onPressed: submitting
                      ? null
                      : () async {
                          final name = nameController.text.trim();
                          if (name.isEmpty) return;
                          setDialogState(() => submitting = true);
                          try {
                            await appState.createLibrary(
                              name,
                              description: descController.text.trim(),
                              aiLanguage: l10n.isZh ? 'zh-CN' : 'en',
                            );
                            if (dialogCtx.mounted) {
                              Navigator.pop(dialogCtx);
                            }
                          } catch (e) {
                            if (ctx.mounted) {
                              AppToast.error(ctx, e.toString());
                            }
                            setDialogState(() => submitting = false);
                          }
                        },
                  child: submitting
                      ? SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Theme.of(ctx).colorScheme.onPrimary,
                          ),
                        )
                      : Text(l10n.t('common.create')),
                ),
              ],
            );
          },
        );
      },
    );
    nameController.dispose();
    descController.dispose();
  }

  Future<void> _showLibrarySwitcherSheet(
    BuildContext context,
    AppState appState,
  ) async {
    final l10n = context.l10n;
    final user = appState.currentUser;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      constraints: const BoxConstraints(maxWidth: 460),
      builder: (sheetCtx) {
        final cs = Theme.of(sheetCtx).colorScheme;
        return Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 4, 12, 12),
                child: Row(
                  children: [
                    _UserAvatar(user: user, size: 38),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            user?.name.isNotEmpty == true
                                ? user!.name
                                : l10n.t('settings.account'),
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                              color: cs.onSurface,
                            ),
                            overflow: TextOverflow.ellipsis,
                          ),
                          if (user?.email.isNotEmpty == true)
                            Text(
                              user!.email,
                              style: TextStyle(
                                fontSize: 12.5,
                                color: cs.onSurfaceVariant,
                              ),
                              overflow: TextOverflow.ellipsis,
                            ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: () => Navigator.pop(sheetCtx),
                      icon: const Icon(LucideIcons.x, size: 18),
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 14, 20, 6),
                        child: Text(
                          l10n.t('common.library_switch'),
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: cs.onSurfaceVariant,
                          ),
                        ),
                      ),
                      if (appState.libraries.isEmpty)
                        ListTile(title: Text(l10n.t('common.no_library')))
                      else
                        for (final lib in appState.libraries)
                          ListTile(
                            leading: Icon(
                              LucideIcons.folder,
                              size: 18,
                              color: appState.activeLibrary?.id == lib.id
                                  ? AppColors.info(sheetCtx)
                                  : cs.onSurfaceVariant,
                            ),
                            title: Text(lib.name),
                            subtitle: lib.description.isNotEmpty
                                ? Text(
                                    lib.description,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  )
                                : null,
                            trailing: appState.activeLibrary?.id == lib.id
                                ? Icon(
                                    LucideIcons.check,
                                    size: 18,
                                    color: AppColors.info(sheetCtx),
                                  )
                                : null,
                            onTap: () {
                              Navigator.pop(sheetCtx);
                              appState.selectLibrary(lib.id);
                            },
                          ),
                      ListTile(
                        leading: Icon(
                          LucideIcons.circlePlus,
                          size: 18,
                          color: AppColors.info(sheetCtx),
                        ),
                        title: Text(
                          l10n.t('common.create_library'),
                          style: TextStyle(
                            color: AppColors.info(sheetCtx),
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                        onTap: () {
                          Navigator.pop(sheetCtx);
                          _showCreateLibraryDialog(context, appState);
                        },
                      ),
                      const Divider(height: 1),
                      // On a phone the bottom bar holds only the four main
                      // tabs; the rest of the workspace is reached from here.
                      if (AppLayout.isCompact(context)) ...[
                        ListTile(
                          leading: Icon(
                            LucideIcons.trash2,
                            size: 18,
                            color: cs.onSurfaceVariant,
                          ),
                          title: Text(l10n.t('common.trash')),
                          trailing: Icon(
                            LucideIcons.chevronRight,
                            size: 16,
                            color: cs.onSurfaceVariant,
                          ),
                          onTap: () {
                            Navigator.pop(sheetCtx);
                            appState.setActiveTab(WorkspaceTab.trash);
                          },
                        ),
                        ListTile(
                          leading: Badge(
                            isLabelVisible: appState.isPipelineBlocked,
                            smallSize: 7,
                            backgroundColor: AppColors.warning(sheetCtx),
                            child: Icon(
                              LucideIcons.activity,
                              size: 18,
                              color: cs.onSurfaceVariant,
                            ),
                          ),
                          title: Text(l10n.t('common.jobs')),
                          trailing: Icon(
                            LucideIcons.chevronRight,
                            size: 16,
                            color: cs.onSurfaceVariant,
                          ),
                          onTap: () {
                            Navigator.pop(sheetCtx);
                            appState.setActiveTab(WorkspaceTab.jobs);
                          },
                        ),
                      ],
                      ListTile(
                        leading: Icon(
                          LucideIcons.settings,
                          size: 18,
                          color: cs.onSurfaceVariant,
                        ),
                        title: Text(l10n.t('common.settings')),
                        trailing: Icon(
                          LucideIcons.chevronRight,
                          size: 16,
                          color: cs.onSurfaceVariant,
                        ),
                        onTap: () {
                          Navigator.pop(sheetCtx);
                          appState.openSettings();
                        },
                      ),
                      ListTile(
                        leading: Icon(
                          LucideIcons.logOut,
                          size: 18,
                          color: cs.error,
                        ),
                        title: Text(
                          l10n.t('common.log_out'),
                          style: TextStyle(
                            color: cs.error,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                        onTap: () {
                          Navigator.pop(sheetCtx);
                          appState.signOut();
                        },
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildActivePage(WorkspaceTab tab) {
    switch (tab) {
      case WorkspaceTab.media:
        return const MediaGridPage();
      case WorkspaceTab.posts:
        return const PostGridPage();
      case WorkspaceTab.drafts:
        return const DraftsPage();
      case WorkspaceTab.tags:
        return const TagsPage();
      case WorkspaceTab.trash:
        return const TrashPage();
      case WorkspaceTab.jobs:
        return const JobsPage();
      case WorkspaceTab.settings:
        return const SettingsPage();
    }
  }

  @override
  Widget build(BuildContext context) {
    final appState = AppScope.of(context);
    final width = MediaQuery.sizeOf(context).width;
    final isWide = width >= AppLayout.wideBreakpoint;

    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.keyB, meta: true):
            _toggleSidebar,
        const SingleActivator(LogicalKeyboardKey.keyB, control: true):
            _toggleSidebar,
      },
      child: Focus(
        autofocus: true,
        child: isWide
            ? _buildWideLayout(context, appState)
            : _buildMobileLayout(context, appState),
      ),
    );
  }

  Widget _buildWideLayout(BuildContext context, AppState appState) {
    final cs = Theme.of(context).colorScheme;
    final chrome = WindowChrome.instance;
    // On macOS the collapsed rail also holds the traffic lights.
    final railWidth = chrome.leadingInset > AppLayout.collapsedSidebarWidth
        ? chrome.leadingInset
        : AppLayout.collapsedSidebarWidth;
    final sidebarWidth = _isSidebarCollapsed
        ? railWidth
        : AppLayout.sidebarWidth;
    final showBlockedBanner =
        appState.isPipelineBlocked &&
        !appState.blockedBannerDismissed &&
        appState.activeTab != WorkspaceTab.jobs;

    return Scaffold(
      backgroundColor: cs.surface,
      body: Row(
        children: [
          AnimatedContainer(
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOutCubic,
            width: sidebarWidth,
            decoration: BoxDecoration(
              color: cs.surfaceContainerLow,
              border: Border(right: BorderSide(color: cs.outlineVariant)),
            ),
            child: ClipRect(
              child: LayoutBuilder(
                builder: (ctx, constraints) {
                  if (constraints.maxWidth < AppLayout.sidebarWidth - 40) {
                    return _buildCollapsedRail(ctx, appState);
                  }
                  return OverflowBox(
                    minWidth: AppLayout.sidebarWidth - 1,
                    maxWidth: AppLayout.sidebarWidth - 1,
                    alignment: Alignment.topLeft,
                    child: _buildExpandedSidebar(ctx, appState),
                  );
                },
              ),
            ),
          ),
          Expanded(
            child: WindowEdge(
              touchesLeadingEdge: false,
              child: Stack(
                children: [
                  Column(
                    children: [
                      Expanded(child: _buildActivePage(appState.activeTab)),
                      if (showBlockedBanner)
                        _BlockedProviderBanner(appState: appState),
                    ],
                  ),
                  if (appState.uploadQueue.isNotEmpty &&
                      appState.isUploadTrayOpen)
                    Positioned(
                      right: 16,
                      bottom: showBlockedBanner ? 56 : 16,
                      child: _UploadProgressTracker(appState: appState),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// The sidebar's top band, level with the page headers. On macOS it holds
  /// the traffic lights and drags the window.
  Widget _buildSidebarBand(BuildContext context, {required Widget child}) {
    return SizedBox(
      height: AppLayout.topBarHeight,
      child: WindowDragArea(child: child),
    );
  }

  Widget _buildExpandedSidebar(BuildContext context, AppState appState) {
    final l10n = context.l10n;
    final chrome = WindowChrome.instance;
    final toggle = ToolbarIconButton(
      icon: LucideIcons.panelLeftClose,
      tooltip: '${l10n.t('common.collapse_sidebar')}  ⌘B',
      onPressed: _toggleSidebar,
    );
    final librarySwitcher = _LibrarySwitcherButton(
      appState: appState,
      onTap: () => _showLibrarySwitcherSheet(context, appState),
    );

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _buildSidebarBand(
          context,
          child: Padding(
            padding: EdgeInsetsDirectional.only(
              start: chrome.drawsTitleBar ? chrome.leadingInset : 8,
              end: 8,
            ),
            child: Row(
              children: [
                if (chrome.drawsTitleBar)
                  const Spacer()
                else
                  Expanded(child: librarySwitcher),
                const SizedBox(width: 4),
                toggle,
              ],
            ),
          ),
        ),
        if (chrome.drawsTitleBar)
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 4),
            child: librarySwitcher,
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 10),
          child: Row(
            children: [
              Expanded(
                child: FilledButton.icon(
                  onPressed: () => _openCreatePost(context, appState),
                  icon: const Icon(LucideIcons.plus, size: 16),
                  label: Text(
                    l10n.t('post.create_btn'),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
              const SizedBox(width: 6),
              IconButton.outlined(
                onPressed: () => _openCreateMedia(context, appState),
                tooltip: l10n.t('media.create_btn'),
                style: IconButton.styleFrom(
                  side: BorderSide(
                    color: Theme.of(context).colorScheme.outline,
                  ),
                  foregroundColor: Theme.of(context).colorScheme.onSurface,
                ),
                icon: const Icon(LucideIcons.upload, size: 16),
              ),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
            children: [
              for (final item in _navItems(appState, l10n)) ...[
                if (item.tab == WorkspaceTab.trash) const SizedBox(height: 12),
                _SidebarNavItem(
                  icon: item.icon,
                  label: item.label,
                  badgeCount: item.badgeCount,
                  showWarningDot: item.showWarningDot,
                  selected: appState.activeTab == item.tab,
                  onTap: () => appState.setActiveTab(item.tab),
                ),
              ],
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 0, 10, 10),
          child: _SidebarNavItem(
            icon: LucideIcons.settings,
            label: l10n.t('common.settings'),
            selected: appState.activeTab == WorkspaceTab.settings,
            onTap: appState.openSettings,
          ),
        ),
      ],
    );
  }

  Widget _buildCollapsedRail(BuildContext context, AppState appState) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final chrome = WindowChrome.instance;
    final expand = ToolbarIconButton(
      icon: LucideIcons.panelLeftOpen,
      tooltip: '${l10n.t('common.expand_sidebar')}  ⌘B',
      onPressed: _toggleSidebar,
    );

    return Column(
      children: [
        _buildSidebarBand(
          context,
          child: chrome.drawsTitleBar
              ? const SizedBox.expand()
              : Center(child: expand),
        ),
        if (chrome.drawsTitleBar) ...[expand, const SizedBox(height: 6)],
        Tooltip(
          message:
              appState.activeLibrary?.name ?? l10n.t('common.library_switch'),
          child: InkWell(
            customBorder: const CircleBorder(),
            onTap: () => _showLibrarySwitcherSheet(context, appState),
            child: Padding(
              padding: const EdgeInsets.all(4),
              child: _UserAvatar(user: appState.currentUser, size: 28),
            ),
          ),
        ),
        const SizedBox(height: 8),
        IconButton.filled(
          onPressed: () => _openCreatePost(context, appState),
          icon: const Icon(LucideIcons.plus, size: 17),
          tooltip: l10n.t('post.create_btn'),
          style: IconButton.styleFrom(
            backgroundColor: cs.primary,
            foregroundColor: cs.onPrimary,
          ),
        ),
        const SizedBox(height: 6),
        ToolbarIconButton(
          icon: LucideIcons.upload,
          tooltip: l10n.t('media.create_btn'),
          onPressed: () => _openCreateMedia(context, appState),
        ),
        const SizedBox(height: 10),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.symmetric(vertical: 4),
            children: [
              for (final item in _navItems(appState, l10n)) ...[
                if (item.tab == WorkspaceTab.trash) const SizedBox(height: 12),
                Center(
                  child: _RailNavItem(
                    item: item,
                    selected: appState.activeTab == item.tab,
                    onTap: () => appState.setActiveTab(item.tab),
                  ),
                ),
              ],
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: _RailNavItem(
            item: _NavItem(
              tab: WorkspaceTab.settings,
              icon: LucideIcons.settings,
              label: l10n.t('common.settings'),
            ),
            selected: appState.activeTab == WorkspaceTab.settings,
            onTap: appState.openSettings,
          ),
        ),
      ],
    );
  }

  List<_NavItem> _navItems(AppState appState, AppLocalizations l10n) => [
    _NavItem(
      tab: WorkspaceTab.media,
      icon: LucideIcons.images,
      label: l10n.t('common.media_assets'),
    ),
    _NavItem(
      tab: WorkspaceTab.posts,
      icon: LucideIcons.layoutGrid,
      label: l10n.t('common.post_collections'),
    ),
    _NavItem(
      tab: WorkspaceTab.drafts,
      icon: LucideIcons.inbox,
      label: l10n.t('common.drafts'),
      badgeCount: appState.draftCount,
    ),
    _NavItem(
      tab: WorkspaceTab.tags,
      icon: LucideIcons.tags,
      label: l10n.t('common.tags'),
    ),
    _NavItem(
      tab: WorkspaceTab.trash,
      icon: LucideIcons.trash2,
      label: l10n.t('common.trash'),
    ),
    _NavItem(
      tab: WorkspaceTab.jobs,
      icon: LucideIcons.activity,
      label: l10n.t('common.jobs'),
      showWarningDot: appState.isPipelineBlocked,
    ),
  ];

  /// The tab the phone's back button returns to from trash, jobs or
  /// settings.
  WorkspaceTab _lastPrimaryTab = WorkspaceTab.media;

  Widget _buildMobileLayout(BuildContext context, AppState appState) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final tab = appState.activeTab;
    final isApple = Theme.of(context).platform == TargetPlatform.iOS;

    const primaryTabs = [
      WorkspaceTab.media,
      WorkspaceTab.posts,
      WorkspaceTab.drafts,
      WorkspaceTab.tags,
    ];
    final isPrimary = primaryTabs.contains(tab);
    if (isPrimary) _lastPrimaryTab = tab;
    void back() => appState.setActiveTab(_lastPrimaryTab);

    final destinations = [
      (LucideIcons.images, l10n.t('common.media_assets'), 0),
      (LucideIcons.layoutGrid, l10n.t('common.post_collections'), 0),
      (LucideIcons.inbox, l10n.t('common.drafts'), appState.draftCount),
      (LucideIcons.tags, l10n.t('common.tags'), 0),
    ];

    Widget icon((IconData, String, int) d) => Badge(
      isLabelVisible: d.$3 > 0,
      label: Text(d.$3 > 99 ? '99+' : '${d.$3}'),
      child: Icon(d.$1, size: isApple ? 23 : 21),
    );

    final selectedIndex = isPrimary ? primaryTabs.indexOf(tab) : 0;
    void onDestination(int index) => appState.setActiveTab(primaryTabs[index]);

    return PopScope(
      canPop: isPrimary,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) back();
      },
      child: Scaffold(
        backgroundColor: cs.surface,
        body: Stack(
          children: [
            Column(
              children: [
                Expanded(
                  child: PageHeaderScope(
                    leading: isPrimary
                        ? _AccountButton(
                            appState: appState,
                            onTap: () =>
                                _showLibrarySwitcherSheet(context, appState),
                          )
                        : BackButton(onPressed: back),
                    caption: isPrimary ? appState.activeLibrary?.name : null,
                    child: _buildActivePage(tab),
                  ),
                ),
                if (appState.isPipelineBlocked &&
                    !appState.blockedBannerDismissed &&
                    tab != WorkspaceTab.jobs)
                  _BlockedProviderBanner(appState: appState),
              ],
            ),
            if (appState.uploadQueue.isNotEmpty && appState.isUploadTrayOpen)
              Positioned(
                left: 12,
                right: 12,
                bottom: 10,
                child: _UploadProgressTracker(appState: appState),
              ),
          ],
        ),
        bottomNavigationBar: !isPrimary
            ? null
            : isApple
            ? _CupertinoStyleTabBar(
                selectedIndex: selectedIndex,
                onSelected: onDestination,
                items: [for (final d in destinations) (icon(d), d.$2)],
              )
            : NavigationBar(
                selectedIndex: selectedIndex,
                onDestinationSelected: onDestination,
                destinations: [
                  for (final d in destinations)
                    NavigationDestination(icon: icon(d), label: d.$2),
                ],
              ),
      ),
    );
  }
}

/// The user's avatar at the start of a phone's header, opening the account
/// menu: libraries, trash, jobs, settings. A dot flags a blocked pipeline,
/// whose page is in that menu.
class _AccountButton extends StatelessWidget {
  final AppState appState;
  final VoidCallback onTap;

  const _AccountButton({required this.appState, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: context.l10n.t('settings.account'),
      onPressed: onTap,
      icon: Badge(
        isLabelVisible: appState.isPipelineBlocked,
        smallSize: 8,
        backgroundColor: AppColors.warning(context),
        child: _UserAvatar(user: appState.currentUser, size: 28),
      ),
    );
  }
}

class _NavItem {
  final WorkspaceTab tab;
  final IconData icon;
  final String label;
  final int badgeCount;
  final bool showWarningDot;

  const _NavItem({
    required this.tab,
    required this.icon,
    required this.label,
    this.badgeCount = 0,
    this.showWarningDot = false,
  });
}

/// The active library and its owner, opening the library switcher.
class _LibrarySwitcherButton extends StatelessWidget {
  final AppState appState;
  final VoidCallback onTap;

  const _LibrarySwitcherButton({required this.appState, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: onTap,
        child: SizedBox(
          height: 36,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Row(
              children: [
                _UserAvatar(user: appState.currentUser, size: 22),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    appState.activeLibrary?.name ??
                        context.l10n.t('common.no_library'),
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w600,
                      color: cs.onSurface,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                Icon(
                  LucideIcons.chevronsUpDown,
                  size: 14,
                  color: cs.onSurfaceVariant,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// iOS-style tab bar: no selection pill, tinted icon and label, translucent
/// background over the content.
class _CupertinoStyleTabBar extends StatelessWidget {
  final int selectedIndex;
  final ValueChanged<int> onSelected;
  final List<(Widget, String)> items;

  const _CupertinoStyleTabBar({
    required this.selectedIndex,
    required this.onSelected,
    required this.items,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final bottomInset = MediaQuery.paddingOf(context).bottom;
    return ClipRect(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
        child: Container(
          padding: EdgeInsets.only(bottom: bottomInset),
          decoration: BoxDecoration(
            color: cs.surfaceContainerLow.withValues(alpha: 0.88),
            border: Border(
              top: BorderSide(color: cs.outlineVariant, width: 0.5),
            ),
          ),
          child: SizedBox(
            height: 50,
            child: Row(
              children: [
                for (var i = 0; i < items.length; i++)
                  Expanded(
                    child: Semantics(
                      selected: i == selectedIndex,
                      button: true,
                      label: items[i].$2,
                      child: GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () => onSelected(i),
                        child: IconTheme.merge(
                          data: IconThemeData(
                            color: i == selectedIndex
                                ? cs.tertiary
                                : cs.onSurfaceVariant,
                          ),
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              items[i].$1,
                              const SizedBox(height: 3),
                              ExcludeSemantics(
                                child: Text(
                                  items[i].$2,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w500,
                                    color: i == selectedIndex
                                        ? cs.tertiary
                                        : cs.onSurfaceVariant,
                                  ),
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
        ),
      ),
    );
  }
}

class _RailNavItem extends StatelessWidget {
  final _NavItem item;
  final bool selected;
  final VoidCallback onTap;

  const _RailNavItem({
    required this.item,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Tooltip(
        message: item.label,
        preferBelow: false,
        child: Material(
          color: selected
              ? AppColors.selectedNavFill(context)
              : Colors.transparent,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(
              color: selected ? cs.outlineVariant : Colors.transparent,
            ),
          ),
          child: InkWell(
            borderRadius: BorderRadius.circular(8),
            onTap: onTap,
            child: SizedBox.square(
              dimension: 38,
              child: Center(
                child: Badge(
                  isLabelVisible: item.badgeCount > 0 || item.showWarningDot,
                  smallSize: 7,
                  backgroundColor: item.showWarningDot
                      ? AppColors.warning(context)
                      : cs.tertiary,
                  child: Icon(
                    item.icon,
                    size: 18,
                    color: selected ? cs.onSurface : cs.onSurfaceVariant,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _UserAvatar extends StatelessWidget {
  final User? user;
  final double size;

  const _UserAvatar({required this.user, required this.size});

  @override
  Widget build(BuildContext context) {
    final name = user?.name.trim() ?? '';
    final initial = name.isNotEmpty ? name[0].toUpperCase() : 'U';
    final imageUrl = user?.image;

    if (imageUrl != null && imageUrl.isNotEmpty) {
      return ClipOval(
        child: Image.network(
          imageUrl,
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => _fallback(context, initial),
        ),
      );
    }
    return _fallback(context, initial);
  }

  Widget _fallback(BuildContext context, String initial) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: cs.secondaryContainer,
        shape: BoxShape.circle,
      ),
      child: Center(
        child: Text(
          initial,
          style: TextStyle(
            fontSize: size * 0.44,
            fontWeight: FontWeight.w700,
            color: cs.onSecondaryContainer,
          ),
        ),
      ),
    );
  }
}

class _SidebarNavItem extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool selected;
  final int badgeCount;
  final bool showWarningDot;
  final VoidCallback onTap;

  const _SidebarNavItem({
    required this.icon,
    required this.label,
    required this.selected,
    required this.onTap,
    this.badgeCount = 0,
    this.showWarningDot = false,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final height = AppLayout.isTouch(context) ? 40.0 : 34.0;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 1),
      child: Material(
        color: selected
            ? AppColors.selectedNavFill(context)
            : Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(8),
          side: BorderSide(
            color: selected ? cs.outlineVariant : Colors.transparent,
          ),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onTap,
          child: SizedBox(
            height: height,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: Row(
                children: [
                  Icon(
                    icon,
                    size: 17,
                    color: selected ? cs.onSurface : cs.onSurfaceVariant,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      label,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: selected
                            ? FontWeight.w600
                            : FontWeight.w500,
                        color: cs.onSurface,
                      ),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  if (showWarningDot)
                    Container(
                      width: 7,
                      height: 7,
                      margin: const EdgeInsets.only(right: 4),
                      decoration: BoxDecoration(
                        color: AppColors.warning(context),
                        shape: BoxShape.circle,
                      ),
                    ),
                  if (badgeCount > 0)
                    CountPill(count: badgeCount, emphasized: selected),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _BlockedProviderBanner extends StatelessWidget {
  final AppState appState;

  const _BlockedProviderBanner({required this.appState});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final warning = AppColors.warning(context);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
      decoration: BoxDecoration(
        color: warning.withValues(alpha: 0.10),
        border: Border.symmetric(
          horizontal: BorderSide(color: warning.withValues(alpha: 0.25)),
        ),
      ),
      child: Row(
        children: [
          Icon(LucideIcons.triangleAlert, size: 15, color: warning),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              l10n.t('jobs.blocked_notice'),
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w500,
                color: warning,
              ),
            ),
          ),
          TextButton(
            onPressed: () => appState.setActiveTab(WorkspaceTab.jobs),
            style: TextButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            child: Text(
              l10n.t('common.jobs'),
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
                color: warning,
                decoration: TextDecoration.underline,
              ),
            ),
          ),
          IconButton(
            onPressed: appState.dismissBlockedBanner,
            icon: Icon(LucideIcons.x, size: 14, color: warning),
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
          ),
        ],
      ),
    );
  }
}

class _UploadProgressTracker extends StatelessWidget {
  final AppState appState;

  const _UploadProgressTracker({required this.appState});

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final items = appState.uploadQueue;
    final active = appState.activeUploadCount;
    final hasFailures = items.any((i) => i.status == UploadTaskStatus.error);

    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 348),
      child: Material(
        elevation: 4,
        color: cs.surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: cs.outlineVariant),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 6, 8),
              child: Row(
                children: [
                  if (active > 0)
                    const SizedBox(
                      width: 15,
                      height: 15,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  else
                    Icon(
                      hasFailures
                          ? LucideIcons.triangleAlert
                          : LucideIcons.circleCheck,
                      size: 16,
                      color: hasFailures
                          ? AppColors.warning(context)
                          : AppColors.success(context),
                    ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      active > 0
                          ? '${l10n.t('draft_box.upload')} ($active)'
                          : l10n.t('draft_box.title'),
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        fontFeatures: const [FontFeature.tabularFigures()],
                        color: cs.onSurface,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: () => appState.setActiveTab(WorkspaceTab.drafts),
                    style: TextButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      minimumSize: Size.zero,
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    child: Text(
                      l10n.t('common.drafts'),
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.info(context),
                      ),
                    ),
                  ),
                  IconButton(
                    onPressed: appState.toggleUploadTrayMinimized,
                    icon: Icon(
                      appState.isUploadTrayMinimized
                          ? LucideIcons.chevronUp
                          : LucideIcons.chevronDown,
                      size: 15,
                      color: cs.onSurfaceVariant,
                    ),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(
                      minWidth: 28,
                      minHeight: 28,
                    ),
                  ),
                  IconButton(
                    onPressed: () {
                      if (active == 0) {
                        appState.clearCompletedUploads();
                      } else {
                        appState.setUploadTrayOpen(false);
                      }
                    },
                    icon: Icon(
                      LucideIcons.x,
                      size: 15,
                      color: cs.onSurfaceVariant,
                    ),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(
                      minWidth: 28,
                      minHeight: 28,
                    ),
                  ),
                ],
              ),
            ),
            if (!appState.isUploadTrayMinimized) ...[
              const Divider(height: 1),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 200),
                child: ListView.separated(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  itemCount: items.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 8),
                  itemBuilder: (ctx, idx) {
                    final item = items[idx];
                    return Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                item.name,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w500,
                                  color: cs.onSurface,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                              const SizedBox(height: 4),
                              if (item.status == UploadTaskStatus.error)
                                Text(
                                  item.error ??
                                      l10n.t('common.operation_failed'),
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: cs.error,
                                  ),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                )
                              else
                                ClipRRect(
                                  borderRadius: BorderRadius.circular(99),
                                  child: LinearProgressIndicator(
                                    value:
                                        item.status == UploadTaskStatus.success
                                        ? 1.0
                                        : item.progress.clamp(0.0, 1.0),
                                    minHeight: 4,
                                    backgroundColor: cs.surfaceContainerHigh,
                                    valueColor: AlwaysStoppedAnimation<Color>(
                                      item.status == UploadTaskStatus.success
                                          ? AppColors.success(ctx)
                                          : AppColors.info(ctx),
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        if (item.status == UploadTaskStatus.error)
                          TextButton(
                            onPressed: () => appState.retryUpload(item.id),
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 6,
                              ),
                              minimumSize: Size.zero,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            child: Text(
                              l10n.t('common.retry'),
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.w600,
                                color: AppColors.info(ctx),
                              ),
                            ),
                          )
                        else if (item.status == UploadTaskStatus.success)
                          Icon(
                            LucideIcons.check,
                            size: 14,
                            color: AppColors.success(ctx),
                          )
                        else
                          Text(
                            '${item.progressPercent}%',
                            style: TextStyle(
                              fontSize: 11,
                              fontFeatures: const [
                                FontFeature.tabularFigures(),
                              ],
                              color: cs.onSurfaceVariant,
                            ),
                          ),
                      ],
                    );
                  },
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
