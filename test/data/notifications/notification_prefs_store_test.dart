import 'package:flutter_test/flutter_test.dart';
import 'package:poolcoachai/data/notifications/notification_prefs_store.dart';
import 'package:poolcoachai/domain/notifications/notification_prefs.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('defaults to everything on for an account with nothing saved', () async {
    final prefs = await SharedPreferencesNotificationPrefsStore().load('u1');
    expect(prefs, const NotificationPrefs());
  });

  test('Gợi ý tập mới lưu theo tài khoản', () async {
    final store = SharedPreferencesNotificationPrefsStore();
    await store.save('u1', const NotificationPrefs(recommendation: false));

    expect(
      await store.load('u1'),
      const NotificationPrefs(recommendation: false),
    );
    final raw = await SharedPreferences.getInstance();
    expect(
      raw.getBool('poolcoachai:notification-prefs:v1:u1:recommendation'),
      false,
    );
  });

  test('saves per account and does not leak between accounts', () async {
    final store = SharedPreferencesNotificationPrefsStore();
    await store.save('u1', const NotificationPrefs(streak: false));
    await store.save('u2', const NotificationPrefs(maintenance: false));

    expect(await store.load('u1'), const NotificationPrefs(streak: false));
    expect(await store.load('u2'), const NotificationPrefs(maintenance: false));
    expect(await store.load('u3'), const NotificationPrefs());
  });

  test('stores the preference update time for cross-device conflict resolution', () async {
    final store = SharedPreferencesNotificationPrefsStore();
    final updatedAt = DateTime.utc(2026, 12, 1, 10);
    await store.save(
      'u1',
      const NotificationPrefs(schedule: false),
      updatedAt: updatedAt,
    );

    expect(await store.loadUpdatedAt('u1'), updatedAt);
    expect(await store.loadUpdatedAt('u2'), isNull);
  });
}
