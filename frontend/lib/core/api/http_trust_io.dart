import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:dio/io.dart';

/// Phone / Windows: when [pem] is set, it is the only trusted certificate.
void applyTrust(Dio dio, String? pem) {
  if (pem == null) return;
  dio.httpClientAdapter = IOHttpClientAdapter(
    createHttpClient: () {
      final ctx = SecurityContext(withTrustedRoots: false)
        ..setTrustedCertificatesBytes(utf8.encode(pem));
      return HttpClient(context: ctx);
    },
  );
}
