List<T> _list<T>(Object? json, T Function(Map<String, dynamic>) parse) {
  if (json is! List) return const [];
  return json.map((e) => parse(Map<String, dynamic>.from(e as Map))).toList();
}

List<String> _stringList(Object? json) {
  if (json is! List) return const [];
  return json.map((e) => e.toString()).toList();
}

class User {
  final String id;
  final String? authId;
  final String email;
  final String name;
  final String? image;
  final String? createTime;
  final String? updateTime;

  User({
    required this.id,
    this.authId,
    required this.email,
    required this.name,
    this.image,
    this.createTime,
    this.updateTime,
  });

  factory User.fromJson(Map<String, dynamic> json) {
    return User(
      id: json['id'] as String,
      authId: json['auth_id'] as String?,
      email: (json['email'] as String?) ?? '',
      name: (json['name'] as String?) ?? '',
      image: json['image'] as String?,
      createTime: json['create_time'] as String?,
      updateTime: json['update_time'] as String?,
    );
  }
}

class Session {
  final String token;

  Session({required this.token});

  factory Session.fromJson(Map<String, dynamic> json) {
    return Session(token: json['token'] as String);
  }
}

class LibraryItem {
  final String id;
  final String name;
  final String description;
  final bool isPublic;
  final String? aiLanguage;
  final bool jobsPaused;

  LibraryItem({
    required this.id,
    required this.name,
    required this.description,
    this.isPublic = false,
    this.aiLanguage,
    this.jobsPaused = false,
  });

  factory LibraryItem.fromJson(Map<String, dynamic> json) {
    return LibraryItem(
      id: json['id'] as String,
      name: json['name'] as String,
      description: (json['description'] as String?) ?? '',
      isPublic: (json['is_public'] as bool?) ?? false,
      aiLanguage: json['ai_language'] as String?,
      jobsPaused: (json['jobs_paused'] as bool?) ?? false,
    );
  }

  LibraryItem copyWith({
    String? name,
    String? description,
    bool? isPublic,
    String? aiLanguage,
    bool? jobsPaused,
  }) {
    return LibraryItem(
      id: id,
      name: name ?? this.name,
      description: description ?? this.description,
      isPublic: isPublic ?? this.isPublic,
      aiLanguage: aiLanguage ?? this.aiLanguage,
      jobsPaused: jobsPaused ?? this.jobsPaused,
    );
  }
}

/// A file the media was imported or uploaded with (image, video, audio,
/// cover, PDF or live photo video).
class MediaOriginal {
  final String id;
  final String? kind;
  final String? url;
  final String? mimeType;
  final int? size;
  final String status;
  final String? lastError;
  final String? errorKind;

  MediaOriginal({
    required this.id,
    this.kind,
    this.url,
    this.mimeType,
    this.size,
    required this.status,
    this.lastError,
    this.errorKind,
  });

  bool get isRetryable => errorKind == 'NETWORK' || errorKind == 'INTERNAL';

  factory MediaOriginal.fromJson(Map<String, dynamic> json) {
    return MediaOriginal(
      id: json['id'] as String,
      kind: json['kind'] as String?,
      url: json['url'] as String?,
      mimeType: json['mime_type'] as String?,
      size: (json['size'] as num?)?.toInt(),
      status: (json['status'] as String?) ?? 'PENDING',
      lastError: json['last_error'] as String?,
      errorKind: json['error_kind'] as String?,
    );
  }
}

/// A caption of the media in any state; [vttUrl] is set once it is converted.
class MediaCaption {
  final String id;
  final String origin;
  final String? language;
  final String? label;
  final bool isDefault;
  final String status;
  final String? lastError;
  final String? errorKind;
  final String? vttUrl;

  MediaCaption({
    required this.id,
    required this.origin,
    this.language,
    this.label,
    required this.isDefault,
    required this.status,
    this.lastError,
    this.errorKind,
    this.vttUrl,
  });

  bool get isRetryable => errorKind == 'NETWORK' || errorKind == 'INTERNAL';

  factory MediaCaption.fromJson(Map<String, dynamic> json) {
    return MediaCaption(
      id: json['id'] as String,
      origin: json['origin'] as String,
      language: json['language'] as String?,
      label: json['label'] as String?,
      isDefault: (json['is_default'] as bool?) ?? false,
      status: (json['status'] as String?) ?? 'PENDING',
      lastError: json['last_error'] as String?,
      errorKind: json['error_kind'] as String?,
      vttUrl: json['vtt_url'] as String?,
    );
  }
}

class PlaybackVideo {
  final String id;
  final String codec;
  final String? codecString;
  final int width;
  final int height;
  final int rotation;
  final double? frameRate;

  PlaybackVideo({
    required this.id,
    required this.codec,
    this.codecString,
    required this.width,
    required this.height,
    required this.rotation,
    this.frameRate,
  });

  factory PlaybackVideo.fromJson(Map<String, dynamic> json) {
    return PlaybackVideo(
      id: json['id'] as String,
      codec: json['codec'] as String,
      codecString: json['codec_string'] as String?,
      width: (json['width'] as num).toInt(),
      height: (json['height'] as num).toInt(),
      rotation: (json['rotation'] as num).toInt(),
      frameRate: (json['frame_rate'] as num?)?.toDouble(),
    );
  }
}

class PlaybackAudioTrack {
  final String id;
  final String codec;
  final String? codecString;
  final String? language;
  final String? label;
  final bool isDefault;
  final int channels;

  /// Whether `directUrl` carries this track.
  final bool inDirect;

  /// Whether the HLS and DASH manifests carry this track.
  final bool inManifest;

  PlaybackAudioTrack({
    required this.id,
    required this.codec,
    this.codecString,
    this.language,
    this.label,
    required this.isDefault,
    required this.channels,
    required this.inDirect,
    required this.inManifest,
  });

  factory PlaybackAudioTrack.fromJson(Map<String, dynamic> json) {
    return PlaybackAudioTrack(
      id: json['id'] as String,
      codec: json['codec'] as String,
      codecString: json['codec_string'] as String?,
      language: json['language'] as String?,
      label: json['label'] as String?,
      isDefault: (json['is_default'] as bool?) ?? false,
      channels: (json['channels'] as num).toInt(),
      inDirect: (json['in_direct'] as bool?) ?? false,
      inManifest: (json['in_manifest'] as bool?) ?? false,
    );
  }
}

class PlaybackCaption {
  final String id;
  final String? language;
  final String? label;
  final bool isDefault;
  final String vttUrl;

  PlaybackCaption({
    required this.id,
    this.language,
    this.label,
    required this.isDefault,
    required this.vttUrl,
  });

  factory PlaybackCaption.fromJson(Map<String, dynamic> json) {
    return PlaybackCaption(
      id: json['id'] as String,
      language: json['language'] as String?,
      label: json['label'] as String?,
      isDefault: (json['is_default'] as bool?) ?? false,
      vttUrl: json['vtt_url'] as String,
    );
  }
}

/// Lyrics as LRC. [timing] is `NONE` (plain lines without timestamps),
/// `LINE` or `WORD` (docs/media.md "media_lyrics").
class PlaybackLyrics {
  final String id;
  final String? language;
  final String? label;
  final bool isDefault;
  final String timing;
  final String lrcUrl;

  PlaybackLyrics({
    required this.id,
    this.language,
    this.label,
    required this.isDefault,
    required this.timing,
    required this.lrcUrl,
  });

  factory PlaybackLyrics.fromJson(Map<String, dynamic> json) {
    return PlaybackLyrics(
      id: json['id'] as String,
      language: json['language'] as String?,
      label: json['label'] as String?,
      isDefault: (json['is_default'] as bool?) ?? false,
      timing: json['timing'] as String,
      lrcUrl: json['lrc_url'] as String,
    );
  }
}

/// How a VIDEO, AUDIO or LIVE_PHOTO media plays (docs/media.md "Playback assembly", "Playback").
///
/// [hlsUrl] and [dashUrl] are signed API paths, set only when the media needs
/// a manifest (separate video and audio originals, or several audio tracks).
/// Otherwise [directUrl] plays the main original as is, with its default audio.
class MediaPlayback {
  final String directUrl;
  final String directMimeType;
  final String? hlsUrl;
  final String? dashUrl;
  final double? duration;
  final PlaybackVideo? video;
  final List<PlaybackAudioTrack> audioTracks;
  final List<PlaybackCaption> captions;
  final List<PlaybackLyrics> lyrics;

  MediaPlayback({
    required this.directUrl,
    required this.directMimeType,
    this.hlsUrl,
    this.dashUrl,
    this.duration,
    this.video,
    required this.audioTracks,
    required this.captions,
    required this.lyrics,
  });

  factory MediaPlayback.fromJson(Map<String, dynamic> json) {
    return MediaPlayback(
      directUrl: json['direct_url'] as String,
      directMimeType: json['direct_mime_type'] as String,
      hlsUrl: json['hls_url'] as String?,
      dashUrl: json['dash_url'] as String?,
      duration: (json['duration'] as num?)?.toDouble(),
      video: json['video'] is Map
          ? PlaybackVideo.fromJson(
              Map<String, dynamic>.from(json['video'] as Map),
            )
          : null,
      audioTracks: _list(json['audio_tracks'], PlaybackAudioTrack.fromJson),
      captions: _list(json['captions'], PlaybackCaption.fromJson),
      lyrics: _list(json['lyrics'], PlaybackLyrics.fromJson),
    );
  }

  /// Whether the player streams the HLS manifest (AVPlayer has no DASH):
  /// only when the original lacks an audio track, i.e. the media has another
  /// original. Several tracks inside the original play directly and switch in
  /// the player (docs/media.md "When to offer a manifest").
  bool get usesManifest =>
      hlsUrl != null && audioTracks.any((track) => !track.inDirect);

  String get sourceUrl => usesManifest ? hlsUrl! : directUrl;

