import 'package:flutter_test/flutter_test.dart';
import 'package:stationary/models.dart';

PostContextNode saved(String eid) => PostContextNode(
  source: 'X',
  eid: eid,
  post: PostListItem(id: eid, title: '', tags: const [], media: const []),
);

PostContextNode missing(String eid) =>
    PostContextNode(source: 'X', eid: eid, url: 'https://x.com/i/status/$eid');

List<String> rows(PostContext context) => conversationOf(context)
    .map(
      (row) => switch (row) {
        ConversationGap(:final url) => 'gap:${url ?? 'no link'}',
        ConversationPost(:final node) => 'post:${node.eid}',
      },
    )
    .toList();

void main() {
  group('conversationOf', () {
    test('a complete chain lists the root, then the parents top down', () {
      expect(
        rows(
          PostContext(
            root: saved('r'),
            parents: [saved('p2'), saved('p1'), saved('r')],
          ),
        ),
        ['post:r', 'post:p1', 'post:p2'],
      );
    });

    test(
      'a chain that stops at an unsaved post short of the root has a gap linking to that post',
      () {
        expect(
          rows(
            PostContext(root: saved('r'), parents: [saved('p1'), missing('m')]),
          ),
          ['post:r', 'gap:https://x.com/i/status/m', 'post:p1'],
        );
      },
    );

    test(
      'a chain that stops at a saved post naming no parent has a gap without a link',
      () {
        expect(
          rows(
            PostContext(root: saved('r'), parents: [saved('p1'), saved('q')]),
          ),
          ['post:r', 'gap:no link', 'post:q', 'post:p1'],
        );
        expect(rows(PostContext(root: missing('r'), parents: [saved('q')])), [
          'post:r',
          'gap:no link',
          'post:q',
        ]);
      },
    );

    test(
      'a reply that names its root but no parent has a gap without a link',
      () {
        expect(rows(PostContext(root: saved('r'))), ['post:r', 'gap:no link']);
      },
    );

    test('without a root, only an unsaved parent leaves a gap', () {
      expect(rows(PostContext(parents: [saved('p1'), missing('m')])), [
        'gap:https://x.com/i/status/m',
        'post:p1',
      ]);
      expect(rows(PostContext(parents: [saved('p1'), saved('p2')])), [
        'post:p2',
        'post:p1',
      ]);
    });

    test('a chain that reaches an unsaved root has no gap', () {
      expect(
        rows(
          PostContext(root: missing('r'), parents: [saved('p1'), missing('r')]),
        ),
        ['post:r', 'post:p1'],
      );
    });

    test('a post with no conversation has no rows', () {
      expect(rows(const PostContext()), isEmpty);
      expect(conversationOf(null), isEmpty);
    });
  });

  group('postLayout', () {
    test('a post without media reads as text, whatever its context', () {
      expect(postLayout(mediaCount: 0, threadLength: null), PostLayout.reading);
      expect(postLayout(mediaCount: 0, threadLength: 0), PostLayout.reading);
    });

    test(
      'a post with media waits for its thread, then reads as text only when its author continues it',
      () {
        expect(postLayout(mediaCount: 2, threadLength: null), isNull);
        expect(postLayout(mediaCount: 2, threadLength: 3), PostLayout.reading);
        expect(postLayout(mediaCount: 2, threadLength: 0), PostLayout.stage);
      },
    );
  });

  test(
    'the context endpoint parses saved and unsaved nodes and the thread',
    () {
      final context = PostContext.fromJson({
        'quotes': [
          {
            'source': 'X',
            'eid': 'q',
            'url': 'https://x.com/i/status/q',
            'post': null,
          },
        ],
        'question': null,
        'root': {
          'source': 'X',
          'eid': 'r',
          'url': null,
          'post': {
            'id': 'post-r',
            'library_id': 'lib',
            'type': 'TEXT',
            'title': 'Root',
            'description': 'The whole root text',
            'source': 'X',
            'tags': <String>[],
            'author_name': 'alice',
            'media': <Object>[],
            'quote_cover': {
              'medium': {
                'url': 'https://cdn.test/m.avif',
                'width': 720,
                'height': 480,
              },
            },
            'rating': null,
            'error_kind': null,
          },
        },
        'parents': <Object>[],
        'thread': [
          {
            'id': 'post-t',
            'title': 'Next',
            'description': 'More',
            'media': <Object>[],
            'quote_cover': null,
          },
        ],
      });
      expect(context.quotes.single.post, isNull);
      expect(context.quotes.single.url, 'https://x.com/i/status/q');
      expect(context.root!.post!.description, 'The whole root text');
      expect(
        context.root!.post!.quoteCover!.thumbnail!.url,
        'https://cdn.test/m.avif',
      );
      expect(context.thread.single.id, 'post-t');
      expect(context.thread.single.quoteCover, isNull);
    },
  );

  group('replyLine', () {
    final strings = <String, String Function(Map<String, Object?>)>{
      'post_detail.context.reply_to': (p) => 'Replying to ${p['author']}',
      'post_detail.context.reply': (_) => 'Reply',
    };
    String t(String key, [Map<String, Object?> params = const {}]) =>
        strings[key]?.call(params) ?? key;

    test('names the parent\'s author, without @, then the root\'s title', () {
      expect(
        replyLine(
          const PostReplyTo(authorName: '道寿散人', rootTitle: 'On Japan'),
          t,
        ),
        'Replying to 道寿散人 · On Japan',
      );
      expect(
        replyLine(const PostReplyTo(authorName: 'Ruier'), t),
        'Replying to Ruier',
      );
    });

    test('leaves out the author that is not saved', () {
      expect(
        replyLine(const PostReplyTo(rootTitle: 'On Japan'), t),
        'Reply · On Japan',
      );
    });

    test('still says it is a reply when neither is saved', () {
      expect(replyLine(const PostReplyTo(), t), 'Reply');
    });

    test('is null for a post that replies to nothing', () {
      expect(replyLine(null, t), isNull);
    });

    test('a list item reads reply_to, and tolerates it missing', () {
      final reply = PostListItem.fromJson({
        'id': 'p',
        'title': 'T',
        'reply_to': {'author_name': '道寿散人', 'root_title': null},
      });
      expect(reply.replyTo!.authorName, '道寿散人');
      expect(reply.replyTo!.rootTitle, isNull);
      expect(PostListItem.fromJson({'id': 'p', 'title': 'T'}).replyTo, isNull);
      expect(
        PostListItem.fromJson({
          'id': 'p',
          'title': 'T',
          'reply_to': null,
        }).replyTo,
        isNull,
      );
    });
  });
}
