import 'dart:convert';

import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:poolcoachai/data/database/database.dart';
import 'package:poolcoachai/data/notifications/notification_log_repository.dart';
import 'package:poolcoachai/data/notifications/notification_prefs_store.dart';
import 'package:poolcoachai/data/notifications/push_platform.dart';
import 'package:poolcoachai/data/notifications/push_service.dart';
import 'package:poolcoachai/data/notifications/recommendation_seen_store.dart';
import 'package:poolcoachai/domain/notifications/notification_prefs.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../support/fake_auth.dart';

final class _PushPlatform extends PushPlatform {
  String currentPermission = 'granted';

  @override
  bool get isSupported => true;

  @override
  String? get permission => currentPermission;

  @override
  String? get timeZone => 'UTC';

  var subscribeCalls = 0;
  var unsubscribeCalls = 0;

  @override
  Future<WebPushSubscription?> subscribe(String vapidPublicKey) async {
    subscribeCalls++;
    return const WebPushSubscription(
      endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
      p256dh: 'public_key',
      auth: 'auth_key',
    );
  }

  @override
  Future<bool> unsubscribe() async {
    unsubscribeCalls++;
    return true;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test(
    'registers only after permission, stores lease, and imports shown delivery',
    () async {
      final db = AppDatabase.forTesting(NativeDatabase.memory());
      addTearDown(db.close);
      final auth = FakeAuthRepository.signedIn();
      final platform = _PushPlatform();
      final requests = <http.Request>[];
      final client = MockClient((request) async {
        requests.add(request);
        if (request.url.path.endsWith('/push/config')) {
          return http.Response(
            jsonEncode({
              'enabled': true,
              'publicKey': 'test-public',
              'seedFingerprint': 'server-seed-v1',
              'serverNow': '2026-12-01T10:00:00.000Z',
            }),
            200,
          );
        }
        if (request.url.path.endsWith('/items/notification_settings') &&
            request.method == 'GET') {
          return http.Response(jsonEncode({'data': []}), 200);
        }
        if (request.url.path.endsWith('/items/notification_settings') &&
            request.method == 'POST') {
          return http.Response(jsonEncode({'data': {}}), 200);
        }
        if (request.url.path.endsWith('/push/devices')) {
          return http.Response(
            jsonEncode({
              'deviceId': List.filled(64, 'a').join(),
              'serverKinds': ['schedule'],
              'leaseUntil': '2026-12-01T16:00:00.000Z',
              'serverNow': '2026-12-01T10:00:00.000Z',
              'enabled': true,
            }),
            200,
          );
        }
        if (request.url.path.endsWith('/items/push_deliveries')) {
          return http.Response.bytes(
            utf8.encode(
              jsonEncode({
                'data': [
                  {
                    'notification_id': 42,
                    'kind': 'schedule',
                    'key': 'slot:1',
                    'shown_at': '2026-12-01T09:00:00.000Z',
                    'title': 'PoolCoachAI',
                    'body': 'Đã đến giờ tập',
                  },
                ],
              }),
            ),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }
        return http.Response('unexpected request', 500);
      });
      final leases =
          <({String userId, Set<NotificationKind> kinds, DateTime until})>[];
      final service = PushService(
        auth: auth,
        db: db,
        now: () => DateTime.utc(2026, 12, 1, 10),
        vapidPublicKey: 'test-public',
        platform: platform,
        client: client,
        prefsStore: SharedPreferencesNotificationPrefsStore(),
        seenStore: SharedPreferencesRecommendationSeenStore(),
        onLease: ({required userId, required kinds, required until}) {
          leases.add((userId: userId, kinds: kinds, until: until));
        },
        onRemotePrefs: (_, _) {},
        onRemoteSeen: (_, _) {},
      );
      addTearDown(() {
        service.dispose();
        client.close();
      });

      await service.synchronize();

      expect(platform.subscribeCalls, 1);
      expect(leases.last.kinds, {NotificationKind.schedule});
      expect(leases.last.until, DateTime.utc(2026, 12, 1, 16));
      final registration = requests.firstWhere(
        (request) => request.url.path.endsWith('/push/devices'),
      );
      expect(
        jsonDecode(registration.body)['seedFingerprint'],
        'server-seed-v1',
      );
      expect(
        requests.any(
          (request) =>
              request.method == 'POST' &&
              request.url.path.endsWith('/items/notification_settings'),
        ),
        isTrue,
      );
      expect(
        requests.any((request) => request.url.path.endsWith('/push/devices')),
        isTrue,
      );
      expect(
        (await NotificationLogRepository(db, userId: 'u1').all()).single.id,
        42,
      );
    },
  );

  test(
    'denied permission keeps local notifications and does not subscribe',
    () async {
      final db = AppDatabase.forTesting(NativeDatabase.memory());
      addTearDown(db.close);
      final platform = _PushPlatform()..currentPermission = 'denied';
      var registrations = 0;
      final client = MockClient((request) async {
        if (request.url.path.endsWith('/push/config')) {
          return http.Response(
            jsonEncode({
              'enabled': true,
              'publicKey': 'test-public',
              'seedFingerprint': 'server-seed-v1',
            }),
            200,
          );
        }
        if (request.url.path.endsWith('/items/notification_settings')) {
          return http.Response(jsonEncode({'data': []}), 200);
        }
        if (request.method == 'POST' &&
            request.url.path.endsWith('/push/devices')) {
          registrations++;
        }
        return http.Response(jsonEncode({'data': []}), 200);
      });
      final service = PushService(
        auth: FakeAuthRepository.signedIn(),
        db: db,
        now: DateTime.now,
        vapidPublicKey: 'test-public',
        platform: platform,
        client: client,
        prefsStore: SharedPreferencesNotificationPrefsStore(),
        seenStore: SharedPreferencesRecommendationSeenStore(),
        onLease: ({required userId, required kinds, required until}) {},
        onRemotePrefs: (_, _) {},
        onRemoteSeen: (_, _) {},
      );
      addTearDown(() {
        service.dispose();
        client.close();
      });

      await service.synchronize();
      expect(platform.subscribeCalls, 0);
      expect(registrations, 0);
    },
  );
}