  /// The audio tracks the played source carries, in the order the platform
  /// player lists them.
  List<PlaybackAudioTrack> get playableAudioTracks => audioTracks
      .where((track) => usesManifest ? track.inManifest : track.inDirect)
      .toList();

  /// Tracks the played source cannot carry, e.g. an external MP3 the
  /// manifests cannot hold (docs/media.md "Support boundaries").
  List<PlaybackAudioTrack> get unavailableAudioTracks => audioTracks
      .where((track) => !(usesManifest ? track.inManifest : track.inDirect))
      .toList();
}

/// One system-generated AVIF preview tier.
class PreviewImage {
  final String url;
  final int width;
  final int height;

  PreviewImage({required this.url, required this.width, required this.height});

  factory PreviewImage.fromJson(Map<String, dynamic> json) {
    return PreviewImage(
      url: json['url'] as String,
      width: (json['width'] as num).toInt(),
      height: (json['height'] as num).toInt(),
    );
  }
}

/// SMALL, MEDIUM and LARGE previews (longest edge 360, 720, 1440).
/// A tier is null when it has not been generated yet, failed, or the media
/// has no preview source.
class MediaPreviews {
  final PreviewImage? small;
  final PreviewImage? medium;
  final PreviewImage? large;

  const MediaPreviews({this.small, this.medium, this.large});

  factory MediaPreviews.fromJson(Object? json) {
    if (json is! Map) return const MediaPreviews();
    PreviewImage? tier(String key) => json[key] is Map
        ? PreviewImage.fromJson(Map<String, dynamic>.from(json[key] as Map))
        : null;
    return MediaPreviews(
      small: tier('small'),
      medium: tier('medium'),
      large: tier('large'),
    );
  }

  /// For list rows and grid cards.
  PreviewImage? get thumbnail => medium ?? small ?? large;

  /// For detail views and video posters.
  PreviewImage? get poster => large ?? medium ?? small;

  /// Largest available preview.
  PreviewImage? get largest => large ?? medium ?? small;
}

/// The original cover (uploaded or imported). Only media detail carries it.
class MediaCover {
  final String url;

  MediaCover({required this.url});

  factory MediaCover.fromJson(Map<String, dynamic> json) {
    return MediaCover(url: json['url'] as String);
  }
}

/// The download state of an imported cover.
class MediaCoverSource {
  final String status;
  final String? lastError;
  final String? errorKind;

  MediaCoverSource({required this.status, this.lastError, this.errorKind});

  bool get isRetryable => errorKind == 'NETWORK' || errorKind == 'INTERNAL';

  factory MediaCoverSource.fromJson(Map<String, dynamic> json) {
    return MediaCoverSource(
      status: (json['status'] as String?) ?? 'PENDING',
      lastError: json['last_error'] as String?,
      errorKind: json['error_kind'] as String?,
    );
  }
}

class MediaAiResult {
  final String caption;
  final List<String> tags;
  final List<String> objects;
  final List<String> colors;
  final List<String> styles;
  final String scene;
  final String ocrText;
  final String model;
  final String? generatedTime;

  MediaAiResult({
    required this.caption,
    required this.tags,
    required this.objects,
    required this.colors,
    required this.styles,
    required this.scene,
    required this.ocrText,
    required this.model,
    this.generatedTime,
  });

  factory MediaAiResult.fromJson(Map<String, dynamic> json) {
    return MediaAiResult(
      caption: (json['caption'] as String?) ?? '',
      tags: _stringList(json['tags']),
      objects: _stringList(json['objects']),
      colors: _stringList(json['colors']),
      styles: _stringList(json['styles']),
      scene: (json['scene'] as String?) ?? '',
      ocrText: (json['ocr_text'] as String?) ?? '',
      model: (json['model'] as String?) ?? '',
      generatedTime: json['generated_time'] as String?,
    );
  }
}

class MediaAiView {
  final String status; // PENDING | COMPLETED | FAILED
  final String? error;
  final MediaAiResult? result;

  MediaAiView({required this.status, this.error, this.result});

  factory MediaAiView.fromJson(Map<String, dynamic> json) {
    return MediaAiView(
      status: (json['status'] as String?) ?? 'PENDING',
      error: json['error'] as String?,
      result: json['result'] is Map
          ? MediaAiResult.fromJson(
              Map<String, dynamic>.from(json['result'] as Map),
            )
          : null,
    );
  }
}

class Media {
  final String id;
  final String? eid;
  final String? postId;
  final String? postUrl;
  final String? source;
  final String title;
  final String? description;
  final String type; // IMAGE | VIDEO | LIVE_PHOTO | AUDIO | PDF
  final int sortOrder;
  final int position;
  final String? createTime;
  final String? publishedTime;
  final String? syncStatus;
  final String? errorKind;
  final String? url;
  final int? width;
  final int? height;
  final double? duration;
  final MediaPreviews previews;
  final MediaCover? cover;
  final MediaCoverSource? coverSource;
  final MediaPlayback? playback;
  final List<MediaOriginal> originals;
  final List<MediaCaption> captions;
  final int? rating;
  final List<String> tags;
  final MediaAiView? ai;

  Media({
    required this.id,
    this.eid,
    this.postId,
    this.postUrl,
    this.source,
    required this.title,
    this.description,
    required this.type,
    required this.sortOrder,
    this.position = 0,
    this.createTime,
    this.publishedTime,
    this.syncStatus,
    this.errorKind,
    this.url,
    this.width,
    this.height,
    this.duration,
    required this.previews,
    this.cover,
    this.coverSource,
    this.playback,
    this.originals = const [],
    this.captions = const [],
    this.rating,
    this.tags = const [],
    this.ai,
  });

  factory Media.fromJson(Map<String, dynamic> json) {
    return Media(
      id: json['id'] as String,
      eid: json['eid'] as String?,
      postId: json['post_id'] as String?,
      postUrl: json['post_url'] as String?,
      source: json['source'] as String?,
      title: (json['title'] as String?) ?? '',
      description: json['description'] as String?,
      type: (json['type'] as String?) ?? 'IMAGE',
      sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
      position: (json['position'] as num?)?.toInt() ?? 0,
      createTime: json['create_time'] as String?,
      publishedTime: json['published_time'] as String?,
      syncStatus: json['sync_status'] as String?,
      errorKind: json['error_kind'] as String?,
      url: json['url'] as String?,
      width: (json['width'] as num?)?.toInt(),
      height: (json['height'] as num?)?.toInt(),
      duration: (json['duration'] as num?)?.toDouble(),
      previews: MediaPreviews.fromJson(json['previews']),
      cover: json['cover'] is Map
          ? MediaCover.fromJson(Map<String, dynamic>.from(json['cover'] as Map))
          : null,
      coverSource: json['cover_source'] is Map
          ? MediaCoverSource.fromJson(
              Map<String, dynamic>.from(json['cover_source'] as Map),
            )
          : null,
      playback: json['playback'] is Map
          ? MediaPlayback.fromJson(
              Map<String, dynamic>.from(json['playback'] as Map),
            )
          : null,
      originals: _list(json['originals'], MediaOriginal.fromJson),
      captions: _list(json['captions'], MediaCaption.fromJson),
      rating: (json['rating'] as num?)?.toInt(),
      tags: _stringList(json['tags']),
      ai: json['ai'] is Map
          ? MediaAiView.fromJson(Map<String, dynamic>.from(json['ai'] as Map))
          : null,
    );
  }

  Media copyWith({
    String? title,
    String? description,
    String? publishedTime,
    bool clearPublishedTime = false,
    String? type,
    int? rating,
    bool clearRating = false,
    List<String>? tags,
    MediaCover? cover,
    bool clearCover = false,
    MediaAiView? ai,
  }) {
    return Media(
      id: id,
      eid: eid,
      postId: postId,
      postUrl: postUrl,
      source: source,
      title: title ?? this.title,
      description: description ?? this.description,
      type: type ?? this.type,
      sortOrder: sortOrder,
      position: position,
      createTime: createTime,
      publishedTime: clearPublishedTime
          ? null
          : (publishedTime ?? this.publishedTime),
      syncStatus: syncStatus,
      errorKind: errorKind,
      url: url,
      width: width,
      height: height,
      duration: duration,
      previews: previews,
      cover: clearCover ? null : (cover ?? this.cover),
      coverSource: coverSource,
      playback: playback,
      originals: originals,
      captions: captions,
      rating: clearRating ? null : (rating ?? this.rating),
      tags: tags ?? this.tags,
      ai: ai ?? this.ai,
    );
  }
}

class Post {
  final String id;
  final String? libraryId;
  final String? eid;
  final String title;
  final String? source;
  final String? authorName;
  final String? authorExternalId;
  final String? createTime;
  final String? publishedTime;
  final String? url;
  final String? syncStatus;
  final String? errorKind;
  final String? authorAvatarUrl;
  final String? description;
  final int? mediaCount;
  final String type; // TEXT | MULTI_MEDIA
  final int? rating;
  final List<String> tags;
  final List<Media> media;

  Post({
    required this.id,
    this.libraryId,
    this.eid,
    required this.title,
    this.source,
    this.authorName,
    this.authorExternalId,
    this.createTime,
    this.publishedTime,
    this.url,
    this.syncStatus,
    this.errorKind,
    this.authorAvatarUrl,
    this.description,
    this.mediaCount,
    this.type = 'MULTI_MEDIA',
    this.rating,
    required this.tags,
    required this.media,
  });

