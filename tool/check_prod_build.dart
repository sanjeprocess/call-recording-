// Prod build check: the production app must not contain the Windows test mode.
//
//   dart run tool/check_prod_build.dart            (exit 1 on a violation)
//   dart run tool/check_prod_build.dart <apk>      (also scans a built prod APK)
//
// 1. Walks every import reachable from lib/main_prod.dart and fails if any file under
//    lib/dev/ is reachable, or any reachable file mentions 'assets/dev/'.
// 2. With an APK path, fails if the APK contains the dev certificate or test-mode strings.
import 'dart:io';

final _import = RegExp(r'''^\s*(?:import|export)\s+['"]([^'"]+)['"]''', multiLine: true);
const _package = 'package:call_sync_app/';

/// Files reachable from [entry] (paths relative to the project root, '/' separated).
Set<String> reachable(String root, String entry) {
  final seen = <String>{};
  final todo = <String>[entry];
  while (todo.isNotEmpty) {
    final file = todo.removeLast();
    if (!seen.add(file)) continue;
    final src = File('$root/$file').readAsStringSync();
    for (final m in _import.allMatches(src)) {
      final uri = m.group(1)!;
      String? target;
      if (uri.startsWith(_package)) {
        target = 'lib/${uri.substring(_package.length)}';
      } else if (!uri.contains(':')) {
        target = Uri.parse(file).resolve(uri).path;
      }
      if (target != null && File('$root/$target').existsSync()) todo.add(target);
    }
  }
  return seen;
}

/// Problems found for the prod entry point (empty = OK).
List<String> checkSources(String root) {
  final files = reachable(root, 'lib/main_prod.dart');
  return [
    for (final f in files)
      if (f.startsWith('lib/dev/')) 'prod code reaches dev-only file $f',
    for (final f in files)
      if (File('$root/$f').readAsStringSync().contains('assets/dev/')) '$f references assets/dev/',
  ];
}

List<String> checkApk(String apk) {
  final bytes = File(apk).readAsBytesSync();
  final text = String.fromCharCodes(bytes);
  return [
    for (final marker in [
      'DesktopTestPlatform',
      'Simulate incoming',
      'dev_server_cert.pem',
      'sample_call.m4a',
    ])
      if (text.contains(marker)) 'prod APK contains "$marker"',
  ];
}

void main(List<String> args) {
  final problems = [...checkSources('.'), if (args.isNotEmpty) ...checkApk(args.first)];
  if (problems.isEmpty) {
    stdout.writeln('prod build check: OK');
    return;
  }
  for (final p in problems) {
    stderr.writeln('prod build check: $p');
  }
  exitCode = 1;
}
