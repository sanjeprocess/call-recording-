import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/services.dart';
import '../../core/api/backend_api.dart';
import '../../core/sync/sync_engine.dart';
import 'recording.dart';

/// CONTROLLER: the recordings list (newest first), kept fresh from the repository.
class RecordingsController extends Notifier<List<LocalRecording>> {
  StreamSubscription<void>? _sub;

  AppServices get _s => ref.read(servicesProvider);

  @override
  List<LocalRecording> build() {
    _sub = _s.recordings.changes.listen((_) => state = _s.recordings.all());
    ref.onDispose(() => _sub?.cancel());
    return _s.recordings.all();
  }

  Future<void> syncNow() async {
    _s.recordings.makeAllDue();
    await _s.sync.runOnce();
    ref.invalidate(serverRecordingsProvider);
  }

  Future<void> retry(String id) async {
    _s.recordings.requeue(id);
    await _s.sync.runOnce();
  }
}

final recordingsControllerProvider = NotifierProvider<RecordingsController, List<LocalRecording>>(
  RecordingsController.new,
);

/// Live sync status for the header chip.
final syncStateProvider = StreamProvider<SyncState>((ref) async* {
  final sync = ref.read(servicesProvider).sync;
  yield sync.state;
  yield* sync.states;
});

/// How many finished calls are being encrypted into the cache right now.
final savingCountProvider = StreamProvider<int>((ref) async* {
  final capture = ref.read(servicesProvider).capture;
  yield capture.saving;
  yield* capture.savingChanges;
});

/// My recordings stored on the server (only my own). Re-fetched whenever another local
/// recording finishes uploading, and on pull-to-refresh.
final serverRecordingsProvider = FutureProvider<List<ServerRecording>>((ref) async {
  ref.watch(
    recordingsControllerProvider.select(
      (l) => l.where((r) => r.status == SyncStatus.uploaded).length,
    ),
  );
  return ref.read(servicesProvider).myRecordingsApi.list();
});
