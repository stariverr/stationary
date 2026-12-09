import 'dart:async';
import 'dart:collection';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../l10n/app_localizations.dart';
import '../models.dart';
import '../services/api_service.dart';
import '../theme/app_theme.dart';

/// How the long lists (media, posts, trash) bring in items past the first
/// page: by scrolling on, or one numbered page at a time.
enum ListBrowsing { scroll, pages }

enum UploadTaskStatus { pending, uploading, success, error }

enum WorkspaceTab { media, posts, drafts, tags, trash, jobs, settings }

enum SettingsSection {
  general,
  appearance,
  server,
  account,
  apiKeys,
  library,
  ai,
}

class UploadFileInput {
  final String name;
  final int size;
  final Uint8List? bytes;
  final Stream<List<int>> Function()? streamFactory;

  const UploadFileInput({
    required this.name,
    required this.size,
    this.bytes,
    this.streamFactory,
  });
}

class UploadQueueItem {
  final String id;
  final String libraryId;
  final String name;
  final int size;
  final UploadFileInput input;
  double progress;
  UploadTaskStatus status;
  String? error;
  DraftFileItem? draftFile;

  UploadQueueItem({
    required this.id,
    required this.libraryId,
    required this.name,
    required this.size,
    required this.input,
    this.progress = 0.0,
    this.status = UploadTaskStatus.pending,
    this.error,
    this.draftFile,
  });

  int get progressPercent => (progress * 100).round().clamp(0, 100);
}

class AppState extends ChangeNotifier {
  AppState({ApiService? apiService}) : _api = apiService ?? ApiService();

  final ApiService _api;

  static const int maxConcurrentUploads = 3;
  static const int minBlockedSeconds = 120;
  static const Duration pipelinePollInterval = Duration(seconds: 60);

  static const String _themeModeKey = 'stationary_theme_mode';
  static const String _localeModeKey = 'stationary_locale_mode';
  static const String _postAspectRatioKey = 'stationary_post_aspect_ratio';
  static const String _postColumnsKey = 'stationary_post_columns';
  static const String _postLayoutModeKey = 'stationary_post_layout_mode';
  static const String _mediaDisplayModeKey = 'stationary_media_display_mode';
  static const String _postSortByKey = 'stationary_post_sort_by';
  static const String _postSortOrderKey = 'stationary_post_sort_order';
  static const String _mediaSortByKey = 'stationary_media_sort_by';
  static const String _mediaSortOrderKey = 'stationary_media_sort_order';
  static const String _listBrowsingKey = 'stationary_list_browsing';

  // --- Workspace Navigation & Intents ---
  WorkspaceTab _activeTab = WorkspaceTab.media;
  SettingsSection _activeSettingsSection = SettingsSection.general;
  String? _pendingMediaKeyword;
  String? _pendingAiCoverage;
  String? _pendingPostTagId;
  bool _pendingCreatePost = false;
  bool _pendingCreateMedia = false;
  int _dataVersion = 0;

  WorkspaceTab get activeTab => _activeTab;
  SettingsSection get activeSettingsSection => _activeSettingsSection;
  String? get pendingMediaKeyword => _pendingMediaKeyword;
  String? get pendingAiCoverage => _pendingAiCoverage;
  String? get pendingPostTagId => _pendingPostTagId;
  bool get pendingCreatePost => _pendingCreatePost;
  bool get pendingCreateMedia => _pendingCreateMedia;
  int get dataVersion => _dataVersion;

  void setActiveTab(WorkspaceTab tab) {
    if (_activeTab != tab) {
      _activeTab = tab;
      notifyListeners();
    }
  }

  void openSettings([SettingsSection section = SettingsSection.general]) {
    _activeSettingsSection = section;
    _activeTab = WorkspaceTab.settings;
    notifyListeners();
  }

  void openMediaSearch({String? keyword, String? aiCoverage}) {
    _pendingMediaKeyword = keyword;
    _pendingAiCoverage = aiCoverage;
    _activeTab = WorkspaceTab.media;
    notifyListeners();
  }