  factory Post.fromJson(Map<String, dynamic> json) {
    final tagsList = _stringList(json['tags']);
    final mediaList = _list(json['media'], Media.fromJson);
    final mediaCount = (json['media_count'] as num?)?.toInt();
    final rawType = json['type'] as String?;

    return Post(
      id: (json['id'] as String?) ?? '',
      libraryId: json['library_id'] as String?,
      eid: json['eid'] as String?,
      title: (json['title'] as String?) ?? 'Untitled',
      source: json['source'] as String?,
      authorName: json['author_name'] as String?,
      authorExternalId: json['author_external_id'] as String?,
      createTime: json['create_time'] as String?,
      publishedTime: json['published_time'] as String?,
      url: json['url'] as String?,
      syncStatus: json['sync_status'] as String?,
      errorKind: json['error_kind'] as String?,
      authorAvatarUrl: json['author_avatar_url'] as String?,
      description: json['description'] as String?,
      mediaCount: mediaCount,
      type:
          rawType ??
          ((mediaList.isNotEmpty || (mediaCount ?? 0) > 0)
              ? 'MULTI_MEDIA'
              : 'TEXT'),
      rating: (json['rating'] as num?)?.toInt(),
      tags: tagsList,
      media: mediaList,
    );
  }

  Post copyWith({
    String? title,
    String? description,
    String? publishedTime,
    bool clearPublishedTime = false,
    String? url,
    bool clearUrl = false,
    int? rating,
    bool clearRating = false,
    List<String>? tags,
    List<Media>? media,
    int? mediaCount,
  }) {
    return Post(
      id: id,
      libraryId: libraryId,
      eid: eid,
      title: title ?? this.title,
      source: source,
      authorName: authorName,
      authorExternalId: authorExternalId,
      createTime: createTime,
      publishedTime: clearPublishedTime
          ? null
          : (publishedTime ?? this.publishedTime),
      url: clearUrl ? null : (url ?? this.url),
      syncStatus: syncStatus,
      errorKind: errorKind,
      authorAvatarUrl: authorAvatarUrl,
      description: description ?? this.description,
      mediaCount: mediaCount ?? this.mediaCount,
      type: type,
      rating: clearRating ? null : (rating ?? this.rating),
      tags: tags ?? this.tags,
      media: media ?? this.media,
    );
  }
}

/// Post list summary of a media item.
class MediaPreview {
  final String id;
  final String? postId;
  final String? eid;
  final String? source;
  final String title;
  final String? description;
  final String type;
  final int sortOrder;
  final String? createTime;
  final String? publishedTime;
  final String? url;
  final int? width;
  final int? height;
  final double? duration;
  final MediaPreviews previews;

  MediaPreview({
    required this.id,
    this.postId,
    this.eid,
    this.source,
    required this.title,
    this.description,
    required this.type,
    required this.sortOrder,
    this.createTime,
    this.publishedTime,
    this.url,
    this.width,
    this.height,
    this.duration,
    required this.previews,
  });

  factory MediaPreview.fromJson(Map<String, dynamic> json) {
    return MediaPreview(
      id: json['id'] as String,
      postId: json['post_id'] as String?,
      eid: json['eid'] as String?,
      source: json['source'] as String?,
      title: (json['title'] as String?) ?? '',
      description: json['description'] as String?,
      type: (json['type'] as String?) ?? 'IMAGE',
      sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
      createTime: json['create_time'] as String?,
      publishedTime: json['published_time'] as String?,
      url: json['url'] as String?,
      width: (json['width'] as num?)?.toInt(),
      height: (json['height'] as num?)?.toInt(),
      duration: (json['duration'] as num?)?.toDouble(),
      previews: MediaPreviews.fromJson(json['previews']),
    );
  }

  Media toMedia() {
    return Media(
      id: id,
      postId: postId,
      eid: eid,
      source: source,
      title: title,
      description: description,
      type: type,
      sortOrder: sortOrder,
      createTime: createTime,
      publishedTime: publishedTime,
      url: url,
      width: width,
      height: height,
      duration: duration,
      previews: previews,
    );
  }
}

/// What a reply replies to: the parent's author and the conversation's root,
/// each only when saved in the library (docs/content_model.zh-Hans.md "4.4").
class PostReplyTo {
  final String? authorName;
  final String? rootTitle;

  const PostReplyTo({this.authorName, this.rootTitle});

  factory PostReplyTo.fromJson(Map<String, dynamic> json) {
    return PostReplyTo(
      authorName: json['author_name'] as String?,
      rootTitle: json['root_title'] as String?,
    );
  }
}

class PostListItem {
  final String id;
  final String? libraryId;
  final String? eid;
  final String title;
  final String? source;
  final String? authorName;
  final String? createTime;
  final String? publishedTime;
  final String? url;
  final String? syncStatus;
  final String? errorKind;
  final String? authorAvatarUrl;
  final String? description;
  final String type; // TEXT | MULTI_MEDIA
  final int? rating;
  final List<String> tags;
  final List<MediaPreview> media;

  /// For a post without media of its own, the previews of its first quoted
  /// post's cover (docs/content_model.zh-Hans.md "4.4"); null otherwise.
  final MediaPreviews? quoteCover;

  /// What this post replies to; null when it replies to nothing.
  final PostReplyTo? replyTo;

  PostListItem({
    required this.id,
    this.libraryId,
    this.eid,
    required this.title,
    this.source,
    this.authorName,
    this.createTime,
    this.publishedTime,
    this.url,
    this.syncStatus,
    this.errorKind,
    this.authorAvatarUrl,
    this.description,
    this.type = 'MULTI_MEDIA',
    this.rating,
    required this.tags,
    required this.media,
    this.quoteCover,
    this.replyTo,
  });

  factory PostListItem.fromJson(Map<String, dynamic> json) {
    final tagsList = _stringList(json['tags']);
    final mediaList = _list(json['media'], MediaPreview.fromJson);

    return PostListItem(
      id: json['id'] as String,
      libraryId: json['library_id'] as String?,
      eid: json['eid'] as String?,
      title: (json['title'] as String?) ?? 'Untitled',
      source: json['source'] as String?,
      authorName: json['author_name'] as String?,
      createTime: json['create_time'] as String?,
      publishedTime: json['published_time'] as String?,
      url: json['url'] as String?,
      syncStatus: json['sync_status'] as String?,
      errorKind: json['error_kind'] as String?,
      authorAvatarUrl: json['author_avatar_url'] as String?,
      description: json['description'] as String?,
      type:
          (json['type'] as String?) ??
          (mediaList.isNotEmpty ? 'MULTI_MEDIA' : 'TEXT'),
      rating: (json['rating'] as num?)?.toInt(),
      tags: tagsList,
      media: mediaList,
      quoteCover: json['quote_cover'] is Map
          ? MediaPreviews.fromJson(json['quote_cover'])
          : null,
      replyTo: json['reply_to'] is Map
          ? PostReplyTo.fromJson(
              Map<String, dynamic>.from(json['reply_to'] as Map),
            )
          : null,
    );
  }

  PostListItem copyWith({int? rating, bool clearRating = false}) {
    return PostListItem(
      id: id,
      libraryId: libraryId,
      eid: eid,
      title: title,
      source: source,
      authorName: authorName,
      createTime: createTime,
      publishedTime: publishedTime,
      url: url,
      syncStatus: syncStatus,
      errorKind: errorKind,
      authorAvatarUrl: authorAvatarUrl,
      description: description,
      type: type,
      rating: clearRating ? null : (rating ?? this.rating),
      tags: tags,
      media: media,
      quoteCover: quoteCover,
      replyTo: replyTo,
    );
  }

  Post toPost() {
    return Post(
      id: id,
      libraryId: libraryId,
      eid: eid,
      title: title,
      source: source,
      authorName: authorName,
      createTime: createTime,
      publishedTime: publishedTime,
      url: url,
      syncStatus: syncStatus,
      errorKind: errorKind,
      authorAvatarUrl: authorAvatarUrl,
      description: description,
      mediaCount: media.length,
      type: type,
      rating: rating,
      tags: tags,
      media: media.map((m) => m.toMedia()).toList(),
    );
  }
}

/// A post the context of another names: in the library ([post], the summary
/// with its full text), or known only by the reference ([post] null).
class PostContextNode {
  final String source;
  final String eid;
  final String? url;
  final PostListItem? post;

  const PostContextNode({
    required this.source,
    required this.eid,
    this.url,
    this.post,
  });

  factory PostContextNode.fromJson(Map<String, dynamic> json) {
    return PostContextNode(
      source: (json['source'] as String?) ?? 'UNKNOWN',
      eid: (json['eid'] as String?) ?? '',
      url: json['url'] as String?,
      post: json['post'] is Map
          ? PostListItem.fromJson(
              Map<String, dynamic>.from(json['post'] as Map),
            )
          : null,
    );
  }

  String get key => '$source:$eid';
}

/// The posts a post depends on and its same-author thread
/// (docs/content_model.zh-Hans.md "4.1").
class PostContext {
  final List<PostContextNode> quotes;
  final PostContextNode? question;
  final PostContextNode? root;

  /// Nearest first, up to the first post not in the library or the first
  /// without a parent.
  final List<PostContextNode> parents;
  final List<PostListItem> thread;

  const PostContext({
    this.quotes = const [],
    this.question,
    this.root,
    this.parents = const [],
    this.thread = const [],
  });

  factory PostContext.fromJson(Map<String, dynamic> json) {
    PostContextNode? node(Object? value) => value is Map
        ? PostContextNode.fromJson(Map<String, dynamic>.from(value))
        : null;
    return PostContext(
      quotes: _list(json['quotes'], PostContextNode.fromJson),
      question: node(json['question']),
      root: node(json['root']),
      parents: _list(json['parents'], PostContextNode.fromJson),
      thread: _list(json['thread'], PostListItem.fromJson),
    );
  }
}

/// A page of the other saved replies in a post's conversation
/// (docs/content_model.zh-Hans.md "4.1"), oldest first. They are summaries
/// without the full text: the list points at them, and each opens on its own.
class PostConversationRepliesPage {
  final List<PostListItem> list;
  final int total;
  final int page;
  final int pageSize;

  const PostConversationRepliesPage({
    required this.list,
    required this.total,
    required this.page,
    required this.pageSize,
  });

