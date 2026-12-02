import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:poolcoachai/core/config.dart';
import 'package:poolcoachai/data/database/database.dart';
import 'package:poolcoachai/data/notifications/notification_log_repository.dart';
import 'package:poolcoachai/data/notifications/notification_prefs_store.dart';
import 'package:poolcoachai/data/notifications/push_platform.dart';
import 'package:poolcoachai/data/notifications/recommendation_seen_store.dart';
import 'package:poolcoachai/data/repositories/auth_repository.dart';
import 'package:poolcoachai/domain/auth.dart';
import 'package:poolcoachai/domain/notifications/notification_plan.dart';
import 'package:poolcoachai/domain/notifications/notification_prefs.dart';
import 'package:poolcoachai/domain/notifications/recommendation_reminder.dart';
import 'package:poolcoachai/domain/skill_category.dart';
import 'package:shared_preferences/shared_preferences.dart';

class PushService {
  PushService({
    required this.auth,
    required this.db,
    required this.now,
    required this.vapidPublicKey,
    required this.onLease,
    required this.prefsStore,
    required this.seenStore,
    required this.onRemotePrefs,
    required this.onRemoteSeen,
    PushPlatform? platform,
    http.Client? client,
  }) : _platform = platform ?? const PushPlatform(),
       _client = client ?? http.Client(),
       _ownsClient = client == null;

  final AuthRepository auth;
  final AppDatabase db;
  final DateTime Function() now;
  final String vapidPublicKey;
  final void Function({
    required String userId,
    required Set<NotificationKind> kinds,
    required DateTime until,
  })
  onLease;
  final NotificationPrefsStore prefsStore;
  final RecommendationSeenStore seenStore;
  final void Function(String userId, NotificationPrefs prefs) onRemotePrefs;
  final void Function(String userId, SeenRecommendation? seen) onRemoteSeen;
  final PushPlatform _platform;
  final http.Client _client;
  final bool _ownsClient;
  StreamSubscription<AuthState>? _authSubscription;
  Timer? _refreshTimer;
  bool _started = false;
  bool _disposed = false;
  String? _knownUserId;
  Future<void> _settingsChain = Future.value();

  static const _leasePrefix = 'poolcoachai:push-registration:v1:';
  static const _refreshEvery = Duration(minutes: 30);

  void start() {
    if (_started || _disposed) return;
    _started = true;
    _platform.onShown = () => unawaited(pullDeliveries());
    unawaited(synchronize());
    _authSubscription = auth.watchSession().listen((state) {
      unawaited(_sync(state));
    });
    _refreshTimer = Timer.periodic(
      _refreshEvery,
      (_) => unawaited(synchronize()),
    );
  }

  Future<void> synchronize() => _sync(auth.current);

  Future<void> _sync(AuthState state) async {
    if (_disposed) return;
    if (state is! SignedIn) {
      if (_knownUserId != null) {
        await unregister(userId: _knownUserId);
      }
      _knownUserId = null;
      return;
    }
    final userId = state.userId;
    _knownUserId = userId;
    await _applyStoredLease(userId);
    if (!_stillSignedIn(userId)) return;
    if (!_platform.isSupported ||
        vapidPublicKey.isEmpty ||
        !_stillSignedIn(userId)) {
      return;
    }
    try {
      final configResponse = await _client.get(
        Uri.parse('$notifyUrl/push/config'),
      );
      if (configResponse.statusCode != 200) {
        throw StateError('notify_config_${configResponse.statusCode}');
      }
      final serviceConfig =
          jsonDecode(configResponse.body) as Map<String, dynamic>;
      if (serviceConfig['enabled'] != true ||
          serviceConfig['publicKey'] != vapidPublicKey) {
        await _forgetLease(userId);
        return;
      }
      final fingerprint = serviceConfig['seedFingerprint'];
      if (fingerprint is! String || fingerprint.isEmpty) {
        throw const FormatException('invalid notify seed fingerprint');
      }
      final token = await auth.accessToken();
      await _queueRemoteSettings(userId, token);
      if (_platform.permission != 'granted') return;
      if (!_stillSignedIn(userId)) return;
      final subscription = await _platform.subscribe(vapidPublicKey);
      if (subscription == null || !_stillSignedIn(userId)) return;
      final response = await _client.post(
        Uri.parse('$notifyUrl/push/devices'),
        headers: {
          'authorization': 'Bearer $token',
          'content-type': 'application/json',
        },
        body: jsonEncode({
          'channel': 'web',
          'endpoint': subscription.endpoint,
          'p256dh': subscription.p256dh,
          'auth': subscription.auth,
          'timezone': _platform.timeZone ?? 'UTC',
          'seedFingerprint': fingerprint,
          'vapidPublicKey': vapidPublicKey,
        }),
      );
      if (response.statusCode != 200) {
        throw StateError('notify_register_${response.statusCode}');
      }
      final result = jsonDecode(response.body) as Map<String, dynamic>;
      final deviceId = result['deviceId'];
      final serverKinds = result['serverKinds'];
      final leaseUntil = result['leaseUntil'];
      final serverNow = result['serverNow'];
      if (deviceId is! String || serverKinds is! List || serverNow is! String) {
        throw const FormatException('invalid notify registration response');
      }
      if (leaseUntil is! String || serverKinds.isEmpty) {
        await _forgetLease(userId);
        return;
      }
      final serverLease = DateTime.parse(leaseUntil).toUtc();
      final serverTime = DateTime.parse(serverNow).toUtc();
      final until = now().add(serverLease.difference(serverTime));
      final kinds = _parseKinds(serverKinds);
      await _saveLease(userId, deviceId, serverKinds, until);
      onLease(userId: userId, kinds: kinds, until: until);
      await pullDeliveries(userId: userId, deviceId: deviceId, token: token);
    } on Object catch (error) {
      debugPrint('PushService refresh failed: $error');
    }
  }

