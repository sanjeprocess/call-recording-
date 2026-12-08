import 'dart:math';
import 'dart:typed_data';
import 'dart:ui' as ui;

/// Turn any photo into a small square PNG for the profile (centre crop, [size] px).
/// Runs on every platform with Flutter's own image engine, so no extra package is needed.
/// Keeps uploads tiny: a phone photo of several MB becomes roughly 100 KB.
Future<Uint8List> squareAvatarPng(Uint8List bytes, {int size = 256}) async {
  final codec = await ui.instantiateImageCodec(bytes);
  final image = (await codec.getNextFrame()).image;
  final side = min(image.width, image.height).toDouble();
  final src = ui.Rect.fromLTWH((image.width - side) / 2, (image.height - side) / 2, side, side);
  final recorder = ui.PictureRecorder();
  ui.Canvas(recorder).drawImageRect(
    image,
    src,
    ui.Rect.fromLTWH(0, 0, size.toDouble(), size.toDouble()),
    ui.Paint()..filterQuality = ui.FilterQuality.medium,
  );
  final out = await recorder.endRecording().toImage(size, size);
  final data = await out.toByteData(format: ui.ImageByteFormat.png);
  image.dispose();
  out.dispose();
  return data!.buffer.asUint8List();
}