  factory PostConversationRepliesPage.fromJson(Map<String, dynamic> json) {
    return PostConversationRepliesPage(
      list: _list(json['list'], PostListItem.fromJson),
      total: (json['total'] as num?)?.toInt() ?? 0,
      page: (json['page'] as num?)?.toInt() ?? 1,
      pageSize: (json['page_size'] as num?)?.toInt() ?? 0,
    );
  }
}

/// A post of a root's whole conversation, read in place: its summary with the
/// full text, whether it is context, and the post it replies to (null for a
/// branch's first posts, which hang below the root or its gap).
class ConversationTreePost {
  final PostListItem post;
  final bool isContext;
  final String? parentId;

  const ConversationTreePost({
    required this.post,
    required this.isContext,
    this.parentId,
  });

  factory ConversationTreePost.fromJson(Map<String, dynamic> json) {
    return ConversationTreePost(
      post: PostListItem.fromJson(json),
      isContext: json['is_context'] == true,
      parentId: json['parent_id'] as String?,
    );
  }
}

/// A branch below a root: behind a gap when its first posts reply to a post
/// not saved, its posts each followed by its replies.
class ConversationBranch {
  final bool hasGap;
  final String? gapUrl;
  final List<ConversationTreePost> posts;

  const ConversationBranch({
    required this.hasGap,
    this.gapUrl,
    required this.posts,
  });

  factory ConversationBranch.fromJson(Map<String, dynamic> json) {
    final gap = json['gap'];
    return ConversationBranch(
      hasGap: gap is Map,
      gapUrl: gap is Map ? gap['url'] as String? : null,
      posts: _list(json['posts'], ConversationTreePost.fromJson),
    );
  }
}

/// A page of the whole conversation below a root
/// (docs/content_model.zh-Hans.md "4.1"), branches oldest first. Empty for a
/// post that is not a root.
class PostConversationPage {
  final List<ConversationBranch> list;
  final int total;
  final int page;
  final int pageSize;

  const PostConversationPage({
    required this.list,
    required this.total,
    required this.page,
    required this.pageSize,
  });

  factory PostConversationPage.fromJson(Map<String, dynamic> json) {
    return PostConversationPage(
      list: _list(json['list'], ConversationBranch.fromJson),
      total: (json['total'] as num?)?.toInt() ?? 0,
      page: (json['page'] as num?)?.toInt() ?? 1,
      pageSize: (json['page_size'] as num?)?.toInt() ?? 0,
    );
  }
}

/// A post of the conversation below a root, or the gap of replies not saved,
/// with what hangs below it.
sealed class ConversationTreeNode {
  final List<ConversationTreeNode> children;
  const ConversationTreeNode(this.children);
}

final class ConversationTreePostNode extends ConversationTreeNode {
  final ConversationTreePost post;
  const ConversationTreePostNode(this.post, super.children);
}

final class ConversationTreeGapNode extends ConversationTreeNode {
  final String? url;
  const ConversationTreeGapNode(this.url, super.children);
}

/// The whole conversation below a root, from the pages loaded so far
/// (docs/content_model.zh-Hans.md "4.1"): one node per branch, oldest first,
/// a branch behind a gap hanging below its gap. Empty for a post that is not
/// a root.
List<ConversationTreeNode> conversationTree(List<PostConversationPage> pages) {
  final branches = <ConversationTreeNode>[];
  for (final branch in pages.expand((page) => page.list)) {
    final nodes = <String, ConversationTreePostNode>{};
    final heads = <ConversationTreeNode>[];
    // Posts come each followed by its replies, so a parent is always met
    // before its replies.
    for (final post in branch.posts) {
      final node = ConversationTreePostNode(post, []);
      nodes[post.post.id] = node;
      final parent = post.parentId == null ? null : nodes[post.parentId];
      (parent?.children ?? heads).add(node);
    }
    if (branch.hasGap) {
      branches.add(ConversationTreeGapNode(branch.gapUrl, heads));
    } else if (heads.isNotEmpty) {
      branches.add(heads.first);
    }
  }
  return branches;
}

/// How far replies indent; deeper ones stay at this depth (DESIGN.md "Post
/// detail").
const maxConversationIndent = 4;

/// A row of the conversation below a root as a flat list, for the stage
/// layout's details: a post, or a gap when [post] is null.
class ConversationTreeRow {
  final String key;
  final int indent;
  final ConversationTreePost? post;
  final String? gapUrl;

  const ConversationTreeRow({
    required this.key,
    required this.indent,
    this.post,
    this.gapUrl,
  });
}

/// Flattens the branches below a root into rows, as X lays out a
/// conversation: the root's replies start at no indent, a post with one reply
/// continues at its depth, and only a post with several replies indents them,
/// up to [maxConversationIndent].
List<ConversationTreeRow> conversationTreeRows(
  List<ConversationTreeNode> branches,
) {
  final rows = <ConversationTreeRow>[];
  void visit(ConversationTreeNode node, int indent, String key) {
    rows.add(switch (node) {
      ConversationTreePostNode(:final post) => ConversationTreeRow(
        key: post.post.id,
        indent: indent,
        post: post,
      ),
      ConversationTreeGapNode(:final url) => ConversationTreeRow(
        key: key,
        indent: indent,
        gapUrl: url,
      ),
    });
    final next = node.children.length > 1
        ? (indent + 1 < maxConversationIndent
              ? indent + 1
              : maxConversationIndent)
        : indent;
    for (final (index, child) in node.children.indexed) {
      visit(child, next, '$key.$index');
    }
  }

  for (final (index, branch) in branches.indexed) {
    visit(branch, 0, 'branch.$index');
  }
  return rows;
}

/// A row above a reply: a post the conversation names (saved or not), or the
/// gap of replies not saved, linking to the one the chain stopped at when the
/// import named it.
sealed class ConversationRow {
  const ConversationRow();
}

class ConversationPost extends ConversationRow {
  final PostContextNode node;
  const ConversationPost(this.node);
}

class ConversationGap extends ConversationRow {
  final String? url;
  const ConversationGap(this.url);
}

/// What sits above a reply, top down: the root, the gap, then the saved
/// parents (docs/content_model.zh-Hans.md "4.1"). The parent chain climbs
/// until the first post not saved, or the first saved post that names no
/// parent, such as a quoted tweet that only knows its root. Unless the chain
/// ends at the root, the replies between the root and the saved parents are
/// missing: the gap links to the unsaved post the chain stopped at, and has
/// no link when it stopped at a saved one. How many are missing is unknown,
/// so the gap carries no count. Without a root nothing says the conversation
/// goes on above a saved parent, so only an unsaved one leaves a gap.
List<ConversationRow> conversationOf(PostContext? context) {
  if (context == null) return const [];
  final root = context.root;
  final top = context.parents.lastOrNull;
  final reachesRoot = top != null && root != null && top.key == root.key;
  final hasGap = root != null
      ? !reachesRoot
      : (top != null && top.post == null);
  final saved = context.parents
      .where((node) => node.post != null && node.key != root?.key)
      .toList()
      .reversed;
  return [
    if (root != null) ConversationPost(root),
    if (hasGap)
      ConversationGap(top != null && top.post == null ? top.url : null),
    for (final node in saved) ConversationPost(node),
  ];
}

enum PostLayout { reading, stage }

/// The layout of the post detail (DESIGN.md "Post detail"). The post's own
/// content decides it, never the context saved around it: a post without
/// media, or one its author continues as a thread, reads as text; every other
/// post shows its media on the stage. [threadLength] is null until the
/// context has loaded, and the answer is null while it decides.
PostLayout? postLayout({required int mediaCount, required int? threadLength}) {
  if (mediaCount == 0) return PostLayout.reading;
  if (threadLength == null) return null;
  return threadLength > 0 ? PostLayout.reading : PostLayout.stage;
}

/// Looks up a localized string, as `AppLocalizations.t` does.
typedef Translate = String Function(String key, [Map<String, Object?> params]);

/// The line a reply's card shows above its title
/// (docs/content_model.zh-Hans.md "4.4 展示规则"): who it replies to and the
/// conversation's root, each only when saved. The author goes by display name,
/// as the card's author row shows it. A reply that knows neither still says it
/// is a reply. Null for a post that replies to nothing.
String? replyLine(PostReplyTo? replyTo, Translate t) {
  if (replyTo == null) return null;
  final name = replyTo.authorName;
  final lead = name != null && name.isNotEmpty
      ? t('post_detail.context.reply_to', {'author': name})
      : t('post_detail.context.reply');
  final root = replyTo.rootTitle;
  return root != null && root.isNotEmpty ? '$lead · $root' : lead;
}

class PostListResult {
  final List<PostListItem> posts;
  final int total;

  PostListResult({required this.posts, required this.total});
}

class PostMediaPageResult {
  final List<Media> list;
  final int page;
  final int limit;
  final int total;
  final int totalPages;

  PostMediaPageResult({
    required this.list,
    required this.page,
    required this.limit,
    required this.total,
    required this.totalPages,
  });

  factory PostMediaPageResult.fromJson(Map<String, dynamic> json) {
    return PostMediaPageResult(
      list: _list(json['list'], Media.fromJson),
      page: (json['page'] as num?)?.toInt() ?? 1,
      limit: (json['limit'] as num?)?.toInt() ?? 50,
      total: (json['total'] as num?)?.toInt() ?? 0,
      totalPages: (json['total_pages'] as num?)?.toInt() ?? 0,
    );
  }
}

class MatchedDetails {
  final Map<String, dynamic>? keyword;
  final double? textSemanticDistance;
  final String? textSemanticCaption;
  final double? visualSemanticDistance;
  final String? visualSemanticScene;
  final List<String>? visualSemanticStyles;
  final double? rerankScore;

  MatchedDetails({
    this.keyword,
    this.textSemanticDistance,
    this.textSemanticCaption,
    this.visualSemanticDistance,
    this.visualSemanticScene,
    this.visualSemanticStyles,
    this.rerankScore,
  });

