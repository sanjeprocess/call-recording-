import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import '../../tool/check_prod_build.dart' as check;

void main() {
  test('the prod entry point cannot reach the Windows test mode or dev assets', () {
    expect(check.checkSources('.'), isEmpty);
    final reach = check.reachable('.', 'lib/main_prod.dart');
    expect(reach, contains('lib/core/sync/sync_engine.dart'));
    expect(reach.where((f) => f.startsWith('lib/dev/')), isEmpty);
  });

  test('the dev entry point does include it (so the check is meaningful)', () {
    final reach = check.reachable('.', 'lib/main_dev.dart');
    expect(reach, contains('lib/dev/desktop_test_platform.dart'));
  });

  test('the check catches a violation', () async {
    final dir = await Directory.systemTemp.createTemp('prodcheck-');
    addTearDown(() => dir.delete(recursive: true));
    File('${dir.path}/lib/dev/x.dart').createSync(recursive: true);
    File('${dir.path}/lib/main_prod.dart').writeAsStringSync("import 'dev/x.dart';\n");
    expect(check.checkSources(dir.path), [contains('lib/dev/x.dart')]);
  });
}
