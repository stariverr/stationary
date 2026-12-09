import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../state/app_state.dart';
import '../theme/app_theme.dart';
import '../widgets/app_toast.dart';
import '../widgets/create_sheets.dart';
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
                  onPressed:
                      submitting ? null : () => Navigator.pop(dialogCtx),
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
                        ListTile(
                          title: Text(l10n.t('common.no_library')),
                        )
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

  Future<void> _showMobileMoreSheet(
    BuildContext context,
    AppState appState,
  ) async {
    final l10n = context.l10n;
    await showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(LucideIcons.plus, size: 18),
              title: Text(l10n.t('post.create_btn')),
              onTap: () {
                Navigator.pop(ctx);
                _openCreatePost(context, appState);
              },
            ),
            ListTile(
              leading: const Icon(LucideIcons.upload, size: 18),
              title: Text(l10n.t('media.create_btn')),
              onTap: () {
                Navigator.pop(ctx);
                _openCreateMedia(context, appState);
              },
            ),
            const Divider(height: 1),
            ListTile(
              leading: const Icon(LucideIcons.trash2, size: 18),
              title: Text(l10n.t('common.trash')),
              onTap: () {
                Navigator.pop(ctx);
                appState.setActiveTab(WorkspaceTab.trash);
              },
            ),
            ListTile(
              leading: Badge(
                isLabelVisible: appState.isPipelineBlocked,
                backgroundColor: AppColors.warning(ctx),
                child: const Icon(LucideIcons.activity, size: 18),
              ),
              title: Text(l10n.t('common.jobs')),
              onTap: () {
                Navigator.pop(ctx);
                appState.setActiveTab(WorkspaceTab.jobs);
              },
            ),
            ListTile(
              leading: const Icon(LucideIcons.settings, size: 18),
              title: Text(l10n.t('common.settings')),
              onTap: () {
                Navigator.pop(ctx);
                appState.openSettings();
              },
            ),
          ],
        ),
      ),
    );
  }

  String _tabTitle(AppLocalizations l10n, WorkspaceTab tab) {
    switch (tab) {
      case WorkspaceTab.media:
        return l10n.t('common.media_assets');
      case WorkspaceTab.posts:
        return l10n.t('common.post_collections');
      case WorkspaceTab.drafts:
        return l10n.t('common.drafts');
      case WorkspaceTab.tags:
        return l10n.t('common.tags');
      case WorkspaceTab.trash:
        return l10n.t('common.trash');
      case WorkspaceTab.jobs:
        return l10n.t('common.jobs');
      case WorkspaceTab.settings:
        return l10n.t('common.settings');
    }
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
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final sidebarWidth = _isSidebarCollapsed
        ? AppLayout.collapsedSidebarWidth
        : AppLayout.sidebarWidth;

    return Scaffold(
      backgroundColor: cs.surface,
      body: Row(
        children: [
          AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            width: sidebarWidth,
            color: cs.surfaceContainerLow,
            child: SafeArea(
              right: false,
              child: ClipRect(
                child: LayoutBuilder(
                  builder: (ctx, constraints) {
                    if (constraints.maxWidth < 180) {
                      return _buildCollapsedRail(ctx, appState, l10n);
                    }
                    return OverflowBox(
                      minWidth: AppLayout.sidebarWidth,
                      maxWidth: AppLayout.sidebarWidth,
                      minHeight: 0,
                      maxHeight: constraints.maxHeight,
                      alignment: Alignment.topLeft,
                      child: _buildExpandedSidebar(ctx, appState, l10n),
                    );
                  },
                ),
              ),
            ),
          ),
          const VerticalDivider(width: 1),
          Expanded(
            child: Stack(
              children: [
                Column(
                  children: [
                    if (appState.isPipelineBlocked &&
                        !appState.blockedBannerDismissed &&
                        appState.activeTab != WorkspaceTab.jobs)
                      _BlockedProviderBanner(appState: appState),
                    Expanded(child: _buildActivePage(appState.activeTab)),
                  ],
                ),
                if (appState.uploadQueue.isNotEmpty &&
                    appState.isUploadTrayOpen)
                  Positioned(
                    right: 18,
                    bottom: 18,
                    child: _UploadProgressTracker(appState: appState),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildExpandedSidebar(
    BuildContext context,
    AppState appState,
    AppLocalizations l10n,
  ) {
    final cs = Theme.of(context).colorScheme;
    final user = appState.currentUser;
    final activeLib = appState.activeLibrary;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Exact 56.0px top header aligned with desktop page headers
        SizedBox(
          height: AppLayout.topBarHeight,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 8, 0),
            child: Row(
              children: [
                Expanded(
                  child: InkWell(
                    borderRadius: BorderRadius.circular(10),
                    onTap: () => _showLibrarySwitcherSheet(context, appState),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 6,
                      ),
                      child: Row(
                        children: [
                          _UserAvatar(user: user, size: 24),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              activeLib?.name ?? l10n.t('common.no_library'),
                              style: TextStyle(
                                fontSize: 13.5,
                                fontWeight: FontWeight.w600,
                                color: cs.onSurface,
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          const SizedBox(width: 4),
                          Icon(
                            LucideIcons.chevronsUpDown,
                            size: 13,
                            color: cs.onSurfaceVariant,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 4),
                IconButton(
                  onPressed: _toggleSidebar,
                  icon: Icon(
                    LucideIcons.panelLeftClose,
                    size: 17,
                    color: cs.onSurfaceVariant,
                  ),
                  tooltip: '⌘B',
                ),
              ],
            ),
          ),
        ),
        const Divider(height: 1),

        // Vertical CTA stack
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 6),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              FilledButton.icon(
                onPressed: () => _openCreatePost(context, appState),
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(38),
                ),
                icon: const Icon(LucideIcons.plus, size: 16),
                label: Text(
                  l10n.t('post.create_btn'),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(height: 6),
              FilledButton.tonalIcon(
                onPressed: () => _openCreateMedia(context, appState),
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(38),
                ),
                icon: const Icon(LucideIcons.upload, size: 15),
                label: Text(
                  l10n.t('media.create_btn'),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
        ),

        // M3 pill-highlighted navigation items
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _SidebarNavItem(
                  icon: LucideIcons.images,
                  label: l10n.t('common.media_assets'),
                  selected: appState.activeTab == WorkspaceTab.media,
                  onTap: () => appState.setActiveTab(WorkspaceTab.media),
                ),
                _SidebarNavItem(
                  icon: LucideIcons.layoutGrid,
                  label: l10n.t('common.post_collections'),
                  selected: appState.activeTab == WorkspaceTab.posts,
                  onTap: () => appState.setActiveTab(WorkspaceTab.posts),
                ),
                _SidebarNavItem(
                  icon: LucideIcons.inbox,
                  label: l10n.t('common.drafts'),
                  badgeCount: appState.draftCount,
                  selected: appState.activeTab == WorkspaceTab.drafts,
                  onTap: () => appState.setActiveTab(WorkspaceTab.drafts),
                ),
                _SidebarNavItem(
                  icon: LucideIcons.tags,
                  label: l10n.t('common.tags'),
                  selected: appState.activeTab == WorkspaceTab.tags,
                  onTap: () => appState.setActiveTab(WorkspaceTab.tags),
                ),
                _SidebarNavItem(
                  icon: LucideIcons.trash2,
                  label: l10n.t('common.trash'),
                  selected: appState.activeTab == WorkspaceTab.trash,
                  onTap: () => appState.setActiveTab(WorkspaceTab.trash),
                ),
                _SidebarNavItem(
                  icon: LucideIcons.activity,
                  label: l10n.t('common.jobs'),
                  showWarningDot: appState.isPipelineBlocked,
                  selected: appState.activeTab == WorkspaceTab.jobs,
                  onTap: () => appState.setActiveTab(WorkspaceTab.jobs),
                ),
              ],
            ),
          ),
        ),

        const Divider(height: 1),
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
          child: _SidebarNavItem(
            icon: LucideIcons.settings,
            label: l10n.t('common.settings'),
            selected: appState.activeTab == WorkspaceTab.settings,
            onTap: () => appState.openSettings(),
          ),
        ),
      ],
    );
  }

  Widget _buildCollapsedRail(
    BuildContext context,
    AppState appState,
    AppLocalizations l10n,
  ) {
    final cs = Theme.of(context).colorScheme;
    const tabs = WorkspaceTab.values;
    final selectedIdx = tabs.indexOf(appState.activeTab);

    return Column(
      children: [
        SizedBox(
          height: AppLayout.topBarHeight,
          child: Center(
            child: IconButton(
              onPressed: _toggleSidebar,
              icon: Icon(
                LucideIcons.panelLeftOpen,
                size: 18,
                color: cs.onSurfaceVariant,
              ),
              tooltip: '⌘B',
            ),
          ),
        ),
        const Divider(height: 1),
        const SizedBox(height: 10),
        Tooltip(
          message:
              appState.activeLibrary?.name ?? l10n.t('common.library_switch'),
          child: InkWell(
            borderRadius: BorderRadius.circular(999),
            onTap: () => _showLibrarySwitcherSheet(context, appState),
            child: _UserAvatar(user: appState.currentUser, size: 32),
          ),
        ),
        const SizedBox(height: 10),
        IconButton.filled(
          onPressed: () => _openCreatePost(context, appState),
          icon: const Icon(LucideIcons.plus, size: 17),
          tooltip: l10n.t('post.create_btn'),
        ),
        const SizedBox(height: 6),
        IconButton.filledTonal(
          onPressed: () => _openCreateMedia(context, appState),
          icon: const Icon(LucideIcons.upload, size: 16),
          tooltip: l10n.t('media.create_btn'),
        ),
        const SizedBox(height: 6),
        Expanded(
          child: LayoutBuilder(
            builder: (ctx, constraints) {
              return SingleChildScrollView(
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: constraints.maxHeight),
                  child: IntrinsicHeight(
                    child: NavigationRail(
                      minWidth: AppLayout.collapsedSidebarWidth,
                      selectedIndex: selectedIdx >= 0 ? selectedIdx : 0,
                      labelType: NavigationRailLabelType.none,
                      onDestinationSelected: (idx) {
                        final target = tabs[idx];
                        if (target == WorkspaceTab.settings) {
                          appState.openSettings();
                        } else {
                          appState.setActiveTab(target);
                        }
                      },
                      destinations: [
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.media_assets'),
                            child: const Icon(LucideIcons.images, size: 19),
                          ),
                          label: Text(l10n.t('common.media_assets')),
                        ),
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.post_collections'),
                            child: const Icon(LucideIcons.layoutGrid, size: 19),
                          ),
                          label: Text(l10n.t('common.post_collections')),
                        ),
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.drafts'),
                            child: Badge.count(
                              count: appState.draftCount,
                              isLabelVisible: appState.draftCount > 0,
                              child: const Icon(LucideIcons.inbox, size: 19),
                            ),
                          ),
                          label: Text(l10n.t('common.drafts')),
                        ),
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.tags'),
                            child: const Icon(LucideIcons.tags, size: 19),
                          ),
                          label: Text(l10n.t('common.tags')),
                        ),
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.trash'),
                            child: const Icon(LucideIcons.trash2, size: 19),
                          ),
                          label: Text(l10n.t('common.trash')),
                        ),
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.jobs'),
                            child: Badge(
                              isLabelVisible: appState.isPipelineBlocked,
                              backgroundColor: AppColors.warning(ctx),
                              child: const Icon(LucideIcons.activity, size: 19),
                            ),
                          ),
                          label: Text(l10n.t('common.jobs')),
                        ),
                        NavigationRailDestination(
                          icon: Tooltip(
                            message: l10n.t('common.settings'),
                            child: const Icon(LucideIcons.settings, size: 19),
                          ),
                          label: Text(l10n.t('common.settings')),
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

  Widget _buildMobileLayout(BuildContext context, AppState appState) {
    final l10n = context.l10n;
    final cs = Theme.of(context).colorScheme;
    final activeLib = appState.activeLibrary;
    final tab = appState.activeTab;

    final int bottomIndex;
    switch (tab) {
      case WorkspaceTab.media:
        bottomIndex = 0;
      case WorkspaceTab.posts:
        bottomIndex = 1;
      case WorkspaceTab.drafts:
        bottomIndex = 2;
      case WorkspaceTab.tags:
        bottomIndex = 3;
      case WorkspaceTab.trash:
      case WorkspaceTab.jobs:
      case WorkspaceTab.settings:
        bottomIndex = 4;
    }

    return Scaffold(
      backgroundColor: cs.surface,
      appBar: AppBar(
        toolbarHeight: AppLayout.mobileTopBarHeight,
        automaticallyImplyLeading: false,
        titleSpacing: 10,
        backgroundColor: cs.surfaceContainerLow,
        bottom: const PreferredSize(
          preferredSize: Size.fromHeight(1),
          child: Divider(height: 1),
        ),
        title: Row(
          children: [
            InkWell(
              borderRadius: BorderRadius.circular(999),
              onTap: () => _showLibrarySwitcherSheet(context, appState),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: cs.surfaceContainer,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _UserAvatar(user: appState.currentUser, size: 18),
                    const SizedBox(width: 6),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 96),
                      child: Text(
                        activeLib?.name ?? l10n.t('common.no_library'),
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: cs.onSurface,
                        ),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    const SizedBox(width: 2),
                    Icon(
                      LucideIcons.chevronDown,
                      size: 13,
                      color: cs.onSurfaceVariant,
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                _tabTitle(l10n, tab),
                style: TextStyle(
                  fontSize: 15.5,
                  fontWeight: FontWeight.w600,
                  color: cs.onSurface,
                ),
                textAlign: TextAlign.center,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
        actions: [
          MenuAnchor(
            menuChildren: [
              MenuItemButton(
                leadingIcon: const Icon(LucideIcons.plus, size: 16),
                onPressed: () => _openCreatePost(context, appState),
                child: Text(l10n.t('post.create_btn')),
              ),
              MenuItemButton(
                leadingIcon: const Icon(LucideIcons.upload, size: 16),
                onPressed: () => _openCreateMedia(context, appState),
                child: Text(l10n.t('media.create_btn')),
              ),
            ],
            builder: (ctx, controller, child) => IconButton(
              onPressed: () {
                if (controller.isOpen) {
                  controller.close();
                } else {
                  controller.open();
                }
              },
              icon: Icon(LucideIcons.plus, size: 20, color: cs.onSurface),
              tooltip: l10n.t('common.create'),
            ),
          ),
          const SizedBox(width: 2),
        ],
      ),
      body: Stack(
        children: [
          Column(
            children: [
              if (appState.isPipelineBlocked &&
                  !appState.blockedBannerDismissed &&
                  tab != WorkspaceTab.jobs)
                _BlockedProviderBanner(appState: appState),
              Expanded(child: _buildActivePage(tab)),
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
      bottomNavigationBar: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Divider(height: 1),
          NavigationBar(
            selectedIndex: bottomIndex,
            onDestinationSelected: (index) {
              switch (index) {
                case 0:
                  appState.setActiveTab(WorkspaceTab.media);
                case 1:
                  appState.setActiveTab(WorkspaceTab.posts);
                case 2:
                  appState.setActiveTab(WorkspaceTab.drafts);
                case 3:
                  appState.setActiveTab(WorkspaceTab.tags);
                case 4:
                  _showMobileMoreSheet(context, appState);
              }
            },
            destinations: [
              NavigationDestination(
                icon: const Icon(LucideIcons.images, size: 19),
                label: l10n.t('common.media_assets'),
              ),
              NavigationDestination(
                icon: const Icon(LucideIcons.layoutGrid, size: 19),
                label: l10n.t('common.post_collections'),
              ),
              NavigationDestination(
                icon: Badge.count(
                  count: appState.draftCount,
                  isLabelVisible: appState.draftCount > 0,
                  child: const Icon(LucideIcons.inbox, size: 19),
                ),
                label: l10n.t('common.drafts'),
              ),
              NavigationDestination(
                icon: const Icon(LucideIcons.tags, size: 19),
                label: l10n.t('common.tags'),
              ),
              NavigationDestination(
                icon: Badge(
                  isLabelVisible: appState.isPipelineBlocked,
                  backgroundColor: AppColors.warning(context),
                  child: const Icon(LucideIcons.ellipsis, size: 19),
                ),
                label: l10n.t('common.more'),
              ),
            ],
          ),
        ],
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
    final fg = selected ? cs.onSurface : cs.onSurfaceVariant;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 1.5),
      child: Material(
        color: selected ? cs.secondaryContainer : Colors.transparent,
        borderRadius: BorderRadius.circular(999),
        child: InkWell(
          borderRadius: BorderRadius.circular(999),
          onTap: onTap,
          child: SizedBox(
            height: 38,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(
                children: [
                  Icon(icon, size: 17, color: fg),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      label,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight:
                            selected ? FontWeight.w600 : FontWeight.w500,
                        color: fg,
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
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 1.5,
                      ),
                      decoration: BoxDecoration(
                        color: selected ? cs.primary : cs.surfaceContainerHigh,
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        badgeCount > 99 ? '99+' : '$badgeCount',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          fontFeatures: const [FontFeature.tabularFigures()],
                          color:
                              selected ? cs.onPrimary : cs.onSurfaceVariant,
                        ),
                      ),
                    ),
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
        border: Border(
          bottom: BorderSide(color: warning.withValues(alpha: 0.25)),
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
