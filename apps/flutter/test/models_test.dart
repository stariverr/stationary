import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stationary/l10n/app_localizations.dart';
import 'package:stationary/models.dart';
import 'package:stationary/theme/app_theme.dart';

void main() {
  test('media detail parses originals, captions and manifest playback', () {
    final media = Media.fromJson({
      'id': 'm1',
      'type': 'VIDEO',
      'sort_order': 0,
      'url': 'https://cdn.test/video.mp4',
      'width': 1080,
      'height': 1920,
      'duration': 12.5,
      'previews': {
        'large': {
          'url': 'https://cdn.test/l.avif',
          'width': 810,
          'height': 1440,
        },
      },
      'cover': null,
      'playback': {
        'direct_url': 'https://cdn.test/video.mp4',
        'direct_mime_type': 'video/mp4',
        'hls_url': '/api/media/m1/manifest.m3u8?sig=x',
        'dash_url': '/api/media/m1/manifest.mpd?sig=x',
        'duration': 12.5,
        'video': {
          'id': 'v',
          'codec': 'h264',
          'codec_string': 'avc1.640028',
          'width': 1920,
          'height': 1080,
          'rotation': 90,
          'frame_rate': 29.97,
        },
        'audio_tracks': [
          {
            'id': 'a1',
            'codec': 'aac',
            'codec_string': 'mp4a.40.2',
            'language': 'en',
            'label': null,
            'is_default': false,
            'channels': 2,
            'in_direct': true,
            'in_manifest': true,
          },
          {
            'id': 'a2',
            'codec': 'aac',
            'codec_string': null,
            'language': 'ja',
            'label': 'Japanese',
            'is_default': true,
            'channels': 6,
            'in_direct': false,
            'in_manifest': true,
          },
        ],
        'captions': [
          {
            'id': 'c1',
            'language': 'en',
            'label': null,
            'is_default': true,
            'vtt_url': 'https://cdn.test/c1.vtt',
          },
        ],
        'lyrics': [
          {
            'id': 'l1',
            'language': 'jpn',
            'label': null,
            'is_default': true,
            'timing': 'NONE',
            'lrc_url': 'https://cdn.test/l1.lrc',
          },
        ],
      },
      'originals': [
        {
          'id': 'o1',
          'kind': 'VIDEO',
          'url': 'https://cdn.test/video.mp4',
          'mime_type': 'video/mp4',
          'size': 1000,
          'status': 'COMPLETED',
          'last_error': null,
        },
      ],
      'captions': [
        {
          'id': 'c1',
          'origin': 'UPLOAD',
          'language': 'en',
          'label': null,
          'is_default': true,
          'status': 'COMPLETED',
          'last_error': null,
          'vtt_url': 'https://cdn.test/c1.vtt',
        },
        {
          'id': 'c2',
          'origin': 'UPLOAD',
          'language': null,
          'label': null,
          'is_default': false,
          'status': 'PENDING',
          'last_error': null,
          'vtt_url': null,
        },
      ],
    });

    expect(media.width, 1080);
    expect(media.duration, 12.5);
    expect(media.previews.poster?.width, 810);
    expect(media.originals.single.kind, 'VIDEO');
    expect(media.captions.map((c) => c.vttUrl), [
      'https://cdn.test/c1.vtt',
      null,
    ]);
    final playback = media.playback!;
    expect(playback.sourceUrl, '/api/media/m1/manifest.m3u8?sig=x');
    expect(playback.video?.rotation, 90);
    expect(playback.audioTracks.map((a) => a.isDefault), [false, true]);
    expect(playback.captions.single.vttUrl, 'https://cdn.test/c1.vtt');
    expect(playback.lyrics.single.lrcUrl, 'https://cdn.test/l1.lrc');
    expect(playback.lyrics.single.timing, 'NONE');
  });

  test('several tracks in the original play directly despite a manifest', () {
    PlaybackAudioTrack track(String id, {bool inManifest = true}) =>
        PlaybackAudioTrack(
          id: id,
          codec: 'aac',
          isDefault: id == 'a1',
          channels: 2,
          inDirect: true,
          inManifest: inManifest,
        );
    final playback = MediaPlayback(
      directUrl: 'https://cdn.test/video.mp4',
      directMimeType: 'video/mp4',
      hlsUrl: '/api/media/m1/manifest.m3u8?sig=x',
      audioTracks: [track('a1'), track('a2')],
      captions: const [],
      lyrics: const [],
    );
    expect(playback.sourceUrl, 'https://cdn.test/video.mp4');
    expect(playback.playableAudioTracks.map((a) => a.id), ['a1', 'a2']);
    expect(playback.unavailableAudioTracks, isEmpty);

    final external = MediaPlayback(
      directUrl: 'https://cdn.test/video.mp4',
      directMimeType: 'video/mp4',
      hlsUrl: '/api/media/m1/manifest.m3u8?sig=x',
      audioTracks: [
        track('a1'),
        PlaybackAudioTrack(
          id: 'mp3',
          codec: 'mp3',
          isDefault: false,
          channels: 2,
          inDirect: false,
          inManifest: false,
        ),
        PlaybackAudioTrack(
          id: 'm4a',
          codec: 'aac',
          isDefault: false,
          channels: 2,
          inDirect: false,
          inManifest: true,
        ),
      ],
      captions: const [],
      lyrics: const [],
    );
    expect(external.sourceUrl, '/api/media/m1/manifest.m3u8?sig=x');
    expect(external.playableAudioTracks.map((a) => a.id), ['a1', 'm4a']);
    expect(external.unavailableAudioTracks.single.id, 'mp3');
  });

  test('media without a manifest plays its original directly', () {
    final playback = MediaPlayback.fromJson({
      'direct_url': 'https://cdn.test/video.mp4',
      'direct_mime_type': 'video/mp4',
      'hls_url': null,
      'dash_url': null,
      'duration': null,
      'video': null,
      'audio_tracks': [],
      'captions': [],
      'lyrics': [],
    });
    expect(playback.sourceUrl, 'https://cdn.test/video.mp4');
  });

  test('post list media carries its main original url and previews', () {
    final item = MediaPreview.fromJson({
      'id': 'm1',
      'post_id': 'p1',
      'type': 'VIDEO',
      'sort_order': 0,
      'url': 'https://cdn.test/video.mp4',
      'previews': {
        'medium': {
          'url': 'https://cdn.test/m.avif',
          'width': 405,
          'height': 720,
        },
      },
    });
    expect(item.url, 'https://cdn.test/video.mp4');
    expect(item.toMedia().previews.thumbnail?.width, 405);
    expect(item.toMedia().playback, isNull);
  });

  test('MediaListItem parses search metadata, rating copyWith, and toMedia', () {
    final item = MediaListItem.fromJson({
      'id': 'ml-1',
      'eid': 'eid-1',
      'post_id': 'post-1',
      'source': 'BILIBILI',
      'title': 'Sample Clip',
      'description': 'Desc',
      'type': 'VIDEO',
      'sort_order': 2,
      'create_time': '2026-01-01T00:00:00Z',
      'published_time': '2025-12-31T12:00:00Z',
      'post_media_count': 4,
      'media_count': 4,
      'media_url': 'https://cdn.test/clip.mp4',
      'mime_type': 'video/mp4',
      'width': 1920,
      'height': 1080,
      'duration': 42.0,
      'sync_status': 'FAILED',
      'error_kind': 'NETWORK',
      'ai_status': 'COMPLETED',
      'score': 0.92,
      'rating': 4,
      'matched_details': {
        'keyword': {'title': 'Sample Clip'},
        'text_semantic': {'distance': 0.12, 'caption': 'A sample video'},
        'visual_semantic': {
          'distance': 0.25,
          'scene': 'outdoor',
          'styles': ['cinematic'],
        },
        'rerank': {'score': 0.95},
      },
    });

    expect(item.id, 'ml-1');
    expect(item.url, 'https://cdn.test/clip.mp4');
    expect(item.postMediaCount, 4);
    expect(item.score, 0.92);
    expect(item.rating, 4);
    expect(item.matchedDetails?.hasKeyword, isTrue);
    expect(item.matchedDetails?.hasTextSemantic, isTrue);
    expect(item.matchedDetails?.hasVisualSemantic, isTrue);
    expect(item.matchedDetails?.hasRerank, isTrue);
    expect(item.matchedDetails?.rerankScore, 0.95);

    final updated = item.copyWith(rating: 5);
    expect(updated.rating, 5);
    final cleared = updated.copyWith(clearRating: true);
    expect(cleared.rating, isNull);

    final media = item.toMedia();
    expect(media.id, 'ml-1');
    expect(media.postId, 'post-1');
    expect(media.syncStatus, 'FAILED');
    expect(media.errorKind, 'NETWORK');
    expect(media.rating, 4);
  });

  test('NoteItem parses author and detects edited state', () {
    final unedited = NoteItem.fromJson({
      'id': 'n1',
      'body': 'Initial note',
      'created_by': {'id': 'u1', 'name': 'Alice'},
      'updated_by': {'id': 'u1', 'name': 'Alice'},
      'create_time': '2026-02-01T10:00:00Z',
      'update_time': '2026-02-01T10:00:00Z',
    });
    expect(unedited.isEdited, isFalse);
    expect(unedited.createdBy?.name, 'Alice');

    final edited = NoteItem.fromJson({
      'id': 'n2',
      'body': 'Edited note',
      'created_by': {'id': 'u1', 'name': 'Alice'},
      'create_time': '2026-02-01T10:00:00Z',
      'update_time': '2026-02-01T11:00:00Z',
    });
    expect(edited.isEdited, isTrue);
    expect(edited.body, 'Edited note');
  });

  test('TagItem parses aliases, status, source, and counts', () {
    final tag = TagItem.fromJson({
      'id': 't1',
      'name': 'Landscape',
      'normalized_name': 'landscape',
      'aliases': ['scenery', 'nature'],
      'color': 'oklch(0.68 0.19 148)',
      'status': 'CANDIDATE',
      'source': 'AI',
      'post_count': 12,
      'media_count': 34,
    });
    expect(tag.id, 't1');
    expect(tag.name, 'Landscape');
    expect(tag.aliases, ['scenery', 'nature']);
    expect(tag.color, 'oklch(0.68 0.19 148)');
    expect(tag.status, 'CANDIDATE');
    expect(tag.source, 'AI');
    expect(tag.postCount, 12);
    expect(tag.mediaCount, 34);
  });

  test('DraftFileItem and MediaDraftPayload serialize and parse correctly', () {
    final draft = DraftFileItem.fromJson({
      'id': 'df-1',
      'file_id': 'f-1',
      'name': 'movie.mp4',
      'size': 2048,
      'mime_type': 'video/mp4',
      'url': 'https://cdn.test/movie.mp4',
      'create_time': '2026-03-01T00:00:00Z',
    });
    expect(draft.id, 'df-1');
    expect(draft.fileId, 'f-1');
    expect(draft.size, 2048);

    final payload = MediaDraftPayload(
      title: 'My Video',
      description: 'Description',
      type: 'VIDEO',
      tagIds: const ['t1'],
      originals: [draft.id],
      cover: 'df-cover',
      captions: [
        DraftCaptionPayload(
          draftFileId: 'df-sub',
          language: 'en',
          label: 'English',
          isDefault: true,
        ),
      ],
    );
    final json = payload.toJson();
    expect(json['title'], 'My Video');
    expect(json['type'], 'VIDEO');
    expect(json['originals'], ['df-1']);
    expect(json['cover'], 'df-cover');
    expect((json['captions'] as List).single['is_default'], isTrue);
  });

  test('TrashItem and TrashListResult parse post and media items', () {
    final result = TrashListResult.fromJson({
      'total': 2,
      'page': 1,
      'count': 20,
      'list': [
        {
          'item_type': 'post',
          'id': 'p-trash',
          'library_id': 'lib-1',
          'title': 'Deleted Post',
          'source': 'XHS',
          'media_count': 3,
          'tags': ['tag1'],
          'recycle_time': '2026-03-02T00:00:00Z',
        },
        {
          'item_type': 'media',
          'id': 'm-trash',
          'library_id': 'lib-1',
          'type': 'IMAGE',
          'source': 'INTERNAL',
          'recycle_time': '2026-03-02T01:00:00Z',
        },
      ],
    });
    expect(result.total, 2);
    expect(result.list, hasLength(2));
    expect(result.list[0].isPost, isTrue);
    expect(result.list[0].isMedia, isFalse);
    expect(result.list[0].mediaCount, 3);
    expect(result.list[1].isMedia, isTrue);
    expect(result.list[1].mediaType, 'IMAGE');
  });

  test('PipelineStatus and LibraryPipelines compute blocked and active state', () {
    final pipelines = LibraryPipelines.fromJson({
      'paused': false,
      'pipelines': [
        {
          'pipeline': 'download',
          'queued': 3,
          'running': 1,
          'retrying': 0,
          'failed': 0,
          'scanning': false,
          'oldest_seconds': 30,
          'blocked_seconds': 0,
        },
        {
          'pipeline': 'ai.describe',
          'queued': 0,
          'running': 0,
          'retrying': 2,
          'failed': 1,
          'scanning': false,
          'oldest_seconds': 240,
          'blocked_seconds': 180,
        },
      ],
    });
    expect(pipelines.paused, isFalse);
    expect(pipelines.pipelines[0].isActive, isTrue);
    expect(pipelines.pipelines[0].isBlocked, isFalse);
    expect(pipelines.pipelines[1].isBlocked, isTrue);
    expect(pipelines.pipelines[1].failed, 1);
    expect(pipelines.maxBlockedSeconds, 180);
  });

  test('ApiToken formats masked token preview', () {
    final token = ApiToken.fromJson({
      'id': 'tok-1',
      'name': 'CLI Token',
      'prefix': 'stn',
      'first_four': 'ab12',
      'last_four': 'xy89',
      'library_id': 'lib-1',
      'token': 'stn_ab12secret_xy89',
    });
    expect(token.masked, 'stn_ab12...xy89');
    expect(token.token, 'stn_ab12secret_xy89');
    expect(token.libraryId, 'lib-1');
  });

  test('AiProvider, AiModel, and LibraryAiBindings parse and check roles', () {
    final provider = AiProvider.fromJson({
      'id': 'prov-1',
      'template_id': 'openai',
      'name': 'OpenAI',
      'base_url': 'https://api.openai.com/v1',
      'api_key_hint': 'sk-...1234',
      'max_concurrency': 4,
      'requests_per_minute': 60,
    });
    expect(provider.name, 'OpenAI');
    expect(provider.maxConcurrency, 4);
    expect(provider.requestsPerMinute, 60);

    final visionModel = AiModel.fromJson({
      'id': 'm-gen',
      'provider_id': 'prov-1',
      'name': 'gpt-4o',
      'display_name': 'GPT-4o',
      'category': 'generation',
      'capabilities': {
        'contextWindow': 128000,
        'inputModalities': ['text', 'image'],
        'structuredOutput': true,
      },
    });
    expect(visionModel.isGeneration, isTrue);
    expect(visionModel.supportsRole('describe'), isTrue);
    expect(visionModel.supportsRole('textEmbedding'), isFalse);

    final embedModel = AiModel.fromJson({
      'id': 'm-emb',
      'provider_id': 'prov-1',
      'name': 'clip-embed',
      'category': 'embedding',
      'capabilities': {'dimension': 1024, 'multimodal': true, 'mrl': true},
    });
    expect(embedModel.isEmbedding, isTrue);
    expect(embedModel.supportsRole('textEmbedding'), isTrue);
    expect(embedModel.supportsRole('imageEmbedding'), isTrue);
    expect(embedModel.supportsRole('rerank'), isFalse);

    final rerankModel = AiModel.fromJson({
      'id': 'm-rr',
      'provider_id': 'prov-1',
      'name': 'bge-reranker',
      'category': 'rerank',
      'capabilities': {'maxInputTokens': 8192},
    });
    expect(rerankModel.isRerank, isTrue);
    expect(rerankModel.supportsRole('rerank'), isTrue);

    final bindings = LibraryAiBindings.fromJson({
      'describe': {'modelId': 'm-gen'},
      'textEmbedding': {'modelId': 'm-emb'},
      'imageEmbedding': {'modelId': 'm-emb'},
      'rerank': {'modelId': 'm-rr'},
      'language': 'zh-Hans',
    });
    expect(bindings.describe?.modelId, 'm-gen');
    expect(bindings.language, 'zh-Hans');
    expect(bindings.toJson()['textEmbedding'], {'modelId': 'm-emb'});
  });

  test('DraftMediaRules classifies files and validates compositions', () {
    expect(DraftMediaRules.getFileExtension('/tmp/Photo.HEIC'), 'heic');
    expect(DraftMediaRules.getFileCategories('clip.mp4'), ['VIDEO', 'AUDIO']);
    expect(DraftMediaRules.getFileCategories('track.flac'), ['AUDIO']);
    expect(DraftMediaRules.getFileCategories('subs.vtt'), ['SUBTITLE']);
    expect(DraftMediaRules.getFileCategories('doc.pdf'), ['PDF']);

    final img = DraftFileItem(
      id: 'd-img',
      fileId: 'f1',
      name: 'cover.jpg',
      size: 100,
      mimeType: 'image/jpeg',
      url: '',
      createTime: '',
    );
    final vid = DraftFileItem(
      id: 'd-vid',
      fileId: 'f2',
      name: 'clip.mp4',
      size: 200,
      mimeType: 'video/mp4',
      url: '',
      createTime: '',
    );
    final sub = DraftFileItem(
      id: 'd-sub',
      fileId: 'f3',
      name: 'en.srt',
      size: 50,
      mimeType: 'application/x-subrip',
      url: '',
      createTime: '',
    );

    expect(
      DraftMediaRules.getDraftFileRole('VIDEO', img.name, img.mimeType),
      'COVER',
    );
    expect(
      DraftMediaRules.getDraftFileRole('VIDEO', sub.name, sub.mimeType),
      'CAPTION',
    );
    expect(
      DraftMediaRules.getDraftFileRole('IMAGE', sub.name, sub.mimeType),
      isNull,
    );
    expect(
      DraftMediaRules.getCompatibleMediaTypes([img, vid]),
      containsAll(['VIDEO', 'LIVE_PHOTO']),
    );
    expect(DraftMediaRules.guessMediaType([vid, img, sub]), 'VIDEO');

    final draftPayload = DraftMediaRules.buildMediaDraft(
      title: 'Clip',
      mediaType: 'VIDEO',
      files: [vid, img, sub],
    );
    expect(draftPayload.originals, ['d-vid']);
    expect(draftPayload.cover, 'd-img');
    expect(draftPayload.captions.single.draftFileId, 'd-sub');
  });

  test('TagColorUtils parses hex and oklch colors safely', () {
    expect(TagColorUtils.parseCssColor('#f43f5e'), const Color(0xFFF43F5E));
    expect(TagColorUtils.parseCssColor('#0f8'), const Color(0xFF00FF88));
    expect(TagColorUtils.parseCssColor('oklch(0.68 0.19 148)'), isNotNull);
    expect(TagColorUtils.parseCssColor('invalid'), isNull);
  });

  test('AppLocalizations translates en and zh keys with params', () {
    const en = AppLocalizations(Locale('en'));
    const zh = AppLocalizations(Locale('zh'));
    expect(en.t('common.selected_count', {'count': 3}), '3 selected');
    expect(zh.t('common.selected_count', {'count': 3}), '已选 3 项');
    expect(en.platform('XHS'), 'RedNote');
    expect(zh.platform('XHS'), '小红书');
    expect(en.mediaType('LIVE_PHOTO'), 'Live Photo');
    expect(zh.mediaType('LIVE_PHOTO'), '实况照片');
  });
}
