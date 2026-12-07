import 'package:dio/dio.dart';

/// A failed API call, reduced to what the app acts on. Never contains tokens.
class ApiException implements Exception {
  const ApiException({
    required this.kind,
    this.status,
    this.code,
    this.message = 'Request failed',
    this.missing = const [],
    this.wipe = false,
  });

  final ApiErrorKind kind;
  final int? status;

  /// Backend error code, e.g. DEVICE_PENDING_APPROVAL, INSUFFICIENT_STORAGE.
  final String? code;
  final String message;

  /// CHUNKS_MISSING: indexes the server still needs.
  final List<int> missing;

  /// DEVICE_REVOKED: the app must wipe all local data.
  final bool wipe;

  bool get isNetwork => kind == ApiErrorKind.network;

  factory ApiException.fromDio(DioException e) {
    final res = e.response;
    if (res == null) {
      return const ApiException(kind: ApiErrorKind.network, message: 'No connection to the server');
    }
    final data = res.data;
    final err = data is Map && data['error'] is Map ? data['error'] as Map : const {};
    return ApiException(
      kind: ApiErrorKind.server,
      status: res.statusCode,
      code: err['code'] as String?,
      message: (err['message'] as String?) ?? 'Server error (${res.statusCode})',
      missing: (err['missing'] as List?)?.whereType<int>().toList() ?? const [],
      wipe: err['wipe'] == true,
    );
  }

  @override
  String toString() => 'ApiException($kind, $status, $code)';
}

enum ApiErrorKind { network, server }
