import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:poolcoachai/data/notifications/notification_scheduler.dart';
import 'package:web/web.dart' as web;

@JS('globalThis.Notification')
external JSFunction? get _browserNotification;

class NotificationPlatform {
  // ignore: avoid_unused_constructor_parameters
  NotificationPlatform({NotificationScheduler? scheduler});

  /// Dịch vụ đặt vào đây để nhận lần chạm thông báo.
  void Function(String payload)? _onTap;

  set onTap(void Function(String payload)? callback) {
    _onTap = callback;
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    if (api == null) return;
    final handler = callback == null
        ? null
        : ((JSString payload) => callback(payload.toDart)).toJS;
    api.setProperty('onTap'.toJS, handler);
  }

  /// Trình duyệt không có thông báo mở app từ trạng thái đóng.
  Future<String?> takeLaunchPayload() =>
      Future.value(Uri.base.queryParameters['n']);

  /// Trình duyệt không đặt lịch được: dịch vụ tự kiểm tra bằng timer.
  NotificationScheduler? get scheduler => null;

  Future<void> loadPermission() async {}

  bool get isSupported => _browserNotification != null;

  String? get permission => isSupported ? web.Notification.permission : null;

  Future<String?> requestPermission() async {
    if (!isSupported) return null;
    return (await web.Notification.requestPermission().toDart).toDart;
  }

  void show({
    required String title,
    required String body,
    required String tag,
    required String payload,
  }) {
    final notification = web.Notification(
      title,
      web.NotificationOptions(body: body, tag: tag),
    );
    notification.onclick = (web.Event _) {
      _onTap?.call(payload);
      web.window.focus();
      notification.close();
    }.toJS;
  }

  String? readValue(String key) => web.window.localStorage.getItem(key);

  void writeValue(String key, String value) {
    web.window.localStorage.setItem(key, value);
  }
}

NotificationPlatform createNotificationPlatform() => NotificationPlatform();
