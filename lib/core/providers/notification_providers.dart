import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:poolcoachai/core/config.dart';
import 'package:poolcoachai/core/providers/auth_providers.dart';
import 'package:poolcoachai/core/providers/database_provider.dart';
import 'package:poolcoachai/core/providers/async_gate.dart';
import 'package:poolcoachai/core/providers/now_provider.dart';
import 'package:poolcoachai/core/providers/recommendation_provider.dart';
import 'package:poolcoachai/core/providers/stream_providers.dart';
import 'package:poolcoachai/data/notifications/notification_log_repository.dart';
import 'package:poolcoachai/data/notifications/notification_prefs_store.dart';
import 'package:poolcoachai/data/notifications/notification_schedule_version_store.dart';
import 'package:poolcoachai/data/notifications/notification_service.dart';
import 'package:poolcoachai/data/notifications/recommendation_seen_store.dart';
import 'package:poolcoachai/data/notifications/push_service.dart';
import 'package:poolcoachai/domain/notifications/notification_log.dart';
import 'package:poolcoachai/domain/notifications/notification_plan.dart';
import 'package:poolcoachai/domain/notifications/notification_prefs.dart';
import 'package:poolcoachai/domain/notifications/recommendation_reminder.dart';
import 'package:poolcoachai/domain/skill_category.dart';

final notificationPrefsStoreProvider = Provider<NotificationPrefsStore>(
  (ref) => SharedPreferencesNotificationPrefsStore(),
);

/// Loại thông báo đang bật của người đang đăng nhập, lưu trên máy này.
///
/// [AsyncLoading] tới khi đọc xong: dịch vụ không được báo gì trước đó,
/// kẻo báo nhầm loại người dùng đã tắt.
final notificationPrefsProvider =
    NotifierProvider<
      NotificationPrefsController,
      AsyncValue<NotificationPrefs>
    >(NotificationPrefsController.new);

class NotificationPrefsController
    extends Notifier<AsyncValue<NotificationPrefs>> {
  @override
  AsyncValue<NotificationPrefs> build() {
    final userId = ref.watch(currentUserIdProvider);
    if (userId == null) return const AsyncData(NotificationPrefs());
    var disposed = false;
    ref.onDispose(() => disposed = true);
    ref
        .read(notificationPrefsStoreProvider)
        .load(userId)
        .then<NotificationPrefs>(
          (prefs) => prefs,
          onError: (Object _) => const NotificationPrefs(),
        )
        .then((prefs) {
          // Đã đổi tay trong lúc đang đọc thì giữ lựa chọn của người dùng.
          if (!disposed && state is AsyncLoading) state = AsyncData(prefs);
        });
    return const AsyncLoading();
  }

  Future<void> setEnabled(NotificationKind kind, bool enabled) async {
    final userId = ref.read(currentUserIdProvider);
    final next = (state.value ?? const NotificationPrefs()).toggled(
      kind,
      enabled,
    );
    state = AsyncData(next);
    if (userId == null) return;
    try {
      await ref.read(notificationPrefsStoreProvider).save(userId, next);
      unawaited(ref.read(pushServiceProvider).syncSettings());
    } on Object {
      // Không lưu được thì lựa chọn chỉ có hiệu lực tới khi mở lại app.
    }
  }

  void setRemote(NotificationPrefs prefs) {
    if (state.value == prefs) return;
    state = AsyncData(prefs);
  }
}

final recommendationSeenStoreProvider = Provider<RecommendationSeenStore>(
  (ref) => SharedPreferencesRecommendationSeenStore(),
);

final pushLeaseStatusProvider =
    NotifierProvider<PushLeaseStatusController, PushLeaseStatus?>(
      PushLeaseStatusController.new,
    );

class PushLeaseStatusController extends Notifier<PushLeaseStatus?> {
  @override
  PushLeaseStatus? build() => null;

  void update(PushLeaseStatus? status) => state = status;
}

class PushLeaseStatus {
  const PushLeaseStatus({required this.userId, required this.until});

  final String userId;
  final DateTime until;
}