  void clearMediaIntents() {
    if (_pendingMediaKeyword != null || _pendingAiCoverage != null) {
      _pendingMediaKeyword = null;
      _pendingAiCoverage = null;
    }
  }

  void openPostsWithTag(String tagId) {
    _pendingPostTagId = tagId;
    _activeTab = WorkspaceTab.posts;
    notifyListeners();
  }

  void clearPostIntents() {
    _pendingPostTagId = null;
  }

  void requestCreatePost() {
    _pendingCreatePost = true;
    _activeTab = WorkspaceTab.posts;
    notifyListeners();
  }

  void requestCreateMedia() {
    _pendingCreateMedia = true;
    _activeTab = WorkspaceTab.media;
    notifyListeners();
  }

  void clearCreateIntents() {
    _pendingCreatePost = false;
    _pendingCreateMedia = false;
  }

  void notifyDataChanged() {
    _dataVersion++;
    notifyListeners();
  }

  // --- Auth & User ---
  bool _isInitializing = true;
  bool _isAuthenticated = false;
  User? _currentUser;

  bool get isInitializing => _isInitializing;
  bool get isAuthenticated => _isAuthenticated;
  User? get currentUser => _currentUser;

  // --- Libraries ---
  List<LibraryItem> _libraries = const [];
  LibraryItem? _activeLibrary;
  bool _librariesLoading = false;
  String? _librariesError;

  List<LibraryItem> get libraries => _libraries;
  LibraryItem? get activeLibrary => _activeLibrary;
  String? get activeLibraryId => _activeLibrary?.id;
  bool get librariesLoading => _librariesLoading;
  String? get librariesError => _librariesError;

  // --- Drafts & Upload Queue ---
  int _draftCount = 0;
  int get draftCount => _draftCount;

  final List<UploadQueueItem> _uploadQueue = [];
  final Map<String, Completer<DraftFileItem>> _uploadCompleters = {};
  int _activeUploads = 0;
  int _uploadIdCounter = 0;
  bool _isUploadTrayOpen = false;
  bool _isUploadTrayMinimized = false;

  UnmodifiableListView<UploadQueueItem> get uploadQueue =>
      UnmodifiableListView(_uploadQueue);
  bool get isUploadTrayOpen => _isUploadTrayOpen;
  bool get isUploadTrayMinimized => _isUploadTrayMinimized;
  int get activeUploadCount => _uploadQueue
      .where(
        (item) =>
            item.status == UploadTaskStatus.pending ||
            item.status == UploadTaskStatus.uploading,
      )
      .length;

  // --- Blocked Pipelines Polling ---
  Timer? _pipelinePollTimer;
  int _blockedSeconds = 0;
  bool _blockedBannerDismissed = false;

  int get blockedSeconds => _blockedSeconds;
  bool get isPipelineBlocked => _blockedSeconds >= minBlockedSeconds;
  bool get blockedBannerDismissed => _blockedBannerDismissed;

  // --- Theme & Locale ---
  AppThemeMode _themeMode = AppThemeMode.system;
  AppLocaleMode _localeMode = AppLocaleMode.system;

  AppThemeMode get themeMode => _themeMode;
  AppLocaleMode get localeMode => _localeMode;

  Brightness resolveBrightness(Brightness platformBrightness) {
    switch (_themeMode) {
      case AppThemeMode.light:
        return Brightness.light;
      case AppThemeMode.dark:
        return Brightness.dark;
      case AppThemeMode.system:
        return platformBrightness;
    }
  }

  Locale? get resolvedLocale {
    switch (_localeMode) {
      case AppLocaleMode.en:
        return const Locale('en');
      case AppLocaleMode.zh:
        return const Locale('zh');
      case AppLocaleMode.system:
        return null;
    }
  }

  // --- Persisted Layout & Sort Preferences ---
  String _postAspectRatio = '3:4';
  int _postColumns = 0; // 0 = auto
  String _postLayoutMode = 'grid'; // 'grid' | 'list'
  String _mediaDisplayMode = 'flat'; // 'flat' | 'stacked'
  String _postSortBy =
      'import_time'; // 'import_time' | 'published_time' | 'rating'
  String _postSortOrder = 'desc'; // 'asc' | 'desc'
  String _mediaSortBy =
      'create_time'; // 'create_time' | 'published_time' | 'rating'
  String _mediaSortOrder = 'desc'; // 'asc' | 'desc'

