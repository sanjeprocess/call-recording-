import 'dart:math';

final Random _rng = Random.secure();

/// Random UUID v4 (lowercase), from a cryptographically secure generator.
String uuidV4() {
  final b = List<int>.generate(16, (_) => _rng.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-'
      '${h.substring(16, 20)}-${h.substring(20)}';
}

final RegExp _uuid = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

bool isUuid(String s) => _uuid.hasMatch(s);

/// 0771234551 -> 07******51 (same rule as the backend's maskPhone).
String maskPhone(String? phone) {
  if (phone == null || phone.isEmpty) return 'Unknown number';
  final digits = phone.replaceAll(RegExp(r'\D'), '');
  if (digits.length <= 4) return '*' * digits.length;
  return '${digits.substring(0, 2)}${'*' * (digits.length - 4)}'
      '${digits.substring(digits.length - 2)}';
}

/// Same rule as the backend's init validation.
final RegExp kPhonePattern = RegExp(r'^\+?[0-9]{3,20}$');

/// Strip spaces/dashes a user may type; returns null when it isn't a phone number.
String? normalizePhone(String input) {
  final s = input.replaceAll(RegExp(r'[\s\-().]'), '');
  return kPhonePattern.hasMatch(s) ? s : null;
}
