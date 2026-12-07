/// Build-time configuration. Created once in main_dev.dart / main_prod.dart and
/// provided to the whole app through [appConfigProvider].
enum Flavor { dev, prod }

class AppConfig {
  const AppConfig({required this.flavor, required this.baseUrl, this.trustedCertPem});

  final Flavor flavor;

  /// Backend origin, e.g. https://localhost (dev) or https://calls.example.com (prod).
  final String baseUrl;

  /// DEV ONLY: the local backend's self-signed certificate. When set, it is the ONLY
  /// certificate trusted (system CAs are not). Always null in prod.
  final String? trustedCertPem;

  bool get isDev => flavor == Flavor.dev;
}