/// Cặp gợi ý người đang đăng nhập thấy lần cuối trên Trang chủ.
///
/// [AsyncLoading] tới khi đọc xong; `AsyncData(null)` là chưa thấy lần nào.
final recommendationSeenProvider =
    NotifierProvider<
      RecommendationSeenController,
      AsyncValue<SeenRecommendation?>
    >(RecommendationSeenController.new);

class RecommendationSeenController
    extends Notifier<AsyncValue<SeenRecommendation?>> {
  @override
  AsyncValue<SeenRecommendation?> build() {
    final userId = ref.watch(currentUserIdProvider);
    if (userId == null) return const AsyncData(null);
    // Mỗi lần build một cờ riêng: Notifier giữ nguyên instance khi build lại.
    var disposed = false;
    ref.onDispose(() => disposed = true);
    ref
        .read(recommendationSeenStoreProvider)
        .load(userId)
        .then<SeenRecommendation?>((seen) => seen, onError: (Object _) => null)
        .then((seen) {
          // Đã ghi trong lúc đang đọc thì giữ cặp mới nhất.
          if (!disposed && state is AsyncLoading) state = AsyncData(seen);
        });
    return const AsyncLoading();
  }

  Future<void> markSeen(SkillCategory cat, String drillId) async {
    final userId = ref.read(currentUserIdProvider);
    if (userId == null) return;
    final seen = SeenRecommendation(
      cat: cat,
      drillId: drillId,
      at: ref.read(nowProvider)(),
    );
    state = AsyncData(seen);
    try {
      await ref.read(recommendationSeenStoreProvider).save(userId, seen);
      unawaited(ref.read(pushServiceProvider).syncSettings());
    } on Object {
      // Không lưu được thì chỉ nhớ tới khi mở lại app.
    }
  }

  void setRemote(SeenRecommendation? seen) {
    if (state.value == seen) return;
    state = AsyncData(seen);
  }
}

/// Đủ dữ liệu để dịch vụ lập thông báo gợi ý.
///
/// [AsyncLoading] khi chưa có tài khoản hoặc còn nguồn đang tải / đang tải
/// lại: dịch vụ giữ nguyên gợi ý đã đặt. [AsyncError] khi một nguồn lỗi: dịch
/// vụ bỏ gợi ý, các loại khác vẫn chạy.
final recommendationSourceProvider = Provider<AsyncValue<RecommendationSource>>(
  (ref) {
    final userId = ref.watch(currentUserIdProvider);
    final inputs = ref.watch(recommendationInputsProvider);
    final seen = ref.watch(recommendationSeenProvider);
    if (userId == null) return const AsyncLoading();
    final blocked = gate<RecommendationSource>([inputs, seen]);
    if (blocked != null) return blocked;
    return AsyncData(
      RecommendationSource(
        userId: userId,
        inputs: inputs.requireValue,
        seen: seen.requireValue,
      ),
    );
  },
);

/// Nhật ký thông báo của người đang đăng nhập; null khi chưa đăng nhập.
final pushServiceProvider = Provider<PushService>((ref) {
  final service = PushService(
    auth: ref.watch(authRepositoryProvider),
    db: ref.watch(appDatabaseProvider),
    now: ref.watch(nowProvider),
    vapidPublicKey: vapidPublicKey,
    prefsStore: ref.watch(notificationPrefsStoreProvider),
    seenStore: ref.watch(recommendationSeenStoreProvider),
    onLease: ({required userId, required kinds, required until}) {
      ref
          .read(notificationServiceProvider)
          .setPushLease(userId: userId, kinds: kinds, until: until);
      ref
          .read(pushLeaseStatusProvider.notifier)
          .update(PushLeaseStatus(userId: userId, until: until));
    },
    onRemotePrefs: (userId, prefs) {
      if (ref.read(currentUserIdProvider) == userId) {
        ref.read(notificationPrefsProvider.notifier).setRemote(prefs);
      }
    },
    onRemoteSeen: (userId, seen) {
      if (ref.read(currentUserIdProvider) == userId) {
        ref.read(recommendationSeenProvider.notifier).setRemote(seen);
      }
    },
  );
  ref.listen(notificationPrefsProvider, (_, next) {
    if (next.hasValue) unawaited(service.syncSettings());
  });
  ref.listen(recommendationSeenProvider, (_, next) {
    if (next.hasValue) unawaited(service.syncSettings());
  });
  ref.onDispose(service.dispose);
  return service;
});

