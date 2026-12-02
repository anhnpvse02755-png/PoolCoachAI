class WebPushSubscription {
  const WebPushSubscription({
    required this.endpoint,
    required this.p256dh,
    required this.auth,
  });
  final String endpoint;
  final String p256dh;
  final String auth;
}

class PushPlatform {
  const PushPlatform();
  bool get isSupported => false;
  String? get permission => null;
  String? get timeZone => 'UTC';
  set onShown(void Function()? callback) {}
  Future<WebPushSubscription?> subscribe(String vapidPublicKey) async => null;
  Future<bool> unsubscribe() async => true;
}