  String get postAspectRatio => _postAspectRatio;
  int get postColumns => _postColumns;
  String get postLayoutMode => _postLayoutMode;
  String get mediaDisplayMode => _mediaDisplayMode;
  String get postSortBy => _postSortBy;
  String get postSortOrder => _postSortOrder;
  String get mediaSortBy => _mediaSortBy;
  String get mediaSortOrder => _mediaSortOrder;

  ListBrowsing _listBrowsing = ListBrowsing.scroll;
  ListBrowsing get listBrowsing => _listBrowsing;

  Future<void> init() async {
    await _api.init();
    _api.onUnauthorized = handleUnauthorized;
    await _loadPreferences();
    _isAuthenticated = _api.isAuthenticated;
    _isInitializing = false;
    notifyListeners();

    if (_isAuthenticated) {
      await _hydrateSession();
    }
  }

  Future<void> _loadPreferences() async {
    final prefs = await SharedPreferences.getInstance();

    final themeStr = prefs.getString(_themeModeKey);
    _themeMode = AppThemeMode.values.firstWhere(
      (e) => e.name == themeStr,
      orElse: () => AppThemeMode.system,
    );

    final localeStr = prefs.getString(_localeModeKey);
    _localeMode = AppLocaleMode.values.firstWhere(
      (e) => e.name == localeStr,
      orElse: () => AppLocaleMode.system,
    );

    _postAspectRatio = prefs.getString(_postAspectRatioKey) ?? '3:4';
    _postColumns = prefs.getInt(_postColumnsKey) ?? 0;
    _postLayoutMode = prefs.getString(_postLayoutModeKey) ?? 'grid';
    _mediaDisplayMode = prefs.getString(_mediaDisplayModeKey) ?? 'flat';
    _postSortBy = prefs.getString(_postSortByKey) ?? 'import_time';
    _postSortOrder = prefs.getString(_postSortOrderKey) ?? 'desc';
    _mediaSortBy = prefs.getString(_mediaSortByKey) ?? 'create_time';
    _mediaSortOrder = prefs.getString(_mediaSortOrderKey) ?? 'desc';
    final browsingStr = prefs.getString(_listBrowsingKey);
    _listBrowsing = ListBrowsing.values.firstWhere(
      (e) => e.name == browsingStr,
      orElse: () => ListBrowsing.scroll,
    );
  }

  Future<void> onAuthenticated() async {
    _isAuthenticated = _api.isAuthenticated;
    notifyListeners();
    if (_isAuthenticated) {
      await _hydrateSession();
    }
  }

  Future<void> _hydrateSession() async {
    await Future.wait([refreshUser(), loadLibraries()]);
    _startPipelinePolling();
  }

  Future<void> refreshUser() async {
    if (!_isAuthenticated) return;
    try {
      _currentUser = await _api.fetchCurrentUser();
      notifyListeners();
    } catch (_) {}
  }