  bool get hasKeyword => keyword != null && keyword!.isNotEmpty;
  bool get hasTextSemantic =>
      textSemanticDistance != null || textSemanticCaption != null;
  bool get hasVisualSemantic =>
      visualSemanticDistance != null ||
      visualSemanticScene != null ||
      (visualSemanticStyles?.isNotEmpty ?? false);
  bool get hasRerank => rerankScore != null;

  factory MatchedDetails.fromJson(Map<String, dynamic> json) {
    final text = json['text_semantic'] is Map
        ? Map<String, dynamic>.from(json['text_semantic'] as Map)
        : null;
    final visual = json['visual_semantic'] is Map
        ? Map<String, dynamic>.from(json['visual_semantic'] as Map)
        : null;
    final rerank = json['rerank'] is Map
        ? Map<String, dynamic>.from(json['rerank'] as Map)
        : null;
    return MatchedDetails(
      keyword: json['keyword'] is Map
          ? Map<String, dynamic>.from(json['keyword'] as Map)
          : null,
      textSemanticDistance: (text?['distance'] as num?)?.toDouble(),
      textSemanticCaption: text?['caption'] as String?,
      visualSemanticDistance: (visual?['distance'] as num?)?.toDouble(),
      visualSemanticScene: visual?['scene'] as String?,
      visualSemanticStyles: visual?['styles'] is List
          ? _stringList(visual!['styles'])
          : null,
      rerankScore: (rerank?['score'] as num?)?.toDouble(),
    );
  }
}

class SearchDegradation {
  final String channel; // ai | text_semantic | visual_semantic | rerank
  final String reason;

  SearchDegradation({required this.channel, required this.reason});

  factory SearchDegradation.fromJson(Map<String, dynamic> json) {
    return SearchDegradation(
      channel: (json['channel'] as String?) ?? 'ai',
      reason: (json['reason'] as String?) ?? '',
    );
  }
}

class MediaListItem {
  final String id;
  final String eid;
  final String? postId;
  final String source;
  final String? title;
  final String? description;
  final String type;
  final int sortOrder;
  final String? createTime;
  final String? publishedTime;
  final int? postMediaCount;
  final int mediaCount;
  final String? url;
  final String? mimeType;
  final int? width;
  final int? height;
  final double? duration;
  final MediaPreviews previews;
  final String? syncStatus;
  final String? errorKind;
  final String? aiStatus;
  final String? aiError;
  final MatchedDetails? matchedDetails;
  final double? score;
  final int? rating;

  MediaListItem({
    required this.id,
    this.eid = '',
    this.postId,
    this.source = 'UNKNOWN',
    this.title,
    this.description,
    this.type = 'IMAGE',
    this.sortOrder = 0,
    this.createTime,
    this.publishedTime,
    this.postMediaCount,
    this.mediaCount = 1,
    this.url,
    this.mimeType,
    this.width,
    this.height,
    this.duration,
    this.previews = const MediaPreviews(),
    this.syncStatus,
    this.errorKind,
    this.aiStatus,
    this.aiError,
    this.matchedDetails,
    this.score,
    this.rating,
  });

  factory MediaListItem.fromJson(
    Map<String, dynamic> json, {
    String? fallbackSource,
  }) {
    return MediaListItem(
      id: json['id'] as String,
      eid: (json['eid'] as String?) ?? '',
      postId: json['post_id'] as String?,
      source: (json['source'] as String?) ?? fallbackSource ?? 'UNKNOWN',
      title: json['title'] as String?,
      description: json['description'] as String?,
      type: (json['type'] as String?) ?? 'IMAGE',
      sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
      createTime: json['create_time'] as String?,
      publishedTime: json['published_time'] as String?,
      postMediaCount: (json['post_media_count'] as num?)?.toInt(),
      mediaCount: (json['media_count'] as num?)?.toInt() ?? 1,
      url: (json['url'] as String?) ?? (json['media_url'] as String?),
      mimeType: json['mime_type'] as String?,
      width: (json['width'] as num?)?.toInt(),
      height: (json['height'] as num?)?.toInt(),
      duration: (json['duration'] as num?)?.toDouble(),
      previews: MediaPreviews.fromJson(json['previews']),
      syncStatus: json['sync_status'] as String?,
      errorKind: json['error_kind'] as String?,
      aiStatus: json['ai_status'] as String?,
      aiError: json['ai_error'] as String?,
      matchedDetails: json['matched_details'] is Map
          ? MatchedDetails.fromJson(
              Map<String, dynamic>.from(json['matched_details'] as Map),
            )
          : null,
      score: (json['score'] as num?)?.toDouble(),
      rating: (json['rating'] as num?)?.toInt(),
    );
  }

  MediaListItem copyWith({int? rating, bool clearRating = false}) {
    return MediaListItem(
      id: id,
      eid: eid,
      postId: postId,
      source: source,
      title: title,
      description: description,
      type: type,
      sortOrder: sortOrder,
      createTime: createTime,
      publishedTime: publishedTime,
      postMediaCount: postMediaCount,
      mediaCount: mediaCount,
      url: url,
      mimeType: mimeType,
      width: width,
      height: height,
      duration: duration,
      previews: previews,
      syncStatus: syncStatus,
      errorKind: errorKind,
      aiStatus: aiStatus,
      aiError: aiError,
      matchedDetails: matchedDetails,
      score: score,
      rating: clearRating ? null : (rating ?? this.rating),
    );
  }

  Media toMedia() {
    return Media(
      id: id,
      eid: eid.isEmpty ? null : eid,
      postId: postId,
      source: source,
      title: title ?? '',
      description: description,
      type: type,
      sortOrder: sortOrder,
      createTime: createTime,
      publishedTime: publishedTime,
      syncStatus: syncStatus,
      errorKind: errorKind,
      url: url,
      width: width,
      height: height,
      duration: duration,
      previews: previews,
      rating: rating,
    );
  }
}

class MediaListResult {
  final List<MediaListItem> list;
  final int total;
  final List<SearchDegradation> degraded;

  MediaListResult({
    required this.list,
    required this.total,
    this.degraded = const [],
  });
}

class Author {
  final String id;
  final String nickname;
  final String platform;
  final String? avatarUrl;

  Author({
    required this.id,
    required this.nickname,
    required this.platform,
    this.avatarUrl,
  });

  factory Author.fromJson(Map<String, dynamic> json) {
    return Author(
      id: json['id'] as String,
      nickname: json['nickname'] as String,
      platform: json['platform'] as String,
      avatarUrl: json['avatar_url'] as String?,
    );
  }
}

class TagItem {
  final String id;
  final String name;
  final String normalizedName;
  final List<String> aliases;
  final String? color;
  final String status; // ACTIVE | CANDIDATE | IGNORED
  final String source; // SCRAPER | AI | USER | IMPORT
  final int postCount;
  final int mediaCount;

  TagItem({
    required this.id,
    required this.name,
    this.normalizedName = '',
    this.aliases = const [],
    this.color,
    this.status = 'ACTIVE',
    this.source = 'USER',
    required this.postCount,
    this.mediaCount = 0,
  });

  factory TagItem.fromJson(Map<String, dynamic> json) {
    return TagItem(
      id: json['id'] as String,
      name: json['name'] as String,
      normalizedName: (json['normalized_name'] as String?) ?? '',
      aliases: _stringList(json['aliases']),
      color: json['color'] as String?,
      status: (json['status'] as String?) ?? 'ACTIVE',
      source: (json['source'] as String?) ?? 'USER',
      postCount: (json['post_count'] as num?)?.toInt() ?? 0,
      mediaCount: (json['media_count'] as num?)?.toInt() ?? 0,
    );
  }
}

class NoteAuthor {
  final String id;
  final String name;

  NoteAuthor({required this.id, required this.name});

  factory NoteAuthor.fromJson(Map<String, dynamic> json) {
    return NoteAuthor(
      id: json['id'] as String,
      name: (json['name'] as String?) ?? '',
    );
  }
}

class NoteItem {
  final String id;
  final String body;
  final NoteAuthor? createdBy;
  final NoteAuthor? updatedBy;
  final String createTime;
  final String updateTime;

  NoteItem({
    required this.id,
    required this.body,
    this.createdBy,
    this.updatedBy,
    required this.createTime,
    required this.updateTime,
  });

  bool get isEdited => updateTime != createTime;

  factory NoteItem.fromJson(Map<String, dynamic> json) {
    return NoteItem(
      id: json['id'] as String,
      body: (json['body'] as String?) ?? '',
      createdBy: json['created_by'] is Map
          ? NoteAuthor.fromJson(
              Map<String, dynamic>.from(json['created_by'] as Map),
            )
          : null,
      updatedBy: json['updated_by'] is Map
          ? NoteAuthor.fromJson(
              Map<String, dynamic>.from(json['updated_by'] as Map),
            )
          : null,
      createTime: (json['create_time'] as String?) ?? '',
      updateTime: (json['update_time'] as String?) ?? '',
    );
  }
}

class DraftFileItem {
  final String id;
  final String fileId;
  final String name;
  final int size;
  final String mimeType;
  final String url;
  final String createTime;

  DraftFileItem({
    required this.id,
    required this.fileId,
    required this.name,
    required this.size,
    required this.mimeType,
    required this.url,
    required this.createTime,
  });

  factory DraftFileItem.fromJson(Map<String, dynamic> json) {
    return DraftFileItem(
      id: json['id'] as String,
      fileId: json['file_id'] as String,
      name: (json['name'] as String?) ?? '',
      size: (json['size'] as num?)?.toInt() ?? 0,
      mimeType: (json['mime_type'] as String?) ?? 'application/octet-stream',
      url: (json['url'] as String?) ?? '',
      createTime: (json['create_time'] as String?) ?? '',
    );
  }
}

class PresignDraftResult {
  final String url;
  final String fileId;
  final String path;
  final String bucket;
  final String mimeType;
  final String? uploadToken;
  final String? extension;

