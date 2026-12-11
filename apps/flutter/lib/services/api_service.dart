import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import '../models.dart';

class ApiService {
  static final ApiService _instance = ApiService._internal();
  factory ApiService() => _instance;
  ApiService._internal();

  static const String _tokenKey = 'stationary_session_token';
  static const String _activeLibraryKey = 'stationary_active_library_id';
  static const String _serverUrlKey = 'stationary_server_url';

  String? _token;
  String? _customBaseUrl;
  String? _pendingCodeVerifier;

  /// Called when any authenticated endpoint returns HTTP 401.
  VoidCallback? onUnauthorized;

  late final ValueNotifier<String> baseUrlNotifier = ValueNotifier<String>(
    baseUrl,
  );

  String get defaultBaseUrl {
    if (kIsWeb) {
      return Uri.base.origin.contains('localhost')
          ? 'http://localhost:9400'
          : Uri.base.origin;
    }
    if (defaultTargetPlatform == TargetPlatform.android) {
      return 'http://10.0.2.2:9400';
    }
    return 'http://localhost:9400'; // iOS Simulator / macOS desktop / etc.
  }

  String get baseUrl => (_customBaseUrl != null && _customBaseUrl!.isNotEmpty)
      ? _customBaseUrl!
      : defaultBaseUrl;

  bool get isCustomBaseUrl =>
      _customBaseUrl != null && _customBaseUrl!.isNotEmpty;

  static bool _hasScheme(String url) =>
      url.startsWith('http://') || url.startsWith('https://');

  /// True for addresses that only resolve inside a local network, where
  /// self-hosted servers usually run without TLS: loopback, private and
  /// link-local IPs, single-label host names and local-only domains.
  static bool isLocalHost(String host) {
    final h = host.toLowerCase();
    if (h == 'localhost' || !h.contains('.') && !h.contains(':')) return true;
    if (h.endsWith('.localhost') ||
        h.endsWith('.local') ||
        h.endsWith('.lan') ||
        h.endsWith('.home.arpa')) {
      return true;
    }
    if (h.contains(':')) {
      return h == '::1' ||
          h.startsWith('fe80:') ||
          h.startsWith('fc') ||
          h.startsWith('fd');
    }
    final octets = h.split('.').map(int.tryParse).toList();
    if (octets.length != 4 || octets.contains(null)) return false;
    final a = octets[0]!, b = octets[1]!;
    return a == 10 ||
        a == 127 ||
        (a == 172 && b >= 16 && b <= 31) ||
        (a == 192 && b == 168) ||
        (a == 169 && b == 254);
  }

  /// Trims the address and adds a scheme when it has none: `http://` for a
  /// local-network host, `https://` for everything else.
  static String normalizeUrl(String input) {
    var trimmed = input.trim();
    if (trimmed.isEmpty) return '';
    if (!_hasScheme(trimmed)) {
      final host = Uri.tryParse('http://$trimmed')?.host ?? '';
      trimmed = '${isLocalHost(host) ? 'http' : 'https'}://$trimmed';
    }
    while (trimmed.endsWith('/')) {
      trimmed = trimmed.substring(0, trimmed.length - 1);
    }
    return trimmed;
  }

