import 'package:material_ui/material_ui.dart';

/// Brand colours. PLACEHOLDER blue until the exact Acorn Travels hex is confirmed
/// (PLAN Q1): change [primary] here and the whole app follows.
abstract final class AcornColors {
  static const Color primary = Color(0xFF1E5AA8);
  static const Color recording = Color(0xFFD92D20);
  static const Color success = Color(0xFF12B76A);
  static const Color warning = Color(0xFFDC6803);
}

ThemeData buildTheme(Brightness brightness) {
  final scheme = ColorScheme.fromSeed(seedColor: AcornColors.primary, brightness: brightness);
  return ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    visualDensity: VisualDensity.standard,
    inputDecorationTheme: InputDecorationTheme(
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
      filled: true,
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size.fromHeight(52),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.fromHeight(52),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
  );
}