  PresignDraftResult({
    required this.url,
    required this.fileId,
    required this.path,
    required this.bucket,
    required this.mimeType,
    this.uploadToken,
    this.extension,
  });

  factory PresignDraftResult.fromJson(Map<String, dynamic> json) {
    return PresignDraftResult(
      url: json['url'] as String,
      fileId: json['file_id'] as String,
      path: json['path'] as String,
      bucket: json['bucket'] as String,
      mimeType: json['mime_type'] as String,
      uploadToken: json['upload_token'] as String?,
      extension: json['extension'] as String?,
    );
  }
}

class DraftCaptionPayload {
  final String draftFileId;
  final String? language;
  final String? label;
  final bool isDefault;

  DraftCaptionPayload({
    required this.draftFileId,
    this.language,
    this.label,
    this.isDefault = false,
  });

  Map<String, dynamic> toJson() => {
    'draft_file_id': draftFileId,
    'language': language,
    'label': label,
    'is_default': isDefault,
  };
}

class MediaDraftPayload {
  final String title;
  final String? description;
  final String type;
  final List<String>? tagIds;
  final List<String> originals;
  final String? cover;
  final List<DraftCaptionPayload> captions;

  MediaDraftPayload({
    required this.title,
    this.description,
    required this.type,
    this.tagIds,
    required this.originals,
    this.cover,
    this.captions = const [],
  });

  Map<String, dynamic> toJson() => {
    'title': title,
    if (description != null) 'description': description,
    'type': type,
    if (tagIds != null) 'tag_ids': tagIds,
    'originals': originals,
    'cover': cover,
    'captions': captions.map((c) => c.toJson()).toList(),
  };
}

class TrashItem {
  final String itemType; // 'post' | 'media'
  final String id;
  final String libraryId;
  final String eid;
  final String? title;
  final String? description;
  final String source;
  final String? authorName;
  final String? authorAvatarUrl;
  final String? mediaType;
  final String? createTime;
  final String? publishedTime;
  final String? recycleTime;
  final int? mediaCount;
  final MediaPreviews previews;
  final List<String> tags;
  final String? url;

  TrashItem({
    required this.itemType,
    required this.id,
    required this.libraryId,
    this.eid = '',
    this.title,
    this.description,
    this.source = 'UNKNOWN',
    this.authorName,
    this.authorAvatarUrl,
    this.mediaType,
    this.createTime,
    this.publishedTime,
    this.recycleTime,
    this.mediaCount,
    this.previews = const MediaPreviews(),
    this.tags = const [],
    this.url,
  });

  bool get isPost => itemType == 'post';
  bool get isMedia => itemType == 'media';

  factory TrashItem.fromJson(Map<String, dynamic> json) {
    return TrashItem(
      itemType: (json['item_type'] as String?) ?? 'media',
      id: json['id'] as String,
      libraryId: (json['library_id'] as String?) ?? '',
      eid: (json['eid'] as String?) ?? '',
      title: json['title'] as String?,
      description: json['description'] as String?,
      source: (json['source'] as String?) ?? 'UNKNOWN',
      authorName: json['author_name'] as String?,
      authorAvatarUrl: json['author_avatar_url'] as String?,
      mediaType: json['type'] as String?,
      createTime: json['create_time'] as String?,
      publishedTime: json['published_time'] as String?,
      recycleTime: json['recycle_time'] as String?,
      mediaCount: (json['media_count'] as num?)?.toInt(),
      previews: MediaPreviews.fromJson(json['previews']),
      tags: _stringList(json['tags']),
      url: json['url'] as String?,
    );
  }
}

class TrashListResult {
  final List<TrashItem> list;
  final int total;
  final int page;
  final int count;

  TrashListResult({
    required this.list,
    required this.total,
    required this.page,
    required this.count,
  });

  factory TrashListResult.fromJson(Map<String, dynamic> json) {
    return TrashListResult(
      list: _list(json['list'], TrashItem.fromJson),
      total: (json['total'] as num?)?.toInt() ?? 0,
      page: (json['page'] as num?)?.toInt() ?? 1,
      count: (json['count'] as num?)?.toInt() ?? 20,
    );
  }
}

class PipelineStatus {
  final String pipeline;
  final int queued;
  final int running;
  final int retrying;
  final int failed;
  final bool scanning;
  final int oldestSeconds;
  final int blockedSeconds;

  PipelineStatus({
    required this.pipeline,
    required this.queued,
    required this.running,
    required this.retrying,
    required this.failed,
    required this.scanning,
    required this.oldestSeconds,
    required this.blockedSeconds,
  });

  bool get isBlocked => blockedSeconds > 0;
  bool get isActive => queued > 0 || running > 0 || retrying > 0 || scanning;

  factory PipelineStatus.fromJson(Map<String, dynamic> json) {
    return PipelineStatus(
      pipeline: json['pipeline'] as String,
      queued: (json['queued'] as num?)?.toInt() ?? 0,
      running: (json['running'] as num?)?.toInt() ?? 0,
      retrying: (json['retrying'] as num?)?.toInt() ?? 0,
      failed: (json['failed'] as num?)?.toInt() ?? 0,
      scanning: (json['scanning'] as bool?) ?? false,
      oldestSeconds: (json['oldest_seconds'] as num?)?.toInt() ?? 0,
      blockedSeconds: (json['blocked_seconds'] as num?)?.toInt() ?? 0,
    );
  }
}

class LibraryPipelines {
  final bool paused;
  final List<PipelineStatus> pipelines;

  LibraryPipelines({required this.paused, required this.pipelines});

  int get maxBlockedSeconds {
    var maxVal = 0;
    for (final p in pipelines) {
      if (p.blockedSeconds > maxVal) maxVal = p.blockedSeconds;
    }
    return maxVal;
  }

  factory LibraryPipelines.fromJson(Map<String, dynamic> json) {
    return LibraryPipelines(
      paused: (json['paused'] as bool?) ?? false,
      pipelines: _list(json['pipelines'], PipelineStatus.fromJson),
    );
  }
}

class PipelineFailureMedia {
  final String type;
  final int position;

  PipelineFailureMedia({required this.type, required this.position});

  factory PipelineFailureMedia.fromJson(Map<String, dynamic> json) {
    return PipelineFailureMedia(
      type: (json['type'] as String?) ?? 'IMAGE',
      position: (json['position'] as num?)?.toInt() ?? 1,
    );
  }
}

class PipelineFailurePost {
  final String id;
  final String? url;
  final String? title;

  PipelineFailurePost({required this.id, this.url, this.title});

  factory PipelineFailurePost.fromJson(Map<String, dynamic> json) {
    return PipelineFailurePost(
      id: json['id'] as String,
      url: json['url'] as String?,
      title: json['title'] as String?,
    );
  }
}

class PipelineFailureItem {
  final String subjectId;
  final String? label;
  final String error;
  final String? time;
  final PipelineFailureMedia? media;
  final PipelineFailurePost? post;

  PipelineFailureItem({
    required this.subjectId,
    this.label,
    required this.error,
    this.time,
    this.media,
    this.post,
  });

  factory PipelineFailureItem.fromJson(Map<String, dynamic> json) {
    return PipelineFailureItem(
      subjectId: json['subject_id'] as String,
      label: json['label'] as String?,
      error: (json['error'] as String?) ?? '',
      time: json['time'] as String?,
      media: json['media'] is Map
          ? PipelineFailureMedia.fromJson(
              Map<String, dynamic>.from(json['media'] as Map),
            )
          : null,
      post: json['post'] is Map
          ? PipelineFailurePost.fromJson(
              Map<String, dynamic>.from(json['post'] as Map),
            )
          : null,
    );
  }
}

class PipelineFailureGroup {
  final String? kind;
  final int count;
  final bool retryable;
  final bool itemRetryable;
  final List<PipelineFailureItem> items;

  PipelineFailureGroup({
    this.kind,
    required this.count,
    required this.retryable,
    required this.itemRetryable,
    required this.items,
  });

  factory PipelineFailureGroup.fromJson(Map<String, dynamic> json) {
    return PipelineFailureGroup(
      kind: json['kind'] as String?,
      count: (json['count'] as num?)?.toInt() ?? 0,
      retryable: (json['retryable'] as bool?) ?? false,
      itemRetryable: (json['item_retryable'] as bool?) ?? false,
      items: _list(json['items'], PipelineFailureItem.fromJson),
    );
  }
}

class ApiToken {
  final String id;
  final String name;
  final String prefix;
  final String? firstFour;
  final String lastFour;
  final String? libraryId;
  final String? lastUsedAt;
  final String? expiresAt;
  final String? createTime;
  final String? token;

  ApiToken({
    required this.id,
    required this.name,
    required this.prefix,
    this.firstFour,
    required this.lastFour,
    this.libraryId,
    this.lastUsedAt,
    this.expiresAt,
    this.createTime,
    this.token,
  });

  String get masked => '${prefix}_${firstFour ?? ''}...$lastFour';

  factory ApiToken.fromJson(Map<String, dynamic> json) {
    return ApiToken(
      id: json['id'] as String,
      name: (json['name'] as String?) ?? '',
      prefix: (json['prefix'] as String?) ?? '',
      firstFour: json['first_four'] as String?,
      lastFour: (json['last_four'] as String?) ?? '',
      libraryId: json['library_id'] as String?,
      lastUsedAt: json['last_used_at'] as String?,
      expiresAt: json['expires_at'] as String?,
      createTime: json['create_time'] as String?,
      token: json['token'] as String?,
    );
  }
}

class AiProviderTemplate {
  final String id;
  final String name;
  final String adapter;
  final String defaultBaseUrl;
  final String description;
  final String? catalogProviderId;

  AiProviderTemplate({
    required this.id,
    required this.name,
    required this.adapter,
    required this.defaultBaseUrl,
    required this.description,
    this.catalogProviderId,
  });