  Future<void> loadLibraries() async {
    if (!_isAuthenticated) return;
    _librariesLoading = true;
    _librariesError = null;
    notifyListeners();

    try {
      final list = await _api.fetchLibraries();
      _libraries = list;

      final savedId = await _api.getActiveLibraryId();
      LibraryItem? nextActive;
      if (_activeLibrary != null) {
        nextActive = list.where((l) => l.id == _activeLibrary!.id).firstOrNull;
      }
      nextActive ??= savedId != null
          ? list.where((l) => l.id == savedId).firstOrNull
          : null;
      nextActive ??= list.firstOrNull;

      _activeLibrary = nextActive;
      if (nextActive != null) {
        await _api.setActiveLibraryId(nextActive.id);
      }
      _librariesLoading = false;
      notifyListeners();

      if (_activeLibrary != null) {
        await Future.wait([refreshDraftCount(), refreshBlockedPipelines()]);
      } else {
        _draftCount = 0;
        _blockedSeconds = 0;
        notifyListeners();
      }
    } catch (e) {
      _librariesLoading = false;
      _librariesError = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<void> selectLibrary(String libraryId) async {
    final found = _libraries.where((l) => l.id == libraryId).firstOrNull;
    if (found == null) return;
    if (_activeLibrary?.id == found.id) return;

    _activeLibrary = found;
    _draftCount = 0;
    _blockedSeconds = 0;
    _blockedBannerDismissed = false;
    notifyListeners();

    await _api.setActiveLibraryId(found.id);
    await Future.wait([refreshDraftCount(), refreshBlockedPipelines()]);
  }

  Future<LibraryItem> createLibrary(
    String name, {
    String description = '',
    String? aiLanguage,
  }) async {
    final created = await _api.createLibrary(name, description, aiLanguage);
    _libraries = [..._libraries, created];
    _activeLibrary = created;
    _draftCount = 0;
    _blockedSeconds = 0;
    _blockedBannerDismissed = false;
    await _api.setActiveLibraryId(created.id);
    notifyListeners();
    return created;
  }

  Future<LibraryItem> updateLibrary(
    String id, {
    String? name,
    String? description,
  }) async {
    final updated = await _api.updateLibrary(
      id,
      name: name,
      description: description,
    );
    _libraries = _libraries.map((lib) => lib.id == id ? updated : lib).toList();
    if (_activeLibrary?.id == id) {
      _activeLibrary = updated;
    }
    notifyListeners();
    return updated;
  }

  Future<void> deleteLibrary(String id) async {
    await _api.deleteLibrary(id);
    _libraries = _libraries.where((lib) => lib.id != id).toList();
    if (_activeLibrary?.id == id) {
      _activeLibrary = _libraries.firstOrNull;
      if (_activeLibrary != null) {
        await _api.setActiveLibraryId(_activeLibrary!.id);
        await Future.wait([refreshDraftCount(), refreshBlockedPipelines()]);
      } else {
        await _api.clearActiveLibraryId();
        _draftCount = 0;
        _blockedSeconds = 0;
      }
    }
    notifyListeners();
  }

  Future<void> refreshDraftCount() async {
    final libId = _activeLibrary?.id;
    if (!_isAuthenticated || libId == null) {
      if (_draftCount != 0) {
        _draftCount = 0;
        notifyListeners();
      }
      return;
    }
    try {
      final files = await _api.fetchDraftFiles(libId);
      if (_activeLibrary?.id == libId && _draftCount != files.length) {
        _draftCount = files.length;
        notifyListeners();
      }
    } catch (_) {}
  }

  void setDraftCount(int count) {
    if (_draftCount != count) {
      _draftCount = count;
      notifyListeners();
    }
  }

  // --- Concurrent Upload Queue (max 3) ---

  Future<DraftFileItem> enqueueDraftUpload(
    UploadFileInput file, {
    String? libraryId,
  }) async {
    final results = await enqueueDraftUploads([file], libraryId: libraryId);
    return results.first;
  }

  Future<List<DraftFileItem>> enqueueDraftUploads(
    List<UploadFileInput> files, {
    String? libraryId,
  }) {
    final targetLibraryId = libraryId ?? _activeLibrary?.id;
    if (targetLibraryId == null) {
      return Future.error(StateError('No active library selected'));
    }
    if (files.isEmpty) return Future.value(const []);

    final futures = <Future<DraftFileItem>>[];
    for (final file in files) {
      final id = 'upload_${++_uploadIdCounter}';
      final item = UploadQueueItem(
        id: id,
        libraryId: targetLibraryId,
        name: file.name,
        size: file.size,
        input: file,
      );
      final completer = Completer<DraftFileItem>();
      _uploadQueue.add(item);
      _uploadCompleters[id] = completer;
      futures.add(completer.future);
    }

    _isUploadTrayOpen = true;
    notifyListeners();
    _pumpUploadQueue();

    return Future.wait(futures);
  }

  void _pumpUploadQueue() {
    while (_activeUploads < maxConcurrentUploads) {
      final next = _uploadQueue
          .where((item) => item.status == UploadTaskStatus.pending)
          .firstOrNull;
      if (next == null) break;
      _activeUploads++;
      next.status = UploadTaskStatus.uploading;
      notifyListeners();
      unawaited(_runUploadItem(next));
    }
  }

  Future<void> _runUploadItem(UploadQueueItem item) async {
    final completer = _uploadCompleters[item.id];
    try {
      final presign = await _api.presignDraftUpload(item.libraryId, item.name);

      await _api.uploadToPresignedUrl(
        presign.url,
        mimeType: presign.mimeType,
        contentLength: item.size,
        bytes: item.input.bytes,
        stream: item.input.streamFactory?.call(),
        onProgress: (sent, total) {
          final nextProgress = total > 0 ? (sent / total).clamp(0.0, 1.0) : 1.0;
          if ((nextProgress - item.progress).abs() >= 0.01 ||
              nextProgress >= 1.0) {
            item.progress = nextProgress;
            notifyListeners();
          }
        },
      );

      final draftFile = await _api.confirmDraftUpload(
        libraryId: item.libraryId,
        fileId: presign.fileId,
        fileName: item.name,
        path: presign.path,
        bucket: presign.bucket,
        mimeType: presign.mimeType,
        size: item.size,
        uploadToken: presign.uploadToken ?? '',
      );

      item.status = UploadTaskStatus.success;
      item.progress = 1.0;
      item.draftFile = draftFile;
      item.error = null;
      notifyListeners();

      if (completer != null && !completer.isCompleted) {
        completer.complete(draftFile);
      }
      unawaited(refreshDraftCount());
    } catch (e) {
      item.status = UploadTaskStatus.error;
      item.error = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();

      if (completer != null && !completer.isCompleted) {
        completer.completeError(e);
      }
    } finally {
      _uploadCompleters.remove(item.id);
      _activeUploads = (_activeUploads - 1).clamp(0, maxConcurrentUploads);
      _pumpUploadQueue();
    }
  }

  Future<DraftFileItem> retryUpload(String itemId) {
    final item = _uploadQueue.where((e) => e.id == itemId).firstOrNull;
    if (item == null) {
      return Future.error(StateError('Upload item not found'));
    }
    final completer = Completer<DraftFileItem>();
    item.status = UploadTaskStatus.pending;
    item.progress = 0.0;
    item.error = null;
    _uploadCompleters[item.id] = completer;
    notifyListeners();
    _pumpUploadQueue();
    return completer.future;
  }

  void clearCompletedUploads() {
    _uploadQueue.removeWhere(
      (item) =>
          item.status == UploadTaskStatus.success ||
          item.status == UploadTaskStatus.error,
    );
    if (_uploadQueue.isEmpty) {
      _isUploadTrayOpen = false;
    }
    notifyListeners();
  }

  void setUploadTrayOpen(bool open) {
    if (_isUploadTrayOpen != open) {
      _isUploadTrayOpen = open;
      notifyListeners();
    }
  }

  void toggleUploadTrayMinimized() {
    _isUploadTrayMinimized = !_isUploadTrayMinimized;
    notifyListeners();
  }

  // --- Blocked Pipelines Polling ---

  void _startPipelinePolling() {
    _pipelinePollTimer?.cancel();
    _pipelinePollTimer = Timer.periodic(pipelinePollInterval, (_) {
      unawaited(refreshBlockedPipelines());
    });
  }

  void _stopPipelinePolling() {
    _pipelinePollTimer?.cancel();
    _pipelinePollTimer = null;
  }

  Future<void> refreshBlockedPipelines() async {
    final libId = _activeLibrary?.id;
    if (!_isAuthenticated || libId == null) return;
    try {
      final result = await _api.fetchLibraryPipelines(libId);
      if (_activeLibrary?.id != libId) return;
      final nextBlocked = result.maxBlockedSeconds;
      final wasBlocked = isPipelineBlocked;
      _blockedSeconds = nextBlocked;
      if (!isPipelineBlocked && wasBlocked) {
        _blockedBannerDismissed = false;
      }
      notifyListeners();
    } catch (_) {}
  }

  void dismissBlockedBanner() {
    if (!_blockedBannerDismissed) {
      _blockedBannerDismissed = true;
      notifyListeners();
    }
  }

  // --- Theme & Locale Setters ---

  Future<void> setThemeMode(AppThemeMode mode) async {
    if (_themeMode == mode) return;
    _themeMode = mode;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_themeModeKey, mode.name);
  }

  Future<void> setLocaleMode(AppLocaleMode mode) async {
    if (_localeMode == mode) return;
    _localeMode = mode;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_localeModeKey, mode.name);
  }

