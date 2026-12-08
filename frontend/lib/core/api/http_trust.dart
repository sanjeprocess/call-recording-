/// Dev builds trust ONLY the local backend's certificate. Native builds configure that on
/// the HTTP client; in the browser, the browser decides (accept the local cert once).
library;

export 'http_trust_web.dart' if (dart.library.io) 'http_trust_io.dart' show applyTrust;