  String resolveUrl(String url) {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return url;
    }
    if (url.startsWith('/')) {
      return '$baseUrl$url';
    }
    return '$baseUrl/$url';
  }

  final http.Client _client = http.Client();

  http.Client get client => _client;

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    _token = prefs.getString(_tokenKey);
    _customBaseUrl = prefs.getString(_serverUrlKey);
    baseUrlNotifier.value = baseUrl;
  }

  Future<void> setBaseUrl(String? url) async {
    final prefs = await SharedPreferences.getInstance();
    if (url == null || url.trim().isEmpty) {
      _customBaseUrl = null;
      await prefs.remove(_serverUrlKey);
    } else {
      final normalized = normalizeUrl(url);
      _customBaseUrl = normalized;
      await prefs.setString(_serverUrlKey, normalized);
    }
    baseUrlNotifier.value = baseUrl;
  }

  Future<void> resetBaseUrl() async {
    await setBaseUrl(null);
  }

  /// Resolves what the user typed to a reachable server address. An address
  /// with a scheme is checked as given. Without one, the scheme
  /// [normalizeUrl] picks is tried first and the other one only when the
  /// server cannot be reached that way (a connection, TLS or timeout error).
  Future<({String url, Duration latency})> resolveServerUrl(
    String input,
  ) async {
    final first = normalizeUrl(input);
    try {
      return (url: first, latency: await _probe(first));
    } on _UnreachableServer catch (e) {
      if (_hasScheme(input.trim())) throw Exception(e.message);
      final second = first.startsWith('https://')
          ? 'http://${first.substring(8)}'
          : 'https://${first.substring(7)}';
      try {
        return (url: second, latency: await _probe(second));
      } on _UnreachableServer {
        throw Exception(e.message);
      }
    }
  }

  Future<Duration> _probe(String url) async {
    final stopwatch = Stopwatch()..start();
    final http.Response response;
    try {
      response = await _client
          .get(Uri.parse(url))
          .timeout(const Duration(seconds: 5));
    } on TimeoutException {
      throw const _UnreachableServer('Connection timed out after 5 seconds');
    } catch (e) {
      throw _UnreachableServer(
        'Cannot connect to server: ${e.toString().replaceAll('Exception: ', '')}',
      );
    }
    if (response.statusCode >= 500) {
      throw Exception('Server returned error status: ${response.statusCode}');
    }
    return stopwatch.elapsed;
  }

  bool get isAuthenticated => _token != null;

  String? get token => _token;

  Future<void> saveToken(String token) async {
    _token = token;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_tokenKey, token);
  }

  Future<void> clearAuth() async {
    _token = null;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    await prefs.remove(_activeLibraryKey);
  }

  Future<String?> getActiveLibraryId() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_activeLibraryKey);
  }

  Future<void> setActiveLibraryId(String libraryId) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_activeLibraryKey, libraryId);
  }

  Future<void> clearActiveLibraryId() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_activeLibraryKey);
  }

  Map<String, String> get _headers {
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (_token != null) {
      headers['Authorization'] = 'Bearer $_token';
    }
    return headers;
  }

  Map<String, String> get authHeaders => _token != null
      ? <String, String>{'Authorization': 'Bearer $_token'}
      : const <String, String>{};

  // --- Auth API (/api/auth/*) ---

  String _beginPkceChallenge() {
    final random = Random.secure();
    final verifier = _base64UrlNoPadding(
      List<int>.generate(32, (_) => random.nextInt(256)),
    );
    _pendingCodeVerifier = verifier;
    return _base64UrlNoPadding(sha256.convert(ascii.encode(verifier)).bytes);
  }

  /// Starts a social sign-in with PKCE (RFC 7636): keeps a fresh code verifier
  /// in memory and returns the sign-in URL carrying its S256 challenge.
  Uri socialLoginUrl(String provider, {bool switchAccount = false}) {
    final challenge = _beginPkceChallenge();
    return Uri.parse('$baseUrl/api/auth/login/social/$provider').replace(
      queryParameters: {
        'code_challenge': challenge,
        if (switchAccount) 'switch_account': '1',
      },
    );
  }

  /// Starts a Web login/registration flow (with Turnstile captcha and email OTP)
  /// backed by the same PKCE one-time code handoff.
  Uri webLoginUrl({
    String? email,
    bool register = false,
  }) {
    final challenge = _beginPkceChallenge();
    final callbackPath =
        '/api/auth/mobile-callback?code_challenge=$challenge';
    final path = register ? '/register' : '/login';
    final trimmedEmail = email?.trim();
    return Uri.parse('$baseUrl$path').replace(
      queryParameters: {
        'redirect': callbackPath,
        if (trimmedEmail != null && trimmedEmail.isNotEmpty)
          'email': trimmedEmail,
      },
    );
  }

  /// Exchanges the one-time code from the `stationary://auth` deep link,
  /// together with the pending code verifier, for the session token.
  Future<void> completeSocialLogin(String code) async {
    final verifier = _pendingCodeVerifier;
    _pendingCodeVerifier = null;
    if (verifier == null) {
      throw Exception('No social sign-in is in progress.');
    }
    final response = await _client.post(
      Uri.parse('$baseUrl/api/auth/mobile-token'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'code': code, 'code_verifier': verifier}),
    );

    if (response.statusCode == 200) {
      final json = jsonDecode(response.body) as Map<String, dynamic>;
      await saveToken(json['data']['token'] as String);
    } else {
      _parseAndThrowAuthError(response);
    }
  }

  static String _base64UrlNoPadding(List<int> bytes) =>
      base64UrlEncode(bytes).replaceAll('=', '');

  Future<void> signOut() async {
    try {
      await _client.post(
        Uri.parse('$baseUrl/api/auth/sign-out'),
        headers: _headers,
        body: jsonEncode({}),
      );
    } catch (_) {
      // Clear local auth even when server session has already expired.
    } finally {
      await clearAuth();
    }
  }

  Never _parseAndThrowAuthError(http.Response response) {
    try {
      final json = jsonDecode(response.body) as Map<String, dynamic>;
      throw Exception(
        json['message'] ??
            json['error']?['message'] ??
            'Authentication failed (${response.statusCode})',
      );
    } catch (e) {
      if (e is Exception) rethrow;
      throw Exception('Request failed with status code ${response.statusCode}');
    }
  }

  // --- User & API Tokens (/api/internal/user/*) ---

  Future<User> fetchCurrentUser() async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/user'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return User.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<List<ApiToken>> fetchApiTokens() async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/user/tokens'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map((t) => ApiToken.fromJson(Map<String, dynamic>.from(t as Map)))
        .toList();
  }

  Future<ApiToken> createApiToken({
    required String name,
    String? libraryId,
    int? expiresInSeconds,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/user/tokens'),
      headers: _headers,
      body: jsonEncode({
        'name': name,
        'library_id': libraryId,
        'expires_in_seconds': expiresInSeconds,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return ApiToken.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> revokeApiToken(String tokenId) async {
    final response = await _client.delete(
      Uri.parse('$baseUrl/api/internal/user/tokens/$tokenId'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  // --- Library API (/api/internal/library/*) ---

  Future<List<LibraryItem>> fetchLibraries({
    int page = 1,
    int count = 50,
    String? keyword,
  }) async {
    final uri = Uri.parse('$baseUrl/api/internal/library/list').replace(
      queryParameters: {
        'page': page.toString(),
        'count': count.toString(),
        if (keyword != null && keyword.isNotEmpty) 'keyword': keyword,
      },
    );
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final list = json['data']['list'] as List? ?? [];
    return list
        .map((l) => LibraryItem.fromJson(Map<String, dynamic>.from(l as Map)))
        .toList();
  }

  Future<LibraryItem> createLibrary(
    String name, [
    String description = '',
    String? aiLanguage,
  ]) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/library/create'),
      headers: _headers,
      body: jsonEncode({
        'name': name,
        'description': description,
        if (aiLanguage != null && aiLanguage.isNotEmpty)
          'ai_language': aiLanguage,
      }),
    );

    final json = _handleEnvelopeResponse(response);
    return LibraryItem.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<LibraryItem> updateLibrary(
    String id, {
    String? name,
    String? description,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/library/update'),
      headers: _headers,
      body: jsonEncode({'id': id, 'name': ?name, 'description': ?description}),
    );
    final json = _handleEnvelopeResponse(response);
    return LibraryItem.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> deleteLibrary(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/library/delete/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<Map<String, int>> moveLibraryItems({
    required String targetLibraryId,
    List<String> postIds = const [],
    List<String> mediaIds = const [],
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/library/move-items'),
      headers: _headers,
      body: jsonEncode({
        'target_library_id': targetLibraryId,
        'post_ids': postIds,
        'media_ids': mediaIds,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    final data = Map<String, dynamic>.from(json['data'] as Map);
    return {
      'posts': (data['posts'] as num?)?.toInt() ?? 0,
      'media': (data['media'] as num?)?.toInt() ?? 0,
      'post_media': (data['post_media'] as num?)?.toInt() ?? 0,
    };
  }

  Future<void> triggerLibraryPreviewJobs(
    String libraryId, {
    bool force = false,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/library/$libraryId/preview-jobs'),
      headers: _headers,
      body: jsonEncode({'force': force}),
    );
    _handleEnvelopeResponse(response);
  }

  // --- Post API (/api/internal/post/*) ---

  Future<PostListResult> fetchPosts(
    String libraryId, {
    String? keyword,
    String? source,
    String? sortBy,
    String? sortOrder,
    int page = 1,
    int count = 20,
    List<String>? authorIds,
    List<String>? tagIds,
    String? mediaType,
    String? syncStatus,
    int? minRating,
  }) async {
    final queryParams = <String, String>{
      'library_id': libraryId,
      'page': page.toString(),
      'count': count.toString(),
      if (keyword != null && keyword.isNotEmpty) 'keyword': keyword,
      if (source != null && source.isNotEmpty) 'source': source,
      if (sortBy != null && sortBy.isNotEmpty) 'sort_by': sortBy,
      if (sortOrder != null && sortOrder.isNotEmpty) 'sort_order': sortOrder,
      if (authorIds != null && authorIds.isNotEmpty)
        'author_ids': authorIds.join(','),
      if (tagIds != null && tagIds.isNotEmpty) 'tag_ids': tagIds.join(','),
      if (mediaType != null && mediaType.isNotEmpty) 'media_type': mediaType,
      if (syncStatus != null && syncStatus.isNotEmpty)
        'sync_status': syncStatus,
      if (minRating != null && minRating > 0)
        'min_rating': minRating.toString(),
    };
    final uri = Uri.parse(
      '$baseUrl/api/internal/post/list',
    ).replace(queryParameters: queryParams);

    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);

    final total = (json['data']['total'] as num?)?.toInt() ?? 0;
    final list = json['data']['list'] as List? ?? [];

    final posts = list
        .map((p) => PostListItem.fromJson(Map<String, dynamic>.from(p as Map)))
        .toList();

    return PostListResult(posts: posts, total: total);
  }

  Future<List<Author>> fetchAuthors(
    String libraryId, {
    String? keyword,
    String? platform,
    List<String>? authorIds,
  }) async {
    final uri = Uri.parse('$baseUrl/api/internal/post/authors').replace(
      queryParameters: {
        'library_id': libraryId,
        if (keyword != null && keyword.isNotEmpty) 'keyword': keyword,
        if (platform != null && platform.isNotEmpty) 'platform': platform,
        if (authorIds != null && authorIds.isNotEmpty)
          'author_ids': authorIds.join(','),
      },
    );

    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map((a) => Author.fromJson(Map<String, dynamic>.from(a as Map)))
        .toList();
  }

  Future<Post> fetchPostDetail(String postId) async {
    final detailFuture = _client.get(
      Uri.parse('$baseUrl/api/internal/post/detail/$postId'),
      headers: _headers,
    );
    final mediaFuture = _client.get(
      Uri.parse('$baseUrl/api/internal/post/$postId/media?page=1&limit=100'),
      headers: _headers,
    );

    final results = await Future.wait([detailFuture, mediaFuture]);
    final response = results[0];
    final mediaResponse = results[1];

    final json = _handleEnvelopeResponse(response);
    final postJson = Map<String, dynamic>.from(json['data'] as Map);

    try {
      if (mediaResponse.statusCode >= 200 && mediaResponse.statusCode < 300) {
        final mediaJson = _handleEnvelopeResponse(mediaResponse);
        final mediaData = mediaJson['data'];
        if (mediaData is Map && mediaData['list'] is List) {
          postJson['media'] = mediaData['list'];
        }
      }
    } catch (_) {}

    return Post.fromJson(postJson);
  }

  /// The posts this post depends on (quotes, root, parents) and its
  /// same-author thread, with their full text.
  Future<PostContext> fetchPostContext(String postId) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/post/$postId/context'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return PostContext.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  /// One page of the other saved replies in the post's conversation, oldest
  /// first; for a root, the replies saved under it.
  Future<PostConversationRepliesPage> fetchConversationReplies(
    String postId, {
    required int page,
    required int pageSize,
  }) async {
    final response = await _client.get(
      Uri.parse(
        '$baseUrl/api/internal/post/$postId/conversation-replies',
      ).replace(queryParameters: {'page': '$page', 'page_size': '$pageSize'}),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return PostConversationRepliesPage.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  /// One page of the whole conversation below the post, a page of branches
  /// at a time; empty for a post that is not a root.
  Future<PostConversationPage> fetchConversation(
    String postId, {
    required int page,
    required int pageSize,
  }) async {
    final response = await _client.get(
      Uri.parse(
        '$baseUrl/api/internal/post/$postId/conversation',
      ).replace(queryParameters: {'page': '$page', 'page_size': '$pageSize'}),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return PostConversationPage.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<PostMediaPageResult> fetchPostMediaPage(
    String postId, {
    int page = 1,
    int limit = 50,
    String? keyword,
    String? type,
  }) async {
    final uri = Uri.parse('$baseUrl/api/internal/post/$postId/media').replace(
      queryParameters: {
        'page': page.toString(),
        'limit': limit.toString(),
        if (keyword != null && keyword.isNotEmpty) 'keyword': keyword,
        if (type != null && type.isNotEmpty) 'type': type,
      },
    );
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    return PostMediaPageResult.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<List<Media>> fetchPostMedia(
    String postId, {
    int page = 1,
    int limit = 50,
    String? keyword,
    String? type,
  }) async {
    final result = await fetchPostMediaPage(
      postId,
      page: page,
      limit: limit,
      keyword: keyword,
      type: type,
    );
    return result.list;
  }

  Future<String> createPost({
    required String libraryId,
    required String title,
    String description = '',
    List<String> tagIds = const [],
    List<String> existingMediaIds = const [],
    List<MediaDraftPayload> draftMedia = const [],
    List<Map<String, dynamic>>? mediaItems,
  }) async {
    final items =
        mediaItems ??
        [
          for (final id in existingMediaIds)
            {'kind': 'existing', 'media_id': id},
          for (final draft in draftMedia)
            {'kind': 'draft', 'draft': draft.toJson()},
        ];
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/create'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        'title': title,
        'description': description,
        'tag_ids': tagIds,
        if (items.isNotEmpty) 'media_items': items,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return json['data']['post_id'] as String;
  }

  Future<void> updatePostInfo(
    String id, {
    String? title,
    String? description,
    String? publishedTime,
    bool clearPublishedTime = false,
    String? url,
    bool clearUrl = false,
  }) async {
    final body = <String, dynamic>{
      'title': ?title,
      'description': ?description,
      if (clearPublishedTime)
        'published_time': null
      else
        'published_time': ?publishedTime,
      if (clearUrl) 'url': null else 'url': ?url,
    };
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/update-info/$id'),
      headers: _headers,
      body: jsonEncode(body),
    );
    _handleEnvelopeResponse(response);
  }

  Future<List<String>> replacePostTags(String id, List<String> tagIds) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/$id/tags/replace'),
      headers: _headers,
      body: jsonEncode({'tag_ids': tagIds}),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['tag_ids'] as List? ?? [])
        .map((e) => e.toString())
        .toList();
  }

  Future<int?> setPostRating(String id, int value) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/$id/rating'),
      headers: _headers,
      body: jsonEncode({'value': value}),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['rating'] as num?)?.toInt();
  }

  Future<int?> deletePostRating(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/$id/rating/delete'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['rating'] as num?)?.toInt();
  }

  Future<void> trashPost(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/trash/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> restorePost(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/restore/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> deletePost(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/delete/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<Map<String, dynamic>> bindPostMedia(
    String postId,
    List<String> mediaIds,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/$postId/bind_media'),
      headers: _headers,
      body: jsonEncode({'media_ids': mediaIds}),
    );
    final json = _handleEnvelopeResponse(response);
    return Map<String, dynamic>.from(json['data'] as Map);
  }

  Future<void> reorderPostMedia(String postId, List<String> mediaIds) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/$postId/media/reorder'),
      headers: _headers,
      body: jsonEncode({'media_ids': mediaIds}),
    );
    _handleEnvelopeResponse(response);
  }

  Future<int> removePostMedia(String postId, String mediaId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/post/$postId/media/$mediaId/remove'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['remaining'] as num?)?.toInt() ?? 0;
  }

  // --- Media API (/api/internal/media/* & /api/internal/search) ---

  Future<MediaListResult> fetchMediaList(
    String libraryId, {
    int page = 1,
    int count = 20,
    String? keyword,
    String? source,
    String? sortBy,
    String? sortOrder,
    String? type,
    String displayMode = 'flat',
    bool? hasNoPost,
    String? aiCoverage,
    String? syncStatus,
    int? minRating,
  }) async {
    final queryParams = <String, String>{
      'library_id': libraryId,
      'page': page.toString(),
      'count': count.toString(),
      'display_mode': displayMode,
      if (keyword != null && keyword.isNotEmpty) 'keyword': keyword,
      if (source != null && source.isNotEmpty) 'source': source,
      if (sortBy != null && sortBy.isNotEmpty) 'sort_by': sortBy,
      if (sortOrder != null && sortOrder.isNotEmpty) 'sort_order': sortOrder,
      if (type != null && type.isNotEmpty) 'type': type,
      if (hasNoPost == true) 'has_no_post': 'true',
      if (aiCoverage != null && aiCoverage.isNotEmpty)
        'ai_coverage': aiCoverage,
      if (syncStatus != null && syncStatus.isNotEmpty)
        'sync_status': syncStatus,
      if (minRating != null && minRating > 0)
        'min_rating': minRating.toString(),
    };
    final uri = Uri.parse(
      '$baseUrl/api/internal/media/list',
    ).replace(queryParameters: queryParams);
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final data = Map<String, dynamic>.from(json['data'] as Map);
    final rawList = data['list'] as List? ?? [];
    return MediaListResult(
      list: rawList
          .map(
            (m) => MediaListItem.fromJson(Map<String, dynamic>.from(m as Map)),
          )
          .toList(),
      total: (data['total'] as num?)?.toInt() ?? 0,
    );
  }

  Future<MediaListResult> searchMedia(
    String libraryId, {
    required String keyword,
    String? source,
    String? mediaType,
    int page = 1,
    int count = 20,
  }) async {
    final uri = Uri.parse('$baseUrl/api/internal/search').replace(
      queryParameters: {
        'library_id': libraryId,
        'keyword': keyword,
        'page': page.toString(),
        'count': count.toString(),
        if (source != null && source.isNotEmpty) 'source': source,
        if (mediaType != null && mediaType.isNotEmpty) 'media_type': mediaType,
      },
    );
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final data = Map<String, dynamic>.from(json['data'] as Map);
    final rawList = data['list'] as List? ?? [];
    final rawDegraded = data['degraded'] as List? ?? [];
    return MediaListResult(
      list: rawList
          .map(
            (m) => MediaListItem.fromJson(
              Map<String, dynamic>.from(m as Map),
              fallbackSource: source,
            ),
          )
          .toList(),
      total: (data['total'] as num?)?.toInt() ?? 0,
      degraded: rawDegraded
          .map(
            (d) =>
                SearchDegradation.fromJson(Map<String, dynamic>.from(d as Map)),
          )
          .toList(),
    );
  }

  Future<Media> fetchMediaDetail(String id) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/media/detail/$id'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return Media.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> updateMediaInfo(
    String id, {
    String? title,
    String? description,
    String? publishedTime,
    bool clearPublishedTime = false,
  }) async {
    final body = <String, dynamic>{
      'title': ?title,
      'description': ?description,
      if (clearPublishedTime)
        'published_time': null
      else
        'published_time': ?publishedTime,
    };
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/update-info/$id'),
      headers: _headers,
      body: jsonEncode(body),
    );
    _handleEnvelopeResponse(response);
  }

  Future<List<String>> replaceMediaTags(String id, List<String> tags) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$id/tags/replace'),
      headers: _headers,
      body: jsonEncode({'tags': tags}),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['tag_ids'] as List? ?? [])
        .map((e) => e.toString())
        .toList();
  }

  Future<int?> setMediaRating(String id, int value) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$id/rating'),
      headers: _headers,
      body: jsonEncode({'value': value}),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['rating'] as num?)?.toInt();
  }

  Future<int?> deleteMediaRating(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$id/rating/delete'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['rating'] as num?)?.toInt();
  }

  Future<void> trashMedia(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/trash/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> restoreMedia(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/restore/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> deleteMedia(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/delete/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> regenerateMediaPreviews(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$id/regenerate-previews'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<int> batchRegeneratePreviews({
    required String libraryId,
    List<String>? mediaIds,
    List<String>? postIds,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/regenerate-previews'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        if (mediaIds != null && mediaIds.isNotEmpty) 'media_ids': mediaIds,
        if (postIds != null && postIds.isNotEmpty) 'post_ids': postIds,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['queued_media_count'] as num?)?.toInt() ?? 0;
  }

  Future<String> getOriginalDownloadUrl(
    String mediaId,
    String originalId,
  ) async {
    final response = await _client.get(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/originals/$originalId/download-url',
      ),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return json['data']['url'] as String;
  }

  Future<String> addMediaOriginal(
    String mediaId,
    String draftFileId, {
    String? replaces,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/originals'),
      headers: _headers,
      body: jsonEncode({'draft_file_id': draftFileId, 'replaces': ?replaces}),
    );
    final json = _handleEnvelopeResponse(response);
    return json['data']['id'] as String;
  }

  Future<void> deleteMediaOriginal(String mediaId, String originalId) async {
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/originals/$originalId/delete',
      ),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> retryMediaOriginal(String mediaId, String originalId) async {
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/originals/$originalId/retry',
      ),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> changeMediaType(
    String mediaId,
    String type, {
    List<String> deleteOriginalIds = const [],
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/type'),
      headers: _headers,
      body: jsonEncode({
        'type': type,
        'delete_original_ids': deleteOriginalIds,
      }),
    );
    _handleEnvelopeResponse(response);
  }

  Future<String> addMediaCaption(
    String mediaId,
    String draftFileId, {
    String? language,
    String? label,
    bool? isDefault,
    String? replaces,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/captions'),
      headers: _headers,
      body: jsonEncode({
        'draft_file_id': draftFileId,
        'language': ?language,
        'label': ?label,
        'is_default': ?isDefault,
        'replaces': ?replaces,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return json['data']['id'] as String;
  }

  Future<void> updateMediaCaption(
    String mediaId,
    String captionId, {
    String? language,
    bool clearLanguage = false,
    String? label,
    bool clearLabel = false,
    bool? isDefault,
  }) async {
    final body = <String, dynamic>{
      if (clearLanguage) 'language': null else 'language': ?language,
      if (clearLabel) 'label': null else 'label': ?label,
      'is_default': ?isDefault,
    };
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/captions/$captionId/update',
      ),
      headers: _headers,
      body: jsonEncode(body),
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> deleteMediaCaption(String mediaId, String captionId) async {
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/captions/$captionId/delete',
      ),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> retryMediaCaption(String mediaId, String captionId) async {
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/captions/$captionId/retry',
      ),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> updateAudioTrack(
    String mediaId,
    String streamId, {
    String? language,
    bool clearLanguage = false,
    String? label,
    bool clearLabel = false,
    bool? isDefault,
  }) async {
    final body = <String, dynamic>{
      if (clearLanguage) 'language': null else 'language': ?language,
      if (clearLabel) 'label': null else 'label': ?label,
      'is_default': ?isDefault,
    };
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/media/$mediaId/audio-tracks/$streamId/update',
      ),
      headers: _headers,
      body: jsonEncode(body),
    );
    _handleEnvelopeResponse(response);
  }

  Future<PresignDraftResult> presignMediaCoverUpload(
    String mediaId,
    String fileName,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/cover/presign-upload'),
      headers: _headers,
      body: jsonEncode({'fileName': fileName}),
    );
    final json = _handleEnvelopeResponse(response);
    return PresignDraftResult.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<MediaCover?> setMediaCover(
    String mediaId, {
    required String fileId,
    required String path,
    required String bucket,
    required String mimeType,
    required String extension,
    required int size,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/cover'),
      headers: _headers,
      body: jsonEncode({
        'file': {
          'file_id': fileId,
          'path': path,
          'bucket': bucket,
          'mime_type': mimeType,
          'extension': extension,
          'size': size,
        },
      }),
    );
    final json = _handleEnvelopeResponse(response);
    final coverJson = json['data']['cover'];
    if (coverJson is Map) {
      return MediaCover.fromJson(Map<String, dynamic>.from(coverJson));
    }
    return null;
  }

  Future<void> deleteMediaCover(String mediaId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/cover/delete'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> retryMediaCover(String mediaId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/media/$mediaId/cover/retry'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  // --- Notes API (/api/internal/{post|media}/:id/notes) ---

  Future<List<NoteItem>> fetchNotes(String targetType, String targetId) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/$targetType/$targetId/notes'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data']['list'] as List? ?? [];
    return list
        .map((n) => NoteItem.fromJson(Map<String, dynamic>.from(n as Map)))
        .toList();
  }

  Future<NoteItem> createNote(
    String targetType,
    String targetId,
    String body,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/$targetType/$targetId/notes'),
      headers: _headers,
      body: jsonEncode({'body': body}),
    );
    final json = _handleEnvelopeResponse(response);
    return NoteItem.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<NoteItem> updateNote(
    String targetType,
    String targetId,
    String noteId,
    String body,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/$targetType/$targetId/notes/$noteId'),
      headers: _headers,
      body: jsonEncode({'body': body}),
    );
    final json = _handleEnvelopeResponse(response);
    return NoteItem.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> deleteNote(
    String targetType,
    String targetId,
    String noteId,
  ) async {
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/$targetType/$targetId/notes/$noteId/delete',
      ),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  // --- Task Sync Retry (/api/internal/task/retry-sync) ---

  Future<int> retrySync({List<String>? postIds, List<String>? mediaIds}) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/task/retry-sync'),
      headers: _headers,
      body: jsonEncode({
        if (postIds != null && postIds.isNotEmpty) 'post_ids': postIds,
        if (mediaIds != null && mediaIds.isNotEmpty) 'media_ids': mediaIds,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['retriedCount'] as num?)?.toInt() ?? 0;
  }

  // --- Draft Import API (/api/internal/import/draft/*) ---

  Future<List<DraftFileItem>> fetchDraftFiles(String libraryId) async {
    final uri = Uri.parse(
      '$baseUrl/api/internal/import/draft/files',
    ).replace(queryParameters: {'library_id': libraryId});
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map((f) => DraftFileItem.fromJson(Map<String, dynamic>.from(f as Map)))
        .toList();
  }

  Future<PresignDraftResult> presignDraftUpload(
    String libraryId,
    String fileName,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/import/draft/presign'),
      headers: _headers,
      body: jsonEncode({'library_id': libraryId, 'fileName': fileName}),
    );
    final json = _handleEnvelopeResponse(response);
    return PresignDraftResult.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<DraftFileItem> confirmDraftUpload({
    required String libraryId,
    required String fileId,
    required String fileName,
    required String path,
    required String bucket,
    required String mimeType,
    required int size,
    required String uploadToken,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/import/draft/confirm'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        'file_id': fileId,
        'fileName': fileName,
        'path': path,
        'bucket': bucket,
        'mime_type': mimeType,
        'size': size,
        'upload_token': uploadToken,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return DraftFileItem.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<void> deleteDraftFile(String draftFileId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/import/draft/files/$draftFileId/delete'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<List<String>> commitMediaDrafts(
    String libraryId,
    List<MediaDraftPayload> mediaDrafts,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/import/draft/commit-media'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        'media_drafts': mediaDrafts.map((d) => d.toJson()).toList(),
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['media_ids'] as List? ?? [])
        .map((e) => e.toString())
        .toList();
  }

  /// Binary PUT directly to an S3 presigned URL with byte progress reporting.
  Future<void> uploadToPresignedUrl(
    String url, {
    required String mimeType,
    required int contentLength,
    Uint8List? bytes,
    Stream<List<int>>? stream,
    void Function(int sent, int total)? onProgress,
  }) async {
    if (bytes == null && stream == null) {
      throw ArgumentError('Either bytes or stream must be provided');
    }
    final request = http.StreamedRequest('PUT', Uri.parse(url));
    request.headers['Content-Type'] = mimeType;
    request.contentLength = contentLength;

    final responseFuture = _client.send(request);
    var sent = 0;
    try {
      if (bytes != null) {
        const chunkSize = 64 * 1024;
        for (var offset = 0; offset < bytes.length; offset += chunkSize) {
          final end = (offset + chunkSize < bytes.length)
              ? offset + chunkSize
              : bytes.length;
          request.sink.add(bytes.sublist(offset, end));
          sent = end;
          onProgress?.call(sent, contentLength);
          await Future<void>.delayed(Duration.zero);
        }
        if (bytes.isEmpty) {
          onProgress?.call(0, 0);
        }
      } else if (stream != null) {
        await for (final chunk in stream) {
          request.sink.add(chunk);
          sent += chunk.length;
          onProgress?.call(sent, contentLength);
        }
      }
      await request.sink.close();
    } catch (e) {
      request.sink.addError(e);
      await request.sink.close();
      rethrow;
    }

    final streamedResponse = await responseFuture;
    final response = await http.Response.fromStream(streamedResponse);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('S3 upload failed with status ${response.statusCode}');
    }
  }

  // --- Tag API (/api/internal/tag/*) ---

  Future<List<TagItem>> fetchTags(String libraryId) async {
    final uri = Uri.parse(
      '$baseUrl/api/internal/tag/list',
    ).replace(queryParameters: {'library_id': libraryId});

    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map((t) => TagItem.fromJson(Map<String, dynamic>.from(t as Map)))
        .toList();
  }

  Future<TagItem> createTag(
    String libraryId, {
    required String name,
    String? color,
    List<String>? aliases,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/tag/create'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        'name': name,
        if (color != null && color.isNotEmpty) 'color': color,
        'aliases': ?aliases,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return TagItem.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<TagItem> updateTag(
    String id, {
    String? name,
    String? color,
    bool clearColor = false,
    String? status,
    List<String>? aliases,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/tag/update'),
      headers: _headers,
      body: jsonEncode({
        'id': id,
        'name': ?name,
        if (clearColor) 'color': null else 'color': ?color,
        'status': ?status,
        'aliases': ?aliases,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return TagItem.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> deleteTag(String tagId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/tag/delete/$tagId'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> mergeTags(
    String libraryId, {
    required String sourceTagId,
    required String targetTagId,
    required bool retainAsAlias,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/tag/merge'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        'source_tag_id': sourceTagId,
        'target_tag_id': targetTagId,
        'retain_as_alias': retainAsAlias,
      }),
    );
    _handleEnvelopeResponse(response);
  }

  // --- Trash API (/api/internal/trash/*) ---

  Future<TrashListResult> fetchTrash(
    String libraryId, {
    String type = 'all',
    String? keyword,
    int page = 1,
    int count = 20,
    String sortBy = 'recycle_time',
    String sortOrder = 'desc',
  }) async {
    final uri = Uri.parse('$baseUrl/api/internal/trash/list').replace(
      queryParameters: {
        'library_id': libraryId,
        'type': type,
        'page': page.toString(),
        'count': count.toString(),
        'sort_by': sortBy,
        'sort_order': sortOrder,
        if (keyword != null && keyword.isNotEmpty) 'keyword': keyword,
      },
    );
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    return TrashListResult.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<void> restoreTrashItems(
    String libraryId, {
    List<String> postIds = const [],
    List<String> mediaIds = const [],
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/trash/restore'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        if (postIds.isNotEmpty) 'post_ids': postIds,
        if (mediaIds.isNotEmpty) 'media_ids': mediaIds,
      }),
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> deleteTrashItems(
    String libraryId, {
    List<String> postIds = const [],
    List<String> mediaIds = const [],
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/trash/delete'),
      headers: _headers,
      body: jsonEncode({
        'library_id': libraryId,
        if (postIds.isNotEmpty) 'post_ids': postIds,
        if (mediaIds.isNotEmpty) 'media_ids': mediaIds,
      }),
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> emptyTrash(String libraryId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/trash/empty'),
      headers: _headers,
      body: jsonEncode({'library_id': libraryId}),
    );
    _handleEnvelopeResponse(response);
  }

  // --- Jobs & Pipelines API (/api/internal/jobs/*) ---

  Future<LibraryPipelines> fetchLibraryPipelines(String libraryId) async {
    final uri = Uri.parse(
      '$baseUrl/api/internal/jobs/pipelines',
    ).replace(queryParameters: {'library_id': libraryId});
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    return LibraryPipelines.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<bool> setLibraryPipelinesPaused(String libraryId, bool paused) async {
    final response = await _client.put(
      Uri.parse('$baseUrl/api/internal/jobs/pipelines/$libraryId/paused'),
      headers: _headers,
      body: jsonEncode({'paused': paused}),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['paused'] as bool?) ?? paused;
  }

  Future<List<PipelineFailureGroup>> fetchPipelineFailures(
    String libraryId,
    String pipeline, {
    int limit = 50,
    int offset = 0,
    String? kind,
    bool filterUnclassified = false,
  }) async {
    final uri =
        Uri.parse(
          '$baseUrl/api/internal/jobs/pipelines/$libraryId/$pipeline/failures',
        ).replace(
          queryParameters: {
            'limit': limit.toString(),
            'offset': offset.toString(),
            if (filterUnclassified) 'kind': '' else 'kind': ?kind,
          },
        );
    final response = await _client.get(uri, headers: _headers);
    final json = _handleEnvelopeResponse(response);
    final list = json['data']['groups'] as List? ?? [];
    return list
        .map(
          (g) => PipelineFailureGroup.fromJson(
            Map<String, dynamic>.from(g as Map),
          ),
        )
        .toList();
  }

  Future<int> retryPipelineFailures(
    String libraryId,
    String pipeline, {
    String? kind,
    bool includeNullKind = false,
    List<String>? subjectIds,
  }) async {
    final body = <String, dynamic>{};
    if (includeNullKind) {
      body['kind'] = null;
    } else if (kind != null) {
      body['kind'] = kind;
    }
    if (subjectIds != null && subjectIds.isNotEmpty) {
      body['subject_ids'] = subjectIds;
    }
    final response = await _client.post(
      Uri.parse(
        '$baseUrl/api/internal/jobs/pipelines/$libraryId/$pipeline/retry-failed',
      ),
      headers: _headers,
      body: jsonEncode(body),
    );
    final json = _handleEnvelopeResponse(response);
    return (json['data']['retried'] as num?)?.toInt() ?? 0;
  }

  // --- AI Configuration & Status API (/api/internal/ai/*) ---

  Future<List<AiProviderTemplate>> fetchAiProviderTemplates() async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/provider-templates'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map(
          (t) =>
              AiProviderTemplate.fromJson(Map<String, dynamic>.from(t as Map)),
        )
        .toList();
  }

  Future<List<AiProvider>> fetchAiProviders() async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/providers'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map((p) => AiProvider.fromJson(Map<String, dynamic>.from(p as Map)))
        .toList();
  }

  Future<AiProvider> createAiProvider({
    required String templateId,
    required String name,
    required String baseUrl,
    String? apiKey,
    int? maxConcurrency,
    int? requestsPerMinute,
  }) async {
    final response = await _client.post(
      Uri.parse('${this.baseUrl}/api/internal/ai/providers'),
      headers: _headers,
      body: jsonEncode({
        'template_id': templateId,
        'name': name,
        'base_url': baseUrl,
        if (apiKey != null && apiKey.isNotEmpty) 'api_key': apiKey,
        'max_concurrency': ?maxConcurrency,
        'requests_per_minute': ?requestsPerMinute,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return AiProvider.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<AiProvider> updateAiProvider(
    String id, {
    String? templateId,
    String? name,
    String? baseUrl,
    String? apiKey,
    bool clearApiKey = false,
    int? maxConcurrency,
    int? requestsPerMinute,
    bool clearRequestsPerMinute = false,
  }) async {
    final response = await _client.put(
      Uri.parse('${this.baseUrl}/api/internal/ai/providers/$id'),
      headers: _headers,
      body: jsonEncode({
        'template_id': ?templateId,
        'name': ?name,
        'base_url': ?baseUrl,
        if (clearApiKey)
          'api_key': null
        else if (apiKey != null && apiKey.isNotEmpty)
          'api_key': apiKey,
        'max_concurrency': ?maxConcurrency,
        if (clearRequestsPerMinute)
          'requests_per_minute': null
        else
          'requests_per_minute': ?requestsPerMinute,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return AiProvider.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> deleteAiProvider(String id) async {
    final response = await _client.delete(
      Uri.parse('$baseUrl/api/internal/ai/providers/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<AiConnectionTestResult> testAiProviderConnection(String id) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/providers/$id/test'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return AiConnectionTestResult.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<List<AiCatalogGroup>> fetchAiProviderCatalog(String id) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/providers/$id/catalog'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map(
          (g) => AiCatalogGroup.fromJson(Map<String, dynamic>.from(g as Map)),
        )
        .toList();
  }

  Future<List<AiCatalogModel>> matchAiProviderCatalog(
    String id,
    List<String> ids,
  ) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/providers/$id/catalog/match'),
      headers: _headers,
      body: jsonEncode({'ids': ids}),
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map(
          (m) => AiCatalogModel.fromJson(Map<String, dynamic>.from(m as Map)),
        )
        .toList();
  }

  Future<List<AiModelProbeResult>> probeAiModel(
    String providerId, {
    required String name,
    required String category,
    required Map<String, dynamic> capabilities,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/providers/$providerId/probe'),
      headers: _headers,
      body: jsonEncode({
        'name': name,
        'category': category,
        'capabilities': capabilities,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map(
          (r) =>
              AiModelProbeResult.fromJson(Map<String, dynamic>.from(r as Map)),
        )
        .toList();
  }

  Future<List<AiModel>> fetchAiModels() async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/models'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    final list = json['data'] as List? ?? [];
    return list
        .map((m) => AiModel.fromJson(Map<String, dynamic>.from(m as Map)))
        .toList();
  }

  Future<AiModel> createAiModel({
    required String providerId,
    required String name,
    required String displayName,
    required String category,
    required Map<String, dynamic> capabilities,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/models'),
      headers: _headers,
      body: jsonEncode({
        'provider_id': providerId,
        'name': name,
        'display_name': displayName,
        'category': category,
        'capabilities': capabilities,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return AiModel.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<AiModel> updateAiModel(
    String id, {
    required String displayName,
    required Map<String, dynamic> capabilities,
  }) async {
    final response = await _client.put(
      Uri.parse('$baseUrl/api/internal/ai/models/$id'),
      headers: _headers,
      body: jsonEncode({
        'display_name': displayName,
        'capabilities': capabilities,
      }),
    );
    final json = _handleEnvelopeResponse(response);
    return AiModel.fromJson(Map<String, dynamic>.from(json['data'] as Map));
  }

  Future<void> deleteAiModel(String id) async {
    final response = await _client.delete(
      Uri.parse('$baseUrl/api/internal/ai/models/$id'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<LibraryAiBindings> fetchLibraryAiBindings(String libraryId) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/bindings/$libraryId'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return LibraryAiBindings.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<LibraryAiBindings> updateLibraryAiBindings(
    String libraryId, {
    AiRoleBinding? describe,
    bool clearDescribe = false,
    AiRoleBinding? textEmbedding,
    bool clearTextEmbedding = false,
    AiRoleBinding? imageEmbedding,
    bool clearImageEmbedding = false,
    AiRoleBinding? rerank,
    bool clearRerank = false,
    String? language,
    bool? redescribe,
  }) async {
    final body = <String, dynamic>{
      if (clearDescribe)
        'describe': null
      else if (describe != null)
        'describe': describe.toJson(),
      if (clearTextEmbedding)
        'textEmbedding': null
      else if (textEmbedding != null)
        'textEmbedding': textEmbedding.toJson(),
      if (clearImageEmbedding)
        'imageEmbedding': null
      else if (imageEmbedding != null)
        'imageEmbedding': imageEmbedding.toJson(),
      if (clearRerank)
        'rerank': null
      else if (rerank != null)
        'rerank': rerank.toJson(),
      'language': ?language,
      'redescribe': ?redescribe,
    };
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/bindings/$libraryId'),
      headers: _headers,
      body: jsonEncode(body),
    );
    final json = _handleEnvelopeResponse(response);
    return LibraryAiBindings.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<LibraryAiStatus> fetchLibraryAiStatus(String libraryId) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/status/$libraryId'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return LibraryAiStatus.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<LibraryAiProgress> fetchLibraryAiProgress(String libraryId) async {
    final response = await _client.get(
      Uri.parse('$baseUrl/api/internal/ai/status/$libraryId/progress'),
      headers: _headers,
    );
    final json = _handleEnvelopeResponse(response);
    return LibraryAiProgress.fromJson(
      Map<String, dynamic>.from(json['data'] as Map),
    );
  }

  Future<void> processLibraryAi(String libraryId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/status/$libraryId/process'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> redescribeLibraryAi(String libraryId) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/status/$libraryId/redescribe'),
      headers: _headers,
    );
    _handleEnvelopeResponse(response);
  }

  Future<void> queueMediaAi({
    List<String>? postIds,
    List<String>? mediaIds,
  }) async {
    final response = await _client.post(
      Uri.parse('$baseUrl/api/internal/ai/media/process'),
      headers: _headers,
      body: jsonEncode({
        if (postIds != null && postIds.isNotEmpty) 'post_ids': postIds,
        if (mediaIds != null && mediaIds.isNotEmpty) 'media_ids': mediaIds,
      }),
    );
    _handleEnvelopeResponse(response);
  }

  // --- Utility ---

  Map<String, dynamic> _handleEnvelopeResponse(http.Response response) {
    if (response.statusCode == 401) {
      clearAuth();
      onUnauthorized?.call();
      throw Exception('Session expired, please log in again.');
    }

    Map<String, dynamic>? json;
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is Map) {
        json = Map<String, dynamic>.from(decoded);
      }
    } catch (_) {}

    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (json != null && json['success'] == true) {
        return json;
      }
      throw Exception(json?['message'] ?? 'API operation failed');
    }

    final message = json?['message'];
    if (message is String && message.isNotEmpty) {
      throw Exception(message);
    }
    throw Exception('Server error (${response.statusCode})');
  }
}

class _UnreachableServer implements Exception {
  final String message;
  const _UnreachableServer(this.message);
}
