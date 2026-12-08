import 'recording_repository.dart';
import 'recording_repository_memory.dart';

/// Browser test mode: in memory (no native SQLite in the browser build).
Future<RecordingRepository> openRecordingRepository(String root, List<int> key) async =>
    MemoryRecordingRepository();