  Future<void> syncSettings() async {
    final state = auth.current;
    if (state is! SignedIn) return;
    try {
      final token = await auth.accessToken();
      await _queueRemoteSettings(state.userId, token);
    } on Object catch (error) {
      debugPrint('PushService settings sync failed: ${error.runtimeType}');
    }
  }

  Future<void> _queueRemoteSettings(String userId, String token) {
    final run = _settingsChain.then(
      (_) => _syncRemoteSettingsNow(userId, token),
    );
    _settingsChain = run.catchError((Object _) {});
    return run;
  }

  Future<void> _syncRemoteSettingsNow(String userId, String token) async {
    if (!_stillSignedIn(userId)) return;
    final localPrefs = await prefsStore.load(userId);
    final localPrefsAt = await prefsStore.loadUpdatedAt(userId);
    final localSeen = await seenStore.load(userId);
    final fields = [
      'id',
      'recommendation',
      'maintenance',
      'schedule',
      'streak',
      'prefs_updated_at',
      'last_seen_cat',
      'last_seen_drill_id',
      'last_seen_at',
      'timezone',
    ].join(',');
    final query = Uri.parse('$apiBaseUrl/items/notification_settings').replace(
      queryParameters: {
        'filter[id][_eq]': userId,
        'fields': fields,
        'limit': '1',
      },
    );
    final response = await _client.get(
      query,
      headers: {'authorization': 'Bearer $token'},
    );
    if (response.statusCode != 200) {
      throw StateError('directus_settings_${response.statusCode}');
    }
    final result = jsonDecode(response.body) as Map<String, dynamic>;
    final rows = result['data'];
    if (rows is! List) throw const FormatException('invalid settings response');
    final localPrefsTime = localPrefsAt?.toUtc() ?? now().toUtc();
    if (rows.isEmpty) {
      final seen = localSeen;
      final create = await _client.post(
        Uri.parse('$apiBaseUrl/items/notification_settings'),
        headers: {
          'authorization': 'Bearer $token',
          'content-type': 'application/json',
        },
        body: jsonEncode({
          'id': userId,
          ..._prefsJson(localPrefs),
          'prefs_updated_at': localPrefsTime.toIso8601String(),
          'last_seen_cat': seen?.cat.name,
          'last_seen_drill_id': seen?.drillId,
          'last_seen_at': seen?.at.toUtc().toIso8601String(),
          'timezone': _platform.timeZone ?? 'UTC',
        }),
      );
      if (create.statusCode < 200 || create.statusCode >= 300) {
        throw StateError('directus_settings_create_${create.statusCode}');
      }
      await prefsStore.save(userId, localPrefs, updatedAt: localPrefsTime);
      return;
    }
    if (rows.first is! Map<String, dynamic>) {
      throw const FormatException('invalid settings row');
    }
    final remote = rows.first as Map<String, dynamic>;
    final patch = <String, Object?>{};
    final remotePrefsAt = DateTime.tryParse(
      remote['prefs_updated_at'] is String
          ? remote['prefs_updated_at'] as String
          : '',
    )?.toUtc();
    if (localPrefsAt != null &&
        (remotePrefsAt == null ||
            localPrefsAt.toUtc().isAfter(remotePrefsAt))) {
      patch.addAll(_prefsJson(localPrefs));
      patch['prefs_updated_at'] = localPrefsAt.toUtc().toIso8601String();
    } else {
      final remotePrefs = _prefsFromJson(remote);
      await prefsStore.save(
        userId,
        remotePrefs,
        updatedAt: remotePrefsAt ?? localPrefsTime,
      );
      onRemotePrefs(userId, remotePrefs);
    }

    final remoteSeenAt = DateTime.tryParse(
      remote['last_seen_at'] is String ? remote['last_seen_at'] as String : '',
    )?.toUtc();
    if (localSeen != null &&
        (remoteSeenAt == null || localSeen.at.toUtc().isAfter(remoteSeenAt))) {
      patch.addAll({
        'last_seen_cat': localSeen.cat.name,
        'last_seen_drill_id': localSeen.drillId,
        'last_seen_at': localSeen.at.toUtc().toIso8601String(),
      });
    } else {
      final remoteSeen = _seenFromJson(remote);
      if (remoteSeenAt != null && remoteSeen != null) {
        await seenStore.save(userId, remoteSeen);
        onRemoteSeen(userId, remoteSeen);
      } else if (remoteSeenAt != null || localSeen == null) {
        await seenStore.forget(userId);
        onRemoteSeen(userId, null);
      }
    }
    final timezone = _platform.timeZone ?? 'UTC';
    if (remote['timezone'] != timezone) patch['timezone'] = timezone;
    if (patch.isEmpty || !_stillSignedIn(userId)) return;
    final update = await _client.patch(
      Uri.parse(
        '$apiBaseUrl/items/notification_settings/${Uri.encodeComponent(userId)}',
      ),
      headers: {
        'authorization': 'Bearer $token',
        'content-type': 'application/json',
      },
      body: jsonEncode(patch),
    );
    if (update.statusCode < 200 || update.statusCode >= 300) {
      throw StateError('directus_settings_update_${update.statusCode}');
    }
  }