  factory AiProviderTemplate.fromJson(Map<String, dynamic> json) {
    return AiProviderTemplate(
      id: json['id'] as String,
      name: json['name'] as String,
      adapter: json['adapter'] as String,
      defaultBaseUrl: (json['defaultBaseUrl'] as String?) ?? '',
      description: (json['description'] as String?) ?? '',
      catalogProviderId: json['catalogProviderId'] as String?,
    );
  }
}

class AiProvider {
  final String id;
  final String templateId;
  final String name;
  final String baseUrl;
  final String? apiKeyHint;
  final int maxConcurrency;
  final int? requestsPerMinute;
  final String? createTime;
  final String? updateTime;

  AiProvider({
    required this.id,
    required this.templateId,
    required this.name,
    required this.baseUrl,
    this.apiKeyHint,
    required this.maxConcurrency,
    this.requestsPerMinute,
    this.createTime,
    this.updateTime,
  });

  factory AiProvider.fromJson(Map<String, dynamic> json) {
    return AiProvider(
      id: json['id'] as String,
      templateId: json['template_id'] as String,
      name: json['name'] as String,
      baseUrl: json['base_url'] as String,
      apiKeyHint: json['api_key_hint'] as String?,
      maxConcurrency: (json['max_concurrency'] as num?)?.toInt() ?? 1,
      requestsPerMinute: (json['requests_per_minute'] as num?)?.toInt(),
      createTime: json['create_time'] as String?,
      updateTime: json['update_time'] as String?,
    );
  }
}

class AiModel {
  final String id;
  final String providerId;
  final String name;
  final String displayName;
  final String category; // generation | embedding | rerank
  final Map<String, dynamic> capabilities;

  AiModel({
    required this.id,
    required this.providerId,
    required this.name,
    required this.displayName,
    required this.category,
    required this.capabilities,
  });

  bool get isGeneration => category == 'generation';
  bool get isEmbedding => category == 'embedding';
  bool get isRerank => category == 'rerank';

  int? get contextWindow => (capabilities['contextWindow'] as num?)?.toInt();
  int? get maxOutputTokens =>
      (capabilities['maxOutputTokens'] as num?)?.toInt();
  List<String> get inputModalities =>
      _stringList(capabilities['inputModalities']);
  bool get structuredOutput =>
      (capabilities['structuredOutput'] as bool?) ?? false;
  String? get reasoning => capabilities['reasoning'] as String?;
  List<String> get reasoningLevels =>
      _stringList(capabilities['reasoningLevels']);
  int? get dimension => (capabilities['dimension'] as num?)?.toInt();
  bool get mrl => (capabilities['mrl'] as bool?) ?? false;
  bool get multimodal => (capabilities['multimodal'] as bool?) ?? false;
  int? get maxInputTokens => (capabilities['maxInputTokens'] as num?)?.toInt();

  bool supportsRole(String role) {
    switch (role) {
      case 'describe':
        return isGeneration &&
            inputModalities.contains('image') &&
            structuredOutput;
      case 'imageEmbedding':
        return isEmbedding && multimodal;
      case 'textEmbedding':
        return isEmbedding;
      case 'rerank':
        return isRerank;
      default:
        return false;
    }
  }

  factory AiModel.fromJson(Map<String, dynamic> json) {
    return AiModel(
      id: json['id'] as String,
      providerId: json['provider_id'] as String,
      name: json['name'] as String,
      displayName: (json['display_name'] as String?) ?? json['name'] as String,
      category: json['category'] as String,
      capabilities: json['capabilities'] is Map
          ? Map<String, dynamic>.from(json['capabilities'] as Map)
          : const {},
    );
  }
}

class AiCatalogModel {
  final String name;
  final String displayName;
  final String category;
  final Map<String, dynamic> capabilities;
  final List<int>? supportedDimensions;
  final String? releaseDate;

  AiCatalogModel({
    required this.name,
    required this.displayName,
    required this.category,
    required this.capabilities,
    this.supportedDimensions,
    this.releaseDate,
  });

  factory AiCatalogModel.fromJson(Map<String, dynamic> json) {
    return AiCatalogModel(
      name: json['name'] as String,
      displayName: (json['displayName'] as String?) ?? json['name'] as String,
      category: json['category'] as String,
      capabilities: json['capabilities'] is Map
          ? Map<String, dynamic>.from(json['capabilities'] as Map)
          : const {},
      supportedDimensions: json['supportedDimensions'] is List
          ? (json['supportedDimensions'] as List)
                .map((e) => (e as num).toInt())
                .toList()
          : null,
      releaseDate: json['releaseDate'] as String?,
    );
  }
}

class AiCatalogGroup {
  final String name;
  final List<AiCatalogModel> models;

  AiCatalogGroup({required this.name, required this.models});

  factory AiCatalogGroup.fromJson(Map<String, dynamic> json) {
    return AiCatalogGroup(
      name: json['name'] as String,
      models: _list(json['models'], AiCatalogModel.fromJson),
    );
  }
}

class AiRoleBinding {
  final String modelId;

  AiRoleBinding({required this.modelId});

  factory AiRoleBinding.fromJson(Map<String, dynamic> json) {
    return AiRoleBinding(modelId: json['modelId'] as String);
  }

  Map<String, dynamic> toJson() => {'modelId': modelId};
}

class LibraryAiBindings {
  final AiRoleBinding? describe;
  final AiRoleBinding? textEmbedding;
  final AiRoleBinding? imageEmbedding;
  final AiRoleBinding? rerank;
  final String? language;

  LibraryAiBindings({
    this.describe,
    this.textEmbedding,
    this.imageEmbedding,
    this.rerank,
    this.language,
  });

  factory LibraryAiBindings.fromJson(Map<String, dynamic> json) {
    AiRoleBinding? binding(String key) => json[key] is Map
        ? AiRoleBinding.fromJson(Map<String, dynamic>.from(json[key] as Map))
        : null;
    return LibraryAiBindings(
      describe: binding('describe'),
      textEmbedding: binding('textEmbedding'),
      imageEmbedding: binding('imageEmbedding'),
      rerank: binding('rerank'),
      language: json['language'] as String?,
    );
  }

  Map<String, dynamic> toJson() => {
    'describe': describe?.toJson(),
    'textEmbedding': textEmbedding?.toJson(),
    'imageEmbedding': imageEmbedding?.toJson(),
    'rerank': rerank?.toJson(),
    if (language != null) 'language': language,
  };
}

class AiErrorView {
  final String message;
  final String at;
  final String? category;

  AiErrorView({required this.message, required this.at, this.category});

  factory AiErrorView.fromJson(Map<String, dynamic> json) {
    return AiErrorView(
      message: (json['message'] as String?) ?? '',
      at: (json['at'] as String?) ?? '',
      category: json['category'] as String?,
    );
  }
}

class AiCoverage {
  final int eligible;
  final int covered;
  final int unprocessable;
  final int failed;
  final int missing;
  final AiErrorView? lastFailure;

  AiCoverage({
    required this.eligible,
    required this.covered,
    required this.unprocessable,
    required this.failed,
    required this.missing,
    this.lastFailure,
  });

  factory AiCoverage.fromJson(Map<String, dynamic> json) {
    return AiCoverage(
      eligible: (json['eligible'] as num?)?.toInt() ?? 0,
      covered: (json['covered'] as num?)?.toInt() ?? 0,
      unprocessable: (json['unprocessable'] as num?)?.toInt() ?? 0,
      failed: (json['failed'] as num?)?.toInt() ?? 0,
      missing: (json['missing'] as num?)?.toInt() ?? 0,
      lastFailure: json['lastFailure'] is Map
          ? AiErrorView.fromJson(
              Map<String, dynamic>.from(json['lastFailure'] as Map),
            )
          : null,
    );
  }
}

class LibraryAiProgress {
  final int queued;
  final bool scanning;
  final bool paused;

  const LibraryAiProgress({
    required this.queued,
    required this.scanning,
    required this.paused,
  });

  bool get isWorking => queued > 0 || scanning;

  factory LibraryAiProgress.fromJson(Map<String, dynamic> json) {
    return LibraryAiProgress(
      queued: (json['queued'] as num?)?.toInt() ?? 0,
      scanning: (json['scanning'] as bool?) ?? false,
      paused: (json['paused'] as bool?) ?? false,
    );
  }
}

class AiEmbeddingSpaceStatus {
  final String role; // textEmbedding | imageEmbedding
  final String status; // ACTIVE | BUILDING | RETIRED
  final String modelId;
  final String spaceId;
  final int total;
  final int ready;
  final int pending;
  final int failed;
  final String? blocked; // low_coverage | too_many_failures
  final String? retainedUntil;
  final AiErrorView? lastError;

  AiEmbeddingSpaceStatus({
    required this.role,
    required this.status,
    required this.modelId,
    required this.spaceId,
    required this.total,
    required this.ready,
    required this.pending,
    required this.failed,
    this.blocked,
    this.retainedUntil,
    this.lastError,
  });

  factory AiEmbeddingSpaceStatus.fromJson(Map<String, dynamic> json) {
    return AiEmbeddingSpaceStatus(
      role: json['role'] as String,
      status: json['status'] as String,
      modelId: json['modelId'] as String,
      spaceId: json['spaceId'] as String,
      total: (json['total'] as num?)?.toInt() ?? 0,
      ready: (json['ready'] as num?)?.toInt() ?? 0,
      pending: (json['pending'] as num?)?.toInt() ?? 0,
      failed: (json['failed'] as num?)?.toInt() ?? 0,
      blocked: json['blocked'] as String?,
      retainedUntil: json['retainedUntil'] as String?,
      lastError: json['lastError'] is Map
          ? AiErrorView.fromJson(
              Map<String, dynamic>.from(json['lastError'] as Map),
            )
          : null,
    );
  }
}

class AiDescribeStatus {
  final String promptVersion;
  final int described;
  final int updatable;
  final int olderVersion;
  final int pending;
  final int failed;

