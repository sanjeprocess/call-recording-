// DEV ONLY: "phone view" for testing on a laptop. Never reachable from main_prod.dart.
import 'dart:async';
import 'dart:ui' show PointerDeviceKind;

import 'package:material_ui/material_ui.dart';

/// Draws the app at a real phone size (390 x 844, like a mid-size phone) inside a phone
/// bezel, with a status bar and home bar, scaled to fit the laptop window.
///
/// Inside the frame the app sees exactly what it would on a phone: the same screen size and
/// safe-area insets (MediaQuery), so layouts, wrapping and overflow behave as on Android.
/// Mouse dragging scrolls like a finger (pull-to-refresh works).
class PhoneFrame extends StatelessWidget {
  const PhoneFrame({super.key, required this.child});

  final Widget child;

  static const Size screen = Size(390, 844);
  static const double bezel = 12;
  static const double statusBar = 44;
  static const double homeBar = 30;

  @override
  Widget build(BuildContext context) {
    final outer = MediaQuery.of(context);
    return ColoredBox(
      color: const Color(0xFF1B1F27),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Center(
          child: FittedBox(
            child: Container(
              key: const Key('phoneFrame'),
              width: screen.width + 2 * bezel,
              height: screen.height + 2 * bezel,
              padding: const EdgeInsets.all(bezel),
              decoration: BoxDecoration(
                color: Colors.black,
                borderRadius: BorderRadius.circular(54),
                boxShadow: const [BoxShadow(blurRadius: 24, color: Color(0x66000000))],
              ),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(42),
                child: MediaQuery(
                  data: outer.copyWith(
                    size: screen,
                    padding: const EdgeInsets.only(top: statusBar, bottom: homeBar),
                    viewPadding: const EdgeInsets.only(top: statusBar, bottom: homeBar),
                    viewInsets: EdgeInsets.zero,
                  ),
                  // Material gives the status bar text its theme (no yellow "missing Material" underline).
                  child: Material(
                    type: MaterialType.transparency,
                    child: ScrollConfiguration(
                      behavior: const _TouchLikeScroll(),
                      child: Stack(
                        children: [
                          Positioned.fill(child: child),
                          const Positioned(
                            top: 0,
                            left: 0,
                            right: 0,
                            height: statusBar,
                            child: _StatusBar(),
                          ),
                          const Positioned(
                            bottom: 8,
                            left: 0,
                            right: 0,
                            child: Center(child: _HomeIndicator()),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Lets the mouse drag lists like a finger.
class _TouchLikeScroll extends MaterialScrollBehavior {
  const _TouchLikeScroll();

  @override
  Set<PointerDeviceKind> get dragDevices => {
    PointerDeviceKind.touch,
    PointerDeviceKind.mouse,
    PointerDeviceKind.trackpad,
    PointerDeviceKind.stylus,
  };
}

class _StatusBar extends StatefulWidget {
  const _StatusBar();

  @override
  State<_StatusBar> createState() => _StatusBarState();
}

class _StatusBarState extends State<_StatusBar> {
  Timer? _clock;

  @override
  void initState() {
    super.initState();
    _clock = Timer.periodic(const Duration(seconds: 20), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _clock?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final now = TimeOfDay.now();
    final color = Theme.of(context).colorScheme.onSurface;
    final style = TextStyle(color: color, fontSize: 15, fontWeight: FontWeight.w600);
    return IgnorePointer(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 28),
        child: Row(
          children: [
            Text(
              '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}',
              style: style,
            ),
            const Spacer(),
            // Camera cut-out.
            Container(
              width: 96,
              height: 26,
              decoration: BoxDecoration(
                color: Colors.black,
                borderRadius: BorderRadius.circular(14),
              ),
            ),
            const Spacer(),
            Icon(Icons.signal_cellular_alt, size: 17, color: color),
            const SizedBox(width: 4),
            Icon(Icons.wifi, size: 17, color: color),
            const SizedBox(width: 4),
            Icon(Icons.battery_full, size: 19, color: color),
          ],
        ),
      ),
    );
  }
}

class _HomeIndicator extends StatelessWidget {
  const _HomeIndicator();

  @override
  Widget build(BuildContext context) => IgnorePointer(
    child: Container(
      width: 134,
      height: 5,
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.85),
        borderRadius: BorderRadius.circular(3),
      ),
    ),
  );
}
