import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:stationary/services/api_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('ApiService Server URL', () {
    setUp(() {
      SharedPreferences.setMockInitialValues({});
    });

    test('normalizeUrl handles various inputs correctly', () {
      expect(ApiService.normalizeUrl(''), '');
      expect(ApiService.normalizeUrl('   '), '');
      expect(
        ApiService.normalizeUrl('http://192.168.1.100:9400/'),
        'http://192.168.1.100:9400',
      );
      expect(
        ApiService.normalizeUrl('https://my-stationary.internal///'),
        'https://my-stationary.internal',
      );
      expect(
        ApiService.normalizeUrl('192.168.1.50:9400'),
        'http://192.168.1.50:9400',
      );
      expect(
        ApiService.normalizeUrl('  https://stationary.example.com/  '),
        'https://stationary.example.com',
      );
    });

    test('normalizeUrl picks https for public hosts and http for local ones', () {
      const cases = {
        'stationary.example.com': 'https://stationary.example.com',
        'stationary.example.com:8443/': 'https://stationary.example.com:8443',
        '172.32.0.1': 'https://172.32.0.1',
        '8.8.8.8': 'https://8.8.8.8',
        'localhost:9400': 'http://localhost:9400',
        'nas:9400': 'http://nas:9400',
        'nas.local': 'http://nas.local',
        'media.lan': 'http://media.lan',
        '10.0.0.2:9400': 'http://10.0.0.2:9400',
        '172.20.1.1': 'http://172.20.1.1',
        '127.0.0.1:9400': 'http://127.0.0.1:9400',
        '[::1]:9400': 'http://[::1]:9400',
      };
      cases.forEach((input, expected) {
        expect(ApiService.normalizeUrl(input), expected, reason: input);
      });
    });

    test('setBaseUrl and resetBaseUrl update state and persistence', () async {
      final api = ApiService();
      await api.init();

      final defaultUrl = api.defaultBaseUrl;
      expect(api.baseUrl, defaultUrl);
      expect(api.isCustomBaseUrl, isFalse);

      // Set custom base url
      String? notifiedValue;
      api.baseUrlNotifier.addListener(() {
        notifiedValue = api.baseUrlNotifier.value;
      });

      await api.setBaseUrl('http://nas.local:9400/');
      expect(api.baseUrl, 'http://nas.local:9400');
      expect(api.isCustomBaseUrl, isTrue);
      expect(notifiedValue, 'http://nas.local:9400');

      // Verify persistence by creating a fresh check
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('stationary_server_url'), 'http://nas.local:9400');

      // Reset
      await api.resetBaseUrl();
      expect(api.baseUrl, defaultUrl);
      expect(api.isCustomBaseUrl, isFalse);
      expect(prefs.getString('stationary_server_url'), isNull);
    });

    test('webLoginUrl and socialLoginUrl generate PKCE challenge URLs', () async {
      final api = ApiService();
      await api.init();
      await api.setBaseUrl('https://stationary.example.com');

      final webUri = api.webLoginUrl(
        email: 'user@example.com',
        register: true,
      );
      expect(webUri.path, '/register');
      expect(webUri.queryParameters['email'], 'user@example.com');
      final redirect = webUri.queryParameters['redirect'];
      expect(
        redirect,
        startsWith('/api/auth/mobile-callback?code_challenge='),
      );
      expect(
        Uri.parse(redirect!).queryParameters['code_challenge']?.length,
        greaterThanOrEqualTo(43),
      );

      final socialUri = api.socialLoginUrl('github');
      expect(socialUri.path, '/api/auth/login/social/github');
      expect(
        socialUri.queryParameters['code_challenge']?.length,
        greaterThanOrEqualTo(43),
      );

      await api.resetBaseUrl();
    });
  });
}
