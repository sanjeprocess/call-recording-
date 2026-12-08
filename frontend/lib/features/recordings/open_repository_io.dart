import 'package:path/path.dart' as p;

import '../../core/storage/local_database.dart';
import 'recording_repository.dart';
import 'recording_repository_sql.dart';

/// Phone / Windows: the SQLCipher-encrypted database in [root].
Future<RecordingRepository> openRecordingRepository(String root, List<int> key) async =>
    SqlRecordingRepository(LocalDatabase.open(p.join(root, 'cache.db'), key));
