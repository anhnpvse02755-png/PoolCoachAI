import 'dart:js_interop';
import 'dart:js_interop_unsafe';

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

  bool get isSupported {
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    return api != null;
  }

  String? get permission {
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    final value = api?.getProperty<JSString?>('permission'.toJS);
    return value?.toDart;
  }

  String? get timeZone {
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    final value = api?.getProperty<JSString?>('timeZone'.toJS);
    return value?.toDart;
  }

  set onShown(void Function()? callback) {
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    if (api == null) return;
    final handler = callback == null ? null : (() => callback()).toJS;
    api.setProperty('onShown'.toJS, handler);
  }

  Future<WebPushSubscription?> subscribe(String vapidPublicKey) async {
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    if (api == null || vapidPublicKey.isEmpty) return null;
    final fn = api.getProperty<JSFunction?>('subscribe'.toJS);
    if (fn == null) return null;
    final promise = fn.callMethod<JSPromise<JSObject?>>(
      'call'.toJS,
      api,
      vapidPublicKey.toJS,
    );
    final result = await promise.toDart;
    if (result == null) return null;
    return WebPushSubscription(
      endpoint: result.getProperty<JSString>('endpoint'.toJS).toDart,
      p256dh: result.getProperty<JSString>('p256dh'.toJS).toDart,
      auth: result.getProperty<JSString>('auth'.toJS).toDart,
    );
  }

  Future<bool> unsubscribe() async {
    final api = globalContext.getProperty<JSObject?>('poolCoachPush'.toJS);
    if (api == null) return true;
    final fn = api.getProperty<JSFunction?>('unsubscribe'.toJS);
    if (fn == null) return true;
    final promise = fn.callMethod<JSPromise<JSBoolean>>('call'.toJS, api);
    return (await promise.toDart).toDart;
  }
}