  AiDescribeStatus({
    required this.promptVersion,
    required this.described,
    required this.updatable,
    required this.olderVersion,
    required this.pending,
    required this.failed,
  });

  factory AiDescribeStatus.fromJson(Map<String, dynamic> json) {
    return AiDescribeStatus(
      promptVersion: (json['promptVersion'] as String?) ?? '',
      described: (json['described'] as num?)?.toInt() ?? 0,
      updatable: (json['updatable'] as num?)?.toInt() ?? 0,
      olderVersion: (json['olderVersion'] as num?)?.toInt() ?? 0,
      pending: (json['pending'] as num?)?.toInt() ?? 0,
      failed: (json['failed'] as num?)?.toInt() ?? 0,
    );
  }
}

class AiConfigIssue {
  final String role;
  final bool building;
  final String message;

  AiConfigIssue({
    required this.role,
    required this.building,
    required this.message,
  });

  factory AiConfigIssue.fromJson(Map<String, dynamic> json) {
    return AiConfigIssue(
      role: json['role'] as String,
      building: (json['building'] as bool?) ?? false,
      message: (json['message'] as String?) ?? '',
    );
  }
}

class LibraryAiStatus {
  final AiCoverage? coverage;
  final LibraryAiProgress progress;
  final List<AiEmbeddingSpaceStatus> spaces;
  final AiDescribeStatus? describe;
  final List<AiConfigIssue> issues;

  LibraryAiStatus({
    this.coverage,
    required this.progress,
    required this.spaces,
    this.describe,
    required this.issues,
  });

  factory LibraryAiStatus.fromJson(Map<String, dynamic> json) {
    return LibraryAiStatus(
      coverage: json['coverage'] is Map
          ? AiCoverage.fromJson(
              Map<String, dynamic>.from(json['coverage'] as Map),
            )
          : null,
      progress: json['progress'] is Map
          ? LibraryAiProgress.fromJson(
              Map<String, dynamic>.from(json['progress'] as Map),
            )
          : const LibraryAiProgress(queued: 0, scanning: false, paused: false),
      spaces: _list(json['spaces'], AiEmbeddingSpaceStatus.fromJson),
      describe: json['describe'] is Map
          ? AiDescribeStatus.fromJson(
              Map<String, dynamic>.from(json['describe'] as Map),
            )
          : null,
      issues: _list(json['issues'], AiConfigIssue.fromJson),
    );
  }
}

class AiConnectionTestResult {
  final bool ok;
  final List<String> models;
  final String? kind;
  final String? message;

  AiConnectionTestResult({
    required this.ok,
    this.models = const [],
    this.kind,
    this.message,
  });

  factory AiConnectionTestResult.fromJson(Map<String, dynamic> json) {
    return AiConnectionTestResult(
      ok: (json['ok'] as bool?) ?? false,
      models: _stringList(json['models']),
      kind: json['kind'] as String?,
      message: json['message'] as String?,
    );
  }
}

class AiModelProbeResult {
  final String check;
  final bool ok;
  final String? message;

  AiModelProbeResult({required this.check, required this.ok, this.message});

  factory AiModelProbeResult.fromJson(Map<String, dynamic> json) {
    return AiModelProbeResult(
      check: json['check'] as String,
      ok: (json['ok'] as bool?) ?? false,
      message: json['message'] as String?,
    );
  }
}

/// File classification and draft composition rules synchronized with
/// `apps/web/app/utils/draft-media-rules.ts` and
/// `apps/server/src/lib/validation/media-composition.ts`.
class DraftMediaRules {
  static const List<String> mediaTypes = [
    'IMAGE',
    'VIDEO',
    'LIVE_PHOTO',
    'AUDIO',
    'PDF',
  ];

  static const Set<String> _ambiguousExtensions = {'mp4', 'm4s'};
  static const Set<String> _imageExtensions = {
    'apng',
    'avif',
    'gif',
    'heic',
    'heif',
    'jfif',
    'jpe',
    'jpeg',
    'jpg',
    'jxl',
    'png',
    'svg',
    'webp',
  };
  static const Set<String> _videoExtensions = {
    'avi',
    'flv',
    'm4v',
    'mkv',
    'mov',
    'ts',
    'webm',
    'wmv',
    'mp4',
  };
  static const Set<String> _audioExtensions = {
    'aac',
    'alac',
    'flac',
    'm4a',
    'mp3',
    'ogg',
    'opus',
    'wav',
    'wma',
  };
  static const Set<String> _subtitleExtensions = {'ass', 'srt', 'vtt'};

  static String getFileExtension(String fileName) {
    final baseName = fileName.split(RegExp(r'[\\/]')).last;
    final dotIndex = baseName.lastIndexOf('.');
    if (dotIndex <= 0 || dotIndex >= baseName.length - 1) return '';
    return baseName.substring(dotIndex + 1).trim().toLowerCase();
  }

  /// Returns categories from `IMAGE`, `VIDEO`, `AUDIO`, `SUBTITLE`, `PDF`.
  static List<String> getFileCategories(
    String fileName, [
    String mimeType = '',
  ]) {
    final ext = getFileExtension(fileName);
    if (_ambiguousExtensions.contains(ext)) return const ['VIDEO', 'AUDIO'];
    if (_imageExtensions.contains(ext)) return const ['IMAGE'];
    if (_videoExtensions.contains(ext)) return const ['VIDEO'];
    if (_audioExtensions.contains(ext)) return const ['AUDIO'];
    if (_subtitleExtensions.contains(ext)) return const ['SUBTITLE'];
    if (ext == 'pdf') return const ['PDF'];

    final normalizedMime = mimeType.split(';').first.trim().toLowerCase();
    if (normalizedMime == 'application/pdf') return const ['PDF'];
    if (normalizedMime == 'application/mp4' ||
        normalizedMime.contains('iso.segment')) {
      return const ['VIDEO', 'AUDIO'];
    }
    if (normalizedMime.startsWith('image/')) return const ['IMAGE'];
    if (normalizedMime.startsWith('video/')) return const ['VIDEO'];
    if (normalizedMime.startsWith('audio/')) return const ['AUDIO'];
    if (normalizedMime == 'text/vtt' ||
        normalizedMime == 'application/x-subrip' ||
        normalizedMime.contains('subtitle') ||
        normalizedMime.contains('subrip')) {
      return const ['SUBTITLE'];
    }
    return const [];
  }

  static bool canHaveCover(String mediaType) =>
      mediaType == 'VIDEO' || mediaType == 'AUDIO' || mediaType == 'PDF';

  static bool canHaveCaptions(String mediaType) =>
      mediaType == 'VIDEO' || mediaType == 'AUDIO';

  /// Returns `ORIGINAL`, `COVER`, `CAPTION`, or null when the file cannot fit.
  static String? getDraftFileRole(
    String mediaType,
    String fileName, [
    String mimeType = '',
  ]) {
    final categories = getFileCategories(fileName, mimeType);
    if (categories.contains('SUBTITLE')) {
      return canHaveCaptions(mediaType) ? 'CAPTION' : null;
    }
    if (categories.contains('IMAGE') && canHaveCover(mediaType)) {
      return 'COVER';
    }
    const allowedOriginals = {
      'IMAGE': {'IMAGE'},
      'VIDEO': {'VIDEO', 'AUDIO'},
      'AUDIO': {'AUDIO', 'VIDEO'},
      'LIVE_PHOTO': {'IMAGE', 'VIDEO'},
      'PDF': {'PDF'},
    };
    final allowed = allowedOriginals[mediaType] ?? const <String>{};
    return categories.any(allowed.contains) ? 'ORIGINAL' : null;
  }

  static bool isValidComposition(String mediaType, List<DraftFileItem> files) {
    if (files.isEmpty) return false;
    final originals = <List<String>>[];
    var covers = 0;
    for (final file in files) {
      final role = getDraftFileRole(mediaType, file.name, file.mimeType);
      if (role == null) return false;
      if (role == 'COVER') covers++;
      if (role == 'ORIGINAL') {
        originals.add(getFileCategories(file.name, file.mimeType));
      }
    }
    if (covers > 1) return false;
    switch (mediaType) {
      case 'VIDEO':
        final hasVideo = originals.any((c) => c.contains('VIDEO'));
        final pureVideoCount = originals
            .where((c) => c.length == 1 && c.first == 'VIDEO')
            .length;
        return hasVideo && pureVideoCount <= 1;
      case 'LIVE_PHOTO':
        return originals.length == 2 &&
            originals.any((c) => c.contains('IMAGE')) &&
            originals.any((c) => c.contains('VIDEO'));
      default:
        return originals.length == 1;
    }
  }

  static List<String> getCompatibleMediaTypes(List<DraftFileItem> files) {
    if (files.isEmpty) return const [];
    return mediaTypes.where((type) => isValidComposition(type, files)).toList();
  }

  static String? guessMediaType(List<DraftFileItem> files) {
    final compatible = getCompatibleMediaTypes(files);
    if (compatible.contains('VIDEO')) return 'VIDEO';
    if (compatible.contains('AUDIO')) return 'AUDIO';
    return compatible.isEmpty ? null : compatible.first;
  }

  static MediaDraftPayload buildMediaDraft({
    required String title,
    required String mediaType,
    required List<DraftFileItem> files,
    String? description,
    List<String>? tagIds,
  }) {
    final originals = <String>[];
    String? cover;
    final captions = <DraftCaptionPayload>[];
    for (final file in files) {
      final role = getDraftFileRole(mediaType, file.name, file.mimeType);
      if (role == 'ORIGINAL') {
        originals.add(file.id);
      } else if (role == 'COVER' && cover == null) {
        cover = file.id;
      } else if (role == 'CAPTION') {
        captions.add(DraftCaptionPayload(draftFileId: file.id));
      }
    }
    return MediaDraftPayload(
      title: title,
      description: description,
      type: mediaType,
      tagIds: tagIds,
      originals: originals,
      cover: cover,
      captions: captions,
    );
  }
}
