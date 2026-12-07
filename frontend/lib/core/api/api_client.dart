import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:dio/io.dart';

import '../config/app_config.dart';
import 'api_exception.dart';
import 'session.dart';

/// DEV ONLY switch (Settings > Developer): pretend the network is down, to test
/// queue -> reconnect -> resume.
class OfflineSwitch {
  bool offline = false;
}

/// HTTP client for the call-sync backend.
///  - dev: trusts ONLY the bundled local-backend certificate
///  - prod: system trust (SPKI pinning is added in a later phase, PLAN Q7)
///  - adds the bearer token; on 401 refreshes once (single flight) and retries
///  - DEVICE_REVOKED anywhere -> Session emits `revoked`
class ApiClient {
  ApiClient({required AppConfig config, required this.session, required this.offline})
    : dio = Dio(
        BaseOptions(
          baseUrl: config.baseUrl,
          connectTimeout: const Duration(seconds: 15),
          sendTimeout: const Duration(minutes: 2),
          receiveTimeout: const Duration(seconds: 60),
          headers: {'Accept': 'application/json'},
          followRedirects: false,
        ),
      ) {
    final pem = config.trustedCertPem;
    if (pem != null) {
      dio.httpClientAdapter = IOHttpClientAdapter(
        createHttpClient: () {
          final ctx = SecurityContext(withTrustedRoots: false)
            ..setTrustedCertificatesBytes(utf8.encode(pem));
          return HttpClient(context: ctx);
        },
      );
    }
    _plain = Dio(dio.options.copyWith())..httpClientAdapter = dio.httpClientAdapter;
    dio.interceptors.add(InterceptorsWrapper(onRequest: _onRequest, onError: _onError));
  }

  final Dio dio;
  late final Dio _plain; // for /auth/refresh: no interceptors, no recursion
  final Session session;
  final OfflineSwitch offline;
  Future<TokenPair?>? _refreshing;

  static const _noAuth = {'/auth/login', '/auth/refresh'};

  void _onRequest(RequestOptions o, RequestInterceptorHandler h) {
    if (offline.offline) {
      h.reject(DioException.connectionError(requestOptions: o, reason: 'offline test mode'));
      return;
    }
    final t = session.accessToken;
    if (t != null && !_noAuth.contains(o.path)) o.headers['Authorization'] = 'Bearer $t';
    h.next(o);
  }

  Future<void> _onError(DioException e, ErrorInterceptorHandler h) async {
    final res = e.response;
    final code = (res?.data is Map && res!.data['error'] is Map) ? res.data['error']['code'] : null;
    if (code == 'DEVICE_REVOKED') session.emit(SessionEvent.revoked);
    final o = e.requestOptions;
    if (res?.statusCode == 401 && !_noAuth.contains(o.path) && o.extra['retried'] != true) {
      final pair = await refresh();
      if (pair != null) {
        o.extra['retried'] = true;
        o.headers['Authorization'] = 'Bearer ${pair.accessToken}';
        try {
          return h.resolve(await dio.fetch<dynamic>(o));
        } on DioException catch (again) {
          return h.next(again);
        }
      }
    }
    h.next(e);
  }

  /// Rotate the refresh token. Concurrent callers share one request.
  Future<TokenPair?> refresh() =>
      _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<TokenPair?> _doRefresh() async {
    final rt = await session.refreshToken();
    if (rt == null) return null;
    try {
      final res = await _plain.post<Map<String, dynamic>>(
        '/auth/refresh',
        data: {'refreshToken': rt},
      );
      final pair = TokenPair.fromJson(res.data!);
      await session.save(pair);
      return pair;
    } on DioException catch (e) {
      final ex = ApiException.fromDio(e);
      if (ex.isNetwork) return null; // keep the session; try again later
      await session.clear();
      session.emit(ex.code == 'DEVICE_REVOKED' ? SessionEvent.revoked : SessionEvent.lost);
      return null;
    }
  }

  /// Run a request, turning Dio errors into [ApiException].
  Future<T> call<T>(Future<T> Function(Dio dio) fn) async {
    try {
      return await fn(dio);
    } on DioException catch (e) {
      throw ApiException.fromDio(e);
    }
  }
}