  Map<String, Object?> _prefsJson(NotificationPrefs prefs) => {
    'recommendation': prefs.recommendation,
    'maintenance': prefs.maintenance,
    'schedule': prefs.schedule,
    'streak': prefs.streak,
  };

  NotificationPrefs _prefsFromJson(Map<String, dynamic> row) {
    final recommendation = row['recommendation'];
    final maintenance = row['maintenance'];
    final schedule = row['schedule'];
    final streak = row['streak'];
    if (recommendation is! bool ||
        maintenance is! bool ||
        schedule is! bool ||
        streak is! bool) {
      throw const FormatException('invalid notification preferences');
    }
    return NotificationPrefs(
      recommendation: recommendation,
      maintenance: maintenance,
      schedule: schedule,
      streak: streak,
    );
  }

  SeenRecommendation? _seenFromJson(Map<String, dynamic> row) {
    final cat = row['last_seen_cat'];
    final drillId = row['last_seen_drill_id'];
    final at = row['last_seen_at'];
    if (cat is! String || drillId is! String || at is! String) return null;
    final category = SkillCategory.values.asNameMap()[cat];
    final seenAt = DateTime.tryParse(at);
    if (category == null || drillId.isEmpty || seenAt == null) return null;
    return SeenRecommendation(cat: category, drillId: drillId, at: seenAt);
  }

  Future<void> pullDeliveries({
    String? userId,
    String? deviceId,
    String? token,
  }) async {
    final current = auth.current;
    if (current is! SignedIn) return;
    final owner = userId ?? current.userId;
    if (owner != current.userId || !_platform.isSupported) return;
    try {
      final preferences = await SharedPreferences.getInstance();
      final lease = _readLease(preferences.getString('$_leasePrefix$owner'));
      final targetId = deviceId ?? lease?.deviceId;
      final bearer = token ?? await auth.accessToken();
      if (targetId == null || !_stillSignedIn(owner)) return;
      final cutoff = now().toUtc().subtract(const Duration(days: 30));
      final uri = Uri.parse('$apiBaseUrl/items/push_deliveries').replace(
        queryParameters: {
          'filter[device][_eq]': targetId,
          'filter[shown_at][_nnull]': 'true',
          'filter[shown_at][_gte]': cutoff.toIso8601String(),
          'fields': 'notification_id,kind,key,shown_at,title,body',
          'limit': '-1',
        },
      );
      final response = await _client.get(
        uri,
        headers: {'authorization': 'Bearer $bearer'},
      );
      if (response.statusCode != 200) {
        throw StateError('directus_push_deliveries_${response.statusCode}');
      }
      final body = jsonDecode(response.body) as Map<String, dynamic>;
      final rows = body['data'];
      if (rows is! List || !_stillSignedIn(owner)) return;
      final repository = NotificationLogRepository(db, userId: owner);
      for (final value in rows) {
        if (value is! Map<String, dynamic>) continue;
        final id = value['notification_id'];
        final kind = NotificationKind.values.asNameMap()[value['kind']];
        final key = value['key'];
        final shownAt = value['shown_at'];
        final title = value['title'];
        final text = value['body'];
        if (id is! num ||
            kind == null ||
            key is! String ||
            shownAt is! String ||
            title is! String ||
            text is! String) {
          continue;
        }
        final parsedAt = DateTime.tryParse(shownAt);
        if (parsedAt == null) continue;
        final at = parsedAt.toLocal();
        await repository.recordShown(
          PlannedNotification(
            id: id.toInt(),
            kind: kind,
            key: key,
            at: at,
            validUntil: at.add(const Duration(days: 1)),
            title: title,
            body: text,
          ),
          at: at,
        );
      }
    } on Object catch (error) {
      debugPrint('PushService delivery sync failed: $error');
    }
  }