final notificationLogRepositoryProvider = Provider<NotificationLogRepository?>((
  ref,
) {
  final userId = ref.watch(currentUserIdProvider);
  if (userId == null) return null;
  return NotificationLogRepository(
    ref.watch(appDatabaseProvider),
    userId: userId,
  );
});

final notificationLogProvider = StreamProvider<List<NotificationLogEntry>>(
  (ref) =>
      ref.watch(notificationLogRepositoryProvider)?.watchAll() ??
      Stream.value(const []),
);

/// Cờ phiên bản đặt lịch thông báo của máy này.
final notificationScheduleVersionStoreProvider =
    Provider<NotificationScheduleVersionStore>(
      (ref) => SharedPreferencesNotificationScheduleVersionStore(),
    );

/// Dịch vụ giữ thông báo của hệ điều hành/trình duyệt khớp với kế hoạch.
final notificationServiceProvider = Provider<NotificationService>((ref) {
  final service = NotificationService(
    db: ref.watch(appDatabaseProvider),
    auth: ref.watch(authRepositoryProvider),
    now: ref.watch(nowProvider),
    scheduleVersion: ref.watch(notificationScheduleVersionStoreProvider),
  );
  ref.listen(
    notificationPrefsProvider,
    (_, next) => service.setPrefs(next.value),
    fireImmediately: true,
  );
  ref.listen(
    recommendationSourceProvider,
    (_, next) => service.setRecommendationSource(next),
    fireImmediately: true,
  );
  ref.onDispose(service.dispose);
  return service;
});

/// Thông báo sắp tới trong 7 ngày, tính từ dữ liệu hiện có của người chơi.
/// Cùng [planNotifications] với dịch vụ, nên danh sách trên màn hình chính
/// là thứ sẽ được gửi.
final upcomingNotificationsProvider = Provider<List<PlannedNotification>>((
  ref,
) {
  final now = ref.watch(nowProvider)();
  final prefs = ref.watch(notificationPrefsProvider).value;
  // Gợi ý như dịch vụ: chỉ khi nguồn đủ và nhật ký đã nạp xong (không phải
  // giá trị cũ của người trước đang tải lại).
  final sourceAsync = ref.watch(recommendationSourceProvider);
  final source = sourceAsync.value;
  final log = ref.watch(notificationLogProvider);
  final logReady = log.hasValue && !log.isLoading;
  final ready = source != null && logReady;
  // Như dịch vụ: nguồn còn đang tải thì gợi ý đã đặt (trong nhật ký) vẫn nằm
  // trong lịch, nên vẫn hiện ở đây.
  final keep =
      !ready &&
      logReady &&
      sourceAsync is AsyncLoading &&
      (prefs ?? const NotificationPrefs()).recommendation;
  final planned = planNotifications(
    recommendation: ready ? source.inputs : null,
    lastSeenRecommendation: ready
        ? recommendationBaseline(
            shownOnHome: source.seen,
            log: log.requireValue,
            now: now,
          )
        : null,
    cues: ref.watch(cueEquipmentProvider).value ?? const [],
    slots: ref.watch(scheduleProvider).value ?? const [],
    streak: streakStateOf(
      logs: ref.watch(drillLogsProvider).value ?? const [],
      timerSessions: ref.watch(timerSessionsProvider).value ?? const [],
      today: now,
    ),
    prefs: prefs ?? const NotificationPrefs(),
    now: now,
    limit: keep ? 1 << 20 : maxPendingNotifications,
  );
  final plan = keep
      ? withLoggedRecommendations(
          planned,
          log.requireValue,
          now: now,
          limit: maxPendingNotifications,
        )
      : planned;
  final horizon = now.add(const Duration(days: scheduleReminderHorizonDays));
  return [
    for (final n in plan)
      if (n.at.isBefore(horizon)) n,
  ];
});
