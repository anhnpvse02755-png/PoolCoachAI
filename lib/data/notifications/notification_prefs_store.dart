import 'package:poolcoachai/domain/notifications/notification_prefs.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Nơi lưu cài đặt thông báo theo tài khoản, chỉ trên máy này.
abstract class NotificationPrefsStore {
  Future<NotificationPrefs> load(String userId);

  Future<DateTime?> loadUpdatedAt(String userId);

  Future<void> save(
    String userId,
    NotificationPrefs prefs, {
    DateTime? updatedAt,
  });
}

/// Lưu bằng shared_preferences (localStorage trên web). Mỗi loại một khoá
/// theo tài khoản; khoá vắng nghĩa là mặc định (bật).
class SharedPreferencesNotificationPrefsStore
    implements NotificationPrefsStore {
  static String _key(String userId, NotificationKind kind) =>
      'poolcoachai:notification-prefs:v1:$userId:${kind.name}';
  static String _updatedKey(String userId) =>
      'poolcoachai:notification-prefs:v1:$userId:updated-at';

  @override
  Future<NotificationPrefs> load(String userId) async {
    final store = await SharedPreferences.getInstance();
    var prefs = const NotificationPrefs();
    for (final kind in NotificationKind.values) {
      final value = store.getBool(_key(userId, kind));
      if (value != null) prefs = prefs.toggled(kind, value);
    }
    return prefs;
  }

  @override
  Future<DateTime?> loadUpdatedAt(String userId) async {
    final value = (await SharedPreferences.getInstance()).getString(
      _updatedKey(userId),
    );
    return value == null ? null : DateTime.tryParse(value);
  }

  @override
  Future<void> save(
    String userId,
    NotificationPrefs prefs, {
    DateTime? updatedAt,
  }) async {
    final store = await SharedPreferences.getInstance();
    for (final kind in NotificationKind.values) {
      await store.setBool(_key(userId, kind), prefs.isEnabled(kind));
    }
    await store.setString(
      _updatedKey(userId),
      (updatedAt ?? DateTime.now()).toUtc().toIso8601String(),
    );
  }
}