  // --- Layout & Sort Preference Setters ---

  Future<void> setPostAspectRatio(String value) async {
    if (_postAspectRatio == value) return;
    _postAspectRatio = value;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_postAspectRatioKey, value);
  }

  Future<void> setPostColumns(int value) async {
    if (_postColumns == value) return;
    _postColumns = value;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_postColumnsKey, value);
  }

  Future<void> setPostLayoutMode(String value) async {
    if (_postLayoutMode == value) return;
    _postLayoutMode = value;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_postLayoutModeKey, value);
  }

  Future<void> setListBrowsing(ListBrowsing value) async {
    if (_listBrowsing == value) return;
    _listBrowsing = value;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_listBrowsingKey, value.name);
  }

  Future<void> setMediaDisplayMode(String value) async {
    if (_mediaDisplayMode == value) return;
    _mediaDisplayMode = value;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_mediaDisplayModeKey, value);
  }

  Future<void> setPostSort(String by, String order) async {
    if (_postSortBy == by && _postSortOrder == order) return;
    _postSortBy = by;
    _postSortOrder = order;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_postSortByKey, by);
    await prefs.setString(_postSortOrderKey, order);
  }

  Future<void> setMediaSort(String by, String order) async {
    if (_mediaSortBy == by && _mediaSortOrder == order) return;
    _mediaSortBy = by;
    _mediaSortOrder = order;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_mediaSortByKey, by);
    await prefs.setString(_mediaSortOrderKey, order);
  }

  // --- Sign Out & Unauthorized ---

  Future<void> signOut() async {
    await _api.signOut();
    _resetSessionState();
  }

  void handleUnauthorized() {
    if (!_isAuthenticated) return;
    _resetSessionState();
  }

  void _resetSessionState() {
    _stopPipelinePolling();
    _isAuthenticated = false;
    _currentUser = null;
    _libraries = const [];
    _activeLibrary = null;
    _librariesLoading = false;
    _librariesError = null;
    _draftCount = 0;
    _blockedSeconds = 0;
    _blockedBannerDismissed = false;
    _uploadQueue.clear();
    for (final completer in _uploadCompleters.values) {
      if (!completer.isCompleted) {
        completer.completeError(StateError('Signed out'));
      }
    }
    _uploadCompleters.clear();
    _activeUploads = 0;
    _isUploadTrayOpen = false;
    _activeTab = WorkspaceTab.media;
    _activeSettingsSection = SettingsSection.general;
    _pendingMediaKeyword = null;
    _pendingAiCoverage = null;
    _pendingPostTagId = null;
    _pendingCreatePost = false;
    _pendingCreateMedia = false;
    notifyListeners();
  }

  @override
  void dispose() {
    _stopPipelinePolling();
    if (_api.onUnauthorized == handleUnauthorized) {
      _api.onUnauthorized = null;
    }
    super.dispose();
  }
}

class AppScope extends InheritedNotifier<AppState> {
  const AppScope({super.key, required AppState state, required super.child})
    : super(notifier: state);

  static AppState of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<AppScope>();
    assert(scope != null, 'No AppScope found in widget tree');
    return scope!.notifier!;
  }

  static AppState? maybeOf(BuildContext context) {
    return context.dependOnInheritedWidgetOfExactType<AppScope>()?.notifier;
  }

  static AppState read(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<AppScope>();
    assert(scope != null, 'No AppScope found in widget tree');
    return scope!.notifier!;
  }
}