  Future<void> unregister({String? userId}) async {
    final state = auth.current;
    final owner = userId ?? (state is SignedIn ? state.userId : null);
    if (!_platform.isSupported) {
      if (_knownUserId == owner) _knownUserId = null;
      return;
    }
    if (owner != null) {
      try {
        final prefs = await SharedPreferences.getInstance();
        final lease = _readLease(prefs.getString('$_leasePrefix$owner'));
        if (lease != null) {
          final token = await auth.accessToken();
          await _client
              .delete(
                Uri.parse('$notifyUrl/push/devices/${lease.deviceId}'),
                headers: {'authorization': 'Bearer $token'},
              )
              .timeout(const Duration(seconds: 5));
        }
      } on Object catch (error) {
        debugPrint('PushService unregister failed: ${error.runtimeType}');
      }
      try {
        await _forgetLease(owner);
      } on Object catch (error) {
        debugPrint('PushService lease cleanup failed: ${error.runtimeType}');
      }
      if (_knownUserId == owner) _knownUserId = null;
    }
    if (_platform.isSupported) {
      try {
        await _platform.unsubscribe();
      } on Object catch (error) {
        debugPrint('PushService unsubscribe failed: ${error.runtimeType}');
      }
    }
  }

  bool _stillSignedIn(String expectedUserId) {
    final state = auth.current;
    return !_disposed && state is SignedIn && state.userId == expectedUserId;
  }

  Future<void> _applyStoredLease(String userId) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final lease = _readLease(prefs.getString('$_leasePrefix$userId'));
      if (lease == null || !now().isBefore(lease.until)) {
        await _forgetLease(userId);
        return;
      }
      onLease(
        userId: userId,
        kinds: _parseKinds(lease.kinds),
        until: lease.until,
      );
    } on Object catch (error) {
      debugPrint('PushService stored lease failed: ${error.runtimeType}');
    }
  }

  Future<void> _saveLease(
    String userId,
    String deviceId,
    List<Object?> kinds,
    DateTime until,
  ) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      '$_leasePrefix$userId',
      jsonEncode({
        'deviceId': deviceId,
        'kinds': kinds,
        'until': until.toIso8601String(),
      }),
    );
  }

  Future<void> _forgetLease(String userId) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('$_leasePrefix$userId');
    onLease(userId: userId, kinds: const {}, until: now());
  }

  _StoredPushLease? _readLease(String? raw) {
    if (raw == null) return null;
    try {
      final value = jsonDecode(raw) as Map<String, dynamic>;
      final deviceId = value['deviceId'];
      final kinds = value['kinds'];
      final until = value['until'];
      if (deviceId is! String ||
          !RegExp(r'^[a-f0-9]{64}$').hasMatch(deviceId) ||
          kinds is! List ||
          until is! String) {
        return null;
      }
      return _StoredPushLease(
        deviceId: deviceId,
        kinds: kinds.whereType<String>().toList(growable: false),
        until: DateTime.parse(until),
      );
    } on Object {
      return null;
    }
  }

  Set<NotificationKind> _parseKinds(Iterable<Object?> values) => {
    for (final value in values)
      if (value is String) ?NotificationKind.values.asNameMap()[value],
  };

  void dispose() {
    _disposed = true;
    _platform.onShown = null;
    _refreshTimer?.cancel();
    _authSubscription?.cancel();
    if (_ownsClient) _client.close();
  }
}

class _StoredPushLease {
  const _StoredPushLease({
    required this.deviceId,
    required this.kinds,
    required this.until,
  });

  final String deviceId;
  final List<String> kinds;
  final DateTime until;
}
